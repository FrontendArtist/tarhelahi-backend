'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const stock = require('./stockReservation');
const { toCode } = require('./financialEnums');
const managedOrder = new AsyncLocalStorage();
const ORDER_UID = 'api::order.order';
const ORDER_LOCK = 1869767802;
const MUTATIONS = ['create', 'clone', 'update', 'publish', 'unpublish', 'discardDraft', 'delete'];

async function productItems(strapi, items) {
  const quantities = new Map();
  for (const item of items || []) {
    if (item.__component !== 'order.product-order-item' || item.slug === 'light-topup') {
      continue;
    }
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      stock.conflict('کالا یا تعداد سفارش معتبر نیست.');
    }
    if (typeof item.variantId === 'string' && item.variantId.trim()) {
      const variantKey = item.variantId.trim().toLowerCase();
      quantities.set(variantKey, (quantities.get(variantKey) || 0) + item.quantity);
      continue;
    }
    const product = item.productId ? await strapi.db.query(stock.PRODUCT_UID).findOne({
      where: { id: Number(item.productId) },
    }) : await strapi.db.query(stock.PRODUCT_UID).findOne({ where: { slug: item.slug } });
    if (!product) {
      stock.conflict('کالا یا تعداد سفارش معتبر نیست.');
    }
    quantities.set(product.documentId, (quantities.get(product.documentId) || 0) + item.quantity);
  }
  return [...quantities].map(([externalId, quantity]) => ({ externalId, quantity }));
}

const LATE_PAYMENT_REASON = 'پرداخت دیرهنگام پس از آزادسازی موجودی؛ نیازمند بررسی دستی/بازگشت وجه';
const PAID_ORDER_STATUSES = ['paid', 'shipped', 'delivered'];

function isLateSuccess(previous, data) {
  const prevOrderStatus = toCode(ORDER_UID, 'orderStatus', previous.orderStatus);
  const prevPaymentStatus = toCode(ORDER_UID, 'paymentStatus', previous.paymentStatus);
  const nextOrderStatus = toCode(ORDER_UID, 'orderStatus', data.orderStatus);
  const nextPaymentStatus = toCode(ORDER_UID, 'paymentStatus', data.paymentStatus);
  const released = ['canceled', 'cancelled'].includes(prevOrderStatus) || prevPaymentStatus === 'failed';
  return released && !previous.stockDeducted && prevPaymentStatus !== 'paid' &&
    (nextPaymentStatus === 'paid' || PAID_ORDER_STATUSES.includes(nextOrderStatus));
}

function reservationId(order) {
  return order.inventoryReservationId || `legacy:${order.documentId}`;
}

async function markOrder(strapi, documentId, id, deducted) {
  await strapi.db.query(ORDER_UID).updateMany({
    where: { documentId },
    data: { inventoryReservationId: id, stockDeducted: deducted },
  });
}

async function releaseLegacy(strapi, trx, order) {
  if (!order.stockDeducted) {
    return;
  }
  const id = reservationId(order);
  await stock.lock(trx, stock.RESERVATION_LOCK, id);
  const existing = await trx(stock.RESERVATION_TABLE).where({ reservation_id: id }).first();
  if (!existing) {
    const items = await productItems(strapi, order.items);
    if (items.length === 0) {
      return;
    }
    await stock.reserve(strapi, trx, id, items, { adopt: true });
  }
  await stock.transition(strapi, trx, id, 'release');
  await markOrder(strapi, order.documentId, id, false);
}

async function reconcileOrder(strapi, trx, order, previous) {
  const items = await productItems(strapi, order.items);
  const id = reservationId(order);
  if (items.length === 0) {
    if (previous?.inventoryReservationId) {
      stock.conflict('حذف اقلام سفارش دارای رزرو از ویرایش مستقیم مجاز نیست.');
    }
    return;
  }
  const orderStatus = toCode(ORDER_UID, 'orderStatus', order.orderStatus);
  const paymentStatus = toCode(ORDER_UID, 'paymentStatus', order.paymentStatus);
  const prevOrderStatus = toCode(ORDER_UID, 'orderStatus', previous?.orderStatus);
  const prevPaymentStatus = toCode(ORDER_UID, 'paymentStatus', previous?.paymentStatus);
  if (['canceled', 'cancelled'].includes(orderStatus) || paymentStatus === 'failed') {
    if (prevPaymentStatus === 'paid' || ['paid', 'shipped', 'delivered'].includes(prevOrderStatus)) {
      stock.conflict('آزادسازی موجودی سفارش پرداخت‌شده به مسیر لغو مجاز نیاز دارد.');
    }
    await releaseLegacy(strapi, trx, previous || order);
    return;
  }
  // پذیرش سابقهٔ قدیمی فقط در ویرایش سابقه است؛ ورودی ایجاد تازه حق جعل stockDeducted ندارد.
  if (previous?.stockDeducted === true && !previous.inventoryReservationId) {
    await stock.reserve(strapi, trx, id, await productItems(strapi, previous.items), { adopt: true });
  }
  await stock.reserve(strapi, trx, id, items);
  if (paymentStatus === 'paid' || ['paid', 'shipped', 'delivered'].includes(orderStatus)) {
    await stock.transition(strapi, trx, id, 'commit');
  }
  await markOrder(strapi, order.documentId, id, true);
}

