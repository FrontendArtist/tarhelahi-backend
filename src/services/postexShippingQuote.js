'use strict';

/**
 * استعلام هزینهٔ ارسال از پستکس برای سبد فیزیکی (SHIP-COST-MODE / SHIP-PARCEL-FACTORS).
 * نگاشت شهر از cities/all؛ from_city از مبدأ کالای سبد می‌آید (نه ثابت اپ).
 * وزن، ابعاد، box_type_id و ارزش یک مرسولهٔ تجمیعی سبد را می‌گیرد
 * (ابعاد از جعبهٔ استاندارد؛ تجمیع اقلام در cartShipping انجام می‌شود).
 */

const { createHash } = require('node:crypto');
const shippingDispatch = require('./shippingCollection');

const DEFAULT_BASE_URL = 'https://api.postex.ir';
/** فقط برای آزمون‌های قدیمی؛ مسیر زنده باید fromCityId مبدأ کالا را بدهد. */
const DEFAULT_FROM_CITY_ID = 573;
const DEFAULT_COURIER = shippingDispatch.DEFAULT_COURIER;
const DEFAULT_SERVICE_TYPE = shippingDispatch.DEFAULT_SERVICE_TYPE;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_QUOTE_TIMEOUT_MS = 10_000;

const POSTEX_AUTH_ERROR = 'POSTEX_AUTH_ERROR';
const POSTEX_RATE_LIMITED = 'POSTEX_RATE_LIMITED';
const POSTEX_HTTP_5XX = 'POSTEX_HTTP_5XX';
const POSTEX_TIMEOUT = 'POSTEX_TIMEOUT';
const POSTEX_NETWORK_ERROR = 'POSTEX_NETWORK_ERROR';
const POSTEX_INVALID_RESPONSE = 'POSTEX_INVALID_RESPONSE';
const POSTEX_FORBIDDEN = 'POSTEX_FORBIDDEN';
const POSTEX_REQUEST_REJECTED = 'POSTEX_REQUEST_REJECTED';
const POSTEX_CONFIG_ERROR = 'POSTEX_CONFIG_ERROR';

const FALLBACK_ELIGIBLE_CODES = Object.freeze(new Set([
  POSTEX_AUTH_ERROR,
  POSTEX_RATE_LIMITED,
  POSTEX_HTTP_5XX,
  POSTEX_TIMEOUT,
  POSTEX_NETWORK_ERROR,
  POSTEX_INVALID_RESPONSE,
]));

const NETWORK_ERROR_CODES = Object.freeze(new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
]));

const AUTH_403_PATTERN = /(invalid|expired|missing|revoked|disabled|unauthorized|unauthenticated).{0,25}(api[\s_-]?key|token|auth|credential)|x-api-key|(api[\s_-]?key).{0,25}(invalid|expired|missing|revoked|disabled|not\s+found|wrong|denied|rejected)|\b(unauthorized|unauthenticated|authentication)\b|کلید.{0,15}(نامعتبر|منقضی|مجاز|اشتباه)|احراز\s*هویت/i;

class PostexQuoteError extends Error {
  constructor(message, {
    code = POSTEX_REQUEST_REJECTED,
    fallbackEligible = false,
    httpStatus = null,
    networkCode = null,
  } = {}) {
    super(message);
    this.name = 'PostexQuoteError';
    this.code = code;
    this.fallbackEligible = fallbackEligible === true && FALLBACK_ELIGIBLE_CODES.has(code);
    this.httpStatus = Number.isInteger(httpStatus) ? httpStatus : null;
    this.networkCode = typeof networkCode === 'string' && networkCode ? networkCode : null;
  }
}

let cityCache = null;
let cityCachePromise = null;

function normalizeName(value) {
  return String(value || '')
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\s+/g, '');
}

