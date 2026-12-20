'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { errors } = require('@strapi/utils');
const createHttpError = require('http-errors');
const byeMoneyOrigins = require('./byeMoneyShippingOrigins');

const PRODUCT_UID = 'api::product.product';
const ORIGIN_UID = 'api::shipping-origin.shipping-origin';
const ORIGIN_ID_REGEX = byeMoneyOrigins.ORIGIN_ID_REGEX;
const ORIGIN_ID_MAX_LENGTH = byeMoneyOrigins.ORIGIN_ID_MAX_LENGTH;
const DISPLAY_NAME_MAX_LENGTH = byeMoneyOrigins.DISPLAY_NAME_MAX_LENGTH;
const CITY_NAME_MAX_LENGTH = 100;

const MISSING_ORIGIN_MESSAGE = 'مبدأ ارسال معتبر برای انتشار محصول الزامی است.';
const INVALID_ORIGIN_MESSAGE = 'مبدأ ارسال انتخاب‌شده معتبر نیست یا اطلاعات شهر آن ناقص است.';
const PUBLISHED_CLEAR_ORIGIN_MESSAGE = 'حذف مبدأ ارسال از محصول منتشرشده مجاز نیست.';

const verifiedOriginScope = new AsyncLocalStorage();

function withVerifiedOriginScope(fn) {
  const existing = verifiedOriginScope.getStore();
  if (existing) {
    return fn();
  }
  return verifiedOriginScope.run(new Set(), fn);
}

function createServiceUnavailableError(message, code = 'ORIGIN_SERVICE_UNAVAILABLE') {
  return createHttpError(503, message, { code, details: { code }, expose: true });
}

function asList(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function isPublishingData(data) {
  return Boolean(
    data
    && typeof data === 'object'
    && Object.prototype.hasOwnProperty.call(data, 'publishedAt')
    && data.publishedAt != null
    && data.publishedAt !== '',
  );
}

function parseSingleTarget(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? { id: value } : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const id = Number(trimmed);
      return Number.isSafeInteger(id) && id > 0 ? { id } : null;
    }
    return { documentId: trimmed };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'id') && value.id != null && value.id !== '') {
    const id = Number(value.id);
    return Number.isInteger(id) && id > 0 ? { id } : null;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'documentId') && value.documentId != null) {
    if (typeof value.documentId !== 'string') return null;
    const documentId = value.documentId.trim();
    return documentId ? { documentId } : null;
  }
  return null;
}

/**
 * تشخیص دقیق وضعیت فیلد shippingOrigin در ورودی:
 * omitted (ارسال‌نشده) | untouched (diff خالی فرم) | clear (حذف صریح) | set (جایگزینی/انتخاب) | invalid
 */
function classifyOriginInput(data) {
  if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'shippingOrigin')) {
    return { kind: 'omitted' };
  }

  const value = data.shippingOrigin;
  if (value === undefined) {
    return { kind: 'omitted' };
  }
  if (value === null || value === '') {
    return { kind: 'clear' };
  }
  if (typeof value === 'number' || typeof value === 'string') {
    if (typeof value === 'string' && !value.trim()) {
      return { kind: 'clear' };
    }
    const target = parseSingleTarget(value);
    return target ? { kind: 'set', target } : { kind: 'invalid' };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { kind: 'clear' };
    }
    const target = parseSingleTarget(value[value.length - 1]);
    return target ? { kind: 'set', target } : { kind: 'invalid' };
  }
  if (typeof value !== 'object') {
    return { kind: 'invalid' };
  }

  if (Object.prototype.hasOwnProperty.call(value, 'set')) {
    if (value.set == null) {
      return { kind: 'clear' };
    }
    const setList = asList(value.set);
    if (setList.length === 0) {
      return { kind: 'clear' };
    }
    const target = parseSingleTarget(setList[setList.length - 1]);
    return target ? { kind: 'set', target } : { kind: 'invalid' };
  }

  const hasConnect = Object.prototype.hasOwnProperty.call(value, 'connect');
  const hasDisconnect = Object.prototype.hasOwnProperty.call(value, 'disconnect');
  if (hasConnect || hasDisconnect) {
    const connectList = hasConnect ? asList(value.connect) : [];
    const disconnectList = hasDisconnect ? asList(value.disconnect) : [];
    if (connectList.length === 0 && disconnectList.length === 0) {
      return { kind: 'untouched' };
    }
    if (connectList.length > 0) {
      const target = parseSingleTarget(connectList[connectList.length - 1]);
      return target ? { kind: 'set', target } : { kind: 'invalid' };
    }
    return { kind: 'clear' };
  }

  const target = parseSingleTarget(value);
  return target ? { kind: 'set', target } : { kind: 'invalid' };
}

/**
 * اعتبارسنجی محلی رکورد واقعی مبدأ ارسال مطابق محدودیت‌های REGION-01 (بدون truncate یا جایگزینی).
 */
function isValidOriginRecord(record) {
  if (!record || typeof record !== 'object') {
    return false;
  }

  if (typeof record.originId !== 'string') {
    return false;
  }
  const originId = record.originId.trim();
  if (!originId || originId.length > ORIGIN_ID_MAX_LENGTH || !ORIGIN_ID_REGEX.test(originId)) {
    return false;
  }

  if (typeof record.displayName !== 'string') {
    return false;
  }
  const displayName = record.displayName.trim();
  if (!displayName || displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    return false;
  }

  const city = record.city;
  if (!city || typeof city !== 'object') {
    return false;
  }
  const rawExternalId = city.externalId;
  if (rawExternalId == null || rawExternalId === '' || typeof rawExternalId === 'boolean') {
    return false;
  }
  const cityId = Number(rawExternalId);
  if (!Number.isSafeInteger(cityId) || cityId < 1) {
    return false;
  }

  if (typeof city.name !== 'string') {
    return false;
  }
  const cityName = city.name.trim();
  if (!cityName || cityName.length > CITY_NAME_MAX_LENGTH) {
    return false;
  }

  return true;
}

