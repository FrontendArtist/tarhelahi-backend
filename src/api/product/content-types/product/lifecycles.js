'use strict';

const { errors } = require('@strapi/utils');
const variantIdentity = require('../../../../services/productVariantIdentity');
const { computeProductSortFields } = require('../../../../services/productSortFields');
const {
  classifyOriginInput,
  isPublishingData,
  assertValidOriginTarget,
  assertEffectiveOriginForPublish,
  INVALID_ORIGIN_MESSAGE,
  PUBLISHED_CLEAR_ORIGIN_MESSAGE,
} = require('../../../../services/productShippingOriginMiddleware');

const SORT_TRIGGER_FIELDS = [
  'isAvailable',
  'stock',
  'price',
  'discountPercent',
  'discountUntil',
  'hasVariants',
  'variants',
  'publishedAt',
];

function touchesSortField(data) {
  return SORT_TRIGGER_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(data, field));
}

const PRODUCT_UID = 'api::product.product';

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
  return isPublishingData(data);
}

async function storedPurchasePrice(where) {
  if (!where || typeof where !== 'object' || Object.keys(where).length === 0) return null;
  const row = await strapi.db.query(PRODUCT_UID).findOne({
    where,
    select: ['purchasePrice', 'hasVariants'],
    populate: { variants: true },
  });
  if (row?.purchasePrice != null && row.purchasePrice !== '') {
    return row.purchasePrice;
  }
  if (row?.hasVariants === true && Array.isArray(row?.variants) && row.variants.length > 0) {
    const ref = row.variants.find((v) => v?.isDefault && v?.purchasePrice != null)
      || row.variants.find((v) => v?.purchasePrice != null);
    return ref?.purchasePrice ?? null;
  }
  return null;
}

function assertVariantSalePrices(data, { requirePrice = false } = {}) {
  if (!Array.isArray(data?.variants)) return;
  for (const variant of data.variants) {
    if (!variant || typeof variant !== 'object' || variant.__pivot) continue;
    const hasPrice = Object.prototype.hasOwnProperty.call(variant, 'price');
    if (!hasPrice && !requirePrice) continue;
    variant.price = variantIdentity.assertVariantSalePrice(variant.price);
  }
}

function hydrateParentPurchasePriceFromVariants(data) {
  if (!data || data.hasVariants !== true || !Array.isArray(data.variants) || data.variants.length === 0) {
    return;
  }
  for (const variant of data.variants) {
    if (!variant || typeof variant !== 'object' || variant.__pivot) continue;
    requirePurchasePrice(variant);
    normalizeSupplyCostCurrency(variant);
  }
  const hasTopLevelCost = Object.prototype.hasOwnProperty.call(data, 'purchasePrice')
    && data.purchasePrice != null
    && data.purchasePrice !== '';
  if (!hasTopLevelCost) {
    const ref = data.variants.find((v) => v && !v.__pivot && v.isDefault && v.purchasePrice != null)
      || data.variants.find((v) => v && !v.__pivot && v.purchasePrice != null);
    if (ref) {
      data.purchasePrice = Number(ref.purchasePrice);
      data.purchasePriceCurrency = 'IRR';
    }
  }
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
    if (!data || typeof data !== 'object') return;
    assertVariantSalePrices(data, { requirePrice: true });
    hydrateParentPurchasePriceFromVariants(data);
    requirePurchasePrice(data);
    normalizeSupplyCostCurrency(data);
    const { inStock, effectivePrice } = computeProductSortFields(data);
    data.inStock = inStock;
    data.effectivePrice = effectivePrice;

    if (isPublishing(data)) {
      await assertEffectiveOriginForPublish(global.strapi, { data });
      return;
    }

    const originInput = classifyOriginInput(data);
    if (originInput.kind === 'invalid') {
      throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
    }
    if (originInput.kind === 'set' && global.strapi?.db?.query) {
      await assertValidOriginTarget(global.strapi, originInput.target);
    }
  },
  async beforeUpdate(event) {
    const data = event?.params?.data;
    if (!data || typeof data !== 'object') return;
    const where = event?.params?.where;
    assertVariantSalePrices(data);
    hydrateParentPurchasePriceFromVariants(data);
    if (Object.prototype.hasOwnProperty.call(data, 'purchasePrice')) {
      requirePurchasePrice(data);
    } else if (isPublishing(data)) {
      requirePurchasePrice({ purchasePrice: await storedPurchasePrice(where) });
    }
    normalizeSupplyCostCurrency(data);
    if (touchesSortField(data)) {
      const existing = where && typeof where === 'object' && Object.keys(where).length > 0
        ? await strapi.db.query(PRODUCT_UID).findOne({
          where,
          populate: { variants: true },
        })
        : null;
      const merged = {
        ...(existing || {}),
        ...data,
        variants: Object.prototype.hasOwnProperty.call(data, 'variants')
          ? data.variants
          : existing?.variants,
      };
      const { inStock, effectivePrice } = computeProductSortFields(merged);
      data.inStock = inStock;
      data.effectivePrice = effectivePrice;
    }

    if (isPublishing(data)) {
      await assertEffectiveOriginForPublish(global.strapi, {
        data,
        where,
        clearMessage: PUBLISHED_CLEAR_ORIGIN_MESSAGE,
      });
      return;
    }

    const originInput = classifyOriginInput(data);
    if (originInput.kind === 'omitted' || originInput.kind === 'untouched') return;
    if (originInput.kind === 'invalid') {
      throw new errors.ValidationError(INVALID_ORIGIN_MESSAGE);
    }
    if (originInput.kind === 'clear') {
      if (where && typeof where === 'object' && Object.keys(where).length > 0 && global.strapi?.db?.query) {
        const existing = await global.strapi.db.query(PRODUCT_UID).findOne({
          where,
          select: ['id', 'publishedAt'],
        });
        if (existing?.publishedAt != null) {
          throw new errors.ValidationError(PUBLISHED_CLEAR_ORIGIN_MESSAGE);
        }
      }
      return;
    }
    if (originInput.kind === 'set' && global.strapi?.db?.query) {
      await assertValidOriginTarget(global.strapi, originInput.target);
    }
  },
};
