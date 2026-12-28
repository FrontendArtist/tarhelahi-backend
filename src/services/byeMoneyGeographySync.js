'use strict';

/**
 * همگام‌سازی یک‌طرفهٔ استان و شهر از بای‌مانی به Strapi (SHIP-GEO-02 / I20).
 * - فقط یک منبع فعال: LOCALITY_AUTHORITY ∈ { 'postex', 'byemoney' } (پیش‌فرض فعلی 'postex' تا CUTOVER).
 * - مقدار نامعتبر LOCALITY_AUTHORITY هرگز خاموش به منبع دیگر برنمی‌گردد.
 * - پس از تغییر منبع به 'byemoney'، بازگشت خودکار به پستکس ممنوع است.
 * - تطبیق فقط بر پایهٔ externalId (متناظر با postexCode بای‌مانی)؛ id/documentId و cityLink حفظ می‌شوند.
 * - حذف خودکار رکورد و تطبیق حدسی براساس نام ممنوع است.
 */

const crypto = require('crypto');

const PROVINCE_UID = 'api::province.province';
const CITY_UID = 'api::city.city';

const AUTHORITY_POSTEX = 'postex';
const AUTHORITY_BYEMONEY = 'byemoney';
const VALID_AUTHORITIES = new Set([AUTHORITY_POSTEX, AUTHORITY_BYEMONEY]);

const DEFAULT_TIMEOUT_MS = 15_000;
const SCHEMA_VERSION = '1';
const FINGERPRINT_HEX_REGEX = /^[0-9a-f]{64}$/;

function createGeographyError(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/**
 * خواندن منبع فعال جغرافیا بدون fallback خاموش روی مقدار نامعتبر.
 */
function getLocalityAuthority(env = process.env) {
  const raw = env?.LOCALITY_AUTHORITY;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return AUTHORITY_POSTEX;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!VALID_AUTHORITIES.has(normalized)) {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'تنظیمات منبع جغرافیا معتبر نیست. (LOCALITY_AUTHORITY)',
    );
  }
  return normalized;
}

function isByeMoneyLocalityAuthority(env = process.env) {
  return getLocalityAuthority(env) === AUTHORITY_BYEMONEY;
}

function getBaseUrl(overrideUrl, env = process.env) {
  const raw = overrideUrl !== undefined ? overrideUrl : env?.BYEMONEY_API_URL;
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!trimmed) {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'تنظیمات آدرس بای‌مانی برای همگام‌سازی جغرافیا معتبر نیست. (BYEMONEY_API_URL)',
    );
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'تنظیمات آدرس بای‌مانی برای همگام‌سازی جغرافیا معتبر نیست. (BYEMONEY_API_URL)',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'تنظیمات آدرس بای‌مانی برای همگام‌سازی جغرافیا معتبر نیست. (BYEMONEY_API_URL)',
    );
  }
  return trimmed;
}

function getServiceKey(overrideKey, env = process.env) {
  const raw = overrideKey !== undefined ? overrideKey : env?.STRAPI_TO_BYEMONEY_SERVICE_KEY;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') < 32) {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'کلید سرویس همگام‌سازی جغرافیا تنظیم یا معتبر نیست. (STRAPI_TO_BYEMONEY_SERVICE_KEY)',
    );
  }
  return trimmed;
}

function getTimeoutMs(overrideTimeoutMs, env = process.env) {
  const raw = overrideTimeoutMs !== undefined
    ? overrideTimeoutMs
    : env?.BYEMONEY_GEOGRAPHY_TIMEOUT_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw createGeographyError(
      503,
      'LOCALITY_CONFIG_INVALID',
      'مهلت زمانی همگام‌سازی جغرافیا معتبر نیست. (BYEMONEY_GEOGRAPHY_TIMEOUT_MS)',
    );
  }
  return parsed;
}

function isPositiveInt32(value) {
  return (
    typeof value === 'number'
    && Number.isInteger(value)
    && value >= 1
    && value <= 2_147_483_647
  );
}

