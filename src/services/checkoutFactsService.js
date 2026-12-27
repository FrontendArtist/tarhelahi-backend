'use strict';

const { randomUUID } = require('node:crypto');
const pricing = require('./physicalCartQuote');
const shipping = require('./cartShipping');
const stock = require('./stockReservation');
const { resolveItem, assertOwnership } = require('./chapterCatalog');
const { confirmPurchase } = require('./byeMoneyPurchaseService');
const { pruneCommittedItemsFromUserCartData } = require('./cartDataPruner');
const {
  SETS_TABLE,
  MEMBERS_TABLE,
  createBatchError,
  lockSet,
  parseJson,
  lockCoupon,
  consumeCouponInTrx,
  releaseCouponInTrx,
} = require('./cartReservationService');

const CART_UID = 'api::byemoney-cart.byemoney-cart';
const CART_LOCK = 1869767795;
const BUYER_LOCK = 1869767796;
const COURSE_LOCK = 1869767799;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FACTS_CONTRACT_VERSION = 'facts-v1';
const FACTS_SHIPPING_OWNER = 'byemoney';
const BATCH_FACTS_CONTRACT_VERSION = 'batch-facts-v1';
const ORIGIN_GROUP_PREFIX = 'origin:';
const DIGITAL_GROUP_KEY = 'digital';

const ALLOWED_PREVIEW_KEYS = new Set(['buyerExternalUserId', 'items', 'couponCode']);
const ALLOWED_PREPARE_CART_KEYS = new Set(['cartId', 'buyerExternalUserId', 'items', 'couponCode', 'expiresAtUtc']);
const ALLOWED_PREPARE_RESERVATION_KEYS = new Set(['reservationSetId', 'buyerExternalUserId', 'items', 'couponCode', 'expiresAtUtc']);
const ALLOWED_ITEM_KEYS = new Set(['type', 'externalId', 'quantity']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label, batchId = null) {
  if (!isPlainObject(obj)) {
    throw createBatchError(400, 'BATCH_INVALID', `${label} معتبر نیست.`, { batchId });
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw createBatchError(400, 'BATCH_INVALID', `فیلد غیرمجاز در درخواست: ${key}`, { batchId });
    }
  }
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

function assertSafeMoney(value, batchId = null) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'مبلغ محاسبه‌شده معتبر نیست.', { batchId });
  }
  return value;
}

function mapFactsError(error, batchId = null, groupKey = null) {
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
  return createBatchError(error?.status || 409, 'BATCH_CONFLICT', error?.message || 'تعارض در دریافت اطلاعات سبد.', { batchId, lines: lineEntry });
}

function validateItemsArray(rawItems, batchId = null) {
  if (!Array.isArray(rawItems)) {
    throw createBatchError(400, 'BATCH_INVALID', 'اقلام سبد معتبر نیستند.', { batchId });
  }
  for (const rawItem of rawItems) {
    assertAllowedKeys(rawItem, ALLOWED_ITEM_KEYS, 'ردیف سبد', batchId);
  }
  try {
    return pricing.selection({ items: rawItems }, { rejectNumericProductId: true });
  } catch (error) {
    throw mapFactsError(error, batchId);
  }
}

function validatePreviewInput(rawInput) {
  assertAllowedKeys(rawInput, ALLOWED_PREVIEW_KEYS, 'بدنهٔ درخواست');
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId);
  const items = validateItemsArray(rawInput.items);
  const couponCode = normalizeCouponInput(rawInput.couponCode);
  return { buyerExternalUserId, items, couponCode };
}

/**
 * اعتبارسنجی مبدأ ارسال برای مسیر facts بدون وابستگی به city.externalId استرپی.
 */
function normalizeFactsOrigin(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const originId = typeof raw.originId === 'string' ? raw.originId.trim() : '';
  if (!originId) {
    return null;
  }
  const displayName = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim()
    : originId;
  return { originId, displayName };
}

/**
 * دریافت کد شهر مقصد از cityLink.externalId روی آدرس خریدار.
 */
function readDestinationCityCode(buyer) {
  const raw = buyer?.address?.cityLink?.externalId;
  if (raw == null || raw === '') {
    return null;
  }
  const code = Number(raw);
  if (!Number.isSafeInteger(code) || code < 1) {
    return null;
  }
  return String(code);
}

/**
 * آماده‌سازی آدرس برای مسیر facts.
 * در preview، نبود cityLink یا ناقص بودن فیلدهای پروفایل خطا نمی‌دهد.
 */
function resolveFactsAddress(buyer, items, { isPreview = false } = {}) {
  const hasPhysical = items.some((item) => item.type === 'product');
  if (!hasPhysical) {
    return {
      addressSnapshot: null,
      addressVersion: null,
      destinationCityCode: null,
      isAddressComplete: true,
    };
  }
  if (buyer?.is_foreigner === true) {
    pricing.addressOf(buyer, items, isPreview);
  }
  const link = buyer?.address?.cityLink;
  const cityDocumentId = typeof link?.documentId === 'string' ? link.documentId.trim() : '';
  const linkedProvince = typeof link?.province?.name === 'string' ? link.province.name.trim() : '';
  const linkedCity = typeof link?.name === 'string' ? link.name.trim() : '';
  const hasValidCityLink = Boolean(cityDocumentId && linkedProvince && linkedCity);

  if (!hasValidCityLink && isPreview) {
    return {
      addressSnapshot: null,
      addressVersion: null,
      destinationCityCode: null,
      isAddressComplete: false,
    };
  }

  const address = pricing.addressOf(buyer, items, isPreview);
  const destinationCityCode = readDestinationCityCode(buyer);
  if (!isPreview && !destinationCityCode) {
    pricing.invalid('کد شهر مقصد برای ارسال کالا معتبر نیست.');
  }
  return {
    ...address,
    destinationCityCode,
  };
}

/**
 * اعتبارسنجی سخت‌گیرانهٔ هزینهٔ تأمین و ارز آن (فقط IRR یا تهی).
 */
