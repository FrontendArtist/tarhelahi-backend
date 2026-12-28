'use strict';

const { createHash } = require('node:crypto');
const { discountedPrice } = require('../api/order/services/checkout-pricing');
const variantIdentity = require('./productVariantIdentity');
const { resolveItem, assertOwnership, quoteChapteredCourse } = require('./chapterCatalog');
const stock = require('./stockReservation');
const shipping = require('./cartShipping');
const shippingOrigins = require('./shippingOrigins');
const byeMoneyOrigins = require('./byeMoneyShippingOrigins');
const fullAddressRule = require('./fullAddressRule');

function invalid(message, reason = null) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'CART_INVALID';
  if (reason) error.reason = reason;
  throw error;
}

function compareItems(left, right) {
  if (left.type !== right.type) {
    return left.type < right.type ? -1 : 1;
  }
  if (left.externalId !== right.externalId) {
    return left.externalId < right.externalId ? -1 : 1;
  }
  return 0;
}

function selection(input, { rejectNumericProductId = false } = {}) {
  if (input.externalCourseIds != null || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 100) {
    invalid('اقلام سبد مختلط معتبر نیستند.');
  }
  const keys = new Set();
  const items = input.items.map((item) => {
    const externalId = typeof item?.externalId === 'string' ? stock.normalizeExternalId(item.externalId) : '';
    if (!item || !['course', 'course_chapter', 'product'].includes(item.type) ||
      !externalId || externalId.length > 100 ||
      !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
      (item.type !== 'product' && item.quantity !== 1)) {
      invalid('هویت، نوع یا تعداد ردیف سبد معتبر نیست.');
    }
    if (rejectNumericProductId && item.type === 'product' && /^\d+$/.test(externalId)) {
      invalid('شناسهٔ عددی کالا مجاز نیست؛ از documentId یا شناسهٔ گونه استفاده کنید.');
    }
    const key = `${item.type}:${externalId}`;
    if (keys.has(key)) {
      invalid('قلم سبد تکراری است.');
    }
    keys.add(key);
    return { externalId, type: item.type, quantity: item.quantity };
  });
  return items.sort(compareItems);
}

async function buyerProfile(strapi, externalId) {
  const buyer = await strapi.db.query('plugin::users-permissions.user').findOne({
    where: { documentId: externalId },
    populate: {
      courses: true,
      address: { populate: { cityLink: { populate: { province: true } } } },
    },
  });
  if (!buyer || !buyer.confirmed || buyer.blocked) {
    stock.conflict('خریدار معتبر و فعال نیست.');
  }
  return buyer;
}

function addressOf(buyer, items, isPreview = false) {
  if (!items.some((item) => item.type === 'product')) {
    return { addressSnapshot: null, addressVersion: null };
  }
  if (buyer.is_foreigner === true) {
    stock.conflict('فعلاً پشتیبانی نمی‌شود');
  }
  const link = buyer.address?.cityLink;
  const cityDocumentId = typeof link?.documentId === 'string' ? link.documentId.trim() : '';
  const linkedProvince = typeof link?.province?.name === 'string' ? link.province.name.trim() : '';
  const linkedCity = typeof link?.name === 'string' ? link.name.trim() : '';
  if (!cityDocumentId || !linkedProvince || !linkedCity) {
    invalid('شهر آدرس باید از فهرست شهرها انتخاب شود.');
  }
  const addressSnapshot = { province: linkedProvince, city: linkedCity, cityDocumentId };
  let isComplete = true;
  for (const field of ['postalCode', 'fullAddress', 'recipientName', 'recipientPhone']) {
    const value = buyer.address?.[field];
    if (field === 'postalCode' && (value == null || value === '')) {
      addressSnapshot[field] = null;
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    const tooShort = field === 'fullAddress' && text && !fullAddressRule.isFullAddressLongEnough(text);
    if (!text || tooShort) {
      isComplete = false;
      if (!isPreview) {
        invalid(tooShort
          ? fullAddressRule.SHORT_FULL_ADDRESS_MESSAGE
          : 'آدرس پروفایل برای ارسال کالا کامل نیست.');
      }
      addressSnapshot[field] = field === 'recipientPhone' ? '09000000000' : 'ثبت‌نشده';
    } else {
      addressSnapshot[field] = text;
    }
  }
  const addressVersion = isComplete ? createHash('sha256').update(JSON.stringify(addressSnapshot)).digest('hex') : null;
  return { addressSnapshot, addressVersion, isAddressComplete: isComplete };
}

function money(value) {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    invalid('مبلغ سبد معتبر نیست.');
  }
  return value;
}

