'use strict';

const { errors } = require('@strapi/utils');
const shippingCollection = require('../../../../services/shippingCollection');

const SHIPPING_SETTING_UID = shippingCollection.UID;

function toFiniteNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function isBlank(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

const { parseStrictNonNegativeInt } = require('../../../../services/cartShipping');

function isValidPackagingAmount(value) {
  return parseStrictNonNegativeInt(value) !== null;
}

function isPostexPackagingMode(value) {
  const text = String(value ?? '').trim();
  return text === 'پستکس' || text.toLowerCase() === 'postex';
}

function isKnownPackagingMode(value) {
  const text = String(value ?? '').trim();
  const lower = text.toLowerCase();
  return text === 'دستی' || text === 'پستکس' || lower === 'manual' || lower === 'postex';
}

function persianPackagingMode(value) {
  return isPostexPackagingMode(value) ? 'پستکس' : 'دستی';
}

function assertKnownPackagingMode(data) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'packagingMode')) {
    return;
  }
  const raw = data.packagingMode;
  if (isBlank(raw)) {
    data.packagingMode = 'دستی';
    return;
  }
  if (!isKnownPackagingMode(raw)) {
    throw new errors.ValidationError('حالت بسته‌بندی باید دستی یا پستکس باشد.');
  }
  data.packagingMode = persianPackagingMode(raw);
}

/**
 * Packaging amount is editable and validated in both manual and Postex modes,
 * because Postex fallback also reads it alongside the fixed fallback shipping rate.
 * Omitting the field on partial updates or switching packagingMode preserves the stored value.
 * Explicitly submitting an invalid value is always rejected with a ValidationError.
 */
function applyPackagingFeeRules(data) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'packagingAmountInNoor')) {
    return;
  }
  if (!isValidPackagingAmount(data.packagingAmountInNoor)) {
    throw new errors.ValidationError('هزینه بسته‌بندی (نور) باید عددی صحیح و غیرمنفی باشد.');
  }
}

function validateShippingSetting(record) {
  const rialPerNoor = toFiniteNumber(record?.rialPerNoorForShipping);
  if (rialPerNoor === null || rialPerNoor <= 0) {
    throw new errors.ValidationError('نرخ تبدیل ریال به نور برای ارسال باید عددی بیشتر از صفر باشد.');
  }

  const costMode = shippingCollection.normalizeCostMode(record?.costMode);
  if (costMode === shippingCollection.COST_MODE_FIXED) {
    const fixedAmount = toFiniteNumber(record?.fixedAmountInNoor);
    if (fixedAmount === null || fixedAmount < 0) {
      throw new errors.ValidationError('مبلغ ثابت ارسال (نور) باید عددی غیرمنفی (بزرگ‌تر یا مساوی صفر) باشد.');
    }
  } else if (costMode === shippingCollection.COST_MODE_POSTEX) {
    const apiKey = typeof process.env.POSTEX_API_KEY === 'string'
      ? process.env.POSTEX_API_KEY.trim()
      : '';
    if (!apiKey) {
      throw new errors.ValidationError('برای حالت استعلام آنلاین پستکس، متغیر محیطی POSTEX_API_KEY باید تنظیم شده باشد.');
    }
  }
}

module.exports = {
  async beforeCreate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') {
      throw new errors.ValidationError('اطلاعات تنظیمات ارسال نامعتبر است.');
    }
    assertKnownPackagingMode(data);
    applyPackagingFeeRules(data);
    validateShippingSetting(data);
  },

  async beforeUpdate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') return;

    assertKnownPackagingMode(data);

    const where = event?.params?.where;
    const existing = where && Object.keys(where).length > 0
      ? await strapi.db.query(SHIPPING_SETTING_UID).findOne({ where })
      : await strapi.db.query(SHIPPING_SETTING_UID).findOne({});

    applyPackagingFeeRules(data);
    const merged = { ...(existing || {}), ...data };
    validateShippingSetting(merged);
  },
};
