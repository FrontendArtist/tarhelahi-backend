'use strict';

const { randomUUID } = require('node:crypto');
const { confirmPurchase } = require('./byeMoneyPurchaseService');
const { pruneCommittedItemsFromUserCartData } = require('./cartDataPruner');
const { resolveItem, assertOwnership } = require('./chapterCatalog');
const stock = require('./stockReservation');
const shipping = require('./cartShipping');
const shippingOrigins = require('./shippingOrigins');
const byeMoneyOrigins = require('./byeMoneyShippingOrigins');
const pricing = require('./physicalCartQuote');

const SETS_TABLE = 'checkout_reservation_sets';
const MEMBERS_TABLE = 'checkout_reservation_set_members';
const CART_UID = 'api::byemoney-cart.byemoney-cart';
const COUPON_UID = 'api::coupon.coupon';

const RESERVATION_SET_LOCK = 1869767820;
const CART_LOCK = 1869767795;
const BUYER_LOCK = 1869767796;
const COURSE_LOCK = 1869767799;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORIGIN_GROUP_PREFIX = 'origin:';
const DIGITAL_GROUP_KEY = 'digital';

const ALLOWED_KEYS = Object.freeze({
  preview: new Set(['buyerExternalUserId', 'items', 'couponCode']),
  prepare: new Set(['reservationSetId', 'buyerExternalUserId', 'items', 'couponCode', 'expiresAtUtc']),
  check: new Set(['reservationSetId', 'buyerExternalUserId', 'quoteVersion']),
  commit: new Set(['reservationSetId', 'buyerExternalUserId', 'quoteVersion', 'groups']),
  release: new Set(['reservationSetId', 'buyerExternalUserId']),
});

function createBatchError(status, code, message, { batchId = null, lines = [] } = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.batchId = batchId;
  error.lines = Array.isArray(lines) ? lines : [];
  return error;
}

function assertAllowedKeys(input, action, batchId = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw createBatchError(400, 'BATCH_INVALID', 'بدنهٔ درخواست معتبر نیست.', { batchId });
  }
  const allowed = ALLOWED_KEYS[action];
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw createBatchError(400, 'BATCH_INVALID', `فیلد غیرمجاز در درخواست: ${key}`, { batchId });
    }
  }
}

function normalizeUuid(value, label, batchId = null) {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw createBatchError(400, 'BATCH_INVALID', `${label} معتبر نیست.`, { batchId });
  }
  return value.trim().toLowerCase();
}

function normalizeBuyerId(value, batchId = null) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) {
    throw createBatchError(400, 'BATCH_INVALID', 'شناسهٔ خریدار معتبر نیست.', { batchId });
  }
  return value.trim();
}

function normalizeCouponInput(value, batchId = null) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw createBatchError(400, 'BATCH_INVALID', 'کد تخفیف معتبر نیست.', { batchId });
  }
  const trimmed = value.trim().toUpperCase();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 100) {
    throw createBatchError(400, 'BATCH_INVALID', 'کد تخفیف معتبر نیست.', { batchId });
  }
  return trimmed;
}

function normalizeExpiresAt(value, batchId = null) {
  if (typeof value !== 'string' || !value.trim()) {
    throw createBatchError(400, 'BATCH_INVALID', 'زمان انقضای رزرو الزامی است.', { batchId });
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw createBatchError(400, 'BATCH_INVALID', 'زمان انقضای رزرو معتبر نیست.', { batchId });
  }
  return parsed;
}

function parseJson(value) {
  if (value == null) return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function assertSafeMoney(value, batchId = null) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'مبلغ محاسبه‌شده معتبر نیست.', { batchId });
  }
  return value;
}

function mapPricingError(error, batchId = null, groupKey = null) {
  if (error?.code && ['BATCH_INVALID', 'BATCH_NOT_FOUND', 'BATCH_CONFLICT', 'ROUTE_CHANGED', 'QUOTE_CHANGED',
    'RESERVATION_EXPIRED', 'STOCK_UNAVAILABLE', 'ITEM_UNAVAILABLE', 'ORIGIN_INVALID',
    'ADDRESS_CHANGED', 'COUPON_INVALID', 'BATCH_UNAVAILABLE'].includes(error.code)) {
    if (error.batchId == null) error.batchId = batchId;
    if (!Array.isArray(error.lines)) error.lines = [];
    return error;
  }
  const lineError = error?.lineError;
  const lineEntry = lineError
    ? [{
      type: lineError.type || 'product',
      externalId: lineError.externalId,
      groupKey: groupKey ?? lineError.groupKey ?? null,
      reason: lineError.reason || 'SALE_STOPPED',
      ...(lineError.availableQuantity != null ? { availableQuantity: lineError.availableQuantity } : {}),
    }]
    : [];

  if (error?.status === 400) {
    return createBatchError(400, 'BATCH_INVALID', error.message || 'درخواست نامعتبر است.', { batchId, lines: lineEntry });
  }
  if (error?.reason === shipping.CARRIER_UNAVAILABLE) {
    return createBatchError(503, 'BATCH_UNAVAILABLE', error.message || 'سرویس ارسال در دسترس نیست.', { batchId });
  }
  if (error?.reason === 'ORIGIN_INVALID') {
    return createBatchError(409, 'ORIGIN_INVALID', error.message || 'مبدأ ارسال کالا معتبر نیست.', { batchId, lines: lineEntry });
  }
  if (lineError?.reason === 'OUT_OF_STOCK' || lineError?.reason === 'INSUFFICIENT_STOCK') {
    return createBatchError(409, 'STOCK_UNAVAILABLE', error.message || 'موجودی کالا کافی نیست.', { batchId, lines: lineEntry });
  }
  if (lineError?.reason === 'SALE_STOPPED' || lineError?.reason === 'ALREADY_OWNED' || error?.reason === 'ALREADY_OWNED') {
    return createBatchError(409, 'ITEM_UNAVAILABLE', error.message || 'قلم قابل خرید نیست.', { batchId, lines: lineEntry });
  }
  if (lineError?.reason === 'MISSING_BOX' || lineError?.reason === 'MISSING_WEIGHT') {
    return createBatchError(409, 'BATCH_CONFLICT', error.message || 'مشخصات ارسال کالا کامل نیست.', { batchId, lines: lineEntry });
  }
  if (error?.status === 404) {
    return createBatchError(404, 'BATCH_NOT_FOUND', error.message || 'رزرو یافت نشد.', { batchId });
  }
  if (!error?.status && !error?.lineError && !error?.reason) {
    return error;
  }
  return createBatchError(error?.status || 409, 'BATCH_CONFLICT', error?.message || 'تعارض در رزرو گروهی.', { batchId, lines: lineEntry });
}