async function loadOriginByTarget(strapi, target) {
  if (!strapi?.db?.query || !target) {
    return null;
  }
  return strapi.db.query(ORIGIN_UID).findOne({
    where: target,
    populate: { city: true },
  });
}

async function loadProductForOriginCheck(strapi, { documentId, where }) {
  if (!strapi?.db?.query) {
    return null;
  }
  const populate = { shippingOrigin: { populate: ['city'] } };

  if (documentId) {
    const draft = await strapi.db.query(PRODUCT_UID).findOne({
      where: { documentId, publishedAt: null },
      populate,
    });
    if (draft) {
      return draft;
    }
    return strapi.db.query(PRODUCT_UID).findOne({
      where: { documentId, publishedAt: { $notNull: true } },
      populate,
    });
  }

  if (where && typeof where === 'object' && Object.keys(where).length > 0) {
    return strapi.db.query(PRODUCT_UID).findOne({
      where,
      populate,
    });
  }

  return null;
}

function assertValidOriginRecord(record, missingMessage = MISSING_ORIGIN_MESSAGE) {
  if (!record) {
    throw new errors.ValidationError(missingMessage);
  }
  if (!isValidOriginRecord(record)) {
    throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
  }
  return record;
}

async function assertValidOriginTarget(strapi, target) {
  if (!strapi?.db?.query) {
    throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
  }
  const record = await loadOriginByTarget(strapi, target);
  return assertValidOriginRecord(record, INVALID_ORIGIN_MESSAGE);
}

async function assertOriginActiveForPublish(record, options = {}) {
  const isByeMoney = byeMoneyOrigins.isByeMoneyAuthority(options.env);
  if (!isByeMoney) {
    return record;
  }

  const originId = typeof record?.originId === 'string' ? record.originId.trim() : '';
  if (!originId) {
    throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
  }

  const verifiedSet = verifiedOriginScope.getStore();
  if (verifiedSet && verifiedSet.has(originId)) {
    return record;
  }

  try {
    await byeMoneyOrigins.assertOriginIdsActiveInByeMoney([originId], options);
  } catch (error) {
    if (error?.status === 409 && error?.code === 'ORIGIN_INVALID') {
      throw new errors.ValidationError(byeMoneyOrigins.ORIGIN_NOT_ACTIVE_MESSAGE);
    }
    throw error;
  }

  if (verifiedSet) {
    verifiedSet.add(originId);
  }
  return record;
}

async function assertEffectiveOriginForPublish(
  strapi,
  {
    data,
    documentId,
    where,
    clearMessage = MISSING_ORIGIN_MESSAGE,
    checkAuthority = false,
    originOptions = {},
  } = {},
) {
  const input = classifyOriginInput(data);
  if (input.kind === 'invalid') {
    throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
  }
  if (input.kind === 'clear') {
    throw new errors.ValidationError(clearMessage);
  }

  let record;
  if (input.kind === 'set') {
    record = await assertValidOriginTarget(strapi, input.target);
  } else {
    const existing = await loadProductForOriginCheck(strapi, { documentId, where });
    record = assertValidOriginRecord(existing?.shippingOrigin, MISSING_ORIGIN_MESSAGE);
  }

  if (checkAuthority) {
    try {
      await assertOriginActiveForPublish(record, originOptions);
    } catch (error) {
      if (error?.status === 503 && !(error instanceof errors.HttpError)) {
        throw createServiceUnavailableError(error.message, error.code || 'ORIGIN_SERVICE_UNAVAILABLE');
      }
      throw error;
    }
  }

  return record;
}

function documentMiddleware(strapi) {
  return async (context, next) => {
    if (context.uid !== PRODUCT_UID) {
      return next();
    }

    const params = context.params || {};
    const data = params.data;

    if (context.action === 'publish') {
      await assertEffectiveOriginForPublish(strapi, {
        data,
        documentId: params.documentId,
        checkAuthority: true,
      });
      return next();
    }

    if (context.action === 'create' && (params.status === 'published' || isPublishingData(data))) {
      await assertEffectiveOriginForPublish(strapi, {
        data,
        checkAuthority: true,
      });
      return next();
    }

    if (context.action === 'update' && (params.status === 'published' || isPublishingData(data))) {
      await assertEffectiveOriginForPublish(strapi, {
        data,
        documentId: params.documentId,
        clearMessage: PUBLISHED_CLEAR_ORIGIN_MESSAGE,
        checkAuthority: true,
      });
      return next();
    }

    return next();
  };
}

module.exports = {
  PRODUCT_UID,
  ORIGIN_UID,
  ORIGIN_ID_REGEX,
  ORIGIN_ID_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  CITY_NAME_MAX_LENGTH,
  MISSING_ORIGIN_MESSAGE,
  INVALID_ORIGIN_MESSAGE,
  PUBLISHED_CLEAR_ORIGIN_MESSAGE,
  withVerifiedOriginScope,
  createServiceUnavailableError,
  isPublishingData,
  classifyOriginInput,
  isValidOriginRecord,
  loadOriginByTarget,
  loadProductForOriginCheck,
  assertValidOriginRecord,
  assertValidOriginTarget,
  assertOriginActiveForPublish,
  assertEffectiveOriginForPublish,
  documentMiddleware,
};