function normalizeNonEmptyString(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function updateInt32BE(hash, value) {
  const buf = Buffer.allocUnsafe(4);
  buf.writeInt32BE(value, 0);
  hash.update(buf);
}

function updateLengthPrefixedString(hash, value) {
  const bytes = Buffer.from(String(value).trim(), 'utf8');
  updateInt32BE(hash, bytes.length);
  hash.update(bytes);
}

/**
 * محاسبهٔ قطعی datasetFingerprint مطابق I20 (سازگار با GeographyDatasetFingerprint.Compute در C#).
 */
function computeDatasetFingerprint(provinces, cities) {
  const orderedProvinces = [...provinces].sort((a, b) => a.postexCode - b.postexCode);
  const citiesByProvinceCode = new Map();
  for (const city of cities) {
    if (!citiesByProvinceCode.has(city.provincePostexCode)) {
      citiesByProvinceCode.set(city.provincePostexCode, []);
    }
    citiesByProvinceCode.get(city.provincePostexCode).push(city);
  }

  const hash = crypto.createHash('sha256');
  updateInt32BE(hash, orderedProvinces.length);

  for (const province of orderedProvinces) {
    updateInt32BE(hash, province.postexCode);
    updateLengthPrefixedString(hash, province.name);

    const provinceCities = (citiesByProvinceCode.get(province.postexCode) || [])
      .slice()
      .sort((a, b) => a.postexCode - b.postexCode);
    updateInt32BE(hash, provinceCities.length);

    for (const city of provinceCities) {
      updateInt32BE(hash, city.postexCode);
      updateLengthPrefixedString(hash, city.name);
    }
  }

  return hash.digest('hex');
}

/**
 * اعتبارسنجی کامل پاسخ GET /api/integrations/geography/v1/dataset پیش از هر نوشتن.
 */
function validateDatasetPayload(payload) {
  const invalid = (reason) => createGeographyError(
    502,
    'GEOGRAPHY_DATASET_INVALID',
    `دادهٔ جغرافیایی دریافت‌شده از بای‌مانی نامعتبر است: ${reason}`,
  );

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('ساختار اصلی پاسخ شیء JSON نیست.');
  }
  if (payload.schemaVersion !== SCHEMA_VERSION) {
    throw invalid('نسخهٔ اسکیما پشتیبانی نمی‌شود.');
  }
  if (!Array.isArray(payload.provinces) || payload.provinces.length === 0) {
    throw invalid('فهرست استان‌ها خالی یا نامعتبر است.');
  }
  if (!Array.isArray(payload.cities) || payload.cities.length === 0) {
    throw invalid('فهرست شهرها خالی یا نامعتبر است.');
  }
  if (payload.provinceCount !== payload.provinces.length) {
    throw invalid('تعداد اعلام‌شدهٔ استان‌ها با طول آرایه برابر نیست.');
  }
  if (payload.cityCount !== payload.cities.length) {
    throw invalid('تعداد اعلام‌شدهٔ شهرها با طول آرایه برابر نیست.');
  }
  if (typeof payload.datasetFingerprint !== 'string' || !FINGERPRINT_HEX_REGEX.test(payload.datasetFingerprint)) {
    throw invalid('datasetFingerprint نامعتبر است.');
  }

  const provinceById = new Map();
  const provinceByCode = new Map();
  const normalizedProvinces = [];

  for (const raw of payload.provinces) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw invalid('رکورد استان نامعتبر است.');
    }
    const id = normalizeNonEmptyString(raw.id);
    const name = normalizeNonEmptyString(raw.name);
    const postexCode = raw.postexCode;
    if (!id || !name || !isPositiveInt32(postexCode)) {
      throw invalid('شناسه، کد یا نام استان نامعتبر است.');
    }
    if (provinceById.has(id) || provinceByCode.has(postexCode)) {
      throw invalid('شناسه یا کد استان تکراری است.');
    }
    const province = { id, postexCode, name };
    provinceById.set(id, province);
    provinceByCode.set(postexCode, province);
    normalizedProvinces.push(province);
  }

  const cityById = new Set();
  const cityByCode = new Set();
  const cityCountByProvinceCode = new Map();
  const normalizedCities = [];

  for (const raw of payload.cities) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw invalid('رکورد شهر نامعتبر است.');
    }
    const id = normalizeNonEmptyString(raw.id);
    const provinceId = normalizeNonEmptyString(raw.provinceId);
    const name = normalizeNonEmptyString(raw.name);
    const postexCode = raw.postexCode;
    const provincePostexCode = raw.provincePostexCode;
    if (!id || !provinceId || !name || !isPositiveInt32(postexCode) || !isPositiveInt32(provincePostexCode)) {
      throw invalid('شناسه، کد یا نام شهر نامعتبر است.');
    }
    if (cityById.has(id) || cityByCode.has(postexCode)) {
      throw invalid('شناسه یا کد شهر تکراری است.');
    }
    const parent = provinceById.get(provinceId);
    if (!parent || parent.postexCode !== provincePostexCode) {
      throw invalid(`استان مرجع شهر (${postexCode}) نامعتبر یا ناهماهنگ است.`);
    }
    cityById.add(id);
    cityByCode.add(postexCode);
    cityCountByProvinceCode.set(
      provincePostexCode,
      (cityCountByProvinceCode.get(provincePostexCode) || 0) + 1,
    );
    normalizedCities.push({
      id,
      provinceId,
      provincePostexCode,
      postexCode,
      name,
    });
  }

  for (const province of normalizedProvinces) {
    if (!cityCountByProvinceCode.get(province.postexCode)) {
      throw invalid(`استان (${province.postexCode}) بدون شهر است.`);
    }
  }

  const computedFingerprint = computeDatasetFingerprint(normalizedProvinces, normalizedCities);
  if (computedFingerprint !== payload.datasetFingerprint) {
    throw createGeographyError(
      502,
      'GEOGRAPHY_FINGERPRINT_MISMATCH',
      'اثرانگشت دادهٔ جغرافیایی با مقدار اعلام‌شدهٔ بای‌مانی مطابقت ندارد.',
    );
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAtUtc: typeof payload.generatedAtUtc === 'string' ? payload.generatedAtUtc : null,
    datasetFingerprint: computedFingerprint,
    provinceCount: normalizedProvinces.length,
    cityCount: normalizedCities.length,
    provinces: normalizedProvinces,
    cities: normalizedCities,
  };
}

