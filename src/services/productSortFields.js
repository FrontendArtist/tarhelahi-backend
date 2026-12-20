'use strict';

/**
 * Computes derived sortable fields for a product so PostgreSQL can paginate and
 * sort accurately across both simple and variant products.
 *
 * Mirrors `front-end/src/lib/productUtils.js` (variant pool selection) and
 * `front-end/src/lib/coursePricing.js` (discount calculation).
 *
 * @param {object} product
 * @param {number} [now]
 * @returns {{ inStock: boolean, effectivePrice: number }}
 */
function computeProductSortFields(product, now = Date.now()) {
  const baseIsAvailable = product?.isAvailable !== false;
  const variants = Array.isArray(product?.variants)
    ? product.variants.filter((v) => v && typeof v === 'object' && !v.__pivot)
    : [];

  let inStock;
  let basePrice;

  if (product?.hasVariants === true && variants.length > 0) {
    const sellable = variants.filter(
      (v) => v.isAvailable !== false && Number(v.stock ?? 0) > 0,
    );
    inStock = Boolean(baseIsAvailable && sellable.length > 0);
    const pool = sellable.length > 0 ? sellable : variants;
    const prices = pool.map((v) => {
      const n = Number(v.price);
      return Number.isFinite(n) && n > 0 ? n : 0;
    });
    basePrice = Math.min(...prices);
  } else {
    inStock = Boolean(baseIsAvailable && Number(product?.stock ?? 0) > 0);
    const n = Number(product?.price);
    basePrice = Number.isFinite(n) && n > 0 ? n : 0;
  }

  const percent = Number(product?.discountPercent ?? 0);
  const rawUntil = product?.discountUntil;
  const expiry = rawUntil ? new Date(rawUntil).getTime() : null;
  const hasValidDiscount =
    Number.isInteger(percent) &&
    percent > 0 &&
    percent <= 100 &&
    (expiry === null || (Number.isFinite(expiry) && expiry > now));

  const effectivePrice = hasValidDiscount
    ? basePrice - Math.floor((basePrice * percent) / 100)
    : basePrice;

  return { inStock, effectivePrice };
}

module.exports = {
  computeProductSortFields,
};
