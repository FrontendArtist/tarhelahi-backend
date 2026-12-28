'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const postexQuote = require('./postexShippingQuote');
const shippingCollection = require('./shippingCollection');
const localities = require('./localities');
const postexBoxes = require('./postexBoxes');

const MODE_FIXED = 'fixed';
const MODE_POSTEX = 'postex';
const FALLBACK_RULE_LABEL = 'نرخ ثابت جایگزین';
const IR_POST_MAX_DECLARED_VALUE_IRR = 5_000_000_000;

const INVALID_ADDRESS = 'INVALID_ADDRESS';
const CITY_NOT_FOUND = 'CITY_NOT_FOUND';
const VALUE_EXCEEDS_CARRIER_CAP = 'VALUE_EXCEEDS_CARRIER_CAP';
const MULTIPLE_ORIGINS = 'MULTIPLE_ORIGINS';
const SHIPPING_CONFIG_ERROR = 'SHIPPING_CONFIG_ERROR';
const CARRIER_UNAVAILABLE = 'CARRIER_UNAVAILABLE';

const SHIPPING_CONFLICT_REASONS = Object.freeze([
  INVALID_ADDRESS,
  CITY_NOT_FOUND,
  VALUE_EXCEEDS_CARRIER_CAP,
  MULTIPLE_ORIGINS,
  SHIPPING_CONFIG_ERROR,
  CARRIER_UNAVAILABLE,
]);

const BUYER_MESSAGES = Object.freeze({
  [INVALID_ADDRESS]: 'آدرس ارسال معتبر نیست.',
  [CITY_NOT_FOUND]: 'شهر گیرنده برای ارسال پیدا نشد.',
  [VALUE_EXCEEDS_CARRIER_CAP]: 'ارزش کالا از سقف مجاز ارسال بیشتر است.',
  [MULTIPLE_ORIGINS]: 'اقلام فیزیکی سبد باید از یک مبدأ ارسال باشند.',
});

const GENERIC_SHIPPING_MESSAGE = 'محاسبهٔ هزینهٔ ارسال این سبد ممکن نیست. لطفاً کمی بعد دوباره تلاش کنید.';

const shippingContext = new AsyncLocalStorage();

function bindContext(partial, fn) {
  const parent = shippingContext.getStore() || {};
  const next = { ...parent };
  for (const [key, value] of Object.entries(partial || {})) {
    if (value !== undefined) next[key] = value;
  }
  return shippingContext.run(next, fn);
}

function setContext(partial) {
  const store = shippingContext.getStore();
  if (!store) return;
  for (const [key, value] of Object.entries(partial || {})) {
    if (value !== undefined) store[key] = value;
  }
}

function idList(value, fallback) {
  const source = Array.isArray(value) && value.length ? value : fallback;
  if (!Array.isArray(source)) return [];
  return source.filter((id) => typeof id === 'string' && id);
}

/**
 * CART_CONFLICT با reason ساخت‌یافته. پیام HTTP برای خریدار تمیز است؛
 * جزئیات فقط در لاگ [SHIPPING_CONFLICT] می‌ماند.
 */
function throwShippingConflict({
  reason,
  diagnostic,
  lineError,
  userId,
  productIds,
  itemIds,
  originId,
  strapi,
} = {}) {
  const ctx = shippingContext.getStore() || {};
  const resolvedUserId = userId !== undefined ? userId : ctx.userId;
  const payload = {
    reason,
    productIds: idList(productIds, ctx.productIds),
    itemIds: idList(itemIds, ctx.itemIds),
    originId: originId !== undefined ? originId : (ctx.originId ?? null),
    diagnostic: typeof diagnostic === 'string' && diagnostic ? diagnostic : GENERIC_SHIPPING_MESSAGE,
  };
  if (typeof resolvedUserId === 'string' && resolvedUserId) {
    payload.userId = resolvedUserId;
  }

  const logger = (strapi || ctx.strapi || global.strapi)?.log;
  const level = reason === SHIPPING_CONFIG_ERROR || reason === CARRIER_UNAVAILABLE ? 'error' : 'warn';
  logger?.[level]?.(`[SHIPPING_CONFLICT] ${JSON.stringify(payload)}`);

  const error = new Error(BUYER_MESSAGES[reason] || GENERIC_SHIPPING_MESSAGE);
  error.status = 409;
  error.code = 'CART_CONFLICT';
  error.reason = reason;
  if (lineError) error.lineError = lineError;
  throw error;
}