function configFromEnv(overrides = {}) {
  const apiKey = overrides.apiKey ?? process.env.POSTEX_API_KEY ?? '';
  const baseUrl = String(overrides.baseUrl ?? process.env.POSTEX_BASE_URL ?? DEFAULT_BASE_URL)
    .replace(/\/+$/, '');
  return {
    apiKey: String(apiKey).trim(),
    baseUrl,
    fromCityId: Number(overrides.fromCityId) || DEFAULT_FROM_CITY_ID,
    courierCode: shippingDispatch.normalizeCourierCode(overrides.courierCode),
    serviceType: shippingDispatch.normalizeServiceType(overrides.serviceType),
    collectionType: overrides.collectionType || 'courier_drop_off',
    timeoutMs: Number(overrides.timeoutMs) || DEFAULT_TIMEOUT_MS,
    fetchImpl: overrides.fetchImpl || globalThis.fetch,
  };
}

function isConfigured(overrides = {}) {
  return Boolean(configFromEnv(overrides).apiKey);
}

/**
 * اثرانگشت راه‌اندازی پستکس. فقط در bootstrap لاگ می‌شود و روی هیچ مسیر HTTP نیست.
 * مادهٔ هش: normalizedBaseUrl + "|" + apiKey. اسلش‌های انتهای نشانی حذف می‌شوند.
 * کلید خالی هش نمی‌شود.
 */
function logConfigFingerprint(strapi, overrides = {}) {
  const { apiKey, baseUrl } = configFromEnv(overrides);
  const log = strapi?.log;
  if (!apiKey) {
    log?.warn?.('[Postex] API key is not configured.');
    return null;
  }
  const fingerprint = createHash('sha256').update(`${baseUrl}|${apiKey}`).digest('hex');
  log?.info?.(`[Postex] config fingerprint: ${fingerprint}`);
  return fingerprint;
}

async function loadCityMap(cfg) {
  if (cityCache) {
    return cityCache;
  }
  if (cityCachePromise) {
    return cityCachePromise;
  }

  cityCachePromise = (async () => {
    const response = await fetchWithTimeout(
      cfg,
      `${cfg.baseUrl}/api/v1/locality/cities/all`,
      { method: 'GET' },
    );
    if (!response.ok) {
      throw new Error(`دریافت فهرست شهرهای پستکس ناموفق بود (${response.status}).`);
    }
    const body = await response.json();
    if (!Array.isArray(body)) {
      throw new Error('پاسخ فهرست شهرهای پستکس نامعتبر است.');
    }

    const map = new Map();
    for (const province of body) {
      const cities = province?.cities;
      if (!Array.isArray(cities)) {
        continue;
      }
      for (const city of cities) {
        const name = normalizeName(city?.name);
        const id = Number(city?.id);
        if (name && Number.isSafeInteger(id) && id > 0) {
          map.set(name, id);
        }
      }
    }
    cityCache = map;
    return map;
  })();

  try {
    return await cityCachePromise;
  } finally {
    cityCachePromise = null;
  }
}

async function resolveCityId(cityName, provinceName, cfg) {
  const map = await loadCityMap(cfg);
  const cityKey = normalizeName(cityName);
  if (!cityKey) {
    return null;
  }
  if (map.has(cityKey)) {
    return map.get(cityKey);
  }

  for (const [name, id] of map.entries()) {
    if (name.startsWith(cityKey) || cityKey.startsWith(name)) {
      return id;
    }
  }

  void provinceName;
  return null;
}