function readSupplyCostAmount(record) {
  if (record?.purchasePrice == null || String(record.purchasePrice).trim() === '') {
    return null;
  }
  const amount = Number(record.purchasePrice);
  if (!Number.isFinite(amount) || amount < 0) {
    return null;
  }
  return amount;
}

function readSupplyCostCurrency(record) {
  if (readSupplyCostAmount(record) === null) {
    return null;
  }
  return record?.purchasePriceCurrency === 'IRR' ? 'IRR' : 'IRR';
}

function couponCode(input) {
  return input.couponCode?.trim().toUpperCase() || null;
}

async function loadSettings(strapi) {
  return strapi.db.query('api::shipping-setting.shipping-setting').findOne({});
}

function withShippingContext(strapi, userId, items, fn) {
  const list = Array.isArray(items) ? items : [];
  return shipping.bindContext({
    strapi,
    userId,
    productIds: list.filter((item) => item?.type === 'product').map((item) => item.externalId).filter(Boolean),
    itemIds: list.map((item) => item?.externalId).filter(Boolean),
  }, fn);
}

async function productFacts(strapi, items) {
  return withShippingContext(strapi, undefined, items, () => productFactsInContext(strapi, items));
}

async function productFactsInContext(strapi, items) {
  const records = [];
  const lines = [];
  for (const item of items) {
    if (item.type !== 'product') {
      continue;
    }
    const record = await stock.assertPublished(strapi, item);
    records.push(record);
    const factors = shipping.requireProductParcelOrConflict(item, record);
    lines.push({
      externalId: item.externalId,
      quantity: item.quantity,
      price: Number(record.price),
      discountedPrice: discountedPrice(record),
      weightGrams: factors.weightGrams,
      boxTypeId: factors.boxTypeId,
      isFragile: factors.isFragile === true,
      parcelFactors: factors,
    });
  }
  const origin = shippingOrigins.resolveCartOrigin(records);
  shipping.setContext({ originId: origin?.originId ?? null });
  return { lines, origin };
}

function stampFingerprint(input, items, address, facts, stamp) {
  const code = couponCode(input);
  if (!facts) {
    return JSON.stringify([input.buyerExternalUserId, items, code, address.addressVersion, null]);
  }
  return JSON.stringify([
    input.buyerExternalUserId,
    items,
    code,
    address.addressVersion,
    facts.lines.map((row) => ({
      externalId: row.externalId,
      price: row.price,
      discountedPrice: row.discountedPrice,
      weightGrams: row.weightGrams,
      boxTypeId: row.boxTypeId,
      isFragile: row.isFragile,
    })),
    { originId: facts.origin.originId, cityId: facts.origin.cityId },
    stamp,
  ]);
}

async function fingerprint(strapi, input, items, address) {
  return withShippingContext(strapi, input?.buyerExternalUserId, items, () =>
    fingerprintInContext(strapi, input, items, address));
}

async function fingerprintInContext(strapi, input, items, address) {
  if (!items.some((item) => item.type === 'product')) {
    return stampFingerprint(input, items, address, null, null);
  }
  const facts = await productFacts(strapi, items);
  shipping.setContext({ originId: facts.origin?.originId ?? null });
  const stamp = shipping.shippingStamp(await loadSettings(strapi));
  return stampFingerprint(input, items, address, facts, stamp);
}

function shippingRows(lines) {
  return lines.map((row) => ({
    type: 'product',
    externalId: row.externalId,
    quantity: row.quantity,
    discountedUnitPriceInNoor: row.discountedPrice,
    parcelFactors: row.parcelFactors,
  }));
}

/** خواندن اثرانگشت پستکس پیش از قفل. تماس با پستکس اینجا نیست. */
async function shippingGate(strapi, input, items) {
  return withShippingContext(strapi, input?.buyerExternalUserId, items, () =>
    shippingGateInContext(strapi, input, items));
}