function validateSelection(rawItems, batchId = null) {
  try {
    return pricing.selection({ items: rawItems }, { rejectNumericProductId: true });
  } catch (error) {
    throw mapPricingError(error, batchId);
  }
}

async function lockSet(trx, reservationSetId) {
  await stock.lock(trx, RESERVATION_SET_LOCK, reservationSetId);
}

async function lockCoupon(strapi, trx, code) {
  const metadata = strapi.db.metadata.get(COUPON_UID);
  await trx(metadata.tableName)
    .whereRaw('LOWER(??) = LOWER(?)', [metadata.attributes.code.columnName, code])
    .orderBy('id')
    .forUpdate()
    .select('id');
}

async function consumeCouponInTrx(strapi, trx, code, batchId) {
  await lockCoupon(strapi, trx, code);
  const couponRepo = strapi.db.query(COUPON_UID);
  const coupons = await couponRepo.findMany({ where: { code: { $eqi: code } } });
  const coupon = coupons?.[0];
  if (!coupon) {
    throw createBatchError(409, 'COUPON_INVALID', 'کد تخفیف یافت نشد.', { batchId });
  }
  if (coupon.isActive === false) {
    throw createBatchError(409, 'COUPON_INVALID', 'این کد تخفیف غیرفعال می‌باشد.', { batchId });
  }
  const now = new Date();
  if (coupon.startDate && new Date(coupon.startDate) > now) {
    throw createBatchError(409, 'COUPON_INVALID', 'مهلت استفاده از این کد تخفیف هنوز شروع نشده است.', { batchId });
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
    throw createBatchError(409, 'COUPON_INVALID', 'مهلت استفاده از این کد تخفیف به پایان رسیده است.', { batchId });
  }
  const currentUsed = Number(coupon.usedCount) || 0;
  if (typeof coupon.maxUsage === 'number' && coupon.maxUsage > 0 && currentUsed >= coupon.maxUsage) {
    throw createBatchError(409, 'COUPON_INVALID', 'ظرفیت استفاده از این کد تخفیف به پایان رسیده است.', { batchId });
  }
  await couponRepo.update({
    where: { id: coupon.id },
    data: { usedCount: currentUsed + 1 },
  });
}

async function releaseCouponInTrx(strapi, trx, code, batchId) {
  if (!code) return;
  await lockCoupon(strapi, trx, code);
  const couponRepo = strapi.db.query(COUPON_UID);
  const coupons = await couponRepo.findMany({ where: { code: { $eqi: code } } });
  const coupon = coupons?.[0];
  if (!coupon || Number(coupon.usedCount) < 1) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'سابقهٔ کوپن رزروشده معتبر نیست.', { batchId });
  }
  await couponRepo.update({
    where: { id: coupon.id },
    data: { usedCount: Number(coupon.usedCount) - 1 },
  });
}

function buildParcelFacts(row, quotedParcel) {
  if (row.type !== 'product') {
    return null;
  }
  if (quotedParcel) {
    return {
      weightGrams: quotedParcel.weightGrams,
      lengthCm: quotedParcel.lengthCm,
      widthCm: quotedParcel.widthCm,
      heightCm: quotedParcel.heightCm,
      declaredValueIrr: quotedParcel.declaredValueIrr,
      isFragile: quotedParcel.isFragile === true,
      boxTypeId: quotedParcel.boxTypeId,
    };
  }
  if (!row.parcelFactors) {
    return null;
  }
  return {
    weightGrams: row.parcelFactors.weightGrams,
    lengthCm: row.parcelFactors.lengthCm,
    widthCm: row.parcelFactors.widthCm,
    heightCm: row.parcelFactors.heightCm,
    declaredValueIrr: null,
    isFragile: row.parcelFactors.isFragile === true,
    boxTypeId: row.parcelFactors.boxTypeId,
  };
}