function readMode(settings) {
  return shippingCollection.normalizeCostMode(settings?.costMode);
}

function readPackagingMode(settings) {
  const text = String(settings?.packagingMode ?? '').trim();
  return text === 'پستکس' || text.toLowerCase() === 'postex' ? 'postex' : 'manual';
}

/** Postex packaging applies only when both the carrier quote and the packaging choice are Postex. */
function effectivePostexPackaging(settings) {
  return readMode(settings) === MODE_POSTEX && readPackagingMode(settings) === 'postex';
}

function physicalSubtotal(items) {
  return items.reduce((sum, item) => sum + item.discountedUnitPriceInNoor * item.quantity, 0);
}

function assertThreshold(threshold) {
  if (threshold != null && (!Number.isSafeInteger(Number(threshold)) || Number(threshold) < 0)) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'آستانهٔ ارسال رایگان معتبر نیست.',
    });
  }
}

function rialToWholeNoor(totalIrr, rialPerNoor) {
  const rate = Number(rialPerNoor);
  if (!Number.isSafeInteger(rate) || rate < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'نرخ تبدیل ریال به نور برای ارسال معتبر نیست.',
    });
  }
  return Math.ceil(Number(totalIrr) / rate);
}

function positiveMeasure(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * عوامل مرسوله از رکورد کالا؛ وزن گرم × تعداد؛ ابعاد از جعبهٔ استاندارد پستکس.
 * @returns {null|{ weightGrams: number, lengthCm: number, widthCm: number, heightCm: number, boxTypeId: number, isFragile: boolean }}
 */
function readParcelFactors(product, quantity) {
  if (!product || !Number.isSafeInteger(quantity) || quantity < 1) {
    return null;
  }
  const box = postexBoxes.resolve(product.boxTypeId);
  if (!box) {
    return null;
  }
  const unitWeight = positiveMeasure(product.weight);
  if (unitWeight == null) {
    return null;
  }
  const weightGrams = Math.round(unitWeight * quantity);
  if (!Number.isSafeInteger(weightGrams) || weightGrams < 1) {
    return null;
  }
  return {
    weightGrams,
    lengthCm: box.lengthCm,
    widthCm: box.widthCm,
    heightCm: box.heightCm,
    boxTypeId: box.id,
    isFragile: product.isFragile === true,
  };
}

const MISSING_BOX = 'MISSING_BOX';
const MISSING_WEIGHT = 'MISSING_WEIGHT';

function parcelSubject(item) {
  const title = typeof item?.title === 'string' ? item.title.trim() : '';
  if (title) {
    return `«${title}»`;
  }
  const externalId = typeof item?.externalId === 'string' ? item.externalId.trim() : '';
  return externalId ? `«${externalId}»` : 'کالا';
}

/** ۴۰۹ و CART_CONFLICT می‌مانند؛ قلم و علت در lineError است و نام کالا فقط در لاگ است. */
function parcelLineConflict(item, reason) {
  const subject = parcelSubject(item);
  const diagnostic = reason === MISSING_BOX
    ? `جعبهٔ ${subject} برای ارسال تعیین نشده است.`
    : `وزن ${subject} برای ارسال ثبت نشده است.`;
  const lineId = typeof item?.externalId === 'string' && item.externalId ? [item.externalId] : [];
  const ctx = shippingContext.getStore() || {};
  throwShippingConflict({
    reason: SHIPPING_CONFIG_ERROR,
    diagnostic,
    lineError: {
      externalId: item?.externalId,
      type: item?.type || 'product',
      quantity: item?.quantity,
      reason,
    },
    productIds: ctx.productIds?.length ? undefined : lineId,
    itemIds: ctx.itemIds?.length ? undefined : lineId,
  });
}

/** نبود جعبه پیام جدا دارد؛ وزن ناقص پیام خودش را دارد. */
function requireProductParcelOrConflict(item, product) {
  const line = {
    externalId: item?.externalId,
    type: item?.type || 'product',
    quantity: item?.quantity,
    title: product?.title || item?.title,
  };
  if (!postexBoxes.resolve(product?.boxTypeId)) {
    parcelLineConflict(line, MISSING_BOX);
  }
  const factors = readParcelFactors(product, item?.quantity);
  if (!factors) {
    parcelLineConflict(line, MISSING_WEIGHT);
  }
  return factors;
}

function requireParcelFactors(item) {
  const factors = item.parcelFactors;
  const line = {
    externalId: item.externalId,
    type: item.type || 'product',
    quantity: item.quantity,
    title: item.title,
  };
  if (!factors || !Number.isSafeInteger(factors.boxTypeId) || factors.boxTypeId < 1) {
    parcelLineConflict(line, MISSING_BOX);
  }
  if (!Number.isSafeInteger(factors.weightGrams) || factors.weightGrams < 1
    || !Number.isSafeInteger(factors.lengthCm) || factors.lengthCm < 1
    || !Number.isSafeInteger(factors.widthCm) || factors.widthCm < 1
    || !Number.isSafeInteger(factors.heightCm) || factors.heightCm < 1) {
    parcelLineConflict(line, MISSING_WEIGHT);
  }
  return {
    weightGrams: factors.weightGrams,
    lengthCm: factors.lengthCm,
    widthCm: factors.widthCm,
    heightCm: factors.heightCm,
    boxTypeId: factors.boxTypeId,
    isFragile: factors.isFragile === true,
  };
}

function shippingRate(settings) {
  const rate = Number(settings?.rialPerNoorForShipping);
  if (!Number.isSafeInteger(rate) || rate < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'نرخ ریال به نور برای ارسال تنظیم نشده است.',
    });
  }
  return rate;
}