async function shippingGateInContext(strapi, input, items) {
  if (!items.some((item) => item.type === 'product')) {
    return { callsPostex: false, fingerprint: null };
  }
  const settings = await loadSettings(strapi);
  if (shipping.readMode(settings) !== shipping.MODE_POSTEX) {
    return { callsPostex: false, fingerprint: null };
  }
  const buyer = await buyerProfile(strapi, input.buyerExternalUserId);
  const address = addressOf(buyer, items, false);
  const facts = await productFacts(strapi, items);
  shipping.setContext({ originId: facts.origin?.originId ?? null });
  const stamp = shipping.shippingStamp(settings);
  const subtotal = facts.lines.reduce((sum, row) => sum + row.discountedPrice * row.quantity, 0);
  const callsPostex = stamp.threshold == null || subtotal < stamp.threshold;
  return {
    callsPostex,
    fingerprint: stampFingerprint(input, items, address, facts, stamp),
    rows: shippingRows(facts.lines),
    addressSnapshot: address.addressSnapshot,
    fromCityId: facts.origin.cityId,
    originId: facts.origin.originId,
    userId: input.buyerExternalUserId,
  };
}

function quoteShippingOutcome(strapi, gate) {
  return withShippingContext(strapi, gate?.userId, gate?.rows, () => {
    shipping.setContext({ originId: gate?.originId ?? null });
    return shipping.quotePostexOutcome(strapi, gate.rows, gate.addressSnapshot, {
      fromCityId: gate.fromCityId,
      originId: gate.originId,
      userId: gate.userId,
    });
  });
}

function quoteShippingIrr(strapi, gate) {
  return withShippingContext(strapi, gate?.userId, gate?.rows, () => {
    shipping.setContext({ originId: gate?.originId ?? null });
    return shipping.postexTotalIrr(strapi, gate.rows, gate.addressSnapshot, {
      fromCityId: gate.fromCityId,
      originId: gate.originId,
      userId: gate.userId,
    });
  });
}

async function quote(strapi, input, items, buyer, address, options = {}) {
  return withShippingContext(
    strapi,
    buyer?.documentId || input?.buyerExternalUserId,
    items,
    () => quoteInContext(strapi, input, items, buyer, address, options),
  );
}