async function groupAndPrice(strapi, {
  buyerExternalUserId,
  items,
  couponCode,
  isPreview,
  postexOutcomeByOrigin,
  requirePreparedOutcome = false,
  batchId,
  verifiedOriginIds = null,
}) {
  let buyer;
  let address;
  try {
    buyer = await pricing.buyerProfile(strapi, buyerExternalUserId);
    address = pricing.addressOf(buyer, items, isPreview);
  } catch (error) {
    throw mapPricingError(error, batchId);
  }

  const physicalGroupsMap = new Map();
  const digitalEntries = [];
  const allCouponEntries = [];

  for (const item of items) {
    let line;
    try {
      line = await pricing.withShippingContext(
        strapi,
        buyer.documentId,
        [item],
        () => pricing.resolveCatalogLine(strapi, item, buyer, {
          checkStock: true,
          requireOrigin: item.type === 'product',
          requireParcel: item.type === 'product',
        }),
      );
    } catch (error) {
      if (item.type === 'product' && error?.reason === shipping.SHIPPING_CONFIG_ERROR && !error?.lineError) {
        throw createBatchError(409, 'ORIGIN_INVALID', 'مبدأ ارسال کالای فیزیکی معتبر نیست.', {
          batchId,
          lines: [{ type: item.type, externalId: item.externalId, groupKey: null, reason: 'ORIGIN_INVALID' }],
        });
      }
      throw mapPricingError(error, batchId, item.type === 'product' ? null : DIGITAL_GROUP_KEY);
    }

    if (item.type === 'product') {
      const origin = line.origin;
      if (verifiedOriginIds) {
        try {
          pricing.assertOriginInVerifiedSet(verifiedOriginIds, origin.originId, { isMultiOrigin: true, item });
        } catch (error) {
          throw mapPricingError(error, batchId, `${ORIGIN_GROUP_PREFIX}${origin.originId}`);
        }
      }
      const groupKey = `${ORIGIN_GROUP_PREFIX}${origin.originId}`;
      if (!physicalGroupsMap.has(groupKey)) {
        physicalGroupsMap.set(groupKey, {
          groupKey,
          isDigital: false,
          originId: origin.originId,
          originLabel: origin.displayName,
          originCityId: origin.cityId,
          items: [],
          entries: [],
        });
      }
      const entry = { row: line.row, couponItem: line.couponItem, groupKey };
      const group = physicalGroupsMap.get(groupKey);
      group.items.push(item);
      group.entries.push(entry);
      allCouponEntries.push(entry);
    } else {
      const entry = { row: line.row, couponItem: line.couponItem, groupKey: DIGITAL_GROUP_KEY };
      digitalEntries.push(entry);
      allCouponEntries.push(entry);
    }
  }

  const orderedGroups = [...physicalGroupsMap.keys()]
    .sort()
    .map((key) => physicalGroupsMap.get(key));

  if (digitalEntries.length > 0) {
    orderedGroups.push({
      groupKey: DIGITAL_GROUP_KEY,
      isDigital: true,
      originId: null,
      originLabel: null,
      originCityId: null,
      items: digitalEntries.map((e) => ({ externalId: e.row.externalId, type: e.row.type, quantity: e.row.quantity })),
      entries: digitalEntries,
    });
  }

  // Coupon is validated ONCE on the sorted union of all items (deterministic ordinal order by type, externalId).
  const sortedCouponEntries = allCouponEntries.map((entry) => entry);
  sortedCouponEntries.sort((left, right) => pricing.compareItems(left.row, right.row));
  const couponItems = sortedCouponEntries.map((entry) => entry.couponItem);
  const subtotalAfterCatalog = sortedCouponEntries.reduce(
    (sum, entry) => sum + entry.row.discountedUnitPriceInNoor * entry.row.quantity,
    0,
  );

  const couponResult = await pricing.validateCouponOnce(strapi, couponCode, couponItems, subtotalAfterCatalog);
  if (!couponResult.valid) {
    throw createBatchError(409, 'COUPON_INVALID', couponResult.message, { batchId });
  }

  const discountByEntry = new Map();
  for (let idx = 0; idx < sortedCouponEntries.length; idx += 1) {
    discountByEntry.set(sortedCouponEntries[idx], couponResult.discountsByIndex.get(idx) || 0);
  }

  const publicGroups = [];
  const detailGroups = [];
  const internalGroupRows = [];
  let sumOriginal = 0;
  let sumItemDiscount = 0;
  let sumCouponDiscount = 0;
  let sumShipping = 0;
  let sumPrice = 0;

  for (const group of orderedGroups) {
    let delivery;
    try {
      delivery = await pricing.buildGroupDelivery(
        strapi,
        { ...group, rows: group.entries.map((e) => e.row) },
        address.addressSnapshot,
        buyer.documentId,
        {
          digitalLabel: null,
          ...(postexOutcomeByOrigin?.has(group.originId)
            ? { postexOutcome: postexOutcomeByOrigin.get(group.originId) }
            : {}),
          requirePreparedOutcome: requirePreparedOutcome === true,
        },
      );
    } catch (error) {
      throw mapPricingError(error, batchId, group.groupKey);
    }

    const parcelByExternalId = new Map(
      (delivery.parcelQuotes || []).map((q) => [q.externalId, q]),
    );
    const shippingAmountInNoor = assertSafeMoney(Number(delivery.shippingAmountInNoor || 0), batchId);

    let groupOriginal = 0;
    let groupItemDiscount = 0;
    let groupCouponDiscount = 0;
    let groupNet = 0;
    const publicLines = [];
    const lineFacts = [];
    const snapshotItems = [];

    const orderedEntries = [...group.entries].sort((left, right) => pricing.compareItems(left.row, right.row));
    for (const entry of orderedEntries) {
      const row = entry.row;
      const lineTotal = assertSafeMoney(row.lineTotalInNoor, batchId);
      const lineItemDiscount = assertSafeMoney((row.unitPriceInNoor - row.discountedUnitPriceInNoor) * row.quantity, batchId);
      const lineNetBeforeCoupon = assertSafeMoney(lineTotal - lineItemDiscount, batchId);
      const rawCoupon = discountByEntry.get(entry) || 0;
      if (rawCoupon < 0 || rawCoupon > lineNetBeforeCoupon) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'سهم تخفیف کوپن قلم از مبلغ خالص آن بیشتر است.', { batchId });
      }
      const linePrice = assertSafeMoney(lineNetBeforeCoupon - rawCoupon, batchId);

      groupOriginal = assertSafeMoney(groupOriginal + lineTotal, batchId);
      groupItemDiscount = assertSafeMoney(groupItemDiscount + lineItemDiscount, batchId);
      groupCouponDiscount = assertSafeMoney(groupCouponDiscount + rawCoupon, batchId);
      groupNet = assertSafeMoney(groupNet + linePrice, batchId);

      publicLines.push({
        type: row.type,
        externalId: row.externalId,
        parentExternalId: row.parentExternalId || null,
        quantity: row.quantity,
        title: row.title,
        basePriceInNoor: row.unitPriceInNoor,
        itemDiscountInNoor: lineItemDiscount,
        couponDiscountInNoor: rawCoupon,
        priceInNoor: linePrice,
      });

      const parcel = buildParcelFacts(row, parcelByExternalId.get(row.externalId));
      lineFacts.push({
        type: row.type,
        externalId: row.externalId,
        unitSupplyCostAmount: row.type === 'product' ? (row.unitSupplyCostAmount ?? null) : null,
        unitSupplyCostCurrency: row.type === 'product' ? (row.unitSupplyCostCurrency ?? null) : null,
        parcel,
      });

      snapshotItems.push({
        externalId: row.externalId,
        externalCourseId: row.externalId,
        type: row.type,
        parentExternalId: row.parentExternalId || null,
        title: row.title,
        quantity: row.quantity,
        unitPriceInNoor: row.unitPriceInNoor,
        basePriceInNoor: row.unitPriceInNoor,
        itemDiscountInNoor: lineItemDiscount,
        couponDiscountInNoor: rawCoupon,
        priceInNoor: linePrice,
        unitSupplyCostAmount: row.type === 'product' ? (row.unitSupplyCostAmount ?? null) : null,
        unitSupplyCostCurrency: row.type === 'product' ? (row.unitSupplyCostCurrency ?? null) : null,
        ...(parcel ? { parcel } : {}),
      });
    }

    const groupPrice = assertSafeMoney(groupNet + shippingAmountInNoor, batchId);
    if (groupOriginal - groupItemDiscount - groupCouponDiscount + shippingAmountInNoor !== groupPrice) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'جمع مبالغ گروه هم‌خوان نیست.', { batchId });
    }

    sumOriginal = assertSafeMoney(sumOriginal + groupOriginal, batchId);
    sumItemDiscount = assertSafeMoney(sumItemDiscount + groupItemDiscount, batchId);
    sumCouponDiscount = assertSafeMoney(sumCouponDiscount + groupCouponDiscount, batchId);
    sumShipping = assertSafeMoney(sumShipping + shippingAmountInNoor, batchId);
    sumPrice = assertSafeMoney(sumPrice + groupPrice, batchId);

    publicGroups.push({
      groupKey: group.groupKey,
      shippingOriginId: group.isDigital ? null : group.originId,
      shippingOriginLabel: group.isDigital ? null : group.originLabel,
      shippingRuleLabel: group.isDigital ? null : (delivery.shippingRuleLabel || null),
      items: publicLines,
      totals: {
        originalTotalInNoor: groupOriginal,
        itemDiscountInNoor: groupItemDiscount,
        couponDiscountInNoor: groupCouponDiscount,
        shippingAmountInNoor,
        priceInNoor: groupPrice,
      },
    });

    detailGroups.push({
      groupKey: group.groupKey,
      isDigital: group.isDigital,
      shippingOriginCityId: group.isDigital ? null : group.originCityId,
      packagingAmountInNoor: group.isDigital ? null : Number(delivery.packagingAmountInNoor ?? 0),
      estimatedCarrierCostIrr: group.isDigital ? null : (delivery.estimatedCarrierCostIrr ?? null),
      requestPostexPackaging: group.isDigital ? false : delivery.requestPostexPackaging === true,
      lines: lineFacts,
    });

    internalGroupRows.push({
      groupKey: group.groupKey,
      isDigital: group.isDigital,
      originId: group.originId,
      originLabel: group.originLabel,
      originCityId: group.originCityId,
      physicalItems: group.isDigital ? [] : group.items,
      snapshotItems,
      shippingAmountInNoor,
      packagingAmountInNoor: group.isDigital ? 0 : Number(delivery.packagingAmountInNoor ?? 0),
      estimatedCarrierCostIrr: group.isDigital ? null : (delivery.estimatedCarrierCostIrr ?? null),
      requestPostexPackaging: group.isDigital ? false : delivery.requestPostexPackaging === true,
      shippingRuleLabel: group.isDigital ? null : (delivery.shippingRuleLabel || null),
      originalTotalInNoor: groupOriginal,
      itemDiscountInNoor: groupItemDiscount,
      couponDiscountInNoor: groupCouponDiscount,
      priceInNoor: groupPrice,
    });
  }

  if (sumCouponDiscount !== couponResult.couponDiscountInNoor) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'جمع تخفیف کوپن گروه‌ها با مبلغ کل تخفیف هم‌خوان نیست.', { batchId });
  }
  if (sumOriginal - sumItemDiscount - sumCouponDiscount + sumShipping !== sumPrice) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'جمع مبالغ سفارش هم‌خوان نیست.', { batchId });
  }

  const physicalGroupCount = publicGroups.filter((g) => g.groupKey !== DIGITAL_GROUP_KEY).length;
  const route = physicalGroupCount >= 2 ? 'Batch' : 'Cart';

  return {
    route,
    buyer,
    address,
    couponCode: couponResult.couponCode,
    quote: {
      couponCode: couponResult.couponCode,
      addressVersion: address.addressVersion ?? null,
      groups: publicGroups,
      totals: {
        originalTotalInNoor: sumOriginal,
        itemDiscountInNoor: sumItemDiscount,
        couponDiscountInNoor: sumCouponDiscount,
        shippingAmountInNoor: sumShipping,
        priceInNoor: sumPrice,
      },
    },
    detailGroups,
    internalGroupRows,
  };
}