function readStrictSupplyCost(record, item, { batchId = null, groupKey = null } = {}) {
  const rawAmount = record?.purchasePrice;
  if (rawAmount == null || String(rawAmount).trim() === '') {
    return { unitSupplyCostAmount: null, unitSupplyCostCurrency: null };
  }
  const parsedAmount = Number(rawAmount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'هزینهٔ تأمین کالا معتبر نیست.', {
      batchId,
      lines: [{ type: item.type, externalId: item.externalId, groupKey, reason: 'INVALID_SUPPLY_COST' }],
    });
  }
  const rawCurrency = record?.purchasePriceCurrency;
  const currency = rawCurrency == null || String(rawCurrency).trim() === ''
    ? 'IRR'
    : String(rawCurrency).trim();
  if (currency !== 'IRR') {
    throw createBatchError(409, 'BATCH_CONFLICT', 'ارز هزینهٔ تأمین کالا باید IRR باشد.', {
      batchId,
      lines: [{ type: item.type, externalId: item.externalId, groupKey, reason: 'INVALID_SUPPLY_COST_CURRENCY' }],
    });
  }
  return { unitSupplyCostAmount: parsedAmount, unitSupplyCostCurrency: 'IRR' };
}

function buildRawParcelFacts(row) {
  if (row.type !== 'product' || !row.parcelFactors) {
    return null;
  }
  return {
    weightGrams: row.parcelFactors.weightGrams,
    lengthCm: row.parcelFactors.lengthCm,
    widthCm: row.parcelFactors.widthCm,
    heightCm: row.parcelFactors.heightCm,
    isFragile: row.parcelFactors.isFragile === true,
    boxTypeId: row.parcelFactors.boxTypeId,
  };
}

/**
 * منطق مشترک جمع‌آوری facts برای preview (B1) و مسیرهای prepare داخل تراکنش (B2/B3).
 * مطلقاً shipping_setting، Postex، بازگشت به ByeMoney، تنظیمات منطقه، رزرو موجودی یا مصرف کوپن ندارد.
 */
