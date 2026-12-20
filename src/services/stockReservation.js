'use strict';

const PRODUCT_UID = 'api::product.product';
const VARIANT_UID = 'product.variant';
const INVENTORY_TABLE = 'physical_product_inventory';
const RESERVATION_TABLE = 'physical_stock_reservations';
const RETURN_TABLE = 'physical_stock_returns';
// قفل شناسهٔ رزرو حتی پیش از INSERT و قفل documentId مستقل از نسخهٔ انتشار لازم‌اند.
// Query Engine قفل تراکنشی PostgreSQL ندارد؛ SQL فقط برای همین قفل پارامتری است.
const RESERVATION_LOCK = 1869767800;
const PRODUCT_LOCK = 1869767801;
const RESERVATION_TTL_MS = 30 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeExternalId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function conflict(message) {
  const error = new Error(message);
  error.status = 409;
  error.code = 'CART_CONFLICT';
  throw error;
}

function lineFailure(item, reason, availableQuantity) {
  const messages = {
    OUT_OF_STOCK: 'موجودی این کالا تمام شده است.',
    INSUFFICIENT_STOCK: 'تعداد درخواستی بیشتر از موجودی کالا است.',
    SALE_STOPPED: 'فروش این قلم متوقف شده است.',
  };
  const error = new Error(messages[reason]);
  error.status = 409;
  error.code = 'CART_UNAVAILABLE';
  error.lineError = {
    externalId: item.externalId,
    type: item.type || 'product',
    quantity: item.quantity,
    reason,
    ...(availableQuantity == null ? {} : { availableQuantity }),
  };
  throw error;
}

function normalizeItems(items) {
  // درایور پیکربندی‌شدهٔ استرپی JSONB را متن برمی‌گرداند؛ اتصال مستقل pg آرایه می‌دهد.
  const selection = typeof items === 'string' ? JSON.parse(items) : items;
  if (!Array.isArray(selection)) {
    conflict('اقلام رزرو ذخیره‌شده معتبر نیستند.');
  }
  const seen = new Set();
  const normalized = selection.map((item) => {
    const extId = normalizeExternalId(item?.externalId);
    if (
      !extId ||
      !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
      seen.has(extId)
    ) {
      conflict('اقلام رزرو موجودی معتبر نیستند.');
    }
    seen.add(extId);
    return { externalId: extId, quantity: item.quantity, type: 'product' };
  });
  return normalized.sort((left, right) => left.externalId < right.externalId ? -1 : 1);
}

async function lock(trx, namespace, key) {
  await trx.raw('SELECT pg_advisory_xact_lock(?, hashtext(?))', [namespace, key]);
}

async function lockProducts(trx, items) {
  for (const item of items) {
    await lock(trx, PRODUCT_LOCK, item.externalId);
  }
}

async function inventory(strapi, trx, externalId) {
  externalId = normalizeExternalId(externalId);
  let row = await trx(INVENTORY_TABLE).where({ document_id: externalId }).forUpdate().first();
  if (!row) {
    const versions = await strapi.db.query(PRODUCT_UID).findMany({
      where: { documentId: externalId },
      orderBy: { id: 'asc' },
    });
    const product = versions.find((version) => version.publishedAt) || versions[0];
    let quantity;
    if (product) {
      quantity = Number(product.stock ?? 0);
    } else {
      const normalizedId = String(externalId).trim().toLowerCase();
      const variantOwners = await strapi.db.query(PRODUCT_UID).findMany({
        where: { variants: { integrationId: normalizedId } },
        populate: { variants: true },
        orderBy: { id: 'asc' },
      });
      const owner = variantOwners.find((version) => version.publishedAt) || variantOwners[0];
      const variant = owner?.variants?.find(
        (v) => typeof v?.integrationId === 'string' && v.integrationId.trim().toLowerCase() === normalizedId,
      );
      if (!variant) {
        lineFailure({ externalId, quantity: 1 }, 'SALE_STOPPED');
      }
      quantity = Number(variant.stock ?? 0);
    }
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      conflict('موجودی ثبت‌شدهٔ کالا معتبر نیست.');
    }
    [row] = await trx(INVENTORY_TABLE).insert({
      document_id: externalId,
      available_quantity: quantity,
    }).returning('*');
  }
  return row;
}

const { computeProductSortFields } = require('./productSortFields');

