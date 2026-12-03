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
    validateShippingSetting(data);
  },

  async beforeUpdate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') return;

    const where = event?.params?.where;
    const existing = where && Object.keys(where).length > 0
      ? await strapi.db.query(SHIPPING_SETTING_UID).findOne({ where })
      : await strapi.db.query(SHIPPING_SETTING_UID).findOne({});

    const merged = { ...(existing || {}), ...data };
    validateShippingSetting(merged);
  },
};