async function collectCheckoutFacts(
  strapi,
  {
    buyerExternalUserId,
    items,
    couponCode = null,
    isPreview = false,
    buyer = null,
    address = null,
    batchId = null,
    checkStock = true,
    expectedRoute = null,
  },
) {
  let resolvedBuyer = buyer;
  let resolvedAddress = address;
  try {
    if (!resolvedBuyer) {
      resolvedBuyer = await pricing.buyerProfile(strapi, buyerExternalUserId);
    }
    if (!resolvedAddress) {
      resolvedAddress = resolveFactsAddress(resolvedBuyer, items, { isPreview });
    }
  } catch (error) {
    throw mapFactsError(error, batchId);
  }

  const physicalGroupsMap = new Map();
  const digitalEntries = [];
  const allCouponEntries = [];

  for (const item of items) {
    let line;
    try {
      line = await shipping.bindContext(
        {
          strapi,
          userId: resolvedBuyer.documentId,
          productIds: item.type === 'product' ? [item.externalId] : [],
          itemIds: [item.externalId],
        },
        () => pricing.resolveCatalogLine(strapi, item, resolvedBuyer, {
          checkStock,
          requireOrigin: false,
          requireParcel: item.type === 'product',
        }),
      );
    } catch (error) {
      throw mapFactsError(error, batchId, item.type === 'product' ? null : DIGITAL_GROUP_KEY);
    }

    if (item.type === 'product') {
      const origin = normalizeFactsOrigin(line.record?.shippingOrigin);
      if (!origin) {
        throw createBatchError(409, 'ORIGIN_INVALID', 'مبدأ ارسال کالای فیزیکی معتبر نیست.', {
          batchId,
          lines: [{ type: item.type, externalId: item.externalId, groupKey: null, reason: 'ORIGIN_INVALID' }],
        });
      }
      const groupKey = `${ORIGIN_GROUP_PREFIX}${origin.originId}`;
      const supplyCost = readStrictSupplyCost(line.record, item, { batchId, groupKey });
      if (!physicalGroupsMap.has(groupKey)) {
        physicalGroupsMap.set(groupKey, {
          groupKey,
          isDigital: false,
          originId: origin.originId,
          originLabel: origin.displayName,
          entries: [],
        });
      }
      const entry = { row: line.row, couponItem: line.couponItem, supplyCost, groupKey };
      physicalGroupsMap.get(groupKey).entries.push(entry);
      allCouponEntries.push(entry);
    } else {
      const entry = {
        row: line.row,
        couponItem: line.couponItem,
        supplyCost: { unitSupplyCostAmount: null, unitSupplyCostCurrency: null },
        groupKey: DIGITAL_GROUP_KEY,
      };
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
      entries: digitalEntries,
    });
  }

  const route = physicalGroupsMap.size >= 2 ? 'Batch' : 'Cart';
  if (expectedRoute && route !== expectedRoute) {
    if (expectedRoute === 'Cart') {
      throw createCartError(409, 'CART_CONFLICT', 'اقلام فیزیکی سبد از بیش از یک مبدأ ارسال هستند و باید از مسیر رزرو گروهی استفاده شود.', {
        reason: 'MULTIPLE_ORIGINS',
      });
    }
    throw createBatchError(409, 'ROUTE_CHANGED', 'انتخاب فعلی دیگر چندمبدأیی نیست. لطفاً پیش‌نمایش سبد را دوباره دریافت کنید.', { batchId });
  }

  // هویت خرید در بای‌مانی در هر سفارش بر اساس externalId است، نه نوع قلم.
  const orderEntries = route === 'Cart'
    ? [allCouponEntries]
    : orderedGroups.map((group) => group.entries);
  for (const entries of orderEntries) {
    const ids = new Set();
    const courseIds = new Set(entries.filter(({ row }) => row.type === 'course').map(({ row }) => row.externalId));
    for (const { row, groupKey } of entries) {
      if (ids.has(row.externalId) || (row.type === 'course_chapter' && courseIds.has(row.parentExternalId))) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'اقلام انتخاب‌شده دارای هویت خرید مشترک یا تداخل دوره و فصل هستند.', {
          batchId,
          lines: [{ type: row.type, externalId: row.externalId, groupKey, reason: 'OVERLAPPING_ITEMS' }],
        });
      }
      ids.add(row.externalId);
    }
  }

  // Coupon is validated ONCE on the sorted union of all items (deterministic ordinal order by type, externalId).
  const sortedCouponEntries = [...allCouponEntries].sort((left, right) => pricing.compareItems(left.row, right.row));
  const couponItems = sortedCouponEntries.map((entry) => entry.couponItem);
  const subtotalAfterCatalog = sortedCouponEntries.reduce(
    (sum, entry) => assertSafeMoney(sum + assertSafeMoney(entry.row.discountedUnitPriceInNoor * entry.row.quantity, batchId), batchId),
    0,
  );

  let couponResult;
  try {
    couponResult = await pricing.validateCouponOnce(strapi, couponCode, couponItems, subtotalAfterCatalog);
  } catch (error) {
    throw mapFactsError(error, batchId);
  }
  if (!couponResult.valid) {
    throw createBatchError(409, 'COUPON_INVALID', couponResult.message, { batchId });
  }

  const discountByEntry = new Map();
  for (let idx = 0; idx < sortedCouponEntries.length; idx += 1) {
    discountByEntry.set(sortedCouponEntries[idx], couponResult.discountsByIndex.get(idx) || 0);
  }

  const groups = [];
  let sumOriginal = 0;
  let sumItemDiscount = 0;
  let sumCouponDiscount = 0;
  let sumNetTotal = 0;

  for (const group of orderedGroups) {
    let groupOriginal = 0;
    let groupItemDiscount = 0;
    let groupCouponDiscount = 0;
    let groupNetTotal = 0;
    const factLines = [];

    const orderedEntries = [...group.entries].sort((left, right) => pricing.compareItems(left.row, right.row));
    for (const entry of orderedEntries) {
      const { row, supplyCost } = entry;
      const lineOriginal = assertSafeMoney(row.lineTotalInNoor, batchId);
      const lineItemDiscount = assertSafeMoney((row.unitPriceInNoor - row.discountedUnitPriceInNoor) * row.quantity, batchId);
      const lineNetBeforeCoupon = assertSafeMoney(lineOriginal - lineItemDiscount, batchId);
      const lineCouponDiscount = discountByEntry.get(entry) || 0;
      if (!Number.isSafeInteger(lineCouponDiscount) || lineCouponDiscount < 0 || lineCouponDiscount > lineNetBeforeCoupon) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'سهم تخفیف کوپن قلم از مبلغ خالص آن بیشتر است.', { batchId });
      }
      const netAmountInNoor = assertSafeMoney(lineNetBeforeCoupon - lineCouponDiscount, batchId);
      if (row.unitPriceInNoor * row.quantity - lineItemDiscount - lineCouponDiscount !== netAmountInNoor) {
        throw createBatchError(409, 'BATCH_CONFLICT', 'جمع مبالغ قلم هم‌خوان نیست.', { batchId });
      }

      groupOriginal = assertSafeMoney(groupOriginal + lineOriginal, batchId);
      groupItemDiscount = assertSafeMoney(groupItemDiscount + lineItemDiscount, batchId);
      groupCouponDiscount = assertSafeMoney(groupCouponDiscount + lineCouponDiscount, batchId);
      groupNetTotal = assertSafeMoney(groupNetTotal + netAmountInNoor, batchId);

      factLines.push({
        type: row.type,
        externalId: row.externalId,
        parentExternalId: row.parentExternalId || null,
        title: row.title,
        quantity: row.quantity,
        basePriceInNoor: row.unitPriceInNoor,
        itemDiscountInNoor: lineItemDiscount,
        couponDiscountInNoor: lineCouponDiscount,
        netAmountInNoor,
        unitSupplyCostAmount: supplyCost.unitSupplyCostAmount,
        unitSupplyCostCurrency: supplyCost.unitSupplyCostCurrency,
        parcel: buildRawParcelFacts(row),
      });
    }

    const groupSubtotalAfterItemDiscount = assertSafeMoney(groupOriginal - groupItemDiscount, batchId);
    if (groupOriginal - groupItemDiscount - groupCouponDiscount !== groupNetTotal) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'جمع مبالغ گروه هم‌خوان نیست.', { batchId });
    }

    sumOriginal = assertSafeMoney(sumOriginal + groupOriginal, batchId);
    sumItemDiscount = assertSafeMoney(sumItemDiscount + groupItemDiscount, batchId);
    sumCouponDiscount = assertSafeMoney(sumCouponDiscount + groupCouponDiscount, batchId);
    sumNetTotal = assertSafeMoney(sumNetTotal + groupNetTotal, batchId);

    groups.push({
      groupKey: group.groupKey,
      isDigital: group.isDigital,
      shippingOriginId: group.isDigital ? null : group.originId,
      shippingOriginLabel: group.isDigital ? null : group.originLabel,
      items: factLines,
      totals: {
        originalTotalInNoor: groupOriginal,
        itemDiscountInNoor: groupItemDiscount,
        couponDiscountInNoor: groupCouponDiscount,
        goodsSubtotalAfterItemDiscountInNoor: groupSubtotalAfterItemDiscount,
        netTotalInNoor: groupNetTotal,
      },
    });
  }

  if (sumCouponDiscount !== couponResult.couponDiscountInNoor) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'جمع تخفیف کوپن گروه‌ها با مبلغ کل تخفیف هم‌خوان نیست.', { batchId });
  }
  const sumSubtotalAfterItemDiscount = assertSafeMoney(sumOriginal - sumItemDiscount, batchId);
  if (sumOriginal - sumItemDiscount - sumCouponDiscount !== sumNetTotal) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'جمع مبالغ سفارش هم‌خوان نیست.', { batchId });
  }

  return {
    route,
    buyer: resolvedBuyer,
    address: resolvedAddress,
    couponCode: couponResult.couponCode,
    destinationCityCode: resolvedAddress.destinationCityCode ?? null,
    groups,
    totals: {
      originalTotalInNoor: sumOriginal,
      itemDiscountInNoor: sumItemDiscount,
      couponDiscountInNoor: sumCouponDiscount,
      goodsSubtotalAfterItemDiscountInNoor: sumSubtotalAfterItemDiscount,
      netTotalInNoor: sumNetTotal,
    },
  };
}