/**
 * دریافت و اعتبارسنجی مجموعهٔ کامل استان/شهر از بای‌مانی (بدون افشای کلید سرویس).
 */
async function fetchGeographyDataset(options = {}) {
  const env = options.env || process.env;
  const baseUrl = getBaseUrl(options.apiUrl, env);
  const serviceKey = getServiceKey(options.serviceKey, env);
  const timeoutMs = getTimeoutMs(options.timeoutMs, env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw createGeographyError(
      503,
      'GEOGRAPHY_SERVICE_UNAVAILABLE',
      'فراخوانی HTTP برای همگام‌سازی جغرافیا در دسترس نیست.',
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const response = await fetchImpl(`${baseUrl}/api/integrations/geography/v1/dataset`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Service-Key': serviceKey,
      },
      signal: controller.signal,
    });

    if (!response) {
      throw createGeographyError(
        503,
        'GEOGRAPHY_SERVICE_UNAVAILABLE',
        'پاسخی از سرویس جغرافیای بای‌مانی دریافت نشد.',
      );
    }

    if (!response.ok) {
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const errorCode = typeof body?.errorCode === 'string' ? body.errorCode : null;

      if (response.status === 409 || errorCode === 'GEOGRAPHY_DATASET_EMPTY') {
        throw createGeographyError(
          409,
          'GEOGRAPHY_DATASET_EMPTY',
          'دیتابیس بای‌مانی فاقد دادهٔ اولیهٔ جغرافیایی است.',
          { upstreamStatus: response.status },
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw createGeographyError(
          response.status,
          errorCode || 'SERVICE_UNAUTHORIZED',
          'احراز هویت سرویس برای دریافت دادهٔ جغرافیایی بای‌مانی رد شد.',
          { upstreamStatus: response.status },
        );
      }
      throw createGeographyError(
        response.status >= 500 ? 502 : response.status,
        errorCode || 'GEOGRAPHY_SERVICE_UNAVAILABLE',
        `دریافت دادهٔ جغرافیایی از بای‌مانی ناموفق بود (${response.status}).`,
        { upstreamStatus: response.status },
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw createGeographyError(
        502,
        'GEOGRAPHY_DATASET_INVALID',
        'پاسخ سرویس جغرافیای بای‌مانی JSON معتبر نیست.',
      );
    }

    return validateDatasetPayload(payload);
  } catch (error) {
    if (error?.code && (
      error.code.startsWith('GEOGRAPHY_')
      || error.code === 'LOCALITY_CONFIG_INVALID'
      || error.code === 'SERVICE_UNAUTHORIZED'
    )) {
      throw error;
    }
    const isTimeout = error?.name === 'AbortError';
    throw createGeographyError(
      503,
      isTimeout ? 'GEOGRAPHY_SERVICE_TIMEOUT' : 'GEOGRAPHY_SERVICE_UNAVAILABLE',
      isTimeout
        ? 'دریافت دادهٔ جغرافیایی از بای‌مانی با پایان مهلت متوقف شد.'
        : 'ارتباط با سرویس جغرافیای بای‌مانی برقرار نشد.',
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
}

function indexLocalRows(rows) {
  const byExternalId = new Map();
  const seenCounts = new Map();
  const invalidOrDuplicate = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const code = row?.externalId;
    if (!isPositiveInt32(code)) {
      invalidOrDuplicate.push({
        id: row?.id ?? null,
        documentId: row?.documentId ?? null,
        externalId: code ?? null,
        name: normalizeNonEmptyString(row?.name),
        reason: 'INVALID_EXTERNAL_ID',
      });
      continue;
    }
    seenCounts.set(code, (seenCounts.get(code) || 0) + 1);
  }

  for (const row of Array.isArray(rows) ? rows : []) {
    const code = row?.externalId;
    if (!isPositiveInt32(code)) continue;
    if (seenCounts.get(code) > 1) {
      invalidOrDuplicate.push({
        id: row?.id ?? null,
        documentId: row?.documentId ?? null,
        externalId: code,
        name: normalizeNonEmptyString(row?.name),
        reason: 'DUPLICATE_EXTERNAL_ID',
      });
      continue;
    }
    byExternalId.set(code, row);
  }

  return { byExternalId, invalidOrDuplicate };
}

/**
 * تولید گزارش تطبیق بدون نوشتن (فقط بر پایهٔ externalId).
 */
function buildReconciliationReport(existingProvinces, existingCities, dataset) {
  const localProvinces = indexLocalRows(existingProvinces);
  const localCities = indexLocalRows(existingCities);

  const provinceMatched = [];
  const provinceNameChanges = [];
  const provinceToCreate = [];
  const provinceOnlyInStrapi = [];

  const remoteProvinceCodes = new Set();
  for (const remote of dataset.provinces) {
    remoteProvinceCodes.add(remote.postexCode);
    const local = localProvinces.byExternalId.get(remote.postexCode);
    if (!local) {
      provinceToCreate.push({ externalId: remote.postexCode, name: remote.name });
      continue;
    }
    const localName = normalizeNonEmptyString(local.name);
    if (localName !== remote.name) {
      provinceNameChanges.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: remote.postexCode,
        from: localName,
        to: remote.name,
      });
    } else {
      provinceMatched.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: remote.postexCode,
        name: remote.name,
      });
    }
  }

  for (const [code, local] of localProvinces.byExternalId.entries()) {
    if (!remoteProvinceCodes.has(code)) {
      provinceOnlyInStrapi.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: code,
        name: normalizeNonEmptyString(local.name),
      });
    }
  }

  const cityMatched = [];
  const cityNameChanges = [];
  const cityProvinceMismatches = [];
  const cityToCreate = [];
  const cityOnlyInStrapi = [];

  const remoteCityCodes = new Set();
  for (const remote of dataset.cities) {
    remoteCityCodes.add(remote.postexCode);
    const local = localCities.byExternalId.get(remote.postexCode);
    if (!local) {
      cityToCreate.push({
        externalId: remote.postexCode,
        name: remote.name,
        provinceExternalId: remote.provincePostexCode,
      });
      continue;
    }
    const localName = normalizeNonEmptyString(local.name);
    const localProvinceExternalId = isPositiveInt32(local.province?.externalId)
      ? local.province.externalId
      : null;

    const nameDiff = localName !== remote.name;
    const provinceDiff = localProvinceExternalId !== remote.provincePostexCode;

    if (nameDiff) {
      cityNameChanges.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: remote.postexCode,
        from: localName,
        to: remote.name,
      });
    }
    if (provinceDiff) {
      cityProvinceMismatches.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: remote.postexCode,
        name: remote.name,
        fromProvinceExternalId: localProvinceExternalId,
        toProvinceExternalId: remote.provincePostexCode,
      });
    }
    if (!nameDiff && !provinceDiff) {
      cityMatched.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: remote.postexCode,
        provinceExternalId: remote.provincePostexCode,
        name: remote.name,
      });
    }
  }

  for (const [code, local] of localCities.byExternalId.entries()) {
    if (!remoteCityCodes.has(code)) {
      cityOnlyInStrapi.push({
        id: local.id,
        documentId: local.documentId ?? null,
        externalId: code,
        provinceExternalId: isPositiveInt32(local.province?.externalId)
          ? local.province.externalId
          : null,
        name: normalizeNonEmptyString(local.name),
      });
    }
  }

  return {
    provinces: {
      matched: provinceMatched,
      nameChanges: provinceNameChanges,
      toCreate: provinceToCreate,
      onlyInStrapi: provinceOnlyInStrapi,
      invalidOrDuplicateLocal: localProvinces.invalidOrDuplicate,
    },
    cities: {
      matched: cityMatched,
      nameChanges: cityNameChanges,
      provinceMismatches: cityProvinceMismatches,
      toCreate: cityToCreate,
      onlyInStrapi: cityOnlyInStrapi,
      invalidOrDuplicateLocal: localCities.invalidOrDuplicate,
    },
  };
}