function wholeOrNull(value) {
  if (value == null || value === '') {
    return null;
  }
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function readPackagingAmount(settings) {
  const raw = settings?.packagingAmountInNoor;
  if (raw == null) {
    return 0;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return 0;
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throwShippingConflict({
        reason: SHIPPING_CONFIG_ERROR,
        diagnostic: 'هزینهٔ بسته‌بندی معتبر نیست.',
      });
    }
    return parsed;
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
    return raw;
  }
  throwShippingConflict({
    reason: SHIPPING_CONFIG_ERROR,
    diagnostic: 'هزینهٔ بسته‌بندی معتبر نیست.',
  });
}

function parseStrictNonNegativeInt(raw) {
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

function readFallbackFixedAmount(settings) {
  const amount = parseStrictNonNegativeInt(settings?.fixedAmountInNoor);
  if (amount === null || amount < 1) {
    throwShippingConflict({
      reason: CARRIER_UNAVAILABLE,
      diagnostic: 'مبلغ ثابت جایگزین ارسال معتبر نیست.',
    });
  }
  return amount;
}

function readFallbackPackagingAmount(settings) {
  const amount = parseStrictNonNegativeInt(settings?.packagingAmountInNoor);
  if (amount === null) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'هزینهٔ بسته‌بندی برای نرخ ثابت جایگزین معتبر نیست.',
    });
  }
  return amount;
}

function isFallbackEligibleError(error) {
  return Boolean(
    error
    && error.fallbackEligible === true
    && postexQuote.FALLBACK_ELIGIBLE_CODES?.has(error.code),
  );
}

