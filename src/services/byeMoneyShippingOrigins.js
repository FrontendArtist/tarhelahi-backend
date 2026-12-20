'use strict';

/**
 * کلاینت سبک و فقط‌خواندنی مرجع مبدأهای فعال ارسال در بای‌مانی (I18 / REGION-02-B).
 * - بدون جدول دیتابیس، Redis یا موجودیت مستقل منطقه در Strapi
 * - بدون fallback خودکار به تبریز یا اولین مبدأ
 * - کش کوتاه‌مدت در حافظه و ادغام درخواست‌های هم‌زمان برای جلوگیری از N+1
 */

const ORIGIN_ID_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ORIGIN_ID_MAX_LENGTH = 50;
const DISPLAY_NAME_MAX_LENGTH = 200;

const AUTHORITY_LOCAL = 'local';
const AUTHORITY_BYEMONEY = 'byemoney';
const VALID_AUTHORITIES = new Set([AUTHORITY_LOCAL, AUTHORITY_BYEMONEY]);

const DEFAULT_TIMEOUT_MS = 4000;
const DEFAULT_CACHE_TTL_MS = 60_000;

const ORIGIN_CONFIG_INVALID_MESSAGE = 'تنظیمات مرجع مبدأ ارسال معتبر نیست.';
const ORIGIN_SERVICE_UNAVAILABLE_MESSAGE = 'دسترسی به مرجع مبدأهای ارسال در بای‌مانی ممکن نیست.';
const ORIGIN_NOT_ACTIVE_MESSAGE = 'مبدأ ارسال انتخاب‌شده در بای‌مانی معتبر یا فعال نیست.';
const REGION_FILTER_DISABLED_MESSAGE = 'فیلتر منطقه تا زمان انتقال مرجع مبدأ ارسال به بای‌مانی فعال نیست.';

let cachedSnapshot = null;
let inFlightCachePromise = null;
let inFlightFreshPromise = null;
let cacheGeneration = 0;

function createOriginError(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function isValidSlug(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return Boolean(
    trimmed
    && trimmed.length <= ORIGIN_ID_MAX_LENGTH
    && ORIGIN_ID_REGEX.test(trimmed),
  );
}

/**
 * خواندن مرجع فعال مبدأهای ارسال بدون بازگشت خاموش به local روی مقدار نامعتبر.
 */
function getAuthority(env = process.env) {
  const raw = env?.SHIPPING_ORIGIN_AUTHORITY;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return AUTHORITY_LOCAL;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!VALID_AUTHORITIES.has(normalized)) {
    throw createOriginError(
      503,
      'ORIGIN_CONFIG_INVALID',
      `${ORIGIN_CONFIG_INVALID_MESSAGE} (SHIPPING_ORIGIN_AUTHORITY)`,
    );
  }
  return normalized;
}

function isByeMoneyAuthority(env = process.env) {
  return getAuthority(env) === AUTHORITY_BYEMONEY;
}

function getTimeoutMs(overrideTimeoutMs, env = process.env) {
  const raw = overrideTimeoutMs !== undefined
    ? overrideTimeoutMs
    : env?.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw createOriginError(
      503,
      'ORIGIN_CONFIG_INVALID',
      `${ORIGIN_CONFIG_INVALID_MESSAGE} (BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS)`,
    );
  }
  return parsed;
}

function getBaseUrl(overrideUrl, env = process.env) {
  const raw = overrideUrl !== undefined ? overrideUrl : env?.BYEMONEY_API_URL;
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!trimmed) {
    throw createOriginError(
      503,
      'ORIGIN_CONFIG_INVALID',
      `${ORIGIN_CONFIG_INVALID_MESSAGE} (BYEMONEY_API_URL)`,
    );
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createOriginError(
      503,
      'ORIGIN_CONFIG_INVALID',
      `${ORIGIN_CONFIG_INVALID_MESSAGE} (BYEMONEY_API_URL)`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createOriginError(
      503,
      'ORIGIN_CONFIG_INVALID',
      `${ORIGIN_CONFIG_INVALID_MESSAGE} (BYEMONEY_API_URL)`,
    );
  }
  return trimmed;
}

/**
 * اعتبارسنجی دقیق ساختار پاسخ GET /api/shipping-origins مطابق قرارداد I18.
 */