async function preview(strapi, rawInput) {
  assertAllowedKeys(rawInput, 'preview');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId);
  const items = validateSelection(rawInput.items);
  const couponCode = normalizeCouponInput(rawInput.couponCode);

  let verifiedOriginIds = null;
  if (items.some((item) => item.type === 'product')) {
    try {
      if (byeMoneyOrigins.isByeMoneyAuthority()) {
        const originIds = await pricing.collectPhysicalOriginIds(strapi, items, { isMultiOrigin: true });
        verifiedOriginIds = await pricing.assertPhysicalOriginsActiveInByeMoney(originIds, { isMultiOrigin: true });
      }
    } catch (error) {
      if (error?.status === 503) {
        throw createBatchError(503, 'BATCH_UNAVAILABLE', error.message, { batchId: null });
      }
      throw mapPricingError(error, null);
    }
  }

  const priced = await groupAndPrice(strapi, {
    buyerExternalUserId,
    items,
    couponCode,
    isPreview: true,
    postexOutcomeByOrigin: new Map(),
    requirePreparedOutcome: false,
    batchId: null,
    verifiedOriginIds,
  });

  return {
    route: priced.route,
    quote: priced.quote,
  };
}

async function prepare(strapi, rawInput) {
  assertAllowedKeys(rawInput, 'prepare');
  const reservationSetId = normalizeUuid(rawInput.reservationSetId, 'شناسهٔ مجموعه رزرو');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId, reservationSetId);
  const items = validateSelection(rawInput.items, reservationSetId);
  const couponCode = normalizeCouponInput(rawInput.couponCode, reservationSetId);
  const requestedExpiresAt = normalizeExpiresAt(rawInput.expiresAtUtc, reservationSetId);
  const selectionFingerprint = JSON.stringify([buyerExternalUserId, items, couponCode]);

  // Pre-check idempotency and run Postex quotes OUTSIDE database locks.
  const preExisting = await strapi.db.connection(SETS_TABLE)
    .where({ reservation_set_id: reservationSetId })
    .first();
  if (preExisting) {
    if (preExisting.buyer_external_user_id !== buyerExternalUserId) {
      throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
    }
    const preSnapshot = parseJson(preExisting.snapshot);
    if (preSnapshot?.contractVersion === 'batch-facts-v1') {
      throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ مجموعه رزرو متعلق به قرارداد facts است و با مسیر legacy سازگار نیست.', {
        batchId: reservationSetId,
      });
    }
    if (preExisting.state === 'released') {
      throw createBatchError(409, 'BATCH_CONFLICT', 'این مجموعه رزرو قبلاً آزاد شده است.', { batchId: reservationSetId });
    }
    if (preExisting.fingerprint !== selectionFingerprint) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ رزرو با درخواست قبلی سازگار نیست.', { batchId: reservationSetId });
    }
    return preSnapshot;
  }

  let gate;
  try {
    gate = await pricing.multiOriginShippingGate(strapi, { buyerExternalUserId, couponCode }, items);
  } catch (error) {
    if (error?.reason === shipping.SHIPPING_CONFIG_ERROR && !error?.lineError) {
      throw createBatchError(409, 'ORIGIN_INVALID', 'مبدأ ارسال کالای فیزیکی معتبر نیست.', { batchId: reservationSetId });
    }
    throw mapPricingError(error, reservationSetId);
  }

  if (gate.route === 'Cart') {
    throw createBatchError(409, 'ROUTE_CHANGED', 'انتخاب فعلی دیگر چندمبدأیی نیست. لطفاً پیش‌نمایش سبد را دوباره دریافت کنید.', {
      batchId: reservationSetId,
    });
  }

  let verifiedOriginIds = null;
  if (items.some((item) => item.type === 'product')) {
    try {
      if (byeMoneyOrigins.isByeMoneyAuthority()) {
        const originIds = Array.isArray(gate.originIds) && gate.originIds.length > 0
          ? gate.originIds
          : await pricing.collectPhysicalOriginIds(strapi, items, { isMultiOrigin: true });
        verifiedOriginIds = await pricing.assertPhysicalOriginsActiveInByeMoney(originIds, { isMultiOrigin: true });
      }
    } catch (error) {
      if (error?.status === 503) {
        throw createBatchError(503, 'BATCH_UNAVAILABLE', error.message, { batchId: reservationSetId });
      }
      throw mapPricingError(error, reservationSetId);
    }
  }

  const postexOutcomeByOrigin = new Map();
  if (gate.callsPostex) {
    for (const groupGate of gate.quotedGroups) {
      let outcome;
      try {
        outcome = await pricing.quoteShippingOutcome(strapi, groupGate);
      } catch (error) {
        throw mapPricingError(error, reservationSetId, `${ORIGIN_GROUP_PREFIX}${groupGate.originId}`);
      }
      if (!shipping.isValidPostexOutcome(outcome)) {
        throw createBatchError(503, 'BATCH_UNAVAILABLE', 'مبلغ برآورد ارسال معتبر نیست.', { batchId: reservationSetId });
      }
      postexOutcomeByOrigin.set(groupGate.originId, outcome);
    }
  }

  return strapi.db.transaction(async ({ trx }) => {
    await lockSet(trx, reservationSetId);

    const existing = await trx(SETS_TABLE).where({ reservation_set_id: reservationSetId }).forUpdate().first();
    if (existing) {
      if (existing.buyer_external_user_id !== buyerExternalUserId) {
        throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
      }
      const existingSnapshot = parseJson(existing.snapshot);
      if (existingSnapshot?.contractVersion === 'batch-facts-v1') {
        throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ مجموعه رزرو متعلق به قرارداد facts است و با مسیر legacy سازگار نیست.', {
          batchId: reservationSetId,
        });
      }
      if (existing.state === 'released') {
        throw createBatchError(409, 'BATCH_CONFLICT', 'این مجموعه رزرو قبلاً آزاد شده است.', { batchId: reservationSetId });
      }
      if (existing.fingerprint !== selectionFingerprint) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ رزرو با درخواست قبلی سازگار نیست.', { batchId: reservationSetId });
      }
      return existingSnapshot;
    }

    const now = new Date();
    if (requestedExpiresAt.getTime() <= now.getTime()) {
      throw createBatchError(409, 'RESERVATION_EXPIRED', 'زمان انقضای درخواستی سپری شده است.', { batchId: reservationSetId });
    }

    let buyer;
    let address;
    try {
      buyer = await pricing.buyerProfile(strapi, buyerExternalUserId);
      address = pricing.addressOf(buyer, items, false);
    } catch (error) {
      throw mapPricingError(error, reservationSetId);
    }

    if (gate.fingerprint) {
      let lockedFingerprint;
      try {
        lockedFingerprint = await pricing.multiOriginFingerprint(
          strapi,
          { buyerExternalUserId, couponCode },
          items,
          address,
        );
      } catch (error) {
        if (error?.reason === shipping.SHIPPING_CONFIG_ERROR && !error?.lineError) {
          throw createBatchError(409, 'ORIGIN_INVALID', 'مبدأ ارسال کالای فیزیکی معتبر نیست.', { batchId: reservationSetId });
        }
        throw mapPricingError(error, reservationSetId);
      }
      if (lockedFingerprint !== gate.fingerprint) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'قیمت یا مشخصات ارسال سبد تغییر کرده است. دوباره تلاش کنید.', {
          batchId: reservationSetId,
        });
      }
    }

    // Lock coupon first, then ALL physical products across all origins in sorted order (deadlock-free).
    if (couponCode) {
      await lockCoupon(strapi, trx, couponCode);
    }
    const allPhysicalItems = items
      .filter((item) => item.type === 'product')
      .sort((left, right) => (left.externalId < right.externalId ? -1 : left.externalId > right.externalId ? 1 : 0));
    if (allPhysicalItems.length > 0) {
      await stock.lockProducts(trx, allPhysicalItems);
    }

    const priced = await groupAndPrice(strapi, {
      buyerExternalUserId,
      items,
      couponCode,
      isPreview: false,
      postexOutcomeByOrigin,
      requirePreparedOutcome: true,
      batchId: reservationSetId,
      verifiedOriginIds,
    });

    if (priced.internalGroupRows.length === 0) {
      throw createBatchError(400, 'BATCH_INVALID', 'هیچ قلم معتبری در سبد یافت نشد.', { batchId: reservationSetId });
    }
    if (priced.route !== 'Batch') {
      throw createBatchError(409, 'ROUTE_CHANGED', 'انتخاب فعلی دیگر چندمبدأیی نیست. لطفاً پیش‌نمایش سبد را دوباره دریافت کنید.', {
        batchId: reservationSetId,
      });
    }

    const hasPhysical = allPhysicalItems.length > 0;
    const maxExpiryMs = Math.min(requestedExpiresAt.getTime(), now.getTime() + stock.RESERVATION_TTL_MS);
    let effectiveExpiryMs = maxExpiryMs;

    const quoteVersion = randomUUID();
    const cartRepo = strapi.db.query(CART_UID);
    const details = [];
    const memberRows = [];

    for (let i = 0; i < priced.internalGroupRows.length; i += 1) {
      const groupRow = priced.internalGroupRows[i];
      const detail = priced.detailGroups[i];
      const reservationId = randomUUID();

      if (!groupRow.isDigital && groupRow.physicalItems.length > 0) {
        let reservation;
        try {
          reservation = await stock.reserve(strapi, trx, reservationId, groupRow.physicalItems);
        } catch (error) {
          throw mapPricingError(error, reservationSetId, groupRow.groupKey);
        }
        const stockExpiryMs = new Date(reservation.expires_at).getTime();
        if (Number.isFinite(stockExpiryMs)) {
          effectiveExpiryMs = Math.min(effectiveExpiryMs, stockExpiryMs);
        }
      }

      const memberSnapshot = {
        cartId: reservationId,
        reservationId,
        reservationSetId,
        groupKey: groupRow.groupKey,
        buyerExternalUserId: buyer.documentId,
        contractVersion: 'physical-v1',
        couponCode: priced.couponCode,
        items: groupRow.snapshotItems,
        originalTotalInNoor: groupRow.originalTotalInNoor,
        itemDiscountInNoor: groupRow.itemDiscountInNoor,
        couponDiscountInNoor: groupRow.couponDiscountInNoor,
        shippingAmountInNoor: groupRow.shippingAmountInNoor,
        packagingAmountInNoor: groupRow.packagingAmountInNoor,
        estimatedCarrierCostIrr: groupRow.estimatedCarrierCostIrr,
        requestPostexPackaging: groupRow.requestPostexPackaging,
        shippingRuleLabel: groupRow.shippingRuleLabel,
        shippingOriginId: groupRow.originId,
        shippingOriginLabel: groupRow.originLabel,
        shippingOriginCityId: groupRow.originCityId,
        addressSnapshot: groupRow.isDigital ? null : address.addressSnapshot,
        addressVersion: groupRow.isDigital ? null : address.addressVersion,
        priceInNoor: groupRow.priceInNoor,
        expiresAtUtc: new Date(effectiveExpiryMs).toISOString(),
      };

      // Coupon ownership stays strictly on checkout_reservation_sets; member cart couponCode is null.
      await cartRepo.create({
        data: {
          cartId: reservationId,
          buyerExternalUserId: buyer.documentId,
          fingerprint: JSON.stringify([reservationSetId, groupRow.groupKey, groupRow.snapshotItems.map((s) => [s.type, s.externalId, s.quantity])]),
          couponCode: null,
          snapshot: memberSnapshot,
          state: 'reserved',
        },
      });

      memberRows.push({
        reservation_id: reservationId,
        reservation_set_id: reservationSetId,
        group_key: groupRow.groupKey,
        is_digital: groupRow.isDigital,
      });

      details.push({
        groupKey: detail.groupKey,
        reservationId,
        shippingOriginCityId: detail.shippingOriginCityId,
        packagingAmountInNoor: detail.packagingAmountInNoor,
        estimatedCarrierCostIrr: detail.estimatedCarrierCostIrr,
        requestPostexPackaging: detail.requestPostexPackaging,
        lines: detail.lines,
      });
    }

    if (priced.couponCode) {
      await consumeCouponInTrx(strapi, trx, priced.couponCode, reservationSetId);
    }

    const expiresAtUtc = new Date(effectiveExpiryMs).toISOString();
    const reservedResponse = {
      reservationSetId,
      buyerExternalUserId: buyer.documentId,
      state: 'reserved',
      quoteVersion,
      expiresAtUtc,
      quote: priced.quote,
      shippingAddress: hasPhysical ? address.addressSnapshot : null,
      details,
    };

    await trx(SETS_TABLE).insert({
      reservation_set_id: reservationSetId,
      buyer_external_user_id: buyer.documentId,
      fingerprint: selectionFingerprint,
      state: 'reserved',
      quote_version: quoteVersion,
      coupon_code: priced.couponCode,
      coupon_consumed: Boolean(priced.couponCode),
      expires_at: new Date(effectiveExpiryMs),
      snapshot: JSON.stringify(reservedResponse),
      commit_fingerprint: null,
      created_at: now,
      updated_at: now,
    });

    await trx(MEMBERS_TABLE).insert(memberRows);

    return reservedResponse;
  });
}