function logShippingFallback(strapi, details) {
  const ctx = shippingContext.getStore() || {};
  const payload = {
    reason: details.reason,
    httpStatus: details.httpStatus ?? null,
    networkCode: details.networkCode ?? null,
    originId: ctx.originId ?? null,
    productIds: idList(details.productIds, ctx.productIds),
    fallbackAmountInNoor: details.fallbackAmountInNoor,
    packagingAmountInNoor: details.packagingAmountInNoor,
    requestPostexPackaging: details.requestPostexPackaging === true,
    durationMs: Number.isFinite(details.durationMs) ? Math.max(0, Math.round(details.durationMs)) : null,
  };
  const logger = (strapi || ctx.strapi || global.strapi)?.log;
  logger?.warn?.(`[SHIPPING_FALLBACK] ${JSON.stringify(payload)}`);
}

/**
 * Cost mode, rate, threshold, fixed amount, and the effective packaging choice.
 * In manual packaging mode, a nonzero fee is included in `packagingAmount`.
 * In Postex packaging mode, `packagingAmountInNoor` is still tracked in
 * `fallbackPackaging` (without failing on blank/invalid values during normal
 * Postex quotes) so fallback-sensitive changes invalidate the fingerprint.
 */
function shippingStamp(settings) {
  assertThreshold(settings?.freeShippingThresholdInNoor);
  const requestPostexPackaging = effectivePostexPackaging(settings);
  const packagingAmount = requestPostexPackaging ? 0 : readPackagingAmount(settings);
  let fallbackPackaging;
  let fallbackPackagingInvalid = false;
  if (requestPostexPackaging) {
    const raw = settings?.packagingAmountInNoor;
    const isBlank = raw == null || (typeof raw === 'string' && raw.trim() === '');
    if (!isBlank) {
      const parsed = parseStrictNonNegativeInt(raw);
      if (parsed !== null) {
        fallbackPackaging = parsed;
      } else {
        fallbackPackagingInvalid = true;
      }
    }
  }
  return {
    costMode: readMode(settings),
    rate: shippingRate(settings),
    threshold: wholeOrNull(settings?.freeShippingThresholdInNoor),
    fixedAmount: wholeOrNull(settings?.fixedAmountInNoor),
    ...(packagingAmount > 0 ? { packagingAmount } : {}),
    ...(requestPostexPackaging ? { requestPostexPackaging: true } : {}),
    ...(fallbackPackaging !== undefined ? { fallbackPackaging } : {}),
    ...(fallbackPackagingInvalid ? { fallbackPackagingInvalid: true } : {}),
  };
}

function assertParcelValueCap(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'ارزش ریالی قلم برای برآورد پستکس معتبر نیست.',
    });
  }
  if (value > IR_POST_MAX_DECLARED_VALUE_IRR) {
    throwShippingConflict({
      reason: VALUE_EXCEEDS_CARRIER_CAP,
      diagnostic: `ارزش ریالی کالا (${value}) از سقف شرکت پست (${IR_POST_MAX_DECLARED_VALUE_IRR} ریال) بیشتر است.`,
    });
  }
}

function lineValueIrr(item, rate) {
  const noor = Number(item.discountedUnitPriceInNoor) * Number(item.quantity);
  const value = Math.round(noor * Number(rate));
  assertParcelValueCap(value);
  return value;
}