async function resolveCatalogLine(strapi, item, buyer, { checkStock = true, requireOrigin = false, requireParcel = true } = {}) {
  let record;
  let resolved = null;
  let origin = null;
  let basePrice;
  let price;

  if (item.type === 'product') {
    record = await stock.assertPublished(strapi, item);
    if (requireOrigin) {
      origin = shippingOrigins.normalizeOrigin(record.shippingOrigin);
      if (!origin) {
        shipping.throwShippingConflict({
          reason: shipping.SHIPPING_CONFIG_ERROR,
          diagnostic: shippingOrigins.MISSING_ORIGIN_MESSAGE,
          strapi,
          userId: buyer?.documentId,
          productIds: [item.externalId],
          itemIds: [item.externalId],
          originId: null,
        });
      }
    }
    if (checkStock) {
      const availableQuantity = await stock.available(strapi, item.externalId);
      if (availableQuantity < item.quantity) {
        stock.lineFailure(item, availableQuantity === 0 ? 'OUT_OF_STOCK' : 'INSUFFICIENT_STOCK', availableQuantity);
      }
    }
    basePrice = Number(record.price);
    price = discountedPrice(record);
    if (record.variantIntegrationId) {
      const wholeBase = variantIdentity.parseVariantSalePrice(basePrice);
      const wholePrice = variantIdentity.parseVariantSalePrice(price);
      if (wholeBase == null || wholePrice == null) {
        invalid('قیمت پایهٔ قلم معتبر نیست.');
      }
      basePrice = wholeBase;
      price = wholePrice;
    }
  } else {
    try {
      resolved = await resolveItem(strapi, item.externalId);
      if (resolved.type !== item.type) {
        stock.lineFailure(item, 'SALE_STOPPED');
      }
      await assertOwnership(strapi, buyer, resolved);
    } catch (error) {
      if (error.status && !error.lineError) {
        error.lineError = { ...item, reason: error.reason || 'SALE_STOPPED' };
      }
      throw error;
    }
    record = resolved.chapter || resolved.course;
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
      basePrice = resolved.chapter ? Number(record.price) : Number(
        buyer.is_foreigner && Number(record.internationalPrice) > 0 ? record.internationalPrice : record.price,
      );
      price = resolved.chapter ? basePrice : discountedPrice(record, buyer.is_foreigner === true);
    }
  }

  if (record.price == null || String(record.price).trim() === '' || basePrice < price) {
    invalid('قیمت پایهٔ قلم معتبر نیست.');
  }
  money(basePrice);
  money(price);

  const lineTotalInNoor = money(basePrice * item.quantity);
  const parent = resolved?.course;
  const chapterTitle = resolved?.chapter && resolved?.course
    ? `${resolved.course.title} (${resolved.chapter.title})`
    : record.title;
  const parcelFactors = item.type === 'product' && requireParcel
    ? shipping.requireProductParcelOrConflict(item, record)
    : undefined;

  return {
    record,
    resolved,
    origin,
    couponItem: {
      id: `${item.type}:${item.externalId}`,
      documentId: parent?.documentId || record.documentId,
      ...(parent ? { courseId: parent.id } : { productId: record.id }),
      slug: parent?.slug || record.slug,
      type: item.type === 'course_chapter' ? 'chapter' : item.type,
      quantity: item.quantity,
      price,
    },
    row: {
      ...item,
      parentExternalId: resolved?.parentExternalId || record.parentDocumentId || null,
      title: chapterTitle,
      unitPriceInNoor: basePrice,
      lineTotalInNoor,
      // قیمت واحد پس از تخفیف کاتالوگ فقط ورودی سرویس ارسال است؛ تخفیف سفارش تقسیم نمی‌شود.
      discountedUnitPriceInNoor: price,
      unitSupplyCostAmount: item.type === 'product' ? readSupplyCostAmount(record) : null,
      unitSupplyCostCurrency: item.type === 'product' ? readSupplyCostCurrency(record) : null,
      ...(parcelFactors ? { parcelFactors } : {}),
    },
  };
}

async function validateCouponOnce(strapi, rawCode, couponItems, subtotalAfterCatalog) {
  const normalizedCode = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() || null : null;
  if (!normalizedCode || couponItems.length === 0) {
    return { valid: true, couponCode: null, couponDiscountInNoor: 0, discountsByIndex: new Map(), message: null };
  }
  const result = await strapi.service('api::coupon.coupon').validateAndCalculate(
    normalizedCode,
    couponItems,
    subtotalAfterCatalog,
  );
  if (!result || !result.valid) {
    return {
      valid: false,
      couponCode: normalizedCode,
      couponDiscountInNoor: 0,
      discountsByIndex: new Map(),
      reason: result?.reason || 'COUPON_INVALID',
      message: result?.message || 'کد تخفیف معتبر نیست.',
    };
  }
  const couponDiscountInNoor = money(Number(result.discountAmount));
  if (!Number.isSafeInteger(couponDiscountInNoor)) {
    invalid('مبلغ تخفیف کوپن معتبر نیست.');
  }
  const discountsByIndex = new Map();
  if (Array.isArray(result.itemDiscounts)) {
    for (const entry of result.itemDiscounts) {
      const amount = Number(entry?.discountAmount) || 0;
      if (!Number.isSafeInteger(amount) || amount < 0) {
        invalid('سهم تخفیف قلم نامعتبر است.');
      }
      if (Number.isInteger(entry?.index) && entry.index >= 0 && entry.index < couponItems.length) {
        discountsByIndex.set(entry.index, (discountsByIndex.get(entry.index) || 0) + amount);
      } else if (entry?.id !== undefined) {
        const matchedIndex = couponItems.findIndex((ci) => ci.id === entry.id);
        if (matchedIndex >= 0) {
          discountsByIndex.set(matchedIndex, (discountsByIndex.get(matchedIndex) || 0) + amount);
        }
      }
    }
  }
  return {
    valid: true,
    couponCode: normalizedCode,
    couponDiscountInNoor,
    discountsByIndex,
    message: null,
  };
}