async function preview(strapi, rawInput) {
  const { buyerExternalUserId, items, couponCode } = validatePreviewInput(rawInput);
  const facts = await collectCheckoutFacts(strapi, {
    buyerExternalUserId,
    items,
    couponCode,
    isPreview: true,
    checkStock: true,
    batchId: null,
  });

  return {
    contractVersion: FACTS_CONTRACT_VERSION,
    route: facts.route,
    couponCode: facts.couponCode,
    addressVersion: facts.address.addressVersion ?? null,
    addressSnapshot: facts.address.addressSnapshot ?? null,
    destinationCityCode: facts.destinationCityCode ?? null,
    groups: facts.groups.map((group) => ({
      groupKey: group.groupKey,
      reservationId: null,
      shippingOriginId: group.shippingOriginId,
      shippingOriginLabel: group.shippingOriginLabel,
      items: group.items,
      totals: group.totals,
    })),
    totals: facts.totals,
  };
}

function createCartError(status, code, message, { reason = null, lineError = null } = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (reason) {
    error.reason = reason;
  }
  if (lineError) {
    error.lineError = lineError;
  }
  return error;
}

function toSingleCartError(error, items = []) {
  if (!error?.status && !error?.lineError && !error?.reason) {
    return error;
  }
  if (error.code === 'CART_INVALID' || error.code === 'CART_CONFLICT' || error.code === 'CART_UNAVAILABLE') {
    return error;
  }
  const firstLine = error.lineError || (Array.isArray(error.lines) && error.lines.length > 0 ? error.lines[0] : null);
  const matchedItem = firstLine
    ? items.find((item) => item.type === firstLine.type && item.externalId === firstLine.externalId)
    : null;
  const lineError = firstLine
    ? {
      externalId: firstLine.externalId,
      type: firstLine.type || 'product',
      quantity: firstLine.quantity ?? matchedItem?.quantity ?? 1,
      reason: firstLine.reason || 'SALE_STOPPED',
      ...(firstLine.availableQuantity != null ? { availableQuantity: firstLine.availableQuantity } : {}),
    }
    : null;

  if (error.status === 400 || error.code === 'BATCH_INVALID') {
    return createCartError(400, 'CART_INVALID', error.message || 'درخواست نامعتبر است.', { lineError });
  }
  if (error.code === 'STOCK_UNAVAILABLE' || error.code === 'ITEM_UNAVAILABLE') {
    return createCartError(409, 'CART_UNAVAILABLE', error.message || 'قلم قابل خرید نیست.', { lineError });
  }
  if (error.code === 'ORIGIN_INVALID' || error.reason === 'ORIGIN_INVALID') {
    return createCartError(409, 'CART_CONFLICT', error.message || 'مبدأ ارسال کالا معتبر نیست.', {
      reason: 'ORIGIN_INVALID',
      lineError,
    });
  }
  if (error.code === 'COUPON_INVALID') {
    return createCartError(409, 'CART_CONFLICT', error.message || 'کد تخفیف معتبر نیست.', {
      reason: 'COUPON_INVALID',
    });
  }
  if (error.code === 'RESERVATION_EXPIRED' || error.reason === 'RESERVATION_EXPIRED') {
    return createCartError(409, 'CART_CONFLICT', error.message || 'مهلت رزرو سبد به پایان رسیده است.', {
      reason: 'RESERVATION_EXPIRED',
    });
  }
  const lineReason = lineError?.reason;
  const conflictReason = error.reason || (lineReason && ['MISSING_BOX', 'MISSING_WEIGHT', 'INVALID_SUPPLY_COST', 'INVALID_SUPPLY_COST_CURRENCY'].includes(lineReason) ? lineReason : null);
  return createCartError(error.status || 409, 'CART_CONFLICT', error.message || 'تعارض در آماده‌سازی سبد.', {
    reason: conflictReason,
    lineError,
  });
}

function normalizeCartUuid(value, label = 'شناسهٔ سبد') {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw createCartError(400, 'CART_INVALID', `${label} معتبر نیست.`);
  }
  return value.trim().toLowerCase();
}

function normalizeOptionalExpiresAt(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = parseUtcExpiry(value);
  if (!parsed) {
    throw createCartError(400, 'CART_INVALID', 'زمان انقضای رزرو معتبر نیست.');
  }
  return parsed;
}

function parseUtcExpiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|\+00:00)$/.test(value)) {
    return null;
  }
  const parsed = new Date(value);
  // Date ممکن است روز نامعتبر ماه یا ساعت ۲۴ را به روز بعد تبدیل کند.
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19)
    ? parsed
    : null;
}

function validatePrepareCartInput(rawInput) {
  try {
    assertAllowedKeys(rawInput, ALLOWED_PREPARE_CART_KEYS, 'بدنهٔ درخواست');
    const cartId = normalizeCartUuid(rawInput.cartId);
    const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId);
    const items = validateItemsArray(rawInput.items);
    const couponCode = normalizeCouponInput(rawInput.couponCode);
    const requestedExpiresAt = normalizeOptionalExpiresAt(rawInput.expiresAtUtc);
    return { cartId, buyerExternalUserId, items, couponCode, requestedExpiresAt };
  } catch (error) {
    throw toSingleCartError(error);
  }
}

function buildFactsFingerprint(buyerExternalUserId, items, couponCode) {
  return JSON.stringify([FACTS_CONTRACT_VERSION, buyerExternalUserId, items, couponCode]);
}

function hasPhysicalItems(snapshot) {
  return Array.isArray(snapshot?.items) && snapshot.items.some((item) => item.type === 'product');
}