async function mirror(strapi, trx, externalId, quantity) {
  externalId = normalizeExternalId(externalId);
  const metadata = strapi.db.metadata.get(PRODUCT_UID);
  const isAvailCol = metadata.attributes?.isAvailable?.columnName || 'is_available';
  const inStockCol = metadata.attributes?.inStock?.columnName || 'in_stock';
  const simpleUpdatePayload = { [metadata.attributes.stock.columnName]: quantity };
  if (metadata.attributes?.inStock && typeof trx.raw === 'function') {
    simpleUpdatePayload[inStockCol] = trx.raw('COALESCE(??, true) AND ? > 0', [isAvailCol, quantity]);
  }
  // تغییر مستقیم شمارنده از اجرای دوبارهٔ lifecycle یا ساخت نسخهٔ منتشرشده جلوگیری می‌کند.
  const updatedCount = await trx(metadata.tableName)
    .where(metadata.attributes.documentId.columnName, externalId)
    .update(simpleUpdatePayload);

  if (updatedCount) {
    return;
  }

  const variantMeta = strapi.db.metadata.get(VARIANT_UID);
  if (!variantMeta) {
    return;
  }
  const normalizedId = String(externalId).trim().toLowerCase();
  const integrationCol = variantMeta.attributes?.integrationId?.columnName || 'integration_id';
  const stockCol = variantMeta.attributes?.stock?.columnName || 'stock';
  const variantUpdated = await trx(variantMeta.tableName)
    .where(integrationCol, normalizedId)
    .update({ [stockCol]: quantity });

  if (!variantUpdated) {
    return;
  }

  const queryRepo = strapi.db.query(PRODUCT_UID);
  const owners = typeof queryRepo.findMany === 'function'
    ? await queryRepo.findMany({
      where: { variants: { integrationId: normalizedId } },
      populate: { variants: true },
      orderBy: { id: 'asc' },
    })
    : [await queryRepo.findOne({
      where: { variants: { integrationId: normalizedId } },
      populate: { variants: true },
    })].filter(Boolean);

  for (const owner of owners || []) {
    if (!owner?.documentId || !Array.isArray(owner.variants)) continue;
    let aggregateStock = 0;
    const updatedVariants = [];
    for (const v of owner.variants) {
      const vId = typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null;
      let nextQty;
      if (vId === normalizedId) {
        nextQty = Math.max(0, Number(quantity) || 0);
      } else if (vId) {
        const invRow = await trx(INVENTORY_TABLE).where({ document_id: vId }).first();
        const qty = invRow ? Number(invRow.available_quantity) : Number(v?.stock ?? 0);
        nextQty = Math.max(0, Number.isFinite(qty) ? qty : 0);
      } else {
        nextQty = Math.max(0, Number(v?.stock ?? 0));
      }
      if (v?.isAvailable !== false) {
        aggregateStock += nextQty;
      }
      updatedVariants.push({ ...v, stock: nextQty });
    }
    const ownerUpdatePayload = { [metadata.attributes.stock.columnName]: aggregateStock };
    if (metadata.attributes?.inStock || metadata.attributes?.effectivePrice) {
      const { inStock, effectivePrice } = computeProductSortFields({
        ...owner,
        hasVariants: true,
        variants: updatedVariants,
      });
      if (metadata.attributes?.inStock) {
        ownerUpdatePayload[inStockCol] = inStock;
      }
      if (metadata.attributes?.effectivePrice) {
        const effectivePriceCol = metadata.attributes.effectivePrice.columnName || 'effective_price';
        ownerUpdatePayload[effectivePriceCol] = effectivePrice;
      }
    }
    const targetQuery = owner.id != null
      ? trx(metadata.tableName).where({ id: owner.id })
      : trx(metadata.tableName).where(metadata.attributes.documentId.columnName, owner.documentId);
    await targetQuery.update(ownerUpdatePayload);
  }
}

function buildEffectiveVariantRecord(product, variant, normalizedId) {
  return {
    ...product,
    parentDocumentId: product.documentId,
    variantIntegrationId: normalizedId,
    variantTitle: variant.title,
    variantSku: variant.sku || null,
    title: `${product.title} - ${variant.title}`,
    price: variant.price,
    purchasePrice: variant.purchasePrice,
    purchasePriceCurrency: variant.purchasePriceCurrency || 'IRR',
    weight: variant.weight,
    boxTypeId: variant.boxTypeId || product.boxTypeId,
    stock: variant.stock,
    isAvailable: Boolean(product.isAvailable !== false && variant.isAvailable !== false),
  };
}