async function loadLocalLocalities(strapi) {
  const [provinces, cities] = await Promise.all([
    strapi.db.query(PROVINCE_UID).findMany({
      select: ['id', 'documentId', 'externalId', 'name'],
    }),
    strapi.db.query(CITY_UID).findMany({
      select: ['id', 'documentId', 'externalId', 'name'],
      populate: {
        province: {
          select: ['id', 'documentId', 'externalId', 'name'],
        },
      },
    }),
  ]);

  return {
    provinces: Array.isArray(provinces) ? provinces : [],
    cities: Array.isArray(cities) ? cities : [],
  };
}

async function runInTransaction(strapi, work) {
  if (typeof strapi?.db?.transaction === 'function') {
    return strapi.db.transaction(async () => work());
  }
  return work();
}

/**
 * همگام‌سازی استان و شهر از بای‌مانی (حالت گزارش dry-run یا اعمال اتمی).
 */
async function syncFromByeMoney(strapi, options = {}) {
  const dryRun = options.dryRun === true;
  const dataset = await fetchGeographyDataset(options);

  if (dryRun) {
    const local = await loadLocalLocalities(strapi);
    const report = buildReconciliationReport(local.provinces, local.cities, dataset);
    return {
      mode: 'dry-run',
      applied: false,
      datasetFingerprint: dataset.datasetFingerprint,
      generatedAtUtc: dataset.generatedAtUtc,
      provinceCount: dataset.provinceCount,
      cityCount: dataset.cityCount,
      report,
    };
  }

  return runInTransaction(strapi, async () => {
    const local = await loadLocalLocalities(strapi);
    const report = buildReconciliationReport(local.provinces, local.cities, dataset);

    if (
      report.provinces.invalidOrDuplicateLocal.length > 0
      || report.cities.invalidOrDuplicateLocal.length > 0
    ) {
      throw createGeographyError(
        409,
        'GEOGRAPHY_LOCAL_CONFLICT',
        'در جدول‌های محلی استان یا شهر رکورد با externalId نامعتبر یا تکراری وجود دارد؛ پیش از اعمال باید رفع شود.',
        { report },
      );
    }

    const provinceRowsByExternalId = new Map();
    for (const row of local.provinces) {
      if (isPositiveInt32(row?.externalId)) {
        provinceRowsByExternalId.set(row.externalId, row);
      }
    }

    let provincesCreated = 0;
    let provincesUpdated = 0;

    for (const remote of dataset.provinces) {
      const existing = provinceRowsByExternalId.get(remote.postexCode);
      if (existing) {
        if (normalizeNonEmptyString(existing.name) !== remote.name) {
          const updated = await strapi.db.query(PROVINCE_UID).update({
            where: { id: existing.id },
            data: { name: remote.name },
          });
          provinceRowsByExternalId.set(remote.postexCode, updated || { ...existing, name: remote.name });
          provincesUpdated += 1;
        }
      } else {
        const created = await strapi.db.query(PROVINCE_UID).create({
          data: {
            externalId: remote.postexCode,
            name: remote.name,
          },
        });
        provinceRowsByExternalId.set(remote.postexCode, created);
        provincesCreated += 1;
      }
    }

    const cityRowsByExternalId = new Map();
    for (const row of local.cities) {
      if (isPositiveInt32(row?.externalId)) {
        cityRowsByExternalId.set(row.externalId, row);
      }
    }

    let citiesCreated = 0;
    let citiesUpdated = 0;

    for (const remote of dataset.cities) {
      const parentProvince = provinceRowsByExternalId.get(remote.provincePostexCode);
      const existing = cityRowsByExternalId.get(remote.postexCode);
      if (existing) {
        const currentName = normalizeNonEmptyString(existing.name);
        const currentProvinceId = existing.province?.id ?? existing.province ?? null;
        const needsUpdate = currentName !== remote.name || currentProvinceId !== parentProvince.id;
        if (needsUpdate) {
          await strapi.db.query(CITY_UID).update({
            where: { id: existing.id },
            data: {
              name: remote.name,
              province: parentProvince.id,
            },
          });
          citiesUpdated += 1;
        }
      } else {
        await strapi.db.query(CITY_UID).create({
          data: {
            externalId: remote.postexCode,
            name: remote.name,
            province: parentProvince.id,
          },
        });
        citiesCreated += 1;
      }
    }

    return {
      mode: 'apply',
      applied: true,
      datasetFingerprint: dataset.datasetFingerprint,
      generatedAtUtc: dataset.generatedAtUtc,
      provinceCount: dataset.provinceCount,
      cityCount: dataset.cityCount,
      stats: {
        provincesCreated,
        provincesUpdated,
        citiesCreated,
        citiesUpdated,
      },
      report,
    };
  });
}