function resolveExistingFactsCart(existing, buyerExternalUserId, fingerprint) {
  if (existing.snapshot?.reservationSetId || existing.snapshot?.contractVersion === BATCH_FACTS_CONTRACT_VERSION) {
    throw createCartError(409, 'CART_CONFLICT', 'این رزرو عضو یک خرید چندمبدأیی است و فقط از مسیر مجموعه مدیریت می‌شود.');
  }
  if (existing.buyerExternalUserId !== buyerExternalUserId) {
    throw createCartError(409, 'CART_CONFLICT', 'شناسهٔ سبد با درخواست قبلی سازگار نیست.');
  }
  if (existing.state === 'released') {
    throw createCartError(409, 'CART_CONFLICT', 'رزرو سبد آزاد شده است.', { reason: 'RELEASED' });
  }
  if (existing.snapshot?.contractVersion !== FACTS_CONTRACT_VERSION) {
    throw createCartError(409, 'CART_CONFLICT', 'شناسهٔ سبد متعلق به مسیر legacy است و با قرارداد facts سازگار نیست.', {
      reason: 'LEGACY_FACTS_CONFLICT',
    });
  }
  if (existing.fingerprint !== fingerprint) {
    throw createCartError(409, 'CART_CONFLICT', 'شناسهٔ سبد با درخواست قبلی سازگار نیست.');
  }
  return { ...existing.snapshot, state: existing.state };
}

/**
 * آماده‌سازی و رزرو تک‌سبد در قرارداد facts-v1.
 * هیچ تماسی با پستکس یا ByeMoney ندارد و shipping_setting را نمی‌خواند.
 */
async function prepareCart(strapi, rawInput) {
  const {
    cartId,
    buyerExternalUserId,
    items,
    couponCode,
    requestedExpiresAt,
  } = validatePrepareCartInput(rawInput);
  const fingerprint = buildFactsFingerprint(buyerExternalUserId, items, couponCode);
  const repository = strapi.db.query(CART_UID);

  // بازیابی سریع snapshot قبلی پیش از هرگونه اعتبارسنجی داده‌های متغیر
  const preExisting = await repository.findOne({ where: { cartId } });
  if (preExisting) {
    return resolveExistingFactsCart(preExisting, buyerExternalUserId, fingerprint);
  }

  return strapi.db.transaction(async ({ trx }) => {
    await stock.lock(trx, CART_LOCK, cartId);

    // بررسی مجدد زیر قفل برای جلوگیری از رقابت هم‌زمان
    const existing = await repository.findOne({ where: { cartId } });
    if (existing) {
      return resolveExistingFactsCart(existing, buyerExternalUserId, fingerprint);
    }

    const now = new Date();
    if (requestedExpiresAt && requestedExpiresAt.getTime() <= now.getTime()) {
      throw createCartError(409, 'CART_CONFLICT', 'زمان انقضای درخواستی سپری شده است.', {
        reason: 'RESERVATION_EXPIRED',
      });
    }

    const physicalItems = items
      .filter((item) => item.type === 'product')
      .sort((left, right) => (left.externalId < right.externalId ? -1 : left.externalId > right.externalId ? 1 : 0));

    // ترتیب قفل ثابت و بدون بن‌بست با مسیرهای دیگر: CART_LOCK -> COUPON -> PRODUCT_LOCK (مرتب)
    if (couponCode) {
      await lockCoupon(strapi, trx, couponCode);
    }
    if (physicalItems.length > 0) {
      await stock.lockProducts(trx, physicalItems);
    }

    let facts;
    try {
      facts = await collectCheckoutFacts(strapi, {
        buyerExternalUserId,
        items,
        couponCode,
        isPreview: false,
        checkStock: false,
        batchId: null,
        expectedRoute: 'Cart',
      });
    } catch (error) {
      throw toSingleCartError(error, items);
    }

    let effectiveExpiryMs = now.getTime() + stock.RESERVATION_TTL_MS;
    if (requestedExpiresAt) {
      effectiveExpiryMs = Math.min(effectiveExpiryMs, requestedExpiresAt.getTime());
    }

    if (physicalItems.length > 0) {
      let reservation;
      try {
        reservation = await stock.reserve(strapi, trx, cartId, physicalItems);
      } catch (error) {
        throw toSingleCartError(error, items);
      }
      const stockExpiryMs = new Date(reservation.expires_at).getTime();
      if (Number.isFinite(stockExpiryMs)) {
        effectiveExpiryMs = Math.min(effectiveExpiryMs, stockExpiryMs);
      }
    }

    // مصرف یک‌بارهٔ کوپن روی همان trx و بدون تراکنش تودرتو
    if (facts.couponCode) {
      try {
        await consumeCouponInTrx(strapi, trx, facts.couponCode, null);
      } catch (error) {
        throw toSingleCartError(error, items);
      }
    }

    const physicalGroup = facts.groups.find((group) => !group.isDigital) || null;
    const flatItems = facts.groups
      .flatMap((group) => group.items)
      .sort((left, right) => pricing.compareItems(left, right));

    const snapshot = {
      contractVersion: FACTS_CONTRACT_VERSION,
      factsVersion: FACTS_CONTRACT_VERSION,
      shippingOwner: FACTS_SHIPPING_OWNER,
      cartId,
      reservationId: cartId,
      buyerExternalUserId: facts.buyer.documentId,
      state: 'reserved',
      expiresAtUtc: new Date(effectiveExpiryMs).toISOString(),
      couponCode: facts.couponCode,
      addressVersion: facts.address.addressVersion ?? null,
      addressSnapshot: facts.address.addressSnapshot ?? null,
      destinationCityCode: facts.destinationCityCode ?? null,
      shippingOriginId: physicalGroup ? physicalGroup.shippingOriginId : null,
      shippingOriginLabel: physicalGroup ? physicalGroup.shippingOriginLabel : null,
      items: flatItems,
      totals: facts.totals,
    };

    await repository.create({
      data: {
        cartId,
        buyerExternalUserId: facts.buyer.documentId,
        fingerprint,
        couponCode: facts.couponCode,
        snapshot,
        state: 'reserved',
      },
    });

    return snapshot;
  });
}

