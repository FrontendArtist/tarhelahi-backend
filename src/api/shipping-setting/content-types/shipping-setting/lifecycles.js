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

function isValidPackagingAmount(value) {
  const number = toFiniteNumber(value);
  return number !== null && Number.isSafeInteger(number) && number >= 0;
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
 * Postex packaging ignores the manual fee at quote time, but the stored fee must
 * survive a mode switch. Blank or invalid incoming fees are replaced with the
 * stored value so saving is not blocked and switching back restores it.
 */
function applyPackagingFeeRules(data, existing) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'packagingAmountInNoor')) {
    return;
  }
  const mode = Object.prototype.hasOwnProperty.call(data, 'packagingMode')
    ? data.packagingMode
    : existing?.packagingMode;

  if (isPostexPackagingMode(mode)) {
    if (!isValidPackagingAmount(data.packagingAmountInNoor)) {
      const stored = existing?.packagingAmountInNoor;
      data.packagingAmountInNoor = isValidPackagingAmount(stored) ? stored : '0';
    }
    return;
  }

  if (!isBlank(data.packagingAmountInNoor) && !isValidPackagingAmount(data.packagingAmountInNoor)) {
    throw new errors.ValidationError('هزینه بسته‌بندی (نور) باید عددی غیرمنفی باشد.');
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
    applyPackagingFeeRules(data, null);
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

    applyPackagingFeeRules(data, existing);
    const merged = { ...(existing || {}), ...data };
    validateShippingSetting(merged);
  },
};
