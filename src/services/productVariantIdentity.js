'use strict';

const { randomUUID } = require('node:crypto');
const { errors } = require('@strapi/utils');

const PRODUCT_UID = 'api::product.product';
const VARIANT_UID = 'product.variant';
const RESERVATION_TABLE = 'physical_stock_reservations';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VARIANT_IDENTITY_LOCK = 1869767803;

const VARIANT_SALE_PRICE_MESSAGE = 'قیمت فروش تنوع باید عدد صحیح و نامنفی نور باشد.';

function invalid(message) {
  throw new errors.ValidationError(message);
}

function parseVariantSalePrice(value) {
  if (typeof value === 'boolean' || value == null) return null;
  let numeric = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    numeric = Number(trimmed);
  } else if (typeof value !== 'number') {
    return null;
  }
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric) || numeric < 0 || !Number.isSafeInteger(numeric)) {
    return null;
  }
  return numeric;
}

function assertVariantSalePrice(value) {
  const parsed = parseVariantSalePrice(value);
  if (parsed == null) invalid(VARIANT_SALE_PRICE_MESSAGE);
  return parsed;
}

function conflict(message) {
  const err = new Error(message);
  err.status = 409;
  err.code = 'CART_CONFLICT';
  throw err;
}

function hasActiveVariants(record) {
  return Boolean(record?.hasVariants === true && Array.isArray(record?.variants) && record.variants.length > 0);
}

function normalizeVariants(variants, existing = [], regenerate = false) {
  const byId = new Map();
  const byUuid = new Map();
  for (const item of existing || []) {
    if (item?.id != null) {
      byId.set(Number(item.id), item);
    }
    if (typeof item?.integrationId === 'string' && item.integrationId.trim()) {
      byUuid.set(item.integrationId.trim().toLowerCase(), item);
    }
  }

  const seen = new Set();
  const normalized = (variants || []).map((variant) => {
    if (!variant || typeof variant !== 'object') {
      invalid('اطلاعات تنوع کالا معتبر نیست.');
    }

    const prevById = variant.id != null ? byId.get(Number(variant.id)) : null;
    let integrationId = regenerate ? randomUUID() : variant.integrationId;
    if (integrationId == null || (typeof integrationId === 'string' && integrationId.trim() === '')) {
      integrationId = prevById?.integrationId || randomUUID();
    }
    if (typeof integrationId !== 'string' || !UUID.test(integrationId.trim())) {
      invalid('شناسهٔ اتصال تنوع باید UUID معتبر نسخهٔ ۴ باشد.');
    }
    integrationId = integrationId.trim().toLowerCase();

    if (!regenerate && prevById?.integrationId && prevById.integrationId.toLowerCase() !== integrationId) {
      invalid('شناسهٔ اتصال تنوع موجود قابل تغییر نیست.');
    }
    if (seen.has(integrationId)) {
      invalid('شناسهٔ اتصال تنوع در یک محصول تکراری است.');
    }
    seen.add(integrationId);

    const title = typeof variant.title === 'string' ? variant.title.trim() : '';
    if (!title) {
      invalid('عنوان هر تنوع کالا الزامی است.');
    }

    const matchedExisting = prevById || byUuid.get(integrationId) || null;
    const hasPrice = Object.prototype.hasOwnProperty.call(variant, 'price') && variant.price !== undefined;
    const price = assertVariantSalePrice(hasPrice ? variant.price : matchedExisting?.price);
    const hasPurchasePrice = Object.prototype.hasOwnProperty.call(variant, 'purchasePrice') && variant.purchasePrice !== undefined;
    const resolvedPurchasePrice = hasPurchasePrice ? variant.purchasePrice : matchedExisting?.purchasePrice;

    if (resolvedPurchasePrice == null || resolvedPurchasePrice === '') {
      invalid('قیمت خرید کالا الزامی است.');
    }
    const parsedCost = Number(resolvedPurchasePrice);
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      invalid('هزینه تأمین نمی‌تواند منفی باشد.');
    }

    const rawCurrency = Object.prototype.hasOwnProperty.call(variant, 'purchasePriceCurrency') && variant.purchasePriceCurrency !== undefined
      ? variant.purchasePriceCurrency
      : matchedExisting?.purchasePriceCurrency;
    if (rawCurrency != null && rawCurrency !== '' && rawCurrency !== 'IRR') {
      invalid('واحد هزینه تأمین فقط IRR مجاز است.');
    }

    const hasStock = Object.prototype.hasOwnProperty.call(variant, 'stock')
      && variant.stock !== undefined && variant.stock !== null && variant.stock !== '';
    let resolvedStock;
    if (hasStock) {
      const parsedStock = Number(variant.stock);
      if (!Number.isSafeInteger(parsedStock) || parsedStock < 0) {
        invalid('موجودی تنوع کالا معتبر نیست.');
      }
      resolvedStock = parsedStock;
    } else if (!matchedExisting || regenerate) {
      resolvedStock = 0;
    }

    const baseVariant = regenerate
      ? (() => {
        const { id: _omitId, __pivot: _omitPivot, ...rest } = variant;
        return rest;
      })()
      : variant;

    const normalizedVariant = {
      ...baseVariant,
      integrationId,
      title,
      price,
      purchasePrice: parsedCost,
      purchasePriceCurrency: 'IRR',
      isAvailable: variant.isAvailable !== false,
      isDefault: Boolean(variant.isDefault),
    };
    if (resolvedStock !== undefined) {
      normalizedVariant.stock = resolvedStock;
    } else {
      delete normalizedVariant.stock;
    }
    return normalizedVariant;
  });

  if (normalized.length > 0) {
    let foundDefault = false;
    for (const item of normalized) {
      if (item.isDefault) {
        if (!foundDefault) {
          foundDefault = true;
        } else {
          item.isDefault = false;
        }
      }
    }
    if (!foundDefault) {
      const preferred =
        normalized.find((item) => item.isAvailable !== false && Number(item.stock) > 0) ||
        normalized.find((item) => item.isAvailable !== false) ||
        normalized[0];
      preferred.isDefault = true;
    }
  }

  return normalized;
}