async function assertFactsCartAvailable(strapi, snapshot) {
  const buyer = await pricing.buyerProfile(strapi, snapshot.buyerExternalUserId);
  const items = Array.isArray(snapshot.items) ? snapshot.items : [];

  for (const item of items.filter((row) => row.type !== 'product')) {
    try {
      const resolved = await resolveItem(strapi, item.externalId, { missingStatus: 409 });
      if (resolved.type !== item.type || (resolved.parentExternalId || null) !== (item.parentExternalId || null)) {
        stock.lineFailure(item, 'SALE_STOPPED');
      }
      await assertOwnership(strapi, buyer, resolved);
    } catch (error) {
      if (error.status && !error.lineError) {
        error.lineError = {
          externalId: item.externalId,
          type: item.type,
          quantity: item.quantity,
          reason: error.reason || 'SALE_STOPPED',
        };
      }
      throw toSingleCartError(error, items);
    }
  }

  for (const item of items.filter((row) => row.type === 'product')) {
    const line = {
      externalId: item.externalId,
      type: 'product',
      quantity: item.quantity,
    };
    let record;
    try {
      record = await stock.assertPublished(strapi, line);
      if ((record.parentDocumentId || null) !== (item.parentExternalId || null)) {
        stock.lineFailure(line, 'SALE_STOPPED');
      }
      const origin = normalizeFactsOrigin(record.shippingOrigin);
      if (!origin || origin.originId !== snapshot.shippingOriginId) {
        throw createCartError(409, 'CART_CONFLICT', 'مبدأ ارسال کالا تغییر کرده یا نامعتبر است.', {
          reason: 'ORIGIN_INVALID',
          lineError: { ...line, reason: 'ORIGIN_INVALID' },
        });
      }
      shipping.requireProductParcelOrConflict(line, record);
    } catch (error) {
      throw toSingleCartError(error, items);
    }
  }
}

/**
 * اجرای check/commit/release برای سبدهای facts-v1 زیر قفل CART_LOCK و در همان تراکنش اصلی.
 * بدون هیچ تماسی با پستکس، ByeMoney یا shipping_settings.
 */
async function transitionFactsCart(strapi, trx, cart, input, action) {
  const repository = strapi.db.query(CART_UID);
  const snapshot = cart.snapshot || {};
  const hasPhysical = hasPhysicalItems(snapshot);

  if (action === 'release') {
    if (cart.state === 'released') {
      return { success: true };
    }
    if (cart.state === 'committed') {
      throw createCartError(409, 'CART_CONFLICT', 'خرید پرداخت‌شده قابل آزادسازی نیست.');
    }
    if (cart.couponCode) {
      try {
        await releaseCouponInTrx(strapi, trx, cart.couponCode, cart.cartId);
      } catch (error) {
        throw toSingleCartError(error, snapshot.items);
      }
    }
    if (hasPhysical) {
      await stock.transition(strapi, trx, cart.cartId, 'release');
    }
    await repository.update({ where: { id: cart.id }, data: { state: 'released' } });
    return { success: true };
  }

  if (cart.state === 'released') {
    throw createCartError(409, 'CART_CONFLICT', 'رزرو سبد آزاد شده است.', { reason: 'RELEASED' });
  }

  if (action === 'check') {
    if (cart.state !== 'reserved') {
      throw createCartError(409, 'CART_CONFLICT', 'خرید قبلاً نهایی شده است.');
    }
    if (snapshot.expiresAtUtc) {
      const expiresAtMs = new Date(snapshot.expiresAtUtc).getTime();
      if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
        throw createCartError(409, 'CART_CONFLICT', 'مهلت رزرو سبد به پایان رسیده است.', {
          reason: 'RESERVATION_EXPIRED',
        });
      }
    }
    await stock.lockProducts(trx, (snapshot.items || []).filter((item) => item.type === 'product')
      .sort((left, right) => pricing.compareItems(left, right)));
    await assertFactsCartAvailable(strapi, snapshot);
    if (hasPhysical) {
      await stock.transition(strapi, trx, cart.cartId, 'check');
    }
    return { success: true };
  }

  if (action !== 'commit') {
    throw createCartError(400, 'CART_INVALID', 'عملیات سبد معتبر نیست.');
  }

  const snapshotItems = Array.isArray(snapshot.items) ? snapshot.items : [];
  if (
    !Array.isArray(input.purchaseIds) ||
    input.purchaseIds.length !== snapshotItems.length ||
    input.purchaseIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id.trim()))
  ) {
    throw createCartError(400, 'CART_INVALID', 'شناسه‌های خرید معتبر نیست.');
  }
  const purchaseIds = input.purchaseIds.map((id) => id.trim().toLowerCase());
  if (new Set(purchaseIds).size !== purchaseIds.length) {
    throw createCartError(400, 'CART_INVALID', 'شناسه‌های خرید تکراری مجاز نیست.');
  }

  if (cart.state === 'committed') {
    const storedPurchaseIds = Array.isArray(cart.purchaseIds)
      ? cart.purchaseIds.map((id) => String(id).trim().toLowerCase())
      : [];
    if (JSON.stringify(storedPurchaseIds) !== JSON.stringify(purchaseIds)) {
      throw createCartError(409, 'CART_CONFLICT', 'شناسه‌های خرید با ثبت قبلی متفاوت‌اند.');
    }
    return { success: true, ...(cart.orderDocumentId ? { orderDocumentId: cart.orderDocumentId } : {}) };
  }

  // تثبیت معتبر حتی پس از انقضای زمانی پذیرفته می‌شود (D21).
  await stock.lock(trx, BUYER_LOCK, input.buyerExternalUserId);
  const digitalItems = snapshotItems.filter((item) => item.type !== 'product');
  const parentIds = [...new Set(digitalItems.map((item) => item.parentExternalId || item.externalId))].sort();
  for (const parentId of parentIds) {
    await stock.lock(trx, COURSE_LOCK, parentId);
  }

  if (hasPhysical) {
    await stock.transition(strapi, trx, cart.cartId, 'commit');
  }

  for (const [index, item] of snapshotItems.entries()) {
    if (item.type === 'product') {
      continue;
    }
    const result = await confirmPurchase({
      purchaseId: purchaseIds[index],
      buyerExternalUserId: input.buyerExternalUserId,
      item: {
        externalId: item.externalId,
        type: item.type,
        parentExternalId: item.parentExternalId || null,
      },
    }, { strapiInstance: strapi });
    if (result.httpStatus !== 200) {
      throw createCartError(result.httpStatus, 'CART_CONFLICT', result.response?.message || 'خطا در ثبت دسترسی دیجیتال.');
    }
  }

  await repository.update({
    where: { id: cart.id },
    data: { state: 'committed', purchaseIds },
  });

  await pruneCommittedItemsFromUserCartData(
    strapi,
    input.buyerExternalUserId,
    snapshotItems,
    { trx, subtractQuantity: true },
  );

  return { success: true };
}