/**
 * راه‌اندازی اولیه در حالت منبع فعال byemoney:
 * - فقط اگر جدول استان‌ها خالی باشد، همگام‌سازی کامل و اتمی از بای‌مانی انجام می‌شود.
 * - در نصب خالی، نبود دادهٔ اولیه صریح گزارش می‌شود و بازگشت خودکار به پستکس یا ساخت شهر ثابت رخ نمی‌دهد.
 */
async function ensureLocalityBootstrapFromByeMoney(strapi, overrides = {}) {
  const provinceCount = await strapi.db.query(PROVINCE_UID).count();
  if (provinceCount > 0) {
    return { skipped: true, reason: 'ALREADY_SEEDED', provinceCount };
  }
  return syncFromByeMoney(strapi, { ...overrides, dryRun: false });
}

module.exports = {
  PROVINCE_UID,
  CITY_UID,
  AUTHORITY_POSTEX,
  AUTHORITY_BYEMONEY,
  SCHEMA_VERSION,
  DEFAULT_TIMEOUT_MS,
  getLocalityAuthority,
  isByeMoneyLocalityAuthority,
  getBaseUrl,
  getServiceKey,
  getTimeoutMs,
  computeDatasetFingerprint,
  validateDatasetPayload,
  fetchGeographyDataset,
  buildReconciliationReport,
  syncFromByeMoney,
  ensureLocalityBootstrapFromByeMoney,
};