async function assertPublished(strapi, item) {
  const populate = { shippingOrigin: { populate: ['city'] }, variants: true };
  let product = await strapi.documents(PRODUCT_UID).findOne({
    documentId: item.externalId,
    status: 'published',
    populate,
  });
  if (!product && (/^\d+$/.test(String(item.externalId)))) {
    const raw = await strapi.db.query(PRODUCT_UID).findOne({
      where: { id: Number(item.externalId), publishedAt: { $notNull: true } },
    });
    if (raw?.documentId) {
      item.externalId = raw.documentId;
      product = await strapi.documents(PRODUCT_UID).findOne({
        documentId: raw.documentId,
        status: 'published',
        populate,
      });
    }
  }
  if (product) {
    if (product.hasVariants === true && Array.isArray(product.variants) && product.variants.length > 0) {
      lineFailure(item, 'SALE_STOPPED');
    }
    if (product.isAvailable === false) {
      lineFailure(item, 'SALE_STOPPED');
    }
    return product;
  }

  const normalizedId = String(item.externalId || '').trim().toLowerCase();
  if (!normalizedId) {
    lineFailure(item, 'SALE_STOPPED');
  }

  const rawOwner = await strapi.db.query(PRODUCT_UID).findOne({
    where: { variants: { integrationId: normalizedId }, publishedAt: { $notNull: true } },
    populate,
  });
  let owner = null;
  if (rawOwner?.documentId) {
    owner = await strapi.documents(PRODUCT_UID).findOne({
      documentId: rawOwner.documentId,
      status: 'published',
      populate,
    });
    if (!owner) {
      owner = rawOwner;
    }
  }
  const variant = owner?.variants?.find(
    (v) => typeof v?.integrationId === 'string' && v.integrationId.trim().toLowerCase() === normalizedId,
  );
  if (!owner || owner.isAvailable === false || !owner.hasVariants || !variant || variant.isAvailable === false) {
    lineFailure(item, 'SALE_STOPPED');
  }
  item.externalId = normalizedId;
  return buildEffectiveVariantRecord(owner, variant, normalizedId);
}

async function reserve(strapi, trx, reservationId, selection, { adopt = false } = {}) {
  const items = normalizeItems(selection);
  const fingerprint = JSON.stringify(items);
  await lock(trx, RESERVATION_LOCK, reservationId);
  const existing = await trx(RESERVATION_TABLE).where({ reservation_id: reservationId }).first();
  if (existing) {
    if (existing.fingerprint !== fingerprint || existing.state === 'released') {
      conflict('شناسهٔ رزرو با درخواست قبلی سازگار نیست.');
    }
    return existing;
  }
  await lockProducts(trx, items);
  const rows = [];
  for (const item of items) {
    if (!adopt) {
      await assertPublished(strapi, item);
    }
    const row = await inventory(strapi, trx, item.externalId);
    if (!adopt && row.available_quantity < item.quantity) {
      lineFailure(item, row.available_quantity === 0 ? 'OUT_OF_STOCK' : 'INSUFFICIENT_STOCK', row.available_quantity);
    }
    rows.push(row);
  }
  // ابتدا کفایت تمام اقلام بررسی می‌شود؛ نوشتن‌ها همگی در تراکنش فراخواننده‌اند.
  if (!adopt) {
    for (const [index, item] of items.entries()) {
      const quantity = rows[index].available_quantity - item.quantity;
      await trx(INVENTORY_TABLE).where({ document_id: item.externalId }).update({ available_quantity: quantity });
      await mirror(strapi, trx, item.externalId, quantity);
    }
  }
  const now = new Date();
  const [reservation] = await trx(RESERVATION_TABLE).insert({
    reservation_id: reservationId,
    fingerprint,
    items: JSON.stringify(items),
    state: 'reserved',
    created_at: now,
    expires_at: new Date(now.getTime() + RESERVATION_TTL_MS),
  }).returning('*');
  return reservation;
}