async function fetchWithTimeout(cfg, url, init, { readText = false } = {}) {
  const fetchImpl = cfg.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    throw new PostexQuoteError('فراخوانی HTTP برای پستکس در دسترس نیست.', {
      code: POSTEX_CONFIG_ERROR,
      fallbackEligible: false,
    });
  }

  const controller = new AbortController();
  let didTimeout = false;
  let onAbort;
  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, cfg.timeoutMs);

  const raceWithAbort = (promise) => new Promise((resolve, reject) => {
    if (controller.signal.aborted) {
      reject(createAbortError());
      return;
    }
    onAbort = () => reject(createAbortError());
    controller.signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject);
  });

  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(cfg.apiKey ? { 'x-api-key': cfg.apiKey } : {}),
        ...(init.headers || {}),
      },
    });
    if (!readText) {
      return response;
    }
    const text = await raceWithAbort(response.text());
    return { response, text };
  } catch (error) {
    if (!readText) {
      throw error;
    }
    if (didTimeout || isTimeoutError(error)) {
      throw new PostexQuoteError('زمان انتظار استعلام هزینهٔ پستکس به پایان رسید.', {
        code: POSTEX_TIMEOUT,
        fallbackEligible: true,
      });
    }
    const networkCode = extractNetworkErrorCode(error);
    if (networkCode || isFetchNetworkError(error)) {
      throw new PostexQuoteError('ارتباط با سرویس پستکس برقرار نشد.', {
        code: POSTEX_NETWORK_ERROR,
        fallbackEligible: true,
        networkCode: networkCode || null,
      });
    }
    throw error;
  } finally {
    if (onAbort) {
      controller.signal.removeEventListener('abort', onAbort);
    }
    clearTimeout(timer);
  }
}

function createAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isTimeoutError(error) {
  if (!error || typeof error !== 'object') {
    return false;
  }
  return error.name === 'AbortError' || error.name === 'TimeoutError';
}

function extractNetworkErrorCode(error) {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const direct = typeof error.code === 'string' ? error.code : null;
  if (direct && NETWORK_ERROR_CODES.has(direct)) {
    return direct;
  }
  const causeCode = typeof error.cause?.code === 'string' ? error.cause.code : null;
  if (causeCode && NETWORK_ERROR_CODES.has(causeCode)) {
    return causeCode;
  }
  return null;
}

function isFetchNetworkError(error) {
  return error instanceof TypeError
    && typeof error.message === 'string'
    && /fetch failed|network/i.test(error.message);
}

function parseJsonObjectSafe(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, payload: null };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, payload: null };
    }
    return { ok: true, payload: parsed };
  } catch {
    return { ok: false, payload: null };
  }
}

function hasNonEmptyErrorField(node) {
  if (node == null) {
    return false;
  }
  if (typeof node === 'string') {
    return node.trim().length > 0;
  }
  if (Array.isArray(node)) {
    return node.some((entry) => hasNonEmptyErrorField(entry));
  }
  if (typeof node === 'object') {
    return Object.values(node).some((value) => hasNonEmptyErrorField(value));
  }
  return false;
}

function isBusinessRejectionPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  if (payload.is_success === false || payload.success === false || payload.isSuccess === false) {
    return true;
  }
  return hasNonEmptyErrorField(payload.errors) || hasNonEmptyErrorField(payload.invalid_fields);
}