async function calculateFixed(settings, subtotal, physicalItems) {
  const fixedAmount = settings?.fixedAmountInNoor;
  if (fixedAmount == null || fixedAmount === '' || !Number.isSafeInteger(Number(fixedAmount)) || Number(fixedAmount) < 0) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'خرید کالای فیزیکی تا تنظیم مبلغ ارسال فعال نیست.',
    });
  }
  const threshold = settings?.freeShippingThresholdInNoor;
  assertThreshold(threshold);
  const rate = shippingRate(settings);
  const packagingAmount = readPackagingAmount(settings);
  for (const item of physicalItems) {
    requireParcelFactors(item);
  }
  const parcelQuotes = attachDeclaredValues(physicalItems, rate);
  if (threshold != null && subtotal >= Number(threshold)) {
    return shippingResult({
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: null,
      shippingRuleLabel: 'ارسال رایگان',
      parcelQuotes,
      requestPostexPackaging: false,
    });
  }
  const totalAmount = Number(fixedAmount) + packagingAmount;
  if (!Number.isSafeInteger(totalAmount) || totalAmount < 0) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مبلغ ارسال معتبر نیست.',
    });
  }
  return shippingResult({
    shippingAmountInNoor: totalAmount,
    packagingAmountInNoor: packagingAmount,
    estimatedCarrierCostIrr: null,
    shippingRuleLabel: 'ارسال ثابت داخلی',
    parcelQuotes,
    requestPostexPackaging: false,
  });
}

function attachDeclaredValues(physicalItems, rate) {
  return physicalItems.map((item) => {
    const factors = item.parcelFactors;
    if (!factors) {
      return null;
    }
    return {
      externalId: item.externalId,
      weightGrams: factors.weightGrams,
      lengthCm: factors.lengthCm,
      widthCm: factors.widthCm,
      heightCm: factors.heightCm,
      boxTypeId: factors.boxTypeId,
      isFragile: factors.isFragile === true,
      declaredValueIrr: lineValueIrr(item, rate),
    };
  }).filter(Boolean);
}

/**
 * یک مرسولهٔ تجمیعی برای کل سبد فیزیکی: وزن و ارزش جمع اقلام، جعبه طبق shipmentBoxTypeId
 * (ابعاد از جدول postexBoxes) و شکنندگی اگر یکی از اقلام شکننده باشد.
 * @returns {{ weightGrams: number, lengthCm: number, widthCm: number, heightCm: number, boxTypeId: number, isFragile: boolean, totalValueIrr: number }}
 */
function cartParcel(physicalItems, rate) {
  let weightGrams = 0;
  let totalValueIrr = 0;
  let baseBoxTypeId = 0;
  let unitCount = 0;
  let isFragile = false;

  for (const item of physicalItems) {
    const factors = requireParcelFactors(item);
    weightGrams += factors.weightGrams;
    totalValueIrr += lineValueIrr(item, rate);
    baseBoxTypeId = Math.max(baseBoxTypeId, factors.boxTypeId);
    unitCount += Number(item.quantity);
    isFragile = isFragile || factors.isFragile;
  }

  if (!Number.isSafeInteger(weightGrams) || weightGrams < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'وزن کالای فیزیکی برای ارسال ثبت نشده است.',
    });
  }

  const boxTypeId = postexBoxes.shipmentBoxTypeId(baseBoxTypeId, unitCount);
  const box = postexBoxes.resolve(boxTypeId);
  if (!box) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'جعبهٔ کالا تعیین نشده',
    });
  }

  return {
    weightGrams,
    lengthCm: box.lengthCm,
    widthCm: box.widthCm,
    heightCm: box.heightCm,
    boxTypeId: box.id,
    isFragile,
    totalValueIrr,
  };
}

function acceptedQuoteIrr(value) {
  const totalIrr = Number(value);
  if (!Number.isSafeInteger(totalIrr) || totalIrr < 0) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مبلغ برآورد ارسال معتبر نیست.',
    });
  }
  return totalIrr;
}