function normalizeRequiredExpiresAt(value, batchId = null) {
  if (typeof value !== 'string' || !value.trim()) {
    throw createBatchError(400, 'BATCH_INVALID', 'زمان انقضای رزرو الزامی است.', { batchId });
  }
  const parsed = parseUtcExpiry(value);
  if (!parsed) {
    throw createBatchError(400, 'BATCH_INVALID', 'زمان انقضای رزرو معتبر نیست.', { batchId });
  }
  return parsed;
}

function normalizeBatchUuid(value, label = 'شناسهٔ مجموعه رزرو', batchId = null) {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw createBatchError(400, 'BATCH_INVALID', `${label} معتبر نیست.`, { batchId });
  }
  return value.trim().toLowerCase();
}

function validatePrepareReservationSetInput(rawInput) {
  assertAllowedKeys(rawInput, ALLOWED_PREPARE_RESERVATION_KEYS, 'بدنهٔ درخواست');
  const reservationSetId = normalizeBatchUuid(rawInput.reservationSetId);
  const buyerExternalUserId = normalizeBuyerId(rawInput.buyerExternalUserId, reservationSetId);
  const items = validateItemsArray(rawInput.items, reservationSetId);
  const couponCode = normalizeCouponInput(rawInput.couponCode, reservationSetId);
  const requestedExpiresAt = normalizeRequiredExpiresAt(rawInput.expiresAtUtc, reservationSetId);
  return { reservationSetId, buyerExternalUserId, items, couponCode, requestedExpiresAt };
}

function buildBatchFactsFingerprint(buyerExternalUserId, items, couponCode) {
  return JSON.stringify([BATCH_FACTS_CONTRACT_VERSION, buyerExternalUserId, items, couponCode]);
}

function resolveExistingBatchFacts(existing, reservationSetId, buyerExternalUserId, fingerprint) {
  if (existing.buyer_external_user_id !== buyerExternalUserId) {
    throw createBatchError(404, 'BATCH_NOT_FOUND', 'مجموعه رزرو یافت نشد.', { batchId: reservationSetId });
  }
  const snapshot = parseJson(existing.snapshot);
  if (existing.state === 'released') {
    if (snapshot && snapshot.contractVersion !== BATCH_FACTS_CONTRACT_VERSION) {
      throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ مجموعه رزرو متعلق به مسیر legacy است و با قرارداد facts سازگار نیست.', {
        batchId: reservationSetId,
      });
    }
    throw createBatchError(409, 'BATCH_CONFLICT', 'این مجموعه رزرو قبلاً آزاد شده است.', {
      batchId: reservationSetId,
    });
  }
  if (!snapshot || snapshot.contractVersion !== BATCH_FACTS_CONTRACT_VERSION) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ مجموعه رزرو متعلق به مسیر legacy است و با قرارداد facts سازگار نیست.', {
      batchId: reservationSetId,
    });
  }
  if (existing.fingerprint !== fingerprint) {
    throw createBatchError(409, 'BATCH_CONFLICT', 'شناسهٔ رزرو با درخواست قبلی سازگار نیست.', {
      batchId: reservationSetId,
    });
  }
  return { ...snapshot, state: existing.state };
}

/**
 * آماده‌سازی و رزرو گروهی چندمبدأیی در قرارداد batch-facts-v1.
 * هیچ تماسی با پستکس یا ByeMoney ندارد و shipping_settings را نمی‌خواند.
 */