function extractBatchGroups(snapshot) {
  if (snapshot?.contractVersion === 'batch-facts-v1') {
    return (Array.isArray(snapshot.groups) ? snapshot.groups : []).map((group) => ({
      groupKey: group.groupKey,
      reservationId: group.reservationId ?? null,
      shippingOriginId: group.shippingOriginId ?? null,
      items: Array.isArray(group.items) ? group.items : [],
    }));
  }
  const detailsByKey = new Map((snapshot?.details || []).map((d) => [d.groupKey, d]));
  return (Array.isArray(snapshot?.quote?.groups) ? snapshot.quote.groups : []).map((group) => ({
    groupKey: group.groupKey,
    reservationId: detailsByKey.get(group.groupKey)?.reservationId ?? null,
    shippingOriginId: group.shippingOriginId ?? null,
    items: Array.isArray(group.items) ? group.items : [],
  }));
}

// همهٔ گروه‌ها یک تراکنش‌اند؛ قفل محصولات باید مستقل از ترتیب مبدأ و UUID رزرو باشد.
async function lockGroupProducts(trx, groups) {
  const ids = [...new Set(groups.flatMap((group) => group.items)
    .filter((item) => item.type === 'product')
    .map((item) => item.externalId))].sort();
  await stock.lockProducts(trx, ids.map((externalId) => ({ externalId })));
}

