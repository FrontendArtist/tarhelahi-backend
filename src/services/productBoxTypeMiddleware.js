'use strict';

const { errors } = require('@strapi/utils');
const postexBoxes = require('./postexBoxes');
const variantIdentity = require('./productVariantIdentity');

const PRODUCT_UID = 'api::product.product';

/**
 * بررسی عددی و مثبت‌بودن مقدار (عدد یا رشتهٔ عددی متناهی و بزرگ‌تر از صفر).
 */
function isPositiveFiniteNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    const num = Number(trimmed);
    return Number.isFinite(num) && num > 0;
  }
  return false;
}

function resolveField(data, row, field) {
  if (data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, field)) {
    return data[field];
  }
  return row?.[field];
}

/**
 * انتشار کالا بدون جعبهٔ استاندارد پستکس، وزن معتبر یا قیمت معتبر ممنوع است (SHIP-BOX-TYPE).
 */
function documentMiddleware(strapi) {
  return async (context, next) => {
    if (context.uid !== PRODUCT_UID || context.action !== 'publish') {
      return next();
    }

    const documentId = context.params?.documentId;
    if (!documentId) {
      throw new errors.ValidationError('جعبهٔ کالا تعیین نشده');
    }

    const draft = await strapi.db.query(PRODUCT_UID).findOne({
      where: { documentId, publishedAt: null },
      populate: { variants: true },
    });
    const published = draft
      ? null
      : await strapi.db.query(PRODUCT_UID).findOne({
        where: { documentId, publishedAt: { $notNull: true } },
        populate: { variants: true },
      });
    const row = draft || published;
    const fromParams = context.params?.data?.boxTypeId;
    const boxTypeId = fromParams != null ? fromParams : row?.boxTypeId;

    const hasVariants = Boolean(resolveField(context.params?.data, row, 'hasVariants'));
    if (hasVariants) {
      const variants = resolveField(context.params?.data, row, 'variants');
      if (!Array.isArray(variants) || variants.length === 0) {
        throw new errors.ValidationError('برای کالای چندگزینه‌ای حداقل یک تنوع باید ثبت شود.');
      }
      for (const variant of variants) {
        const effectiveBox = variant?.boxTypeId || boxTypeId;
        if (!postexBoxes.resolve(effectiveBox)) {
          throw new errors.ValidationError('جعبهٔ کالا تعیین نشده');
        }
        if (!isPositiveFiniteNumber(variant?.weight)) {
          throw new errors.ValidationError('وزن کالا باید بیشتر از صفر ثبت شود.');
        }
        const salePrice = variantIdentity.parseVariantSalePrice(variant?.price);
        if (salePrice == null) {
          const numeric = Number(variant?.price);
          throw new errors.ValidationError(
            Number.isFinite(numeric) && numeric > 0 && !Number.isInteger(numeric)
              ? variantIdentity.VARIANT_SALE_PRICE_MESSAGE
              : 'قیمت کالا باید بیشتر از صفر ثبت شود.',
          );
        }
        if (salePrice <= 0) {
          throw new errors.ValidationError('قیمت کالا باید بیشتر از صفر ثبت شود.');
        }
      }
      return next();
    }

    if (!postexBoxes.resolve(boxTypeId)) {
      throw new errors.ValidationError('جعبهٔ کالا تعیین نشده');
    }

    const weight = resolveField(context.params?.data, row, 'weight');
    if (!isPositiveFiniteNumber(weight)) {
      throw new errors.ValidationError('وزن کالا باید بیشتر از صفر ثبت شود.');
    }

    const price = resolveField(context.params?.data, row, 'price');
    if (!isPositiveFiniteNumber(price)) {
      throw new errors.ValidationError('قیمت کالا باید بیشتر از صفر ثبت شود.');
    }

    return next();
  };
}

module.exports = { documentMiddleware };