async function requestPostexOutcomeInternal(strapi, parcel, addressSnapshot, overrides) {
  if (!postexQuote.isConfigured(overrides)) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'برآورد هزینهٔ ارسال از پستکس ممکن نیست؛ کلید دسترسی تنظیم نشده است.',
      strapi,
    });
  }

  const fromCityId = Number(overrides.fromCityId);
  if (!Number.isSafeInteger(fromCityId) || fromCityId < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مبدأ ارسال برای برآورد پستکس معتبر نیست.',
      strapi,
    });
  }

  const toCityCode = await localities.carrierCityCode(strapi, {
    cityDocumentId: addressSnapshot?.cityDocumentId,
  });
  if (toCityCode == null) {
    throwShippingConflict({
      reason: CITY_NOT_FOUND,
      diagnostic: 'شهر گیرنده در جدول محل یافت نشد.',
      strapi,
    });
  }

  assertParcelValueCap(parcel.totalValueIrr);

  const startedAt = Date.now();
  try {
    const quoted = await postexQuote.quoteParcelCostIrr(
      {
        toCityCode,
        parcelValueIrr: parcel.totalValueIrr,
        weightGrams: parcel.weightGrams,
        lengthCm: parcel.lengthCm,
        widthCm: parcel.widthCm,
        heightCm: parcel.heightCm,
        boxTypeId: parcel.boxTypeId,
        isFragile: parcel.isFragile,
      },
      overrides,
    );
    const totalIrr = acceptedQuoteIrr(quoted?.totalIrr);
    return { source: 'postex', totalIrr };
  } catch (error) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    if (isFallbackEligibleError(error)) {
      return {
        source: 'fallback',
        fallbackReason: error.code,
        httpStatus: error.httpStatus ?? null,
        networkCode: error.networkCode ?? null,
        durationMs,
      };
    }
    if (error instanceof postexQuote.PostexQuoteError) {
      throwShippingConflict({
        reason: CARRIER_UNAVAILABLE,
        diagnostic: error.message || 'carrier request rejected',
        strapi,
      });
    }
    throw error;
  }
}

async function requestPostexTotal(strapi, parcel, addressSnapshot, overrides) {
  const outcome = await requestPostexOutcomeInternal(strapi, parcel, addressSnapshot, overrides);
  if (outcome.source !== 'postex') {
    throwShippingConflict({
      reason: CARRIER_UNAVAILABLE,
      diagnostic: outcome.fallbackReason || 'carrier unavailable',
      strapi,
    });
  }
  return { totalIrr: outcome.totalIrr, declaredValueIrr: parcel.totalValueIrr };
}

function withCollectionType(overrides, settings) {
  return {
    ...overrides,
    collectionType: shippingCollection.normalizeCollectionType(
      settings?.collectionType ?? overrides?.collectionType,
    ),
    courierCode: shippingCollection.normalizeCourierCode(
      settings?.courierCode ?? overrides?.courierCode,
    ),
    serviceType: shippingCollection.normalizeServiceType(
      settings?.serviceType ?? overrides?.serviceType,
    ),
    requestPackaging: effectivePostexPackaging(settings),
  };
}

async function quotePostexOutcome(strapi, physicalItems, addressSnapshot, overrides = {}) {
  const list = Array.isArray(physicalItems) ? physicalItems : [];
  return bindContext({
    strapi,
    userId: overrides.userId,
    originId: overrides.originId,
    productIds: list.map((item) => item.externalId).filter((id) => typeof id === 'string' && id),
    itemIds: list.map((item) => item.externalId).filter((id) => typeof id === 'string' && id),
  }, () => quotePostexOutcomeInContext(strapi, list, addressSnapshot, overrides));
}

async function quotePostexOutcomeInContext(strapi, physicalItems, addressSnapshot, overrides) {
  const settings = await strapi.db.query('api::shipping-setting.shipping-setting').findOne({});
  const rate = shippingRate(settings);
  const parcel = cartParcel(physicalItems, rate);
  return requestPostexOutcomeInternal(
    strapi, parcel, addressSnapshot, withCollectionType(overrides, settings),
  );
}