function parseTotalCostIrr(raw) {
  if (raw == null || typeof raw === 'boolean') {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function classifyHttpFailure(status, payload) {
  const message = extractErrorMessage(payload, status);
  if (status === 401) {
    return new PostexQuoteError(message, {
      code: POSTEX_AUTH_ERROR,
      fallbackEligible: true,
      httpStatus: status,
    });
  }
  if (status === 429) {
    return new PostexQuoteError(message, {
      code: POSTEX_RATE_LIMITED,
      fallbackEligible: true,
      httpStatus: status,
    });
  }
  if (status >= 500 && status <= 599) {
    return new PostexQuoteError(message, {
      code: POSTEX_HTTP_5XX,
      fallbackEligible: true,
      httpStatus: status,
    });
  }
  if (status === 403) {
    if (payload && AUTH_403_PATTERN.test(message)) {
      return new PostexQuoteError(message, {
        code: POSTEX_AUTH_ERROR,
        fallbackEligible: true,
        httpStatus: status,
      });
    }
    return new PostexQuoteError(message, {
      code: POSTEX_FORBIDDEN,
      fallbackEligible: false,
      httpStatus: status,
    });
  }
  return new PostexQuoteError(message, {
    code: POSTEX_REQUEST_REJECTED,
    fallbackEligible: false,
    httpStatus: status,
  });
}

function collectFieldErrors(node, path, out) {
  if (node == null) {
    return;
  }
  if (typeof node === 'string') {
    const text = node.trim();
    if (text) {
      out.push(path ? `${path}: ${text}` : text);
    }
    return;
  }
  if (Array.isArray(node)) {
    if (node.every((entry) => typeof entry === 'string')) {
      const joined = node.map((entry) => String(entry).trim()).filter(Boolean).join('؛ ');
      if (joined) {
        out.push(path ? `${path}: ${joined}` : joined);
      }
      return;
    }
    node.forEach((entry, index) => {
      collectFieldErrors(entry, path ? `${path}[${index}]` : `[${index}]`, out);
    });
    return;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      const next = path ? `${path}.${key}` : key;
      collectFieldErrors(value, next, out);
    }
  }
}

function extractErrorMessage(payload, status) {
  if (payload && typeof payload === 'object') {
    const parts = [];
    const title = payload.message || payload.Message || payload.title;
    if (typeof title === 'string' && title.trim()) {
      parts.push(title.trim());
    }
    collectFieldErrors(payload.errors, '', parts);
    collectFieldErrors(payload.invalid_fields, 'invalid_fields', parts);
    if (parts.length > 0) {
      return parts.join(' | ');
    }
  }
  return `استعلام هزینهٔ پستکس ناموفق بود (${status}).`;
}

function assertPositiveInt(name, value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${name} مرسوله معتبر نیست.`);
  }
  return number;
}

/**
 * @returns {Promise<number>} total_cost به ریال (صحیح)
 */
async function quoteTotalCostIrr(input, overrides = {}) {
  const cfg = configFromEnv(overrides);
  if (!cfg.apiKey) {
    throw new PostexQuoteError('کلید دسترسی پستکس تنظیم نشده است.', {
      code: POSTEX_CONFIG_ERROR,
      fallbackEligible: false,
    });
  }

  let toCityId;
  if (input.toCityCode != null) {
    const direct = Number(input.toCityCode);
    if (!Number.isSafeInteger(direct) || direct < 1) {
      throw new PostexQuoteError('شناسهٔ محل گیرنده معتبر نیست.', {
        code: POSTEX_CONFIG_ERROR,
        fallbackEligible: false,
      });
    }
    toCityId = direct;
  } else {
    toCityId = await resolveCityId(input.cityName, input.provinceName, cfg);
    if (toCityId == null) {
      throw new PostexQuoteError(`شهر گیرنده «${input.cityName || 'نامشخص'}» در فهرست پستکس یافت نشد.`, {
        code: POSTEX_REQUEST_REJECTED,
        fallbackEligible: false,
      });
    }
  }

  const weight = assertPositiveInt('وزن', input.weightGrams);
  const length = assertPositiveInt('طول', input.lengthCm);
  const width = assertPositiveInt('عرض', input.widthCm);
  const height = assertPositiveInt('ارتفاع', input.heightCm);
  const boxTypeId = assertPositiveInt('جعبه', input.boxTypeId);
  const value = assertPositiveInt('ارزش', input.parcelValueIrr);
  const isFragile = input.isFragile === true;

  const body = {
    collection_type: cfg.collectionType,
    from_city_code: cfg.fromCityId,
    courier: {
      courier_code: cfg.courierCode,
      service_type: cfg.serviceType,
    },
    parcels: [
      {
        custom_parcel_id: input.customParcelId || 'cart-shipping',
        to_city_code: toCityId,
        payment_type: 'SENDER',
        parcel_properties: {
          box_type_id: boxTypeId,
          length,
          width,
          height,
          total_weight: weight,
          is_fragile: isFragile,
          is_liquid: false,
          total_value: value,
          pre_paid_amount: 0,
          total_value_currency: 'IRR',
        },
      },
    ],
    value_added_service: {
      request_label: false,
      request_packaging: overrides.requestPackaging === true,
      request_sms_notification: false,
    },
  };

  const envTimeoutMs = Number(process.env.POSTEX_QUOTE_TIMEOUT_MS);
  const timeoutMs = Number(overrides.timeoutMs) > 0
    ? Number(overrides.timeoutMs)
    : (envTimeoutMs > 0 ? envTimeoutMs : DEFAULT_QUOTE_TIMEOUT_MS);
  const quoteCfg = {
    ...cfg,
    timeoutMs,
  };

  let response;
  let text;
  try {
    ({ response, text } = await fetchWithTimeout(
      quoteCfg,
      `${quoteCfg.baseUrl}/api/v1/shipping/quotes`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      { readText: true },
    ));
  } catch (error) {
    if (error instanceof PostexQuoteError) {
      throw error;
    }
    throw error;
  }

  if (!response || typeof response.ok !== 'boolean' || (!response.ok && !Number.isInteger(response.status))) {
    throw new PostexQuoteError('پاسخ نامعتبر پستکس.', {
      code: POSTEX_INVALID_RESPONSE,
      fallbackEligible: true,
    });
  }

  const httpStatus = Number.isInteger(response.status) ? response.status : 200;
  const parsed = parseJsonObjectSafe(text);

  if (!response.ok) {
    throw classifyHttpFailure(response.status, parsed.payload);
  }

  if (!parsed.ok) {
    throw new PostexQuoteError(`پاسخ نامعتبر پستکس (${httpStatus}).`, {
      code: POSTEX_INVALID_RESPONSE,
      fallbackEligible: true,
      httpStatus,
    });
  }

  if (isBusinessRejectionPayload(parsed.payload)) {
    throw new PostexQuoteError(extractErrorMessage(parsed.payload, httpStatus), {
      code: POSTEX_REQUEST_REJECTED,
      fallbackEligible: false,
      httpStatus,
    });
  }

  const total = parseTotalCostIrr(parsed.payload.total_cost);
  if (total === null) {
    throw new PostexQuoteError('مبلغ برآورد پستکس نامعتبر است.', {
      code: POSTEX_INVALID_RESPONSE,
      fallbackEligible: true,
      httpStatus,
    });
  }
  return total;
}

/**
 * یک استعلام با ارزش واقعی مرسوله. ارزش اعلامی همان ارزش ورودی است.
 * خطای پستکس تکرار نمی‌شود و بالا نمی‌رود.
 * @returns {Promise<{ totalIrr: number, declaredValueIrr: number }>}
 */
async function quoteParcelCostIrr(input, overrides = {}) {
  const actual = assertPositiveInt('ارزش', input.parcelValueIrr);
  const totalIrr = await quoteTotalCostIrr({ ...input, parcelValueIrr: actual }, overrides);
  return { totalIrr, declaredValueIrr: actual };
}

/** فقط برای آزمون. */
function resetCityCacheForTests() {
  cityCache = null;
  cityCachePromise = null;
}

module.exports = {
  isConfigured,
  logConfigFingerprint,
  quoteTotalCostIrr,
  quoteParcelCostIrr,
  resolveCityId,
  normalizeName,
  extractErrorMessage,
  resetCityCacheForTests,
  DEFAULT_FROM_CITY_ID,
  DEFAULT_COURIER,
  DEFAULT_SERVICE_TYPE,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_QUOTE_TIMEOUT_MS,
  PostexQuoteError,
  POSTEX_AUTH_ERROR,
  POSTEX_RATE_LIMITED,
  POSTEX_HTTP_5XX,
  POSTEX_TIMEOUT,
  POSTEX_NETWORK_ERROR,
  POSTEX_INVALID_RESPONSE,
  POSTEX_FORBIDDEN,
  POSTEX_REQUEST_REJECTED,
  POSTEX_CONFIG_ERROR,
  FALLBACK_ELIGIBLE_CODES,
};