function rollupParentFromVariants(data, normalizedVariants) {
  if (!data || !Array.isArray(normalizedVariants) || normalizedVariants.length === 0) {
    return data;
  }

  const availableVariants = normalizedVariants.filter((v) => v.isAvailable !== false);
  const referenceVariant =
    normalizedVariants.find((v) => v.isDefault && v.isAvailable !== false) ||
    availableVariants[0] ||
    normalizedVariants.find((v) => v.isDefault) ||
    normalizedVariants[0];

  const pricePool = (availableVariants.length > 0 ? availableVariants : normalizedVariants)
    .map((v) => Number(v.price))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (pricePool.length > 0) {
    data.price = Math.min(...pricePool);
  }

  if (normalizedVariants.every((v) => v.stock != null)) {
    data.stock = normalizedVariants.reduce((sum, v) => {
      if (v.isAvailable === false) return sum;
      const qty = Number(v.stock ?? 0);
      return sum + (Number.isFinite(qty) && qty > 0 ? Math.trunc(qty) : 0);
    }, 0);
  }

  if (referenceVariant && referenceVariant.purchasePrice != null && referenceVariant.purchasePrice !== '') {
    data.purchasePrice = Number(referenceVariant.purchasePrice);
    data.purchasePriceCurrency = 'IRR';
  }

  if (
    (data.weight == null || data.weight === '' || !(Number(data.weight) > 0)) &&
    referenceVariant &&
    Number(referenceVariant.weight) > 0
  ) {
    data.weight = Number(referenceVariant.weight);
  }

  if (!data.boxTypeId && referenceVariant?.boxTypeId) {
    data.boxTypeId = referenceVariant.boxTypeId;
  }

  return data;
}

async function assertUniqueAcrossProducts(strapi, documentId, normalizedVariants) {
  if (!strapi?.db?.query || !Array.isArray(normalizedVariants) || normalizedVariants.length === 0) {
    return;
  }
  for (const variant of normalizedVariants) {
    const owners = await strapi.db.query(PRODUCT_UID).findMany({
      where: { variants: { integrationId: variant.integrationId } },
      select: ['documentId'],
    });
    if (Array.isArray(owners) && owners.some((owner) => owner?.documentId && owner.documentId !== documentId)) {
      invalid('شناسهٔ اتصال تنوع متعلق به محصول دیگری است.');
    }
  }
}

async function assertRemovedVariantsDeletable(strapi, trx, existingVariants, incomingVariants) {
  if (!Array.isArray(existingVariants) || existingVariants.length === 0 || !Array.isArray(incomingVariants)) {
    return;
  }
  const incomingUuids = new Set(
    incomingVariants
      .map((v) => (typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null))
      .filter(Boolean),
  );
  const removed = existingVariants.filter(
    (v) => v?.integrationId && !incomingUuids.has(String(v.integrationId).trim().toLowerCase()),
  );
  if (removed.length === 0) {
    return;
  }

  const conn = trx || strapi?.db?.connection;
  if (typeof conn !== 'function') {
    return;
  }

  for (const item of removed) {
    const uuid = String(item.integrationId).trim().toLowerCase();
    const held = await conn(RESERVATION_TABLE)
      .where({ state: 'reserved' })
      .whereJsonSupersetOf('items', [{ externalId: uuid }])
      .first();
    if (held) {
      conflict('تنوع دارای رزرو فعال قابل حذف نیست.');
    }

    const committed = await conn(RESERVATION_TABLE)
      .where({ state: 'committed' })
      .whereJsonSupersetOf('items', [{ externalId: uuid }])
      .first();
    if (committed) {
      invalid(
        `تنوع «${item.title || uuid}» دارای سابقهٔ خرید ثبت‌شده است و امکان حذف آن وجود ندارد. در صورت نیاز آن را ناموجود کنید.`,
      );
    }

    const hasLegacyTable = typeof conn.schema?.hasTable === 'function'
      ? await conn.schema.hasTable('components_order_product_order_items')
      : false;
    if (hasLegacyTable) {
      const hasCol = typeof conn.schema?.hasColumn === 'function'
        ? await conn.schema.hasColumn('components_order_product_order_items', 'variant_id')
        : false;
      if (hasCol) {
        const legacyOrder = await conn('components_order_product_order_items')
          .whereRaw('lower(variant_id) = ?', [uuid])
          .first();
        if (legacyOrder) {
          invalid(
            `تنوع «${item.title || uuid}» دارای سابقهٔ خرید ثبت‌شده است و امکان حذف آن وجود ندارد. در صورت نیاز آن را ناموجود کنید.`,
          );
        }
      }
    }
  }
}