async function postexTotalIrr(strapi, physicalItems, addressSnapshot, overrides = {}) {
  const outcome = await quotePostexOutcome(strapi, physicalItems, addressSnapshot, overrides);
  if (outcome.source !== 'postex') {
    throwShippingConflict({
      reason: CARRIER_UNAVAILABLE,
      diagnostic: outcome.fallbackReason || 'carrier unavailable',
      strapi,
    });
  }
  return outcome.totalIrr;
}

function shippingResult({
  shippingAmountInNoor,
  packagingAmountInNoor,
  estimatedCarrierCostIrr,
  shippingRuleLabel,
  parcelQuotes,
  requestPostexPackaging,
}) {
  return {
    shippingAmountInNoor,
    packagingAmountInNoor,
    estimatedCarrierCostIrr,
    shippingRuleLabel,
    parcelQuotes,
    requestPostexPackaging: requestPostexPackaging === true,
  };
}

function buildFallbackResult(strapi, settings, physicalItems, rate, requestPostexPackaging, outcome) {
  const fixedAmount = readFallbackFixedAmount(settings);
  const packagingAmount = readFallbackPackagingAmount(settings);
  const totalAmount = fixedAmount + packagingAmount;
  if (!Number.isSafeInteger(totalAmount) || totalAmount < 1) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مجموع مبلغ ثابت جایگزین و هزینهٔ بسته‌بندی معتبر نیست.',
      strapi,
    });
  }
  const parcelQuotes = attachDeclaredValues(physicalItems, rate);
  logShippingFallback(strapi, {
    reason: outcome.fallbackReason,
    httpStatus: outcome.httpStatus ?? null,
    networkCode: outcome.networkCode ?? null,
    fallbackAmountInNoor: fixedAmount,
    packagingAmountInNoor: packagingAmount,
    requestPostexPackaging,
    durationMs: outcome.durationMs ?? null,
  });
  return shippingResult({
    shippingAmountInNoor: totalAmount,
    packagingAmountInNoor: packagingAmount,
    estimatedCarrierCostIrr: null,
    shippingRuleLabel: FALLBACK_RULE_LABEL,
    parcelQuotes,
    requestPostexPackaging,
  });
}

function isValidPostexOutcome(outcome) {
  if (!outcome || typeof outcome !== 'object') {
    return false;
  }
  if (outcome.source === 'postex') {
    return Number.isSafeInteger(outcome.totalIrr) && outcome.totalIrr >= 0;
  }
  if (outcome.source === 'fallback') {
    return typeof outcome.fallbackReason === 'string' && postexQuote.FALLBACK_ELIGIBLE_CODES.has(outcome.fallbackReason);
  }
  return false;
}

