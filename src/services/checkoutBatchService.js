'use strict';

const { randomUUID } = require('node:crypto');
const { discountedPrice } = require('../api/order/services/checkout-pricing');
const variantIdentity = require('./productVariantIdentity');
const { resolveItem, assertOwnership, quoteChapteredCourse } = require('./chapterCatalog');
const stock = require('./stockReservation');
const shipping = require('./cartShipping');
const shippingOrigins = require('./shippingOrigins');
const pricing = require('./physicalCartQuote');

const BATCH_UID = 'api::checkout-batch.checkout-batch';
const CART_UID = 'api::byemoney-cart.byemoney-cart';
const BATCH_LOCK = 1869767811;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function money(value) {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    pricing.invalid('مبلغ سبد معتبر نیست.');
  }
  return value;
}

function readSupplyCostAmount(record) {
  if (record?.purchasePrice == null || String(record.purchasePrice).trim() === '') {
    return null;
  }
  const amount = Number(record.purchasePrice);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function readSupplyCostCurrency(record) {
  return readSupplyCostAmount(record) === null ? null : 'IRR';
}

async function lockBatch(trx, batchId) {
  await trx.raw('SELECT pg_advisory_xact_lock(?, hashtext(?))', [BATCH_LOCK, String(batchId)]);
}

async function lockCoupon(strapi, trx, code) {
  const metadata = strapi.db.metadata.get('api::coupon.coupon');
  await trx(metadata.tableName)
    .whereRaw('LOWER(??) = LOWER(?)', [metadata.attributes.code.columnName, code])
    .orderBy('id')
    .forUpdate()
    .select('id');
}

async function groupItemsByOrigin(strapi, items, buyer, { collectUnavailable = false } = {}) {
  const physicalGroupsMap = new Map();
  const digitalItems = [];
  const unavailableItems = [];

  for (const item of items) {
    if (item.type === 'product') {
      let record;
      let origin = null;
      try {
        record = await stock.assertPublished(strapi, item);
        origin = shippingOrigins.normalizeOrigin(record.shippingOrigin);
        if (!origin) {
          shipping.throwShippingConflict({
            reason: shipping.SHIPPING_CONFIG_ERROR,
            diagnostic: 'مبدأ ارسال کالا کامل نیست.',
            strapi,
            userId: buyer?.documentId,
            productIds: [item.externalId],
            itemIds: [item.externalId],
          });
        }
        const availableQuantity = await stock.available(strapi, item.externalId);
        if (availableQuantity < item.quantity) {
          if (collectUnavailable) {
            unavailableItems.push({
              externalId: item.externalId,
              type: item.type,
              title: record.title,
              requestedQuantity: item.quantity,
              availableQuantity,
              reason: availableQuantity === 0 ? 'OUT_OF_STOCK' : 'INSUFFICIENT_STOCK',
              groupKey: `origin:${origin.originId}`,
              originId: origin.originId,
              originLabel: origin.displayName,
            });
            continue;
          }
          stock.lineFailure(item, availableQuantity === 0 ? 'OUT_OF_STOCK' : 'INSUFFICIENT_STOCK', availableQuantity);
        }
      } catch (error) {
        if (collectUnavailable) {
          unavailableItems.push({
            externalId: item.externalId,
            type: item.type,
            title: record?.title || item.externalId,
            requestedQuantity: item.quantity,
            availableQuantity: 0,
            reason: error?.lineError?.reason || error?.reason || 'UNAVAILABLE',
            groupKey: origin ? `origin:${origin.originId}` : 'origin:unknown',
            originId: origin?.originId || null,
            originLabel: origin?.displayName || null,
          });
          continue;
        }
        throw error;
      }

      let basePrice = Number(record.price);
      let price = discountedPrice(record);
      if (record.variantIntegrationId) {
        const wholeBase = variantIdentity.parseVariantSalePrice(basePrice);
        const wholePrice = variantIdentity.parseVariantSalePrice(price);
        if (wholeBase == null || wholePrice == null) {
          pricing.invalid('قیمت پایهٔ قلم معتبر نیست.');
        }
        basePrice = wholeBase;
        price = wholePrice;
      }
      if (record.price == null || String(record.price).trim() === '' || basePrice < price) {
        pricing.invalid('قیمت پایهٔ قلم معتبر نیست.');
      }
      money(basePrice);
      money(price);

      const parcelFactors = shipping.requireProductParcelOrConflict(item, record);
      const lineTotalInNoor = money(basePrice * item.quantity);

      if (!physicalGroupsMap.has(origin.originId)) {
        physicalGroupsMap.set(origin.originId, {
          groupKey: `origin:${origin.originId}`,
          isDigital: false,
          originId: origin.originId,
          originLabel: origin.displayName,
          originCityId: origin.cityId,
          items: [],
          rows: [],
          couponItems: [],
        });
      }
      const group = physicalGroupsMap.get(origin.originId);
      group.items.push(item);
      group.couponItems.push({
        id: `${item.type}:${item.externalId}`,
        documentId: record.documentId,
        productId: record.id,
        slug: record.slug,
        type: 'product',
        quantity: item.quantity,
        price,
        groupKey: group.groupKey,
      });
      group.rows.push({
        ...item,
        parentExternalId: record.parentDocumentId || null,
        title: record.title,
        unitPriceInNoor: basePrice,
        lineTotalInNoor,
        discountedUnitPriceInNoor: price,
        unitSupplyCostAmount: readSupplyCostAmount(record),
        unitSupplyCostCurrency: readSupplyCostCurrency(record),
        parcelFactors,
      });
    } else {
      let resolved;
      try {
        resolved = await resolveItem(strapi, item.externalId);
        if (resolved.type !== item.type) {
          stock.lineFailure(item, 'SALE_STOPPED');
        }
        await assertOwnership(strapi, buyer, resolved);
      } catch (error) {
        if (collectUnavailable) {
          unavailableItems.push({
            externalId: item.externalId,
            type: item.type,
            title: resolved?.course?.title || item.externalId,
            requestedQuantity: item.quantity,
            availableQuantity: 0,
            reason: error?.reason || error?.lineError?.reason || 'UNAVAILABLE',
            groupKey: 'digital',
            originId: null,
            originLabel: 'اقلام دیجیتال / دوره‌ها',
          });
          continue;
        }
        if (error.status && !error.lineError) {
          error.lineError = { ...item, reason: error.reason || 'SALE_STOPPED' };
        }
        throw error;
      }

      const record = resolved.chapter || resolved.course;
      let basePrice;
      let price;
      if (
        !resolved.chapter &&
        resolved.course.isChaptered === true &&
        Array.isArray(resolved.course.chapters) &&
        resolved.course.chapters.length > 0
      ) {
        const quoted = await quoteChapteredCourse(
          strapi,
          buyer,
          resolved.course,
          buyer.is_foreigner === true,
        );
        basePrice = quoted.basePrice;
        price = quoted.price;
      } else {
        basePrice = resolved.chapter
          ? Number(record.price)
          : Number(
              buyer.is_foreigner && Number(record.internationalPrice) > 0
                ? record.internationalPrice
                : record.price,
            );
        price = resolved.chapter ? basePrice : discountedPrice(record, buyer.is_foreigner === true);
      }
      if (record.price == null || String(record.price).trim() === '' || basePrice < price) {
        pricing.invalid('قیمت پایهٔ قلم معتبر نیست.');
      }
      money(basePrice);
      money(price);

      const parent = resolved.course;
      const chapterTitle = resolved.chapter && resolved.course
        ? `${resolved.course.title} (${resolved.chapter.title})`
        : record.title;
      const lineTotalInNoor = money(basePrice * item.quantity);

      digitalItems.push({
        item,
        couponItem: {
          id: `${item.type}:${item.externalId}`,
          documentId: parent?.documentId || record.documentId,
          courseId: parent.id,
          slug: parent?.slug || record.slug,
          type: item.type === 'course_chapter' ? 'chapter' : item.type,
          quantity: item.quantity,
          price,
          groupKey: 'digital',
        },
        row: {
          ...item,
          parentExternalId: resolved.parentExternalId || record.parentDocumentId || null,
          title: chapterTitle,
          unitPriceInNoor: basePrice,
          lineTotalInNoor,
          discountedUnitPriceInNoor: price,
          unitSupplyCostAmount: null,
          unitSupplyCostCurrency: null,
        },
      });
    }
  }

  const groups = [...physicalGroupsMap.keys()]
    .sort()
    .map((key) => physicalGroupsMap.get(key));

  if (digitalItems.length > 0) {
    groups.push({
      groupKey: 'digital',
      isDigital: true,
      originId: null,
      originLabel: 'اقلام دیجیتال / دوره‌ها',
      originCityId: null,
      items: digitalItems.map((entry) => entry.item),
      rows: digitalItems.map((entry) => entry.row),
      couponItems: digitalItems.map((entry) => entry.couponItem),
    });
  }

  return { groups, unavailableItems };
}

async function previewBatch(
  strapi,
  { buyerExternalUserId, items: rawItems, couponCode: rawCouponCode, isPreview = true, collectUnavailable = false },
) {
  const items = pricing.selection({ items: rawItems });
  const buyer = await pricing.buyerProfile(strapi, buyerExternalUserId);
  const physicalInputItems = items.filter((item) => item.type === 'product');
  const address = pricing.addressOf(buyer, physicalInputItems, isPreview);

  const { groups: rawGroups, unavailableItems } = await groupItemsByOrigin(strapi, items, buyer, { collectUnavailable });

  const normalizedCoupon = rawCouponCode?.trim().toUpperCase() || null;
  const allCouponItems = [];
  for (const group of rawGroups) {
    for (const cItem of group.couponItems) {
      allCouponItems.push(cItem);
    }
  }

  const combinedSubtotalAfterCatalog = allCouponItems.reduce(
    (sum, ci) => sum + Number(ci.price) * Number(ci.quantity || 1),
    0,
  );

  let totalCouponDiscountInNoor = 0;
  let couponError = null;
  const couponDiscountsById = new Map();

  if (normalizedCoupon && allCouponItems.length > 0) {
    const result = await strapi.service('api::coupon.coupon').validateAndCalculate(
      normalizedCoupon,
      allCouponItems,
      combinedSubtotalAfterCatalog,
    );
    if (!result.valid) {
      if (!collectUnavailable) {
        pricing.invalid(result.message);
      }
      couponError = result.message;
    } else {
      totalCouponDiscountInNoor = money(Number(result.discountAmount) || 0);
      if (Array.isArray(result.itemDiscounts)) {
        for (const entry of result.itemDiscounts) {
          const itemKey = entry.index !== undefined ? allCouponItems[entry.index]?.id : entry.id;
          if (itemKey) {
            couponDiscountsById.set(itemKey, Number(entry.discountAmount) || 0);
          }
        }
      }
    }
  }

  const quotedGroups = [];
  for (const group of rawGroups) {
    const groupOriginalTotal = money(group.rows.reduce((sum, r) => sum + r.lineTotalInNoor, 0));
    let groupItemDiscount = 0;
    let groupCouponDiscount = 0;
    const groupCouponItemDiscounts = [];

    const quotedItems = group.rows.map((row) => {
      const rowCatalogDiscount = (row.unitPriceInNoor - row.discountedUnitPriceInNoor) * row.quantity;
      const itemKey = `${row.type}:${row.externalId}`;
      const rawCoupon = couponDiscountsById.get(itemKey) || 0;
      const rowCouponDiscount = Math.min(rawCoupon, Math.max(0, row.lineTotalInNoor - rowCatalogDiscount));
      groupItemDiscount = money(groupItemDiscount + rowCatalogDiscount);
      groupCouponDiscount = money(groupCouponDiscount + rowCouponDiscount);
      if (rowCouponDiscount > 0) {
        groupCouponItemDiscounts.push({ id: itemKey, discountAmount: rowCouponDiscount });
      }
      const rowPriceInNoor = money(row.lineTotalInNoor - rowCatalogDiscount - rowCouponDiscount);
      return {
        externalId: row.externalId,
        externalCourseId: row.externalId,
        type: row.type,
        parentExternalId: row.parentExternalId,
        title: row.title,
        quantity: row.quantity,
        basePriceInNoor: row.unitPriceInNoor,
        itemDiscountInNoor: rowCatalogDiscount,
        couponDiscountInNoor: rowCouponDiscount,
        priceInNoor: rowPriceInNoor,
      };
    });

    let delivery;
    if (group.isDigital) {
      delivery = {
        shippingAmountInNoor: 0,
        packagingAmountInNoor: 0,
        estimatedCarrierCostIrr: null,
        requestPostexPackaging: false,
        shippingRuleLabel: 'بدون ارسال',
      };
    } else {
      delivery = await pricing.withShippingContext(
        strapi,
        buyer.documentId,
        group.items,
        async () => {
          shipping.setContext({ originId: group.originId });
          return shipping.calculate(
            strapi,
            group.rows,
            address.addressSnapshot,
            {
              fromCityId: group.originCityId,
              originId: group.originId,
              userId: buyer.documentId,
            },
          );
        },
      );
    }

    const groupPriceInNoor = money(
      groupOriginalTotal - groupItemDiscount - groupCouponDiscount + Number(delivery.shippingAmountInNoor || 0),
    );

    quotedGroups.push({
      groupKey: group.groupKey,
      isDigital: group.isDigital,
      originId: group.originId,
      originLabel: group.originLabel,
      shippingOriginId: group.originId,
      shippingOriginLabel: group.originLabel,
      items: group.items,
      quotedItems,
      originalTotalInNoor: groupOriginalTotal,
      itemDiscountInNoor: groupItemDiscount,
      couponDiscountInNoor: groupCouponDiscount,
      couponItemDiscounts: groupCouponItemDiscounts,
      couponCodeForByeMoney: !couponError && groupCouponDiscount > 0 ? normalizedCoupon : null,
      shippingAmountInNoor: Number(delivery.shippingAmountInNoor || 0),
      packagingAmountInNoor: delivery.packagingAmountInNoor ?? 0,
      shippingRuleLabel: delivery.shippingRuleLabel || null,
      priceInNoor: groupPriceInNoor,
    });
  }

  const originalTotalInNoor = money(quotedGroups.reduce((s, g) => s + g.originalTotalInNoor, 0));
  const itemDiscountInNoor = money(quotedGroups.reduce((s, g) => s + g.itemDiscountInNoor, 0));
  const shippingAmountInNoor = money(quotedGroups.reduce((s, g) => s + g.shippingAmountInNoor, 0));
  const priceInNoor = money(quotedGroups.reduce((s, g) => s + g.priceInNoor, 0));
  const effectiveCouponDiscount = couponError ? 0 : money(quotedGroups.reduce((s, g) => s + g.couponDiscountInNoor, 0));

  return {
    isMultiOrder: quotedGroups.length > 1,
    couponCode: couponError ? null : normalizedCoupon,
    couponError,
    couponDiscountInNoor: effectiveCouponDiscount,
    originalTotalInNoor,
    itemDiscountInNoor,
    shippingAmountInNoor,
    priceInNoor,
    isAddressComplete: address.isAddressComplete ?? true,
    addressVersion: address.addressVersion ?? null,
    addressSnapshot: address.addressSnapshot ?? null,
    allAvailable: unavailableItems.length === 0,
    unavailableItems,
    groups: quotedGroups,
  };
}

function sanitizePublicBatch(batch, availability = null) {
  if (!batch) return null;
  const groups = Array.isArray(batch.groups) ? batch.groups : [];
  return {
    batchId: batch.batchId,
    buyerExternalUserId: batch.buyerExternalUserId,
    topUpRequestId: batch.topUpRequestId || null,
    couponCode: batch.couponCode || null,
    couponConsumed: Boolean(batch.couponConsumed),
    status: batch.status,
    totalPriceInNoor: Number(batch.totalPriceInNoor || 0),
    expiresAtUtc: batch.expiresAtUtc || null,
    groups: groups.map((g) => ({
      groupKey: g.groupKey,
      cartId: g.cartId,
      isDigital: Boolean(g.isDigital),
      originId: g.originId || null,
      originLabel: g.originLabel || null,
      items: g.items || [],
      quotedItems: g.quotedItems || [],
      originalTotalInNoor: Number(g.originalTotalInNoor || 0),
      itemDiscountInNoor: Number(g.itemDiscountInNoor || 0),
      couponDiscountInNoor: Number(g.couponDiscountInNoor || 0),
      couponCodeForByeMoney: g.couponCodeForByeMoney || null,
      shippingAmountInNoor: Number(g.shippingAmountInNoor || 0),
      shippingRuleLabel: g.shippingRuleLabel || null,
      priceInNoor: Number(g.priceInNoor || 0),
      status: g.status || 'pending',
      errorCode: g.errorCode || null,
      errorMessage: g.errorMessage || null,
    })),
    ...(availability ? { availability } : {}),
  };
}

async function createBatch(strapi, { buyerExternalUserId, batchId: rawBatchId, items, couponCode }) {
  const batchId = rawBatchId ? String(rawBatchId).trim() : randomUUID();
  if (!UUID.test(batchId)) {
    pricing.invalid('شناسه دسته تسویه معتبر نیست.');
  }

  const repo = strapi.db.query(BATCH_UID);
  const existing = await repo.findOne({ where: { batchId } });
  if (existing) {
    if (existing.buyerExternalUserId !== buyerExternalUserId) {
      stock.conflict('دسته تسویه متعلق به کاربر دیگری است.');
    }
    if (!['cancelled', 'expired'].includes(existing.status)) {
      return sanitizePublicBatch(existing);
    }
  }

  const preview = await previewBatch(strapi, {
    buyerExternalUserId,
    items,
    couponCode,
    isPreview: false,
    collectUnavailable: false,
  });

  if (preview.groups.length === 0) {
    pricing.invalid('هیچ قلم معتبری در سبد یافت نشد.');
  }

  const couponGroupsAllocation = {};
  const persistedGroups = preview.groups.map((group) => {
    const cartId = randomUUID();
    couponGroupsAllocation[cartId] = {
      groupKey: group.groupKey,
      couponCode: group.couponCodeForByeMoney || null,
      couponDiscountInNoor: group.couponDiscountInNoor,
      itemDiscounts: group.couponItemDiscounts || [],
    };
    const { couponItemDiscounts, ...cleanGroup } = group;
    return {
      ...cleanGroup,
      cartId,
      status: 'pending',
      errorCode: null,
      errorMessage: null,
    };
  });

  const expiresAtUtc = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await repo.create({
    data: {
      batchId,
      buyerExternalUserId,
      couponCode: preview.couponCode || null,
      couponConsumed: false,
      couponAllocation: {
        couponCode: preview.couponCode || null,
        totalCouponDiscountInNoor: preview.couponDiscountInNoor,
        groups: couponGroupsAllocation,
      },
      groups: persistedGroups,
      status: 'pending',
      totalPriceInNoor: preview.priceInNoor,
      expiresAtUtc,
    },
  });

  return sanitizePublicBatch(created);
}

async function getBatch(strapi, { buyerExternalUserId, id, checkAvailability = false }) {
  if (!id || typeof id !== 'string') {
    pricing.invalid('شناسه دسته معتبر نیست.');
  }
  const repo = strapi.db.query(BATCH_UID);
  let batch = await repo.findOne({ where: { batchId: id, buyerExternalUserId } });
  if (!batch) {
    batch = await repo.findOne({ where: { topUpRequestId: id, buyerExternalUserId } });
  }
  if (!batch) {
    const error = new Error('دسته تسویه یافت نشد.');
    error.status = 404;
    error.code = 'BATCH_NOT_FOUND';
    throw error;
  }

  let availability = null;
  if (checkAvailability) {
    const pendingGroups = (batch.groups || []).filter((g) => g.status === 'pending');
    const pendingItems = pendingGroups.flatMap((g) => g.items || []);
    if (pendingItems.length === 0) {
      availability = {
        allAvailable: true,
        unavailableItems: [],
        availableGroupKeys: [],
        couponError: null,
      };
    } else {
      const livePreview = await previewBatch(strapi, {
        buyerExternalUserId,
        items: pendingItems,
        couponCode: batch.couponCode,
        isPreview: true,
        collectUnavailable: true,
      });
      const unavailableGroupKeys = new Set(
        livePreview.unavailableItems.map((u) => u.groupKey),
      );
      const availableGroupKeys = pendingGroups
        .filter((g) => !unavailableGroupKeys.has(g.groupKey))
        .map((g) => g.groupKey);
      availability = {
        allAvailable: livePreview.allAvailable,
        unavailableItems: livePreview.unavailableItems,
        availableGroupKeys,
        couponError: livePreview.couponError || null,
      };
    }
  }

  return sanitizePublicBatch(batch, availability);
}

async function getActiveBatch(strapi, { buyerExternalUserId }) {
  const nowIso = new Date().toISOString();
  const batches = await strapi.db.query(BATCH_UID).findMany({
    where: {
      buyerExternalUserId,
      status: { $in: ['awaiting_topup', 'processing', 'partial'] },
      expiresAtUtc: { $gt: nowIso },
    },
    orderBy: { updatedAt: 'desc' },
    limit: 1,
  });
  return batches?.[0] ? sanitizePublicBatch(batches[0]) : null;
}

function deriveBatchStatus(groups, currentStatus) {
  const nonSkipped = groups.filter((g) => g.status !== 'skipped');
  if (nonSkipped.length === 0) return 'cancelled';
  if (nonSkipped.every((g) => g.status === 'paid')) return 'completed';
  if (nonSkipped.some((g) => g.status === 'paid') && nonSkipped.some((g) => g.status === 'failed')) {
    return 'partial';
  }
  if (nonSkipped.some((g) => g.status === 'paid')) return 'processing';
  if (nonSkipped.every((g) => g.status === 'failed')) return 'partial';
  return currentStatus;
}

async function patchBatch(strapi, input) {
  const { buyerExternalUserId, batchId, action } = input;
  if (!UUID.test(batchId)) {
    pricing.invalid('شناسه دسته معتبر نیست.');
  }

  return strapi.db.transaction(async ({ trx }) => {
    await lockBatch(trx, batchId);
    const repo = strapi.db.query(BATCH_UID);
    const batch = await repo.findOne({ where: { batchId, buyerExternalUserId } });
    if (!batch) {
      const error = new Error('دسته تسویه یافت نشد.');
      error.status = 404;
      error.code = 'BATCH_NOT_FOUND';
      throw error;
    }

    const groups = Array.isArray(batch.groups) ? batch.groups.map((g) => ({ ...g })) : [];

    if (action === 'attach_topup') {
      if (!UUID.test(input.topUpRequestId)) {
        pricing.invalid('شناسه شارژ معتبر نیست.');
      }
      const nextStatus = batch.status === 'pending' ? 'awaiting_topup' : batch.status;
      const extendedExpiry = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
      const updated = await repo.update({
        where: { id: batch.id },
        data: {
          topUpRequestId: input.topUpRequestId,
          status: nextStatus,
          expiresAtUtc: extendedExpiry,
        },
      });
      return sanitizePublicBatch(updated);
    }

    if (action === 'mark_group') {
      const target = groups.find((g) => g.groupKey === input.groupKey);
      if (!target) {
        pricing.invalid('مرسوله مورد نظر در دسته یافت نشد.');
      }
      target.status = input.groupStatus;
      target.errorCode = input.errorCode || null;
      target.errorMessage = input.errorMessage || null;
      const nextStatus = deriveBatchStatus(groups, batch.status);
      const updated = await repo.update({
        where: { id: batch.id },
        data: { groups, status: nextStatus },
      });
      return sanitizePublicBatch(updated);
    }

    if (action === 'skip_unavailable') {
      const pendingItems = groups.filter((g) => g.status === 'pending').flatMap((g) => g.items || []);
      const liveCheck = pendingItems.length > 0
        ? await previewBatch(strapi, {
            buyerExternalUserId,
            items: pendingItems,
            couponCode: null,
            isPreview: true,
            collectUnavailable: true,
          })
        : { unavailableItems: [] };

      const unavailableKeys = new Set([
        ...((Array.isArray(input.unavailableGroupKeys) ? input.unavailableGroupKeys : [])),
        ...liveCheck.unavailableItems.map((u) => u.groupKey),
      ]);

      for (const group of groups) {
        if (group.status === 'pending' && unavailableKeys.has(group.groupKey)) {
          group.status = 'skipped';
          group.errorCode = 'OUT_OF_STOCK';
          group.errorMessage = 'کالای این مرسوله ناموجود شد.';
        }
      }

      const remainingPending = groups.filter((g) => g.status === 'pending');
      let couponInvalidated = false;
      let couponMessage = null;
      let nextCouponCode = batch.couponCode || null;
      const nextAllocationGroups = { ...(batch.couponAllocation?.groups || {}) };

      if (remainingPending.length > 0) {
        const remainingItems = remainingPending.flatMap((g) => g.items || []);
        const recalc = await previewBatch(strapi, {
          buyerExternalUserId,
          items: remainingItems,
          couponCode: nextCouponCode,
          isPreview: true,
          collectUnavailable: true,
        });

        if (nextCouponCode && recalc.couponError) {
          couponInvalidated = true;
          couponMessage = recalc.couponError;
          nextCouponCode = null;
        }

        const recalcByKey = new Map(recalc.groups.map((rg) => [rg.groupKey, rg]));
        for (const group of remainingPending) {
          const fresh = recalcByKey.get(group.groupKey);
          if (!fresh) continue;
          group.couponDiscountInNoor = fresh.couponDiscountInNoor;
          group.couponCodeForByeMoney = fresh.couponCodeForByeMoney;
          group.priceInNoor = fresh.priceInNoor;
          group.shippingAmountInNoor = fresh.shippingAmountInNoor;
          group.quotedItems = fresh.quotedItems;
          nextAllocationGroups[group.cartId] = {
            groupKey: group.groupKey,
            couponCode: fresh.couponCodeForByeMoney || null,
            couponDiscountInNoor: fresh.couponDiscountInNoor,
            itemDiscounts: fresh.couponItemDiscounts || [],
          };
        }
      }

      const totalPriceInNoor = money(
        groups.filter((g) => g.status !== 'skipped').reduce((s, g) => s + Number(g.priceInNoor || 0), 0),
      );
      const nextStatus = deriveBatchStatus(groups, batch.status);

      const updated = await repo.update({
        where: { id: batch.id },
        data: {
          groups,
          couponCode: nextCouponCode,
          couponAllocation: {
            couponCode: nextCouponCode,
            totalCouponDiscountInNoor: groups
              .filter((g) => g.status !== 'skipped')
              .reduce((s, g) => s + Number(g.couponDiscountInNoor || 0), 0),
            groups: nextAllocationGroups,
          },
          totalPriceInNoor,
          status: nextStatus,
        },
      });

      return {
        ...sanitizePublicBatch(updated),
        couponInvalidated,
        couponMessage,
      };
    }

    if (action === 'cancel') {
      const hasPaidGroup = groups.some((g) => g.status === 'paid');
      for (const group of groups) {
        if (group.status === 'pending') {
          group.status = 'skipped';
        }
      }

      let nextCouponConsumed = Boolean(batch.couponConsumed);
      if (nextCouponConsumed && !hasPaidGroup && batch.couponCode) {
        await lockCoupon(strapi, trx, batch.couponCode);
        const coupon = await strapi.db.query('api::coupon.coupon').findOne({
          where: { code: { $eqi: batch.couponCode } },
        });
        if (coupon && Number(coupon.usedCount) >= 1) {
          await strapi.db.query('api::coupon.coupon').update({
            where: { id: coupon.id },
            data: { usedCount: Number(coupon.usedCount) - 1 },
          });
        }
        nextCouponConsumed = false;
      }

      const nextStatus = hasPaidGroup ? 'partial' : 'cancelled';
      const updated = await repo.update({
        where: { id: batch.id },
        data: { groups, status: nextStatus, couponConsumed: nextCouponConsumed },
      });
      return sanitizePublicBatch(updated);
    }

    pricing.invalid('عملیات دسته تسویه معتبر نیست.');
  });
}

async function findBatchContextForCart(strapi, trx, cartId, buyerExternalUserId) {
  if (!strapi?.db?.query || !cartId || !buyerExternalUserId) return null;
  const batchRepo = strapi.db.query(BATCH_UID);
  if (typeof batchRepo?.findMany !== 'function') return null;
  const batches = await batchRepo.findMany({
    where: {
      buyerExternalUserId,
      status: { $ne: 'cancelled' },
    },
    orderBy: { createdAt: 'desc' },
    limit: 20,
  });

  for (const batch of batches || []) {
    const group = (batch.groups || []).find((g) => g.cartId === cartId);
    if (group) {
      await lockBatch(trx, batch.batchId);
      const lockedBatch = await strapi.db.query(BATCH_UID).findOne({ where: { id: batch.id } });
      const allocation = lockedBatch?.couponAllocation?.groups?.[cartId] || null;
      return {
        batch: lockedBatch,
        group,
        couponOverride: allocation && allocation.couponCode
          ? {
              couponCode: allocation.couponCode,
              couponDiscountInNoor: Number(allocation.couponDiscountInNoor || 0),
              itemDiscounts: Array.isArray(allocation.itemDiscounts) ? allocation.itemDiscounts : [],
            }
          : null,
      };
    }
  }
  return null;
}

async function consumeBatchCouponOnce(strapi, trx, batch, code) {
  if (!batch || !code) return { success: true };
  await lockBatch(trx, batch.batchId);
  const repo = strapi.db.query(BATCH_UID);
  const fresh = await repo.findOne({ where: { id: batch.id } });
  if (!fresh?.couponCode || fresh.couponCode.trim().toUpperCase() !== code.trim().toUpperCase()) {
    return { success: false, message: 'کد تخفیف با دسته تسویه مطابقت ندارد.' };
  }
  if (fresh.couponConsumed) {
    return { success: true, alreadyConsumed: true };
  }
  await lockCoupon(strapi, trx, code);
  const result = await strapi.service('api::coupon.coupon').consumeCoupon(code);
  if (!result.success) {
    return result;
  }
  await repo.update({
    where: { id: batch.id },
    data: { couponConsumed: true },
  });
  return { success: true };
}

async function releaseBatchCouponIfAllReleased(strapi, trx, batchId, releasingCartId) {
  if (!batchId) return;
  await lockBatch(trx, batchId);
  const repo = strapi.db.query(BATCH_UID);
  const batch = await repo.findOne({ where: { batchId } });
  if (!batch || !batch.couponConsumed || !batch.couponCode) {
    return;
  }

  const cartIds = (batch.groups || []).map((g) => g.cartId).filter(Boolean);
  const siblingCarts = cartIds.length > 0
    ? await strapi.db.query(CART_UID).findMany({ where: { cartId: { $in: cartIds } } })
    : [];

  const hasActiveOrCommittedSibling = (siblingCarts || []).some(
    (c) => c.cartId !== releasingCartId && c.state !== 'released',
  );
  if (hasActiveOrCommittedSibling) {
    return;
  }

  await lockCoupon(strapi, trx, batch.couponCode);
  const coupon = await strapi.db.query('api::coupon.coupon').findOne({
    where: { code: { $eqi: batch.couponCode } },
  });
  if (coupon && Number(coupon.usedCount) >= 1) {
    await strapi.db.query('api::coupon.coupon').update({
      where: { id: coupon.id },
      data: { usedCount: Number(coupon.usedCount) - 1 },
    });
  }
  await repo.update({
    where: { id: batch.id },
    data: { couponConsumed: false },
  });
}

async function markBatchCartCommitted(strapi, trx, cartId, buyerExternalUserId) {
  if (!strapi?.db?.query || !cartId || !buyerExternalUserId) return;
  const batchRepo = strapi.db.query(BATCH_UID);
  if (typeof batchRepo?.findMany !== 'function' || typeof batchRepo?.update !== 'function') return;
  const ctx = await findBatchContextForCart(strapi, trx, cartId, buyerExternalUserId);
  if (!ctx?.batch) return;
  const groups = (ctx.batch.groups || []).map((g) => (
    g.cartId === cartId ? { ...g, status: 'paid', errorCode: null, errorMessage: null } : g
  ));
  const nextStatus = deriveBatchStatus(groups, ctx.batch.status);
  await batchRepo.update({
    where: { id: ctx.batch.id },
    data: { groups, status: nextStatus },
  });
}

module.exports = {
  groupItemsByOrigin,
  previewBatch,
  createBatch,
  getBatch,
  getActiveBatch,
  patchBatch,
  findBatchContextForCart,
  consumeBatchCouponOnce,
  releaseBatchCouponIfAllReleased,
  markBatchCartCommitted,
};