async function assertNoActiveVariantReservations(strapi, trx, variants) {
  if (!Array.isArray(variants) || variants.length === 0) {
    return;
  }
  const conn = trx || strapi?.db?.connection;
  if (typeof conn !== 'function') {
    return;
  }
  for (const item of variants) {
    const uuid = typeof item?.integrationId === 'string' ? item.integrationId.trim().toLowerCase() : '';
    if (!uuid) continue;
    const held = await conn(RESERVATION_TABLE)
      .where({ state: 'reserved' })
      .whereJsonSupersetOf('items', [{ externalId: uuid }])
      .first();
    if (held) {
      conflict('تنوع دارای رزرو فعال است و تا پایان رزرو امکان غیرفعال‌سازی تنوع‌ها وجود ندارد.');
    }
  }
}

function documentMiddleware(strapi) {
  return async (context, next) => {
    const actions = ['create', 'update', 'clone', 'publish', 'discardDraft'];
    if (context.uid !== PRODUCT_UID || !actions.includes(context.action)) {
      return next();
    }

    const run = async (trx) => {
      if (trx?.raw) {
        await trx.raw('SELECT pg_advisory_xact_lock(?)', [VARIANT_IDENTITY_LOCK]);
      }

      const params = context.params || {};
      const documentId = params.documentId || null;
      let existingDoc = null;
      if (documentId && ['update', 'clone', 'publish'].includes(context.action)) {
        const draft = await strapi.db.query(PRODUCT_UID).findOne({
          where: { documentId, publishedAt: null },
          populate: { variants: true },
        });
        existingDoc = draft || (await strapi.db.query(PRODUCT_UID).findOne({
          where: { documentId, publishedAt: { $notNull: true } },
          populate: { variants: true },
        }));
      }

      const existingVariants = Array.isArray(existingDoc?.variants) ? existingDoc.variants : [];
      const data = params.data || {};
      const hasIncomingVariants = Array.isArray(data.variants);
      const variantsInput = hasIncomingVariants
        ? data.variants
        : (context.action === 'clone' && existingVariants.length > 0 ? existingVariants : null);

      const effectiveHasVariants = Object.prototype.hasOwnProperty.call(data, 'hasVariants')
        ? Boolean(data.hasVariants)
        : (hasIncomingVariants && data.variants.length > 0
          ? true
          : Boolean(existingDoc?.hasVariants));

      if (context.action === 'update' && Boolean(existingDoc?.hasVariants) && !effectiveHasVariants && existingVariants.length > 0) {
        await assertNoActiveVariantReservations(strapi, trx, existingVariants);
      }

      if (Array.isArray(variantsInput)) {
        const normalized = normalizeVariants(
          variantsInput,
          existingVariants,
          context.action === 'clone',
        );
        await assertUniqueAcrossProducts(strapi, documentId, normalized);
        if (context.action === 'update') {
          await assertRemovedVariantsDeletable(strapi, trx, existingVariants, normalized);
        }

        const nextData = {
          ...data,
          variants: normalized,
          ...(Object.prototype.hasOwnProperty.call(data, 'hasVariants')
            ? {}
            : (normalized.length > 0 ? { hasVariants: true } : {})),
        };

        if (effectiveHasVariants && normalized.length > 0) {
          rollupParentFromVariants(nextData, normalized);
        }

        params.data = nextData;
      }

      return next();
    };

    if (typeof strapi?.db?.transaction === 'function') {
      return strapi.db.transaction(({ trx }) => run(trx));
    }
    return run(null);
  };
}

module.exports = {
  PRODUCT_UID,
  VARIANT_UID,
  UUID,
  VARIANT_IDENTITY_LOCK,
  VARIANT_SALE_PRICE_MESSAGE,
  hasActiveVariants,
  parseVariantSalePrice,
  assertVariantSalePrice,
  normalizeVariants,
  rollupParentFromVariants,
  assertRemovedVariantsDeletable,
  documentMiddleware,
};