async function calculatePostex(strapi, settings, subtotal, addressSnapshot, physicalItems, overrides = {}) {
  const threshold = settings?.freeShippingThresholdInNoor;
  assertThreshold(threshold);

  const rate = shippingRate(settings);
  const requestPostexPackaging = effectivePostexPackaging(settings);
  const packagingAmount = requestPostexPackaging ? 0 : readPackagingAmount(settings);
  const parcel = cartParcel(physicalItems, rate);

  if (threshold != null && subtotal >= Number(threshold)) {
    return shippingResult({
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: null,
      shippingRuleLabel: 'ارسال رایگان',
      parcelQuotes: attachDeclaredValues(physicalItems, rate),
      requestPostexPackaging,
    });
  }

  assertParcelValueCap(parcel.totalValueIrr);

  let outcome;
  if (Object.prototype.hasOwnProperty.call(overrides, 'postexOutcome') && overrides.postexOutcome !== undefined) {
    if (!isValidPostexOutcome(overrides.postexOutcome)) {
      throwShippingConflict({
        reason: CARRIER_UNAVAILABLE,
        diagnostic: 'نتیجهٔ استعلام ارسال معتبر نیست.',
        strapi,
      });
    }
    outcome = overrides.postexOutcome;
  } else if (overrides.quotedTotalIrr != null) {
    outcome = { source: 'postex', totalIrr: acceptedQuoteIrr(overrides.quotedTotalIrr) };
  } else if (overrides.requirePreparedOutcome === true) {
    throwShippingConflict({
      reason: CARRIER_UNAVAILABLE,
      diagnostic: 'نتیجهٔ استعلام ارسال پیش از تراکنش ثبت نشده است.',
      strapi,
    });
  } else {
    const quoteOverrides = withCollectionType(overrides, settings);
    outcome = await requestPostexOutcomeInternal(strapi, parcel, addressSnapshot, quoteOverrides);
  }

  if (outcome.source === 'fallback') {
    return buildFallbackResult(strapi, settings, physicalItems, rate, requestPostexPackaging, outcome);
  }

  const totalIrr = acceptedQuoteIrr(outcome.totalIrr);
  const baseAmount = rialToWholeNoor(totalIrr, rate);
  if (!Number.isSafeInteger(baseAmount) || baseAmount < 0) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مبلغ برآورد ارسال معتبر نیست.',
    });
  }
  const amount = baseAmount + packagingAmount;
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throwShippingConflict({
      reason: SHIPPING_CONFIG_ERROR,
      diagnostic: 'مبلغ برآورد ارسال معتبر نیست.',
    });
  }

  return shippingResult({
    shippingAmountInNoor: amount,
    packagingAmountInNoor: packagingAmount,
    estimatedCarrierCostIrr: totalIrr,
    shippingRuleLabel: 'برآورد پستکس',
    parcelQuotes: attachDeclaredValues(physicalItems, rate),
    requestPostexPackaging,
  });
}

async function calculate(strapi, items, addressSnapshot, overrides = {}) {
  const list = Array.isArray(items) ? items : [];
  const physicalItems = list.filter((item) => item.type === 'product');
  return bindContext({
    strapi,
    userId: overrides.userId,
    originId: overrides.originId,
    productIds: physicalItems.map((item) => item.externalId).filter((id) => typeof id === 'string' && id),
    itemIds: list.map((item) => item.externalId).filter((id) => typeof id === 'string' && id),
  }, () => calculateInContext(strapi, physicalItems, addressSnapshot, overrides));
}

async function calculateInContext(strapi, physicalItems, addressSnapshot, overrides) {
  if (physicalItems.length === 0) {
    return shippingResult({
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: null,
      shippingRuleLabel: 'بدون ارسال',
      parcelQuotes: [],
      requestPostexPackaging: false,
    });
  }
  if (!addressSnapshot) {
    throwShippingConflict({
      reason: INVALID_ADDRESS,
      diagnostic: 'آدرس ارسال معتبر نیست.',
      strapi,
    });
  }

  const settings = await strapi.db.query('api::shipping-setting.shipping-setting').findOne({});
  const subtotal = physicalSubtotal(physicalItems);
  const mode = readMode(settings);

  if (mode === MODE_POSTEX) {
    return calculatePostex(strapi, settings, subtotal, addressSnapshot, physicalItems, overrides);
  }
  return calculateFixed(settings, subtotal, physicalItems);
}

module.exports = {
  calculate,
  readParcelFactors,
  requireProductParcelOrConflict,
  readMode,
  effectivePostexPackaging,
  shippingStamp,
  quotePostexOutcome,
  isValidPostexOutcome,
  postexTotalIrr,
  parseStrictNonNegativeInt,
  FALLBACK_RULE_LABEL,
  bindContext,
  setContext,
  throwShippingConflict,
  GENERIC_SHIPPING_MESSAGE,
  SHIPPING_CONFLICT_REASONS,
  INVALID_ADDRESS,
  CITY_NOT_FOUND,
  VALUE_EXCEEDS_CARRIER_CAP,
  MULTIPLE_ORIGINS,
  SHIPPING_CONFIG_ERROR,
  CARRIER_UNAVAILABLE,
  MODE_FIXED,
  MODE_POSTEX,
};