async function check(strapi, rawInput) {
  assertAllowedKeys(rawInput, 'check');
  const reservationSetId = normalizeUuid(rawInput.reservationSetId, 'شناسهٔ مجموعه رزرو');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId, reservationSetId);
  const quoteVersion = normalizeUuid(rawInput.quoteVersion, 'نسخهٔ پیشنهاد', reservationSetId);

  return strapi.db.transaction(async ({ trx }) => {
    await lockSet(trx, reservationSetId);
    const setRow = await trx(SETS_TABLE).where({ reservation_set_id: reservationSetId }).forUpdate().first();
    if (!setRow || setRow.buyer_external_user_id !== buyerExternalUserId) {
      throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
    }
    if (setRow.state !== 'reserved') {
      throw createBatchError(409, 'BATCH_CONFLICT', 'مجموعه رزرو در وضعیت فعال نیست.', { batchId: reservationSetId });
    }
    if (setRow.quote_version !== quoteVersion) {
      throw createBatchError(409, 'QUOTE_CHANGED', 'نسخهٔ پیشنهاد با رزرو ثبت‌شده مطابقت ندارد.', { batchId: reservationSetId });
    }

    const snapshot = parseJson(setRow.snapshot);
    const isBatchFacts = snapshot?.contractVersion === 'batch-facts-v1';
    if (isBatchFacts && snapshot.expiresAtUtc) {
      const expiresAtMs = new Date(snapshot.expiresAtUtc).getTime();
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
        throw createBatchError(409, 'RESERVATION_EXPIRED', 'مهلت رزرو مجموعه به پایان رسیده است.', { batchId: reservationSetId });
      }
    }

    let buyer;
    try {
      buyer = await pricing.buyerProfile(strapi, buyerExternalUserId);
    } catch (error) {
      throw mapPricingError(error, reservationSetId);
    }

    const normalizeOrigin = isBatchFacts
      ? require('./checkoutFactsService').normalizeFactsOrigin
      : shippingOrigins.normalizeOrigin;

    // Re-check deliverability, origin, parcel validity, ownership, and reservation state
    // WITHOUT re-evaluating coupon or decrementing stock again.
    const groups = extractBatchGroups(snapshot);
    if (groups.length === 0) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'اطلاعات گروه‌های رزرو ناقص است.', { batchId: reservationSetId });
    }
    await lockGroupProducts(trx, groups);
    for (const group of groups) {
      if (!group?.reservationId) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'اطلاعات رزرو گروه ناقص است.', { batchId: reservationSetId });
      }
      const isDigital = group.groupKey === DIGITAL_GROUP_KEY;

      for (const line of group.items || []) {
        if (line.type === 'product') {
          let record;
          try {
            record = await stock.assertPublished(strapi, { externalId: line.externalId, type: 'product', quantity: line.quantity });
          } catch (error) {
            throw mapPricingError(error, reservationSetId, group.groupKey);
          }
          const origin = normalizeOrigin(record.shippingOrigin);
          if (!origin || origin.originId !== group.shippingOriginId) {
            throw createBatchError(409, 'ORIGIN_INVALID', 'مبدأ ارسال کالا تغییر کرده یا نامعتبر است.', {
              batchId: reservationSetId,
              lines: [{ type: 'product', externalId: line.externalId, groupKey: group.groupKey, reason: 'ORIGIN_INVALID' }],
            });
          }
          if ((record.parentDocumentId || null) !== (line.parentExternalId || null)) {
            throw createBatchError(409, 'ITEM_UNAVAILABLE', 'هویت کالا تغییر کرده است.', {
              batchId: reservationSetId,
              lines: [{ type: 'product', externalId: line.externalId, groupKey: group.groupKey, reason: 'SALE_STOPPED' }],
            });
          }
          try {
            shipping.requireProductParcelOrConflict({ externalId: line.externalId, type: 'product', quantity: line.quantity }, record);
          } catch (error) {
            throw mapPricingError(error, reservationSetId, group.groupKey);
          }
        } else {
          try {
            const resolved = await resolveItem(strapi, line.externalId, { missingStatus: 409 });
            if (resolved.type !== line.type || (resolved.parentExternalId || null) !== (line.parentExternalId || null)) {
              stock.lineFailure(line, 'SALE_STOPPED');
            }
            await assertOwnership(strapi, buyer, resolved);
          } catch (error) {
            throw mapPricingError(error, reservationSetId, group.groupKey);
          }
        }
      }

      if (!isDigital) {
        try {
          await stock.transition(strapi, trx, group.reservationId, 'check');
        } catch (error) {
          throw mapPricingError(error, reservationSetId, group.groupKey);
        }
      }
    }

    return {
      reservationSetId,
      state: 'reserved',
      quoteVersion: setRow.quote_version,
      expiresAtUtc: snapshot.expiresAtUtc,
    };
  });
}