function documentMiddleware(strapi) {
  return async (context, next) => {
    if (!MUTATIONS.includes(context.action)) {
      return next();
    }
    if (context.uid === stock.PRODUCT_UID) {
      return strapi.db.transaction(async ({ trx }) => {
        const documentId = context.params.documentId;
        let existingDoc = null;
        if (documentId) {
          existingDoc = await strapi.db.query(stock.PRODUCT_UID).findOne({
            where: { documentId, publishedAt: null },
            populate: { variants: true },
          }) || await strapi.db.query(stock.PRODUCT_UID).findOne({
            where: { documentId, publishedAt: { $notNull: true } },
            populate: { variants: true },
          });
        }
        const existingVariantIds = (existingDoc?.variants || [])
          .map((v) => (typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null))
          .filter(Boolean);
        const incomingVariants = Array.isArray(context.params.data?.variants) ? context.params.data.variants : null;
        const incomingVariantIds = (incomingVariants || [])
          .map((v) => (typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null))
          .filter(Boolean);
        const effectiveHasVariants = Object.prototype.hasOwnProperty.call(context.params.data || {}, 'hasVariants')
          ? Boolean(context.params.data.hasVariants)
          : Boolean(existingDoc?.hasVariants || (incomingVariants && incomingVariants.length > 0));

        let current;
        if (documentId) {
          const allLockKeys = [...new Set([documentId, ...existingVariantIds, ...incomingVariantIds])].sort();
          for (const key of allLockKeys) {
            await stock.lock(trx, stock.PRODUCT_LOCK, key);
          }
          if (!effectiveHasVariants) {
            current = await stock.inventory(strapi, trx, documentId);
          }
          if (context.action === 'delete') {
            for (const key of [documentId, ...existingVariantIds]) {
              const held = await trx(stock.RESERVATION_TABLE).where({ state: 'reserved' })
                .whereJsonSupersetOf('items', [{ externalId: key }]).first();
              if (held) {
                stock.conflict('کالای دارای رزرو فعال قابل حذف نیست.');
              }
            }
          }
        }

        if (effectiveHasVariants && incomingVariants && context.action !== 'delete') {
          const resolvedVariants = [];
          for (const variant of incomingVariants) {
            const vId = typeof variant?.integrationId === 'string' ? variant.integrationId.trim().toLowerCase() : null;
            const explicitVarStock = context.action === 'clone' ? undefined : variant?.stock;
            if (explicitVarStock != null && (!Number.isSafeInteger(Number(explicitVarStock)) || Number(explicitVarStock) < 0)) {
              stock.conflict('موجودی کالا معتبر نیست.');
            }
            let nextVarStock = explicitVarStock != null ? Number(explicitVarStock) : Number(variant?.stock ?? 0);
            if (vId && context.action === 'update' && explicitVarStock == null && existingVariantIds.includes(vId)) {
              const vInv = await stock.inventory(strapi, trx, vId);
              nextVarStock = vInv.available_quantity;
            }
            resolvedVariants.push({ ...variant, stock: nextVarStock });
          }
          const totalStock = resolvedVariants.reduce(
            (sum, v) => sum + (v.isAvailable === false ? 0 : Math.max(0, Number(v.stock) || 0)),
            0,
          );
          context.params.data = {
            ...context.params.data,
            variants: resolvedVariants,
            stock: totalStock,
          };
          const result = await next();
          const targetId = context.action === 'clone' ? result?.documentId : documentId || result?.documentId;
          if (targetId) {
            for (const v of resolvedVariants) {
              const vId = typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null;
              if (!vId) continue;
              if (!documentId) {
                await stock.lock(trx, stock.PRODUCT_LOCK, vId);
              }
              const row = await stock.inventory(strapi, trx, vId);
              const qty = context.action === 'clone' ? row.available_quantity : Number(v.stock ?? row.available_quantity);
              await trx(stock.INVENTORY_TABLE).where({ document_id: vId }).update({ available_quantity: qty });
              await stock.mirror(strapi, trx, vId, qty);
            }
          }
          return result;
        }

        const explicitStock = context.action === 'clone' ? undefined : context.params.data?.stock;
        if (explicitStock != null &&
          (!Number.isSafeInteger(Number(explicitStock)) || Number(explicitStock) < 0)) {
          stock.conflict('موجودی کالا معتبر نیست.');
        }
        if (current && context.action === 'update') {
          context.params.data = {
            ...context.params.data,
            stock: explicitStock == null ? current.available_quantity : Number(explicitStock),
          };
        }
        const result = await next();
        if (context.action === 'delete') {
          return result;
        }
        const targetId = context.action === 'clone' ? result?.documentId : documentId || result?.documentId;
        if (targetId && !effectiveHasVariants) {
          if (targetId !== documentId) {
            await stock.lock(trx, stock.PRODUCT_LOCK, targetId);
          }
          const row = await stock.inventory(strapi, trx, targetId);
          const quantity = explicitStock != null ? Number(explicitStock) : row.available_quantity;
          await trx(stock.INVENTORY_TABLE).where({ document_id: targetId }).update({ available_quantity: quantity });
          await stock.mirror(strapi, trx, targetId, quantity);
        } else if (targetId && effectiveHasVariants) {
          const versions = await strapi.db.query(stock.PRODUCT_UID).findMany({
            where: { documentId: targetId },
            populate: { variants: true },
            orderBy: { id: 'asc' },
          });
          const alreadyLocked = new Set(documentId ? [documentId, ...existingVariantIds, ...incomingVariantIds] : []);
          const vIds = [...new Set(
            (versions || [])
              .flatMap((ver) => Array.isArray(ver?.variants) ? ver.variants : [])
              .map((v) => (typeof v?.integrationId === 'string' ? v.integrationId.trim().toLowerCase() : null))
              .filter(Boolean),
          )].sort();
          for (const vId of vIds) {
            if (!alreadyLocked.has(vId)) {
              await stock.lock(trx, stock.PRODUCT_LOCK, vId);
            }
            const row = await stock.inventory(strapi, trx, vId);
            await stock.mirror(strapi, trx, vId, row.available_quantity);
          }
        }
        return result;
      });
    }
    if (context.uid !== ORDER_UID || managedOrder.getStore()) {
      return next();
    }
    return strapi.db.transaction(async ({ trx }) => {
      const documentId = context.params.documentId;
      let previous;
      if (documentId) {
        await stock.lock(trx, ORDER_LOCK, documentId);
        const versions = await strapi.db.query(ORDER_UID).findMany({
          where: { documentId }, populate: ['items'], orderBy: { id: 'asc' },
        });
        previous = versions.find((row) => row.publishedAt) || versions[0];
      }
      if (context.params.data) {
        delete context.params.data.inventoryReservationId;
        delete context.params.data.stockDeducted;
      }
      if (context.action === 'delete' && previous?.stockDeducted) {
        stock.conflict('سفارش دارای سابقهٔ موجودی از این مسیر قابل حذف نیست.');
      }
      if (previous && context.params.data && isLateSuccess(previous, context.params.data) &&
        (await productItems(strapi, previous.items)).length > 0) {
        // موجودی پیش‌تر آزاد شده و ممکن است به خریدار دیگر رسیده باشد؛ paid نوشته نمی‌شود
        // و ثبت بررسی دستی (بدون خطا) همراه تراکنش commit می‌شود. تکرار callback همین نتیجه را دارد.
        Object.assign(context.params.data, {
          orderStatus: 'canceled',
          paymentStatus: 'pending_verification',
          rejectionReason: LATE_PAYMENT_REASON,
        });
      }
      const result = await next();
      const targetId = context.action === 'clone' ? result?.documentId : documentId || result?.documentId;
      if (targetId && context.action !== 'delete') {
        const versions = await strapi.db.query(ORDER_UID).findMany({
          where: { documentId: targetId }, populate: ['items'], orderBy: { id: 'asc' },
        });
        const order = versions.find((row) => row.publishedAt) || versions[0];
        if (order) {
          const isNew = ['clone', 'create'].includes(context.action);
          await reconcileOrder(strapi, trx, isNew ? { ...order, inventoryReservationId: null, stockDeducted: false } : order, isNew ? null : previous);
        }
      }
      return result;
    });
  };
}

module.exports = { documentMiddleware, releaseLegacy, productItems, managedOrder };
