'use strict';

const { errors } = require('@strapi/utils');
const shippingOrigins = require('../../../../services/shippingOrigins');

const PRODUCT_UID = 'api::product.product';
const EMPTY_ORIGIN_MESSAGE = 'مبدأ ارسال کالا نمی‌تواند خالی باشد.';
const MISSING_DEFAULT_MESSAGE = 'مبدأ پیش‌فرض تبریز پیدا نشد.';

function asList(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function hasRelationTarget(value) {
  if (value == null || value === '') return false;
  if (typeof value === 'number') return Number.isInteger(value) && value > 0;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some(hasRelationTarget);
  if (typeof value !== 'object') return false;
  if (value.id || value.documentId) return true;
  if (Object.prototype.hasOwnProperty.call(value, 'set')) {
    return value.set != null && asList(value.set).some(hasRelationTarget);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'connect')) {
    return asList(value.connect).some(hasRelationTarget);
  }
  return false;
}

// فرم ادمین رابطهٔ دست‌نخورده را با connect/disconnect خالی می‌فرستد؛ این پاک‌کردن نیست.
function isUntouchedRelationDiff(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.prototype.hasOwnProperty.call(value, 'set') || value.id || value.documentId) return false;
  const hasConnect = Object.prototype.hasOwnProperty.call(value, 'connect');
  const hasDisconnect = Object.prototype.hasOwnProperty.call(value, 'disconnect');
  if (!hasConnect && !hasDisconnect) return false;
  const connect = hasConnect ? asList(value.connect) : [];
  const disconnect = hasDisconnect ? asList(value.disconnect) : [];
  return !connect.some(hasRelationTarget) && !disconnect.some(hasRelationTarget);
}

async function defaultOriginId() {
  const row = await strapi.db.query(shippingOrigins.UID).findOne({
    where: { originId: shippingOrigins.DEFAULT_ORIGIN_ID },
    select: ['id'],
  });
  return row?.id ?? null;
}

function requirePurchasePrice(data) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'purchasePrice')
    || data.purchasePrice == null || data.purchasePrice === '') {
    throw new errors.ValidationError('قیمت خرید کالا الزامی است.');
  }
  const num = Number(data.purchasePrice);
  if (!Number.isFinite(num) || num < 0) {
    throw new errors.ValidationError('هزینه تأمین نمی‌تواند منفی باشد.');
  }
}

function isPublishing(data) {
  return Object.prototype.hasOwnProperty.call(data, 'publishedAt')
    && data.publishedAt != null
    && data.publishedAt !== '';
}

async function storedPurchasePrice(where) {
  if (!where || typeof where !== 'object' || Object.keys(where).length === 0) return null;
  const row = await strapi.db.query(PRODUCT_UID).findOne({
    where,
    select: ['purchasePrice'],
  });
  return row?.purchasePrice ?? null;
}

function normalizeSupplyCostCurrency(data) {
  if (!data || typeof data !== 'object') return;
  const hasCost = Object.prototype.hasOwnProperty.call(data, 'purchasePrice');
  const hasCurrency = Object.prototype.hasOwnProperty.call(data, 'purchasePriceCurrency');

  if (hasCurrency && data.purchasePriceCurrency != null && data.purchasePriceCurrency !== '') {
    if (data.purchasePriceCurrency !== 'IRR') {
      throw new errors.ValidationError('واحد هزینه تأمین فقط IRR مجاز است.');
    }
  }

  if (hasCost && data.purchasePrice != null && data.purchasePrice !== '') {
    const num = Number(data.purchasePrice);
    if (!Number.isFinite(num) || num < 0) {
      throw new errors.ValidationError('هزینه تأمین نمی‌تواند منفی باشد.');
    }
    if (!hasCurrency || data.purchasePriceCurrency == null || data.purchasePriceCurrency === '') {
      data.purchasePriceCurrency = 'IRR';
    }
  }
}

module.exports = {
  async beforeCreate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') {
      throw new errors.ValidationError(EMPTY_ORIGIN_MESSAGE);
    }
    requirePurchasePrice(data);
    normalizeSupplyCostCurrency(data);
    if (hasRelationTarget(data.shippingOrigin)) return;

    const id = await defaultOriginId();
    if (!id) {
      throw new errors.ValidationError(MISSING_DEFAULT_MESSAGE);
    }
    data.shippingOrigin = { set: [{ id }] };
  },
  async beforeUpdate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') return;
    if (Object.prototype.hasOwnProperty.call(data, 'purchasePrice')) {
      requirePurchasePrice(data);
    } else if (isPublishing(data)) {
      requirePurchasePrice({ purchasePrice: await storedPurchasePrice(event?.params?.where) });
    }
    normalizeSupplyCostCurrency(data);
    if (!Object.prototype.hasOwnProperty.call(data, 'shippingOrigin')) return;
    if (isUntouchedRelationDiff(data.shippingOrigin)) return;
    if (!hasRelationTarget(data.shippingOrigin)) {
      throw new errors.ValidationError(EMPTY_ORIGIN_MESSAGE);
    }
  },
};