function validateCommitGroups(snapshot, rawGroups, batchId) {
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
    throw createBatchError(400, 'BATCH_INVALID', 'فهرست گروه‌های تثبیت الزامی است.', { batchId });
  }
  const snapshotGroups = extractBatchGroups(snapshot);
  if (snapshotGroups.length === 0 || rawGroups.length !== snapshotGroups.length) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'تعداد گروه‌ها با رزرو مطابقت ندارد.', { batchId });
  }

  const expectedByKey = new Map();
  for (const group of snapshotGroups) {
    if (!group.reservationId) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'اطلاعات رزرو گروه ناقص است.', { batchId });
    }
    expectedByKey.set(group.groupKey, {
      reservationId: group.reservationId,
      items: group.items || [],
    });
  }

  const seenGroupKeys = new Set();
  const seenReservationIds = new Set();
  const seenCartIds = new Set();
  const seenPurchaseIds = new Set();
  const normalizedGroups = [];

  for (const rawGroup of rawGroups) {
    if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
      throw createBatchError(400, 'BATCH_INVALID', 'ساختار گروه تثبیت معتبر نیست.', { batchId });
    }
    const groupKey = typeof rawGroup.groupKey === 'string' ? rawGroup.groupKey.trim() : '';
    const reservationId = normalizeUuid(rawGroup.reservationId, 'شناسهٔ رزرو گروه', batchId);
    const cartId = normalizeUuid(rawGroup.cartId, 'شناسهٔ سفارش گروه', batchId);
    const expected = expectedByKey.get(groupKey);
    if (!expected || seenGroupKeys.has(groupKey) || seenReservationIds.has(reservationId)) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'گروه یا شناسهٔ رزرو نامعتبر یا تکراری است.', { batchId });
    }
    if (seenCartIds.has(cartId)) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ سفارش گروه تکراری است.', { batchId });
    }
    if (expected.reservationId.toLowerCase() !== reservationId) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ رزرو با گروه مطابقت ندارد.', { batchId });
    }
    if (!Array.isArray(rawGroup.purchaseIds) || rawGroup.purchaseIds.length !== expected.items.length) {
      throw createBatchError(400, 'BATCH_INVALID', 'تعداد شناسه‌های خرید با اقلام گروه مطابقت ندارد.', { batchId });
    }
    const purchaseIds = rawGroup.purchaseIds.map((pid) => {
      const normalized = normalizeUuid(pid, 'شناسهٔ خرید', batchId);
      if (seenPurchaseIds.has(normalized)) {
        throw createBatchError(400, 'BATCH_INVALID', 'شناسهٔ خرید تکراری مجاز نیست.', { batchId });
      }
      seenPurchaseIds.add(normalized);
      return normalized;
    });

    seenGroupKeys.add(groupKey);
    seenReservationIds.add(reservationId);
    seenCartIds.add(cartId);
    normalizedGroups.push({
      groupKey,
      reservationId: expected.reservationId,
      cartId,
      purchaseIds,
      items: expected.items,
      isDigital: groupKey === DIGITAL_GROUP_KEY,
    });
  }

  return normalizedGroups.sort((left, right) => (left.groupKey < right.groupKey ? -1 : left.groupKey > right.groupKey ? 1 : 0));
}