async function buildGroupDelivery(strapi, group, addressSnapshot, userId, options = {}) {
  if (group.isDigital) {
    return {
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: null,
      requestPostexPackaging: false,
      shippingRuleLabel: options.digitalLabel !== undefined ? options.digitalLabel : 'بدون ارسال',
      parcelQuotes: [],
    };
  }
  return withShippingContext(strapi, userId, group.items, async () => {
    shipping.setContext({ originId: group.originId });
    return shipping.calculate(
      strapi,
      group.rows,
      addressSnapshot,
      {
        fromCityId: group.originCityId,
        originId: group.originId,
        userId,
        ...(options.postexOutcome !== undefined ? { postexOutcome: options.postexOutcome } : {}),
        ...(options.quotedTotalIrr != null ? { quotedTotalIrr: options.quotedTotalIrr } : {}),
        ...(options.requirePreparedOutcome === true ? { requirePreparedOutcome: true } : {}),
      },
    );
  });
}

async function assertPhysicalOriginsActiveInByeMoney(originIds, { isMultiOrigin = false, originOptions = {} } = {}) {
  let isByeMoney;
  try {
    isByeMoney = byeMoneyOrigins.isByeMoneyAuthority(originOptions.env);
  } catch (error) {
    const wrapped = new Error(error.message);
    wrapped.status = 503;
    wrapped.code = isMultiOrigin ? 'BATCH_UNAVAILABLE' : 'CART_UNAVAILABLE';
    throw wrapped;
  }
  if (!isByeMoney) {
    return null;
  }
  try {
    return await byeMoneyOrigins.assertOriginIdsActiveInByeMoney(originIds, originOptions);
  } catch (error) {
    const wrapped = new Error(error.message);
    if (error?.status === 503) {
      wrapped.status = 503;
      wrapped.code = isMultiOrigin ? 'BATCH_UNAVAILABLE' : 'CART_UNAVAILABLE';
    } else if (error?.status === 409 && error?.code === 'ORIGIN_INVALID') {
      wrapped.status = 409;
      wrapped.code = isMultiOrigin ? 'ORIGIN_INVALID' : 'CART_CONFLICT';
      wrapped.reason = 'ORIGIN_INVALID';
      wrapped.invalidOriginIds = error.invalidOriginIds || [];
    } else {
      throw error;
    }
    throw wrapped;
  }
}

function assertOriginInVerifiedSet(verifiedOriginIds, originId, { isMultiOrigin = false, item = null } = {}) {
  if (!verifiedOriginIds) {
    return;
  }
  const normalized = typeof originId === 'string' ? originId.trim() : '';
  if (!normalized || !verifiedOriginIds.has(normalized)) {
    const error = new Error(byeMoneyOrigins.ORIGIN_NOT_ACTIVE_MESSAGE);
    error.status = 409;
    error.code = isMultiOrigin ? 'ORIGIN_INVALID' : 'CART_CONFLICT';
    error.reason = 'ORIGIN_INVALID';
    if (item) {
      error.lineError = { type: item.type || 'product', externalId: item.externalId, reason: 'ORIGIN_INVALID' };
    }
    throw error;
  }
}

async function collectPhysicalOriginIds(strapi, items, { isMultiOrigin = false } = {}) {
  const physicalItems = (Array.isArray(items) ? items : []).filter((item) => item?.type === 'product');
  if (physicalItems.length === 0) {
    return [];
  }
  const seen = new Set();
  const originIds = [];
  for (const item of physicalItems) {
    const record = await stock.assertPublished(strapi, item);
    const origin = shippingOrigins.normalizeOrigin(record?.shippingOrigin);
    if (!origin) {
      if (isMultiOrigin) {
        const error = new Error(shippingOrigins.MISSING_ORIGIN_MESSAGE);
        error.status = 409;
        error.code = 'ORIGIN_INVALID';
        error.reason = 'ORIGIN_INVALID';
        error.lineError = { type: item.type, externalId: item.externalId, reason: 'ORIGIN_INVALID' };
        throw error;
      }
      shipping.throwShippingConflict({
        reason: shipping.SHIPPING_CONFIG_ERROR,
        diagnostic: shippingOrigins.MISSING_ORIGIN_MESSAGE,
        strapi,
        productIds: [item.externalId],
        itemIds: [item.externalId],
        originId: null,
      });
    }
    if (!seen.has(origin.originId)) {
      seen.add(origin.originId);
      originIds.push(origin.originId);
    }
  }
  return originIds;
}