async function transition(strapi, trx, reservationId, action) {
  await lock(trx, RESERVATION_LOCK, reservationId);
  const reservation = await trx(RESERVATION_TABLE).where({ reservation_id: reservationId }).forUpdate().first();
  if (!reservation) {
    conflict('سابقهٔ رزرو موجودی یافت نشد.');
  }
  if (action === 'release' && reservation.state === 'released') {
    return reservation;
  }
  if (action === 'commit' && reservation.state === 'committed') {
    return reservation;
  }
  if (reservation.state !== 'reserved') {
    conflict('وضعیت رزرو موجودی اجازهٔ این عملیات را نمی‌دهد.');
  }
  const items = normalizeItems(reservation.items);
  await lockProducts(trx, items);
  if (action === 'check') {
    for (const item of items) {
      await assertPublished(strapi, item);
    }
    return reservation;
  }
  if (action === 'release') {
    for (const item of items) {
      const row = await inventory(strapi, trx, item.externalId);
      const quantity = row.available_quantity + item.quantity;
      if (!Number.isSafeInteger(quantity)) {
        conflict('موجودی کالا از محدودهٔ مجاز خارج می‌شود.');
      }
      await trx(INVENTORY_TABLE).where({ document_id: item.externalId }).update({ available_quantity: quantity });
      await mirror(strapi, trx, item.externalId, quantity);
    }
  } else if (action !== 'commit') {
    conflict('عملیات رزرو معتبر نیست.');
  }
  const state = action === 'release' ? 'released' : 'committed';
  await trx(RESERVATION_TABLE).where({ reservation_id: reservationId }).update({ state });
  return { ...reservation, state };
}

// برگشت موجودی پس از لغو مجاز بای‌مانی؛ هر خط شامل purchaseId، externalId، quantity و سقف maxQuantity است.
// همان operationId با همان محتوا بدون اثر تکرار می‌شود و با محتوای دیگر تعارض دارد.
async function restock(strapi, trx, { operationId, cartId, lines }) {
  await lock(trx, RESERVATION_LOCK, `return:${operationId}`);
  const sorted = [...lines]
    .map((line) => ({ ...line, externalId: normalizeExternalId(line.externalId) }))
    .sort((left, right) => left.purchaseId < right.purchaseId ? -1 : 1);
  const previous = await trx(RETURN_TABLE).where({ operation_id: operationId }).orderBy('purchase_id');
  if (previous.length > 0) {
    const same = previous.length === sorted.length && previous.every((row, index) =>
      row.purchase_id === sorted[index].purchaseId && row.document_id === sorted[index].externalId &&
      row.quantity === sorted[index].quantity && row.cart_id === cartId);
    if (!same) {
      conflict('شناسهٔ لغو با درخواست قبلی سازگار نیست.');
    }
    return { restocked: false };
  }
  const byProduct = new Map();
  for (const line of sorted) {
    byProduct.set(line.externalId, (byProduct.get(line.externalId) || 0) + line.quantity);
  }
  const products = [...byProduct.keys()].sort();
  await lockProducts(trx, products.map((externalId) => ({ externalId })));
  for (const line of sorted) {
    const [{ total }] = await trx(RETURN_TABLE).where({ cart_id: cartId, purchase_id: line.purchaseId })
      .sum({ total: 'quantity' });
    if (Number(total || 0) + line.quantity > line.maxQuantity) {
      conflict('تعداد برگشت موجودی بیش از تعداد خریداری‌شده است.');
    }
  }
  const now = new Date();
  await trx(RETURN_TABLE).insert(sorted.map((line) => ({
    operation_id: operationId, purchase_id: line.purchaseId, cart_id: cartId,
    document_id: line.externalId, quantity: line.quantity, created_at: now,
  })));
  for (const externalId of products) {
    const row = await inventory(strapi, trx, externalId);
    const quantity = row.available_quantity + byProduct.get(externalId);
    if (!Number.isSafeInteger(quantity)) {
      conflict('موجودی کالا از محدودهٔ مجاز خارج می‌شود.');
    }
    await trx(INVENTORY_TABLE).where({ document_id: externalId }).update({ available_quantity: quantity });
    await mirror(strapi, trx, externalId, quantity);
  }
  return { restocked: true };
}

async function available(strapi, externalId) {
  externalId = normalizeExternalId(externalId);
  const row = await strapi.db.connection(INVENTORY_TABLE).where({ document_id: externalId }).first();
  if (row) {
    return row.available_quantity;
  }
  const product = await assertPublished(strapi, { externalId, quantity: 1 });
  return Number(product.stock ?? 0);
}

module.exports = {
  PRODUCT_UID, VARIANT_UID, INVENTORY_TABLE, RESERVATION_TABLE, PRODUCT_LOCK, RESERVATION_LOCK,
  RESERVATION_TTL_MS, RETURN_TABLE, normalizeExternalId, reserve, transition, restock, available, inventory, mirror,
  lock, lockProducts, assertPublished, lineFailure, conflict,
};