async function prepareReservationSet(strapi, rawInput) {
  const {
    reservationSetId,
    buyerExternalUserId,
    items,
    couponCode,
    requestedExpiresAt,
  } = validatePrepareReservationSetInput(rawInput);
  const fingerprint = buildBatchFactsFingerprint(buyerExternalUserId, items, couponCode);

  // بازیابی سریع snapshot قبلی پیش از هرگونه اعتبارسنجی داده‌های متغیر
  const preExisting = await strapi.db.connection(SETS_TABLE)
    .where({ reservation_set_id: reservationSetId })
    .first();
  if (preExisting) {
    return resolveExistingBatchFacts(preExisting, reservationSetId, buyerExternalUserId, fingerprint);
  }

  return strapi.db.transaction(async ({ trx }) => {
    await lockSet(trx, reservationSetId);

    // بررسی مجدد زیر قفل برای جلوگیری از رقابت هم‌زمان
    const existing = await trx(SETS_TABLE)
      .where({ reservation_set_id: reservationSetId })
      .forUpdate()
      .first();
    if (existing) {
      return resolveExistingBatchFacts(existing, reservationSetId, buyerExternalUserId, fingerprint);
    }

    const now = new Date();
    if (requestedExpiresAt.getTime() <= now.getTime()) {
      throw createBatchError(409, 'RESERVATION_EXPIRED', 'زمان انقضای درخواستی سپری شده است.', {
        batchId: reservationSetId,
      });
    }

    const allPhysicalItems = items
      .filter((item) => item.type === 'product')
      .sort((left, right) => (left.externalId < right.externalId ? -1 : left.externalId > right.externalId ? 1 : 0));

    // ترتیب قفل ثابت و بدون بن‌بست با مسیرهای تک‌سبد و گروهی:
    // RESERVATION_SET_LOCK -> COUPON -> PRODUCT_LOCK (مرتب)
    if (couponCode) {
      await lockCoupon(strapi, trx, couponCode);
    }
    if (allPhysicalItems.length > 0) {
      await stock.lockProducts(trx, allPhysicalItems);
    }

    const facts = await collectCheckoutFacts(strapi, {
      buyerExternalUserId,
      items,
      couponCode,
      isPreview: false,
      checkStock: false,
      batchId: reservationSetId,
      expectedRoute: 'Batch',
    });

    if (facts.groups.length === 0) {
      throw createBatchError(400, 'BATCH_INVALID', 'هیچ قلم معتبری در سبد یافت نشد.', {
        batchId: reservationSetId,
      });
    }
    let effectiveExpiryMs = Math.min(requestedExpiresAt.getTime(), now.getTime() + stock.RESERVATION_TTL_MS);
    const quoteVersion = randomUUID();
    const cartRepo = strapi.db.query(CART_UID);
    const stagedGroups = [];
    const memberRows = [];

    for (const group of facts.groups) {
      const reservationId = randomUUID();
      const groupPhysicalItems = group.isDigital
        ? []
        : group.items
          .filter((item) => item.type === 'product')
          .map((item) => ({ externalId: item.externalId, type: 'product', quantity: item.quantity }));

      if (!group.isDigital && groupPhysicalItems.length > 0) {
        let reservation;
        try {
          reservation = await stock.reserve(strapi, trx, reservationId, groupPhysicalItems);
        } catch (error) {
          throw mapFactsError(error, reservationSetId, group.groupKey);
        }
        const stockExpiryMs = new Date(reservation.expires_at).getTime();
        if (Number.isFinite(stockExpiryMs)) {
          effectiveExpiryMs = Math.min(effectiveExpiryMs, stockExpiryMs);
        }
      }

      stagedGroups.push({ group, reservationId });
      memberRows.push({
        reservation_id: reservationId,
        reservation_set_id: reservationSetId,
        group_key: group.groupKey,
        is_digital: group.isDigital,
      });
    }

    // مصرف یک‌بارهٔ کوپن برای کل مجموعه روی همان trx و بدون تراکنش تودرتو
    if (facts.couponCode) {
      await consumeCouponInTrx(strapi, trx, facts.couponCode, reservationSetId);
    }

    const expiresAtUtc = new Date(effectiveExpiryMs).toISOString();
    const responseGroups = [];

    for (const { group, reservationId } of stagedGroups) {
      const memberSnapshot = {
        contractVersion: BATCH_FACTS_CONTRACT_VERSION,
        factsVersion: FACTS_CONTRACT_VERSION,
        shippingOwner: FACTS_SHIPPING_OWNER,
        reservationSetId,
        groupKey: group.groupKey,
        reservationId,
        cartId: reservationId,
        buyerExternalUserId: facts.buyer.documentId,
        shippingOriginId: group.shippingOriginId,
        shippingOriginLabel: group.shippingOriginLabel,
        couponCode: null,
        items: group.items,
        totals: group.totals,
        expiresAtUtc,
      };

      // مالکیت کوپن منحصراً روی checkout_reservation_sets است؛ couponCode عضو باید null بماند.
      await cartRepo.create({
        data: {
          cartId: reservationId,
          buyerExternalUserId: facts.buyer.documentId,
          fingerprint: JSON.stringify([
            BATCH_FACTS_CONTRACT_VERSION,
            reservationSetId,
            group.groupKey,
            group.items.map((item) => [item.type, item.externalId, item.quantity]),
          ]),
          couponCode: null,
          snapshot: memberSnapshot,
          state: 'reserved',
        },
      });

      responseGroups.push({
        groupKey: group.groupKey,
        reservationId,
        shippingOriginId: group.shippingOriginId,
        shippingOriginLabel: group.shippingOriginLabel,
        items: group.items,
        totals: group.totals,
      });
    }

    const reservedResponse = {
      contractVersion: BATCH_FACTS_CONTRACT_VERSION,
      factsVersion: FACTS_CONTRACT_VERSION,
      shippingOwner: FACTS_SHIPPING_OWNER,
      reservationSetId,
      buyerExternalUserId: facts.buyer.documentId,
      state: 'reserved',
      quoteVersion,
      expiresAtUtc,
      couponCode: facts.couponCode,
      addressVersion: facts.address.addressVersion ?? null,
      addressSnapshot: facts.address.addressSnapshot ?? null,
      destinationCityCode: facts.destinationCityCode ?? null,
      groups: responseGroups,
      totals: facts.totals,
    };

    await trx(SETS_TABLE).insert({
      reservation_set_id: reservationSetId,
      buyer_external_user_id: facts.buyer.documentId,
      fingerprint,
      state: 'reserved',
      quote_version: quoteVersion,
      coupon_code: facts.couponCode,
      coupon_consumed: Boolean(facts.couponCode),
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

module.exports = {
  FACTS_CONTRACT_VERSION,
  FACTS_SHIPPING_OWNER,
  BATCH_FACTS_CONTRACT_VERSION,
  ORIGIN_GROUP_PREFIX,
  DIGITAL_GROUP_KEY,
  ALLOWED_PREVIEW_KEYS,
  ALLOWED_PREPARE_CART_KEYS,
  ALLOWED_PREPARE_RESERVATION_KEYS,
  ALLOWED_ITEM_KEYS,
  normalizeFactsOrigin,
  readDestinationCityCode,
  resolveFactsAddress,
  readStrictSupplyCost,
  validatePreviewInput,
  validatePrepareCartInput,
  validatePrepareReservationSetInput,
  buildFactsFingerprint,
  buildBatchFactsFingerprint,
  collectCheckoutFacts,
  preview,
  prepareCart,
  prepareReservationSet,
  transitionFactsCart,
};