function multiOriginStampFingerprint(input, items, address, groupFacts, stamp) {
  const code = couponCode(input);
  return JSON.stringify([
    input.buyerExternalUserId,
    items,
    code,
    address.addressVersion,
    groupFacts.map((gf) => ({
      originId: gf.origin.originId,
      cityId: gf.origin.cityId,
      lines: gf.lines.map((row) => ({
        externalId: row.externalId,
        price: row.price,
        discountedPrice: row.discountedPrice,
        weightGrams: row.weightGrams,
        boxTypeId: row.boxTypeId,
        isFragile: row.isFragile,
      })),
    })),
    stamp,
  ]);
}

async function collectMultiOriginProducts(strapi, items, userId) {
  const groupsMap = new Map();
  for (const item of items) {
    if (item.type !== 'product') {
      continue;
    }
    const record = await stock.assertPublished(strapi, item);
    const origin = shippingOrigins.normalizeOrigin(record.shippingOrigin);
    if (!origin) {
      shipping.throwShippingConflict({
        reason: shipping.SHIPPING_CONFIG_ERROR,
        diagnostic: shippingOrigins.MISSING_ORIGIN_MESSAGE,
        strapi,
        userId,
        productIds: [item.externalId],
        itemIds: [item.externalId],
        originId: null,
      });
    }
    if (!groupsMap.has(origin.originId)) {
      groupsMap.set(origin.originId, { origin, products: [] });
    }
    groupsMap.get(origin.originId).products.push({ item, record });
  }
  return [...groupsMap.keys()].sort().map((originId) => groupsMap.get(originId));
}

function buildMultiOriginGroupFacts(productGroups) {
  return productGroups.map(({ origin, products }) => ({
    origin,
    lines: products.map(({ item, record }) => {
      const factors = shipping.requireProductParcelOrConflict(item, record);
      return {
        externalId: item.externalId,
        quantity: item.quantity,
        price: Number(record.price),
        discountedPrice: discountedPrice(record),
        weightGrams: factors.weightGrams,
        boxTypeId: factors.boxTypeId,
        isFragile: factors.isFragile === true,
        parcelFactors: factors,
      };
    }),
  }));
}

async function multiOriginFingerprint(strapi, input, items, address) {
  return withShippingContext(strapi, input?.buyerExternalUserId, items, async () => {
    const settings = await loadSettings(strapi);
    const stamp = shipping.shippingStamp(settings);
    const productGroups = await collectMultiOriginProducts(strapi, items, input.buyerExternalUserId);
    const groupFacts = buildMultiOriginGroupFacts(productGroups);
    return multiOriginStampFingerprint(input, items, address, groupFacts, stamp);
  });
}

async function multiOriginShippingGate(strapi, input, items) {
  if (!items.some((item) => item.type === 'product')) {
    return { route: 'Cart', callsPostex: false, fingerprint: null, quotedGroups: [] };
  }
  return withShippingContext(strapi, input?.buyerExternalUserId, items, async () => {
    const settings = await loadSettings(strapi);
    if (shipping.readMode(settings) !== shipping.MODE_POSTEX) {
      return { route: null, callsPostex: false, fingerprint: null, quotedGroups: [] };
    }
    const productGroups = await collectMultiOriginProducts(strapi, items, input.buyerExternalUserId);
    if (productGroups.length < 2) {
      return { route: 'Cart', callsPostex: false, fingerprint: null, quotedGroups: [] };
    }

    const buyer = await buyerProfile(strapi, input.buyerExternalUserId);
    const address = addressOf(buyer, items, false);
    const groupFacts = buildMultiOriginGroupFacts(productGroups);
    const stamp = shipping.shippingStamp(settings);
    const quotedGroups = groupFacts
      .filter((gf) => {
        const subtotal = gf.lines.reduce((sum, row) => sum + row.discountedPrice * row.quantity, 0);
        return stamp.threshold == null || subtotal < stamp.threshold;
      })
      .map((gf) => ({
        rows: shippingRows(gf.lines),
        addressSnapshot: address.addressSnapshot,
        fromCityId: gf.origin.cityId,
        originId: gf.origin.originId,
        userId: buyer.documentId,
      }));
    return {
      route: 'Batch',
      callsPostex: quotedGroups.length > 0,
      fingerprint: multiOriginStampFingerprint(input, items, address, groupFacts, stamp),
      originIds: groupFacts.map((gf) => gf.origin.originId),
      quotedGroups,
    };
  });
}