function parseCatalogPayload(payload) {
  if (!Array.isArray(payload)) {
    throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
  }

  const origins = [];
  const byOriginId = new Map();
  const originIdsByRegionCode = new Map();

  for (const raw of payload) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const originId = typeof raw.originId === 'string' ? raw.originId.trim() : '';
    if (!originId || originId.length > ORIGIN_ID_MAX_LENGTH || !ORIGIN_ID_REGEX.test(originId)) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
    if (!displayName || displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const rawRegion = raw.region;
    if (!rawRegion || typeof rawRegion !== 'object' || Array.isArray(rawRegion)) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const regionId = typeof rawRegion.id === 'string' ? rawRegion.id.trim() : '';
    const regionCode = typeof rawRegion.code === 'string' ? rawRegion.code.trim() : '';
    const regionDisplayName = typeof rawRegion.displayName === 'string' ? rawRegion.displayName.trim() : '';
    if (
      !regionId
      || !regionCode
      || regionCode.length > ORIGIN_ID_MAX_LENGTH
      || !ORIGIN_ID_REGEX.test(regionCode)
      || !regionDisplayName
      || regionDisplayName.length > DISPLAY_NAME_MAX_LENGTH
    ) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    if (byOriginId.has(originId)) {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const entry = Object.freeze({
      originId,
      displayName,
      region: Object.freeze({
        id: regionId,
        code: regionCode,
        displayName: regionDisplayName,
      }),
    });

    origins.push(entry);
    byOriginId.set(originId, entry);

    if (!originIdsByRegionCode.has(regionCode)) {
      originIdsByRegionCode.set(regionCode, []);
    }
    originIdsByRegionCode.get(regionCode).push(originId);
  }

  for (const [code, ids] of originIdsByRegionCode.entries()) {
    originIdsByRegionCode.set(code, Object.freeze(ids));
  }

  return {
    origins: Object.freeze(origins),
    byOriginId,
    originIdsByRegionCode,
  };
}

function clearCache() {
  cacheGeneration += 1;
  cachedSnapshot = null;
  inFlightCachePromise = null;
  inFlightFreshPromise = null;
}

async function fetchCatalogOriginsFromByeMoney(options = {}) {
  const env = options.env || process.env;
  const baseUrl = getBaseUrl(options.apiUrl, env);
  const timeoutMs = getTimeoutMs(options.timeoutMs, env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw createOriginError(503, 'ORIGIN_SERVICE_UNAVAILABLE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const response = await fetchImpl(`${baseUrl}/api/shipping-origins`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response || !response.ok) {
      throw createOriginError(
        503,
        'ORIGIN_SERVICE_UNAVAILABLE',
        ORIGIN_SERVICE_UNAVAILABLE_MESSAGE,
        { upstreamStatus: response?.status ?? null },
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw createOriginError(503, 'ORIGIN_SERVICE_INVALID_RESPONSE', ORIGIN_SERVICE_UNAVAILABLE_MESSAGE);
    }

    const parsed = parseCatalogPayload(payload);
    const now = typeof options.now === 'function' ? options.now() : Date.now();
    const ttlMs = Number.isSafeInteger(options.cacheTtlMs) && options.cacheTtlMs >= 0
      ? options.cacheTtlMs
      : DEFAULT_CACHE_TTL_MS;

    return {
      ...parsed,
      fetchedAt: now,
      expiresAt: now + ttlMs,
    };
  } catch (error) {
    if (error?.code === 'ORIGIN_CONFIG_INVALID'
      || error?.code === 'ORIGIN_SERVICE_UNAVAILABLE'
      || error?.code === 'ORIGIN_SERVICE_INVALID_RESPONSE') {
      throw error;
    }
    const isTimeout = error?.name === 'AbortError';
    throw createOriginError(
      503,
      isTimeout ? 'ORIGIN_SERVICE_TIMEOUT' : 'ORIGIN_SERVICE_UNAVAILABLE',
      ORIGIN_SERVICE_UNAVAILABLE_MESSAGE,
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * دریافت فهرست مبدأهای فعال از بای‌مانی.
 * - برای کاتالوگ (forceFresh=false): کش کوتاه‌مدت در حافظه و ادغام درخواست‌های هم‌زمان.
 * - برای انتشار و خرید جدید (forceFresh=true): بدون استفاده از کش منقضی یا قبلی؛ خطا کش نمی‌شود.
 */
async function getActiveCatalogOrigins(options = {}) {
  const forceFresh = options.forceFresh === true;
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const useDefaultTransport = !options.fetchImpl && options.apiUrl === undefined && !options.env;

  if (!forceFresh && useDefaultTransport && cachedSnapshot && now < cachedSnapshot.expiresAt) {
    return cachedSnapshot;
  }

  if (forceFresh) {
    if (useDefaultTransport && inFlightFreshPromise) {
      return inFlightFreshPromise;
    }
    const generation = useDefaultTransport ? ++cacheGeneration : null;
    const promise = fetchCatalogOriginsFromByeMoney(options)
      .then((snapshot) => {
        if (useDefaultTransport && generation === cacheGeneration) {
          cachedSnapshot = snapshot;
        }
        return snapshot;
      })
      .finally(() => {
        if (useDefaultTransport && inFlightFreshPromise === promise) {
          inFlightFreshPromise = null;
        }
      });

    if (useDefaultTransport) {
      inFlightFreshPromise = promise;
    }
    return promise;
  }

  if (useDefaultTransport && inFlightFreshPromise) {
    return inFlightFreshPromise;
  }
  if (useDefaultTransport && inFlightCachePromise) {
    return inFlightCachePromise;
  }

  const generation = useDefaultTransport ? ++cacheGeneration : null;
  const promise = fetchCatalogOriginsFromByeMoney(options)
    .then((snapshot) => {
      if (useDefaultTransport && generation === cacheGeneration) {
        cachedSnapshot = snapshot;
      }
      return snapshot;
    })
    .finally(() => {
      if (useDefaultTransport && inFlightCachePromise === promise) {
        inFlightCachePromise = null;
      }
    });

  if (useDefaultTransport) {
    inFlightCachePromise = promise;
  }
  return promise;
}

/**
 * نسخهٔ بدون خطا برای غنی‌سازی نمایش محصولات قبلی هنگام قطعی بای‌مانی.
 * خطای پیکربندی نامعتبر پنهان نمی‌شود تا بازگشت خاموش به local رخ ندهد.
 */
async function getCatalogOriginsSafe(options = {}) {
  getAuthority(options.env);
  try {
    return await getActiveCatalogOrigins({ ...options, forceFresh: false });
  } catch (error) {
    if (error?.code === 'ORIGIN_CONFIG_INVALID') {
      throw error;
    }
    global.strapi?.log?.warn?.(
      `[ByeMoneyShippingOrigins] Catalog enrichment skipped: ${error?.code || error?.message}`,
    );
    return null;
  }
}

/**
 * اعتبارسنجی یکجای مجموعه‌ای از originIdها با یک درخواست تازه به بای‌مانی.
 */
async function assertOriginIdsActiveInByeMoney(originIds, options = {}) {
  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of Array.isArray(originIds) ? originIds : []) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id) {
      throw createOriginError(409, 'ORIGIN_INVALID', ORIGIN_NOT_ACTIVE_MESSAGE, {
        invalidOriginIds: [''],
      });
    }
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }

  if (uniqueIds.length === 0) {
    return new Set();
  }

  const snapshot = await getActiveCatalogOrigins({ ...options, forceFresh: true });
  const invalidOriginIds = uniqueIds.filter((id) => !snapshot.byOriginId.has(id));

  if (invalidOriginIds.length > 0) {
    throw createOriginError(409, 'ORIGIN_INVALID', ORIGIN_NOT_ACTIVE_MESSAGE, {
      invalidOriginIds,
    });
  }

  return new Set(uniqueIds);
}

/**
 * افزودن اطلاعات مشتق‌شدهٔ منطقه (و عنوان نمایشی مرجع در حالت byemoney) روی شیء خروجی مبدأ.
 * دیتابیس محلی و شیء ورودی تغییر نمی‌کنند.
 */
function enrichOriginObject(originObj, snapshot) {
  if (!originObj || typeof originObj !== 'object' || Array.isArray(originObj)) {
    return originObj;
  }
  const rawId = typeof originObj.originId === 'string' ? originObj.originId.trim() : '';
  const match = rawId && snapshot?.byOriginId ? snapshot.byOriginId.get(rawId) : null;
  if (!match) {
    return {
      ...originObj,
      region: null,
    };
  }
  return {
    ...originObj,
    displayName: match.displayName,
    region: {
      id: match.region.id,
      code: match.region.code,
      displayName: match.region.displayName,
    },
  };
}

module.exports = {
  ORIGIN_ID_REGEX,
  ORIGIN_ID_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  AUTHORITY_LOCAL,
  AUTHORITY_BYEMONEY,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_CACHE_TTL_MS,
  ORIGIN_CONFIG_INVALID_MESSAGE,
  ORIGIN_SERVICE_UNAVAILABLE_MESSAGE,
  ORIGIN_NOT_ACTIVE_MESSAGE,
  REGION_FILTER_DISABLED_MESSAGE,
  isValidSlug,
  getAuthority,
  isByeMoneyAuthority,
  getTimeoutMs,
  getBaseUrl,
  parseCatalogPayload,
  getActiveCatalogOrigins,
  getCatalogOriginsSafe,
  assertOriginIdsActiveInByeMoney,
  enrichOriginObject,
  clearCache,
};