async function commit(strapi, rawInput) {
  assertAllowedKeys(rawInput, 'commit');
  const reservationSetId = normalizeUuid(rawInput.reservationSetId, 'شناسهٔ مجموعه رزرو');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId, reservationSetId);
  const quoteVersion = normalizeUuid(rawInput.quoteVersion, 'نسخهٔ پیشنهاد', reservationSetId);

  const notificationsToSend = [];
  const response = await strapi.db.transaction(async ({ trx }) => {
    await lockSet(trx, reservationSetId);
    const setRow = await trx(SETS_TABLE).where({ reservation_set_id: reservationSetId }).forUpdate().first();
    if (!setRow || setRow.buyer_external_user_id !== buyerExternalUserId) {
      throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
    }
    if (setRow.state === 'released') {
      throw createBatchError(409, 'BATCH_CONFLICT', 'رزرو آزادشده قابل تثبیت نیست.', { batchId: reservationSetId });
    }
    if (setRow.quote_version !== quoteVersion) {
      throw createBatchError(409, 'QUOTE_CHANGED', 'نسخهٔ پیشنهاد با رزرو ثبت‌شده مطابقت ندارد.', { batchId: reservationSetId });
    }

    const snapshot = parseJson(setRow.snapshot);
    const normalizedGroups = validateCommitGroups(snapshot, rawInput.groups, reservationSetId);
    const commitFingerprint = JSON.stringify({
      quoteVersion,
      groups: normalizedGroups.map((g) => ({
        groupKey: g.groupKey,
        reservationId: g.reservationId,
        cartId: g.cartId,
        purchaseIds: g.purchaseIds,
      })),
    });

    if (setRow.state === 'committed') {
      if (setRow.commit_fingerprint !== commitFingerprint) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'شناسه‌های خرید با تثبیت قبلی متفاوت‌اند.', { batchId: reservationSetId });
      }
      return { reservationSetId, state: 'committed' };
    }

    // Valid commit is accepted even after expiresAtUtc (D21).
    await stock.lock(trx, BUYER_LOCK, buyerExternalUserId);

    const parentIds = [
      ...new Set(
        normalizedGroups
          .flatMap((g) => g.items)
          .filter((item) => item.type !== 'product')
          .map((item) => item.parentExternalId || item.externalId),
      ),
    ].sort();
    for (const parentId of parentIds) {
      await stock.lock(trx, COURSE_LOCK, parentId);
    }

    const cartRepo = strapi.db.query(CART_UID);
    const groupsByReservation = [...normalizedGroups].sort((left, right) => (
      left.reservationId < right.reservationId ? -1 : left.reservationId > right.reservationId ? 1 : 0
    ));
    for (const group of groupsByReservation) {
      await stock.lock(trx, CART_LOCK, group.reservationId);
    }
    await lockGroupProducts(trx, normalizedGroups);

    for (const group of normalizedGroups) {
      const cart = await cartRepo.findOne({ where: { cartId: group.reservationId } });
      if (!cart || cart.buyerExternalUserId !== buyerExternalUserId) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'رکورد رزرو عضو یافت نشد.', { batchId: reservationSetId });
      }
      if (!group.isDigital) {
        try {
          await stock.transition(strapi, trx, group.reservationId, 'commit');
        } catch (error) {
          throw mapPricingError(error, reservationSetId, group.groupKey);
        }
      }
      for (let idx = 0; idx < group.items.length; idx += 1) {
        const item = group.items[idx];
        if (item.type === 'product') {
          continue;
        }
        const result = await confirmPurchase(
          {
            purchaseId: group.purchaseIds[idx],
            buyerExternalUserId,
            item: {
              externalId: item.externalId,
              type: item.type,
              parentExternalId: item.parentExternalId || null,
            },
          },
          { strapiInstance: strapi },
        );
        if (result.httpStatus !== 200) {
          throw createBatchError(result.httpStatus, 'BATCH_CONFLICT', result.response?.message || 'خطا در ثبت دسترسی دیجیتال.', {
            batchId: reservationSetId,
          });
        }
      }
      await cartRepo.update({
        where: { id: cart.id },
        data: { state: 'committed', purchaseIds: group.purchaseIds },
      });
      notificationsToSend.push({
        cartId: group.cartId,
        buyerExternalUserId,
        items: group.items,
      });
    }

    await pruneCommittedItemsFromUserCartData(
      strapi,
      buyerExternalUserId,
      normalizedGroups.flatMap((group) => group.items || []),
      { trx, subtractQuantity: true },
    );

    await trx(SETS_TABLE)
      .where({ reservation_set_id: reservationSetId })
      .update({
        state: 'committed',
        commit_fingerprint: commitFingerprint,
        updated_at: new Date(),
      });

    return { reservationSetId, state: 'committed' };
  });

  if (typeof strapi.service === 'function') {
    for (const payload of notificationsToSend) {
      try {
        await strapi.service('api::notification.notification')?.notifyByeMoneyCartCommitted(payload);
      } catch (err) {
        strapi.log?.error?.(`[CartReservation Notification] Failed: ${err?.message || err}`);
      }
    }
  }

  return response;
}

async function release(strapi, rawInput) {
  assertAllowedKeys(rawInput, 'release');
  const reservationSetId = normalizeUuid(rawInput.reservationSetId, 'شناسهٔ مجموعه رزرو');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId, reservationSetId);

  return strapi.db.transaction(async ({ trx }) => {
    await lockSet(trx, reservationSetId);
    const setRow = await trx(SETS_TABLE).where({ reservation_set_id: reservationSetId }).forUpdate().first();
    const now = new Date();

    if (!setRow) {
      // Pre-prepare release creates a durable tombstone so late prepare cannot resurrect the reservation.
      await trx(SETS_TABLE).insert({
        reservation_set_id: reservationSetId,
        buyer_external_user_id: buyerExternalUserId,
        fingerprint: null,
        state: 'released',
        quote_version: null,
        coupon_code: null,
        coupon_consumed: false,
        expires_at: null,
        snapshot: null,
        commit_fingerprint: null,
        created_at: now,
        updated_at: now,
      });
      return { reservationSetId, state: 'released' };
    }

    if (setRow.buyer_external_user_id !== buyerExternalUserId) {
      throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
    }
    if (setRow.state === 'committed') {
      throw createBatchError(409, 'BATCH_CONFLICT', 'خرید پرداخت‌شده قابل آزادسازی نیست.', { batchId: reservationSetId });
    }
    if (setRow.state === 'released') {
      return { reservationSetId, state: 'released' };
    }

    if (setRow.coupon_consumed && setRow.coupon_code) {
      await releaseCouponInTrx(strapi, trx, setRow.coupon_code, reservationSetId);
    }

    const members = await trx(MEMBERS_TABLE)
      .where({ reservation_set_id: reservationSetId })
      .orderBy('reservation_id', 'asc');
    const cartRepo = strapi.db.query(CART_UID);

    for (const member of members) {
      await stock.lock(trx, CART_LOCK, member.reservation_id);
    }
    await lockGroupProducts(trx, extractBatchGroups(parseJson(setRow.snapshot)));
    for (const member of members) {
      if (!member.is_digital) {
        try {
          await stock.transition(strapi, trx, member.reservation_id, 'release');
        } catch (error) {
          throw mapPricingError(error, reservationSetId, member.group_key);
        }
      }
      const cart = await cartRepo.findOne({ where: { cartId: member.reservation_id } });
      if (cart && cart.state !== 'released') {
        await cartRepo.update({ where: { id: cart.id }, data: { state: 'released' } });
      }
    }

    await trx(SETS_TABLE)
      .where({ reservation_set_id: reservationSetId })
      .update({
        state: 'released',
        coupon_consumed: false,
        updated_at: now,
      });

    return { reservationSetId, state: 'released' };
  });
}

module.exports = {
  SETS_TABLE,
  MEMBERS_TABLE,
  RESERVATION_SET_LOCK,
  preview,
  prepare,
  check,
  commit,
  release,
  createBatchError,
  lockSet,
  parseJson,
  lockCoupon,
  consumeCouponInTrx,
  releaseCouponInTrx,
};