async function quoteInContext(strapi, input, items, buyer, address, options = {}) {
  const rows = [];
  const couponItems = [];
  const productRecords = [];
  let itemDiscountInNoor = 0;
  for (const item of items) {
    const line = await resolveCatalogLine(strapi, item, buyer, { checkStock: true });
    if (item.type === 'product') {
      productRecords.push(line.record);
    }
    itemDiscountInNoor = money(itemDiscountInNoor + (line.row.unitPriceInNoor - line.row.discountedUnitPriceInNoor) * line.row.quantity);
    couponItems.push(line.couponItem);
    rows.push(line.row);
  }
  const originalTotalInNoor = money(rows.reduce((sum, item) => sum + item.lineTotalInNoor, 0));
  const couponCode = input.couponCode?.trim().toUpperCase() || null;
  let couponDiscountInNoor = 0;
  const couponItemDiscounts = new Map();
  if (couponCode) {
    const couponResult = await validateCouponOnce(
      strapi,
      couponCode,
      couponItems,
      originalTotalInNoor - itemDiscountInNoor,
    );
    if (!couponResult.valid) {
      invalid(couponResult.message, couponResult.reason || 'COUPON_INVALID');
    }
    couponDiscountInNoor = couponResult.couponDiscountInNoor;
    for (const [idx, amount] of couponResult.discountsByIndex.entries()) {
      couponItemDiscounts.set(idx, amount);
    }
  }
  const origin = shippingOrigins.resolveCartOrigin(productRecords);
  if (origin && options.verifiedOriginIds) {
    assertOriginInVerifiedSet(options.verifiedOriginIds, origin.originId, { isMultiOrigin: false });
  }
  shipping.setContext({ originId: origin?.originId ?? null });
  const delivery = await shipping.calculate(
    strapi,
    rows,
    address.addressSnapshot,
    {
      ...(origin ? { fromCityId: origin.cityId, originId: origin.originId } : {}),
      userId: buyer?.documentId || input?.buyerExternalUserId,
      ...(options.postexOutcome !== undefined ? { postexOutcome: options.postexOutcome } : {}),
      ...(options.quotedTotalIrr != null ? { quotedTotalIrr: options.quotedTotalIrr } : {}),
      ...(options.requirePreparedOutcome === true ? { requirePreparedOutcome: true } : {}),
    },
  );
  const parcelByExternalId = new Map(
    (delivery.parcelQuotes || []).map((quote) => [quote.externalId, quote]),
  );
  const quotedItems = rows.map((row, index) => {
    const rowCatalogDiscount = (row.unitPriceInNoor - row.discountedUnitPriceInNoor) * row.quantity;
    const rawRowCouponDiscount = couponItemDiscounts.has(index)
      ? couponItemDiscounts.get(index)
      : (couponItemDiscounts.get(`${row.type}:${row.externalId}`) || 0);
    const rowCouponDiscount = Math.min(
      Math.max(0, Number(rawRowCouponDiscount) || 0),
      Math.max(0, row.lineTotalInNoor - rowCatalogDiscount),
    );
    const rowPriceInNoor = money(row.lineTotalInNoor - rowCatalogDiscount - rowCouponDiscount);
    const { discountedUnitPriceInNoor, parcelFactors, unitSupplyCostAmount, unitSupplyCostCurrency, ...cleanRow } = row;
    const quotedParcel = parcelByExternalId.get(row.externalId);
    const parcel = quotedParcel
      ? {
        weightGrams: quotedParcel.weightGrams,
        lengthCm: quotedParcel.lengthCm,
        widthCm: quotedParcel.widthCm,
        heightCm: quotedParcel.heightCm,
        boxTypeId: quotedParcel.boxTypeId,
        declaredValueIrr: quotedParcel.declaredValueIrr,
        isFragile: quotedParcel.isFragile === true,
      }
      : (row.type === 'product' && parcelFactors
        ? {
          weightGrams: parcelFactors.weightGrams,
          lengthCm: parcelFactors.lengthCm,
          widthCm: parcelFactors.widthCm,
          heightCm: parcelFactors.heightCm,
          boxTypeId: parcelFactors.boxTypeId,
          declaredValueIrr: null,
          isFragile: parcelFactors.isFragile === true,
        }
        : undefined);
    return {
      ...cleanRow,
      externalCourseId: row.externalId,
      basePriceInNoor: row.unitPriceInNoor,
      itemDiscountInNoor: rowCatalogDiscount,
      couponDiscountInNoor: rowCouponDiscount,
      priceInNoor: rowPriceInNoor,
      unitSupplyCostAmount: unitSupplyCostAmount ?? null,
      unitSupplyCostCurrency: unitSupplyCostCurrency ?? null,
      ...(parcel ? { parcel } : {}),
    };
  });
  const priceInNoor = money(originalTotalInNoor - itemDiscountInNoor - couponDiscountInNoor + delivery.shippingAmountInNoor);
  const { parcelQuotes, ...deliveryPublic } = delivery;
  return {
    cartId: input.cartId,
    reservationId: input.cartId,
    buyerExternalUserId: buyer.documentId,
    couponCode,
    items: quotedItems,
    courses: quotedItems.filter(i => i.type === 'course' || i.type === 'course_chapter'),
    originalTotalInNoor,
    itemDiscountInNoor,
    couponDiscountInNoor,
    ...deliveryPublic,
    ...address,
    shippingOriginId: origin?.originId ?? null,
    shippingOriginLabel: origin?.displayName ?? null,
    shippingOriginCityId: origin?.cityId ?? null,
    priceInNoor,
  };
}

async function assertAvailable(strapi, snapshot) {
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  return withShippingContext(strapi, snapshot?.buyerExternalUserId, items, () =>
    assertAvailableInContext(strapi, snapshot));
}

async function assertAvailableInContext(strapi, snapshot) {
  const buyer = await buyerProfile(strapi, snapshot.buyerExternalUserId);
  for (const item of snapshot.items.filter((row) => row.type !== 'product')) {
    try {
      const resolved = await resolveItem(strapi, item.externalId, { missingStatus: 409 });
      if (resolved.type !== item.type || resolved.parentExternalId !== item.parentExternalId) {
        stock.lineFailure(item, 'SALE_STOPPED');
      }
      await assertOwnership(strapi, buyer, resolved);
    } catch (error) {
      if (error.status && !error.lineError) {
        error.lineError = { externalId: item.externalId, type: item.type, quantity: item.quantity, reason: error.reason || 'SALE_STOPPED' };
      }
      throw error;
    }
  }
  for (const item of snapshot.items.filter((row) => row.type === 'product')) {
    const line = {
      externalId: item.externalId || item.externalCourseId,
      type: 'product',
      quantity: item.quantity,
    };
    const record = await stock.assertPublished(strapi, line);
    if ((record.parentDocumentId || null) !== (item.parentExternalId || null)) {
      stock.lineFailure(line, 'SALE_STOPPED');
    }
    shipping.requireProductParcelOrConflict(line, record);
  }
}

module.exports = {
  selection, compareItems, buyerProfile, addressOf, quote, assertAvailable, invalid,
  fingerprint, shippingGate, quoteShippingIrr, quoteShippingOutcome, withShippingContext,
  multiOriginShippingGate, multiOriginFingerprint,
  resolveCatalogLine, validateCouponOnce, buildGroupDelivery,
  assertPhysicalOriginsActiveInByeMoney, assertOriginInVerifiedSet, collectPhysicalOriginIds,
  money, readSupplyCostAmount, readSupplyCostCurrency,
};
