'use strict';

const byeMoneyPurchaseService = require('../../../services/byeMoneyPurchaseService');

/**
 * ByeMoney <-> TarhElahi Integration Controller (v1)
 * Strict service-to-service read and webhook endpoints for ByeMoney.
 */
const FACTS_CART_CONFLICT_REASONS = new Set([
  'ORIGIN_INVALID',
  'COUPON_INVALID',
  'RESERVATION_EXPIRED',
  'MISSING_BOX',
  'MISSING_WEIGHT',
  'INVALID_SUPPLY_COST',
  'INVALID_SUPPLY_COST_CURRENCY',
  'RELEASED',
  'LEGACY_FACTS_CONFLICT',
]);
const COUPON_ERROR_REASONS = new Set(['COUPON_EXHAUSTED', 'COUPON_INVALID', 'COUPON_USAGE_LIMIT', 'COUPON_MAX_USAGE']);
const STOCK_LINE_REASONS = new Set(['OUT_OF_STOCK', 'INSUFFICIENT_STOCK', 'SALE_STOPPED']);

function cartErrorBody(error) {
  const { SHIPPING_CONFLICT_REASONS } = require('../../../services/cartShipping');
  let reason = null;
  if (
    error.code === 'CART_CONFLICT' &&
    (SHIPPING_CONFLICT_REASONS.includes(error.reason) || FACTS_CART_CONFLICT_REASONS.has(error.reason))
  ) {
    reason = error.reason;
  } else if (error.code === 'CART_INVALID' && COUPON_ERROR_REASONS.has(error.reason)) {
    reason = error.reason;
  } else if (error.code === 'CART_UNAVAILABLE' && STOCK_LINE_REASONS.has(error.lineError?.reason)) {
    reason = error.lineError.reason;
  }
  return {
    code: error.code || 'CART_INVALID',
    error: error.message,
    ...(reason ? { reason } : {}),
    ...(error.lineError ? { lineError: error.lineError } : {}),
  };
}

const FORBIDDEN_LEGACY_BODY_KEYS = new Set([
  'buyerExternalUserId',
  'status',
  'state',
  'groupStatus',
  'topUpRequestId',
  'couponConsumed',
  'couponAllocation',
  'totalPriceInNoor',
  'priceInNoor',
  'couponOverride',
  'batchCouponOverride',
  'reservationSetId',
]);

function hasForbiddenBodyKey(body, allowKeys = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const allow = new Set(allowKeys);
  for (const key of Object.keys(body)) {
    if (!allow.has(key) && FORBIDDEN_LEGACY_BODY_KEYS.has(key)) {
      return key;
    }
  }
  return null;
}

function reservationErrorBody(error, fallbackBatchId = null) {
  return {
    code: error.code || 'BATCH_CONFLICT',
    error: error.message,
    batchId: error.batchId ?? fallbackBatchId ?? null,
    lines: Array.isArray(error.lines) ? error.lines : [],
  };
}

async function reservationSetAction(ctx, action) {
  const batchIdParam = ctx.params?.reservationSetId || null;
  try {
    const body = ctx.request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      ctx.status = 400;
      ctx.body = { code: 'BATCH_INVALID', error: 'بدنهٔ درخواست معتبر نیست.', batchId: batchIdParam, lines: [] };
      return;
    }
    if (batchIdParam && body.reservationSetId !== undefined &&
      String(body.reservationSetId).trim().toLowerCase() !== String(batchIdParam).trim().toLowerCase()) {
      ctx.status = 400;
      ctx.body = { code: 'BATCH_INVALID', error: 'شناسهٔ مجموعه رزرو در بدنه با مسیر مطابقت ندارد.', batchId: batchIdParam, lines: [] };
      return;
    }
    const service = require('../../../services/cartReservationService');
    const input = batchIdParam ? { ...body, reservationSetId: batchIdParam } : { ...body };
    ctx.set('Cache-Control', 'no-store');
    ctx.body = await service[action](strapi, input);
  } catch (error) {
    if (!error.status) throw error;
    ctx.status = error.status;
    ctx.body = reservationErrorBody(error, batchIdParam);
  }
}

async function cartAction(ctx, action) {
  try {
    const service = require('../../../services/byeMoneyCartService');
    const rawBody = ctx.request.body || {};
    if (typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      ctx.status = 400;
      ctx.body = { code: 'CART_INVALID', error: 'بدنهٔ درخواست معتبر نیست.' };
      return;
    }
    if (ctx.params.cartId && rawBody.cartId !== undefined &&
      String(rawBody.cartId).trim().toLowerCase() !== String(ctx.params.cartId).trim().toLowerCase()) {
      ctx.status = 400;
      ctx.body = { code: 'CART_INVALID', error: 'شناسهٔ سبد در بدنه با مسیر مطابقت ندارد.' };
      return;
    }
    const forbiddenKey = hasForbiddenBodyKey(rawBody, ['buyerExternalUserId']);
    if (forbiddenKey) {
      ctx.status = 400;
      ctx.body = { code: 'CART_INVALID', error: `فیلد غیرمجاز در درخواست: ${forbiddenKey}` };
      return;
    }
    const input = { ...rawBody, ...(ctx.params.cartId ? { cartId: ctx.params.cartId } : {}) };
    ctx.body = action === 'prepare' ? await service.prepare(strapi, input) : await service.transition(strapi, input, action);
  } catch (error) {
    if (!error.status) throw error;
    ctx.status = error.status;
    ctx.body = cartErrorBody(error);
  }
}
// هویت فقط از JWT کاربر خوانده می‌شود؛ در نبود نشست معتبر پاسخ ۴۰۱ نوشته و null برمی‌گردد.
async function sessionClaims(ctx) {
  let claims;
  if (ctx.state.user?.documentId) {
    try { claims = await strapi.plugin('users-permissions').service('jwt').getToken(ctx); }
    catch { /* توکن غیرکاربری یا نامعتبر، هویت خریدار نیست. */ }
  }
  if (!claims?.documentId || claims.documentId !== ctx.state.user?.documentId) {
    ctx.status = 401;
    ctx.body = { code: 'CART_UNAUTHORIZED', error: 'نشست شما معتبر نیست.' };
    return null;
  }
  return claims;
}
const ADMIN_ROLES = ['admin', 'administrator'];
module.exports = {
  /** POST /api/course-carts/admin-preview — پیش‌نمایش قیمت دوره/فصل به‌نام ذینفع؛ بدون رزرو و اثر مالی (I11-AO). */
  async previewAdminCart(ctx) {
    const claims = await sessionClaims(ctx);
    if (!claims) return;
    const admin = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { documentId: claims.documentId }, populate: ['role'],
    });
    if (!ADMIN_ROLES.includes(admin?.role?.type)) {
      return ctx.forbidden('دسترسی ادمین لازم است.');
    }
    const { beneficiaryExternalUserId, items } = ctx.request.body || {};
    if (typeof beneficiaryExternalUserId !== 'string' || !beneficiaryExternalUserId.trim() ||
      beneficiaryExternalUserId.length > 100 || !Array.isArray(items) ||
      items.some((item) => !['course', 'course_chapter'].includes(item?.type))) {
      ctx.status = 400;
      ctx.body = { code: 'CART_INVALID', error: 'ذینفع یا اقلام پیش‌نمایش معتبر نیست.' };
      return;
    }
    const beneficiary = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { documentId: beneficiaryExternalUserId }, select: ['documentId'],
    });
    if (!beneficiary) return ctx.notFound('User not found');
    try {
      ctx.set('Cache-Control', 'no-store');
      ctx.body = await require('../../../services/byeMoneyCartService').preview(strapi, {
        buyerExternalUserId: beneficiary.documentId, items,
      });
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = cartErrorBody(error);
    }
  },
  async previewCart(ctx) {
    const claims = await sessionClaims(ctx);
    if (!claims) return;
    try {
      const { externalCourseIds, items, couponCode } = ctx.request.body || {};
      ctx.set('Cache-Control', 'no-store');
      ctx.body = await require('../../../services/byeMoneyCartService').preview(strapi, {
        buyerExternalUserId: claims.documentId, externalCourseIds, items, couponCode,
      });
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = cartErrorBody(error);
    }
  },
  previewReservationSet: ctx => reservationSetAction(ctx, 'preview'),
  async previewCheckoutFacts(ctx) {
    try {
      const body = ctx.request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        ctx.status = 400;
        ctx.body = { code: 'BATCH_INVALID', error: 'بدنهٔ درخواست معتبر نیست.', batchId: null, lines: [] };
        return;
      }
      const service = require('../../../services/checkoutFactsService');
      ctx.set('Cache-Control', 'no-store');
      ctx.body = await service.preview(strapi, body);
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = reservationErrorBody(error, null);
    }
  },
  prepareReservationSet: ctx => reservationSetAction(ctx, 'prepare'),
  async prepareFactsReservationSet(ctx) {
    try {
      const body = ctx.request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        ctx.status = 400;
        ctx.body = { code: 'BATCH_INVALID', error: 'بدنهٔ درخواست معتبر نیست.', batchId: null, lines: [] };
        return;
      }
      const service = require('../../../services/checkoutFactsService');
      ctx.set('Cache-Control', 'no-store');
      ctx.body = await service.prepareReservationSet(strapi, body);
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = reservationErrorBody(error, ctx.request?.body?.reservationSetId ?? null);
    }
  },
  checkReservationSet: ctx => reservationSetAction(ctx, 'check'),
  commitReservationSet: ctx => reservationSetAction(ctx, 'commit'),
  releaseReservationSet: ctx => reservationSetAction(ctx, 'release'),
  async prepareFactsCart(ctx) {
    try {
      const body = ctx.request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        ctx.status = 400;
        ctx.body = { code: 'CART_INVALID', error: 'بدنهٔ درخواست معتبر نیست.' };
        return;
      }
      const service = require('../../../services/checkoutFactsService');
      ctx.set('Cache-Control', 'no-store');
      ctx.body = await service.prepareCart(strapi, body);
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = cartErrorBody(error);
    }
  },
  prepareCart: ctx => cartAction(ctx, 'prepare'),
  checkCart: ctx => cartAction(ctx, 'check'),
  commitCart: ctx => cartAction(ctx, 'commit'),
  releaseCart: ctx => cartAction(ctx, 'release'),
  async restockPhysical(ctx) {
    try {
      const service = require('../../../services/physicalCartService');
      ctx.body = await service.restock(strapi, { ...ctx.request.body, cartId: ctx.params.cartId });
    } catch (error) {
      if (!error.status) throw error;
      ctx.status = error.status;
      ctx.body = { code: error.code || 'CART_INVALID', error: error.message };
    }
  },
  /**
   * GET /api/integrations/byemoney/v1/users/:externalUserId
   * Read authoritative user details for ByeMoney integration.
   * Resolves ONLY by the stable external identifier: user.documentId.
   * Numeric database IDs are NOT accepted.
   * Strictly excludes sensitive credentials (password, tokens, OTP).
   */
  async getUser(ctx) {
    const { externalUserId } = ctx.params;

    if (!externalUserId) {
      return ctx.badRequest('externalUserId is required');
    }

    // Strict lookup: resolve ONLY by the canonical external identifier (documentId)
    const user = await strapi.db.query('plugin::users-permissions.user').findOne({
      where: { documentId: externalUserId },
    });

    if (!user) {
      return ctx.notFound('User not found');
    }

    // Strict whitelist-only DTO: zero leakage of password, tokens, OTP, or private data
    return ctx.send({
      externalUserId: user.documentId,
      phoneNumber: user.phoneNumber ?? null,
      email: user.email ?? null,
      firstName: user.firstName ?? null,
      lastName: user.lastName ?? null,
      confirmed: Boolean(user.confirmed),
      blocked: Boolean(user.blocked),
      isMobileVerified: Boolean(user.isMobileVerified),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    });
  },

  /**
   * GET /api/integrations/byemoney/v1/courses/:externalId
   * Read authoritative course catalog DTO for ByeMoney integration.
   * Resolves ONLY by the stable external identifier: course.documentId.
   * Numeric database IDs are NOT accepted.
   * Authoritative Noor price and truthful published/available flags derived from existing system.
   */
  async getCourse(ctx) {
    const externalId = ctx.params.documentId || ctx.params.externalId;

    if (!externalId) {
      return ctx.badRequest('externalId is required');
    }

    // Strict lookup: resolve ONLY by the canonical external identifier (documentId)
    const course =
      (await strapi.db.query('api::course.course').findOne({
        where: { documentId: externalId, publishedAt: { $notNull: true } },
      })) ||
      (await strapi.db.query('api::course.course').findOne({
        where: { documentId: externalId },
      }));

    if (!course) {
      return ctx.notFound('Course not found');
    }

    // Truthful availability logic: in the current Strapi Course model, no separate
    // purchasability flag (active/salesEnabled) exists. Publication status is the
    // authoritative indicator of catalog availability.
    const isPublished = Boolean(course.publishedAt != null);
    const isAvailable = isPublished;

    const basePriceNoor = Number(course.price ?? 0);
    const discountPercent = Number(course.discountPercent ?? 0);
    const discountUntil = course.discountUntil ? new Date(course.discountUntil).getTime() : null;
    const hasActiveDiscount = discountPercent > 0 &&
      (discountUntil === null || discountUntil > Date.now());
    // طبق D07، مبلغ تخفیف به پایین گرد و سپس از قیمت پایه کم می‌شود.
    const discountNoor = hasActiveDiscount ? Math.floor(basePriceNoor * discountPercent / 100) : 0;
    const priceNoor = basePriceNoor - discountNoor;

    return ctx.send({
      source: 'tarh_elahi',
      type: 'course',
      externalId: course.documentId,
      title: course.title,
      slug: course.slug,
      priceNoor,
      published: isPublished,
      available: isAvailable,
      updatedAt: course.updatedAt,
    });
  },

  /**
   * GET /api/integrations/byemoney/v1/chapters/:externalId
   * Read authoritative course chapter catalog DTO for ByeMoney integration.
   * Resolves by chapter.integrationId (UUID).
   * Returns type='course_chapter', externalId, and parentExternalId=course.documentId.
   */
  async getChapter(ctx) {
    const externalId = ctx.params.documentId || ctx.params.externalId;

    if (!externalId || !externalId.trim()) {
      return ctx.badRequest('externalId is required');
    }

    const trimmedExternalId = externalId.trim();

    // Find course containing the chapter (prefer published version)
    let course =
      (await strapi.db.query('api::course.course').findOne({
        where: {
          chapters: { integrationId: trimmedExternalId },
          publishedAt: { $notNull: true },
        },
        populate: ['chapters'],
      })) ||
      (await strapi.db.query('api::course.course').findOne({
        where: {
          chapters: { integrationId: trimmedExternalId },
        },
        populate: ['chapters'],
      }));

    if (!course || !Array.isArray(course.chapters)) {
      return ctx.notFound('Chapter not found');
    }

    const chapterIndex = course.chapters.findIndex(
      (ch) => ch && ch.integrationId === trimmedExternalId
    );

    if (chapterIndex === -1) {
      return ctx.notFound('Chapter not found');
    }

    const chapter = course.chapters[chapterIndex];
    const isPublished = Boolean(course.publishedAt != null);
    const isAvailable = Boolean(isPublished && course.isChaptered === true);

    return ctx.send({
      source: 'tarh_elahi',
      type: 'course_chapter',
      externalId: chapter.integrationId,
      parentExternalId: course.documentId,
      title: chapter.title,
      slug: course.slug ? `${course.slug}-chapter-${chapterIndex + 1}` : null,
      priceNoor: Number(chapter.price ?? 0),
      duration: chapter.duration ?? '00:00',
      published: isPublished,
      available: isAvailable,
      updatedAt: course.updatedAt,
    });
  },

  /**
   * GET /api/integrations/byemoney/v1/products/:externalId
   * Read authoritative product catalog DTO for ByeMoney integration.
   * Resolves by product.documentId.
   */
  async getProduct(ctx) {
    const externalId = ctx.params.documentId || ctx.params.externalId;

    if (!externalId || !externalId.trim()) {
      return ctx.badRequest('externalId is required');
    }

    const trimmedExternalId = externalId.trim();
    const normalizedExternalId = trimmedExternalId.toLowerCase();

    // Strict lookup: resolve by canonical product documentId or variant integrationId
    let product =
      (await strapi.db.query('api::product.product').findOne({
        where: { documentId: trimmedExternalId, publishedAt: { $notNull: true } },
        populate: { variants: true },
      })) ||
      (await strapi.db.query('api::product.product').findOne({
        where: { documentId: trimmedExternalId },
        populate: { variants: true },
      }));

    let matchedVariant = null;
    if (!product) {
      product =
        (await strapi.db.query('api::product.product').findOne({
          where: { variants: { integrationId: normalizedExternalId }, publishedAt: { $notNull: true } },
          populate: { variants: true },
        })) ||
        (await strapi.db.query('api::product.product').findOne({
          where: { variants: { integrationId: normalizedExternalId } },
          populate: { variants: true },
        }));
      if (product && Array.isArray(product.variants)) {
        matchedVariant = product.variants.find(
          (v) => typeof v?.integrationId === 'string' && v.integrationId.trim().toLowerCase() === normalizedExternalId,
        ) || null;
      }
    }

    if (!product) {
      return ctx.notFound('Product not found');
    }

    const isPublished = Boolean(product.publishedAt != null);
    const targetRecord = matchedVariant || product;
    const hasActiveVariants = Boolean(
      product.hasVariants === true && Array.isArray(product.variants) && product.variants.length > 0,
    );
    const isAvailable = matchedVariant
      ? Boolean(
          isPublished
          && product.hasVariants === true
          && (product.isAvailable ?? true)
          && (matchedVariant.isAvailable ?? true)
          && ((matchedVariant.stock ?? 0) > 0),
        )
      : Boolean(
          isPublished && !hasActiveVariants && (product.isAvailable ?? true) && ((product.stock ?? 1) > 0),
        );

    const rawPriceNoor = Number(targetRecord.price ?? 0);
    let basePriceNoor = rawPriceNoor;
    if (matchedVariant) {
      const { parseVariantSalePrice, VARIANT_SALE_PRICE_MESSAGE } = require('../../../services/productVariantIdentity');
      const wholePrice = parseVariantSalePrice(rawPriceNoor);
      if (wholePrice == null) {
        return ctx.badRequest(VARIANT_SALE_PRICE_MESSAGE);
      }
      basePriceNoor = wholePrice;
    }
    // purchasePrice هزینه تأمین ریالی است، نه قیمت نور. مصرف‌کننده نباید آن را نور حساب کند.
    let unitSupplyCostAmount = null;
    let unitSupplyCostCurrency = null;

    if (targetRecord.purchasePrice != null && targetRecord.purchasePrice !== '') {
      const parsedCost = Number(targetRecord.purchasePrice);
      if (!Number.isFinite(parsedCost) || parsedCost < 0) {
        return ctx.badRequest('unitSupplyCostAmount must be a non-negative IRR amount');
      }
      const currency = targetRecord.purchasePriceCurrency == null || targetRecord.purchasePriceCurrency === ''
        ? 'IRR'
        : targetRecord.purchasePriceCurrency;
      if (currency !== 'IRR') {
        return ctx.badRequest('unitSupplyCostCurrency must be IRR');
      }
      unitSupplyCostAmount = parsedCost;
      unitSupplyCostCurrency = 'IRR';
    }

    return ctx.send({
      source: 'tarh_elahi',
      type: 'product',
      externalId: matchedVariant ? normalizedExternalId : product.documentId,
      parentExternalId: matchedVariant ? product.documentId : null,
      title: matchedVariant ? `${product.title} - ${matchedVariant.title}` : product.title,
      slug: product.slug,
      priceNoor: basePriceNoor,
      unitSupplyCostAmount,
      unitSupplyCostCurrency,
      stock: Number(targetRecord.stock ?? 0),
      published: isPublished,
      available: isAvailable,
      updatedAt: product.updatedAt,
    });
  },

  /**
   * GET /api/integrations/byemoney/v1/shipping/collection-type
   * Service read of the global collection method. Empty or unknown values become the approved default.
   */
  async shippingCollectionType(ctx) {
    const { readDispatch } = require('../../../services/shippingCollection');
    ctx.body = await readDispatch(strapi);
  },

  /**
   * POST /api/integrations/byemoney/v1/localities/carrier-code
   * Service read: our city documentId, or an exact stored name pair, to the carrier code on that row.
   */
  async carrierCityCode(ctx) {
    const localities = require('../../../services/localities');
    const body = ctx.request.body || {};
    const hasDocumentId = typeof body.cityDocumentId === 'string' && body.cityDocumentId.trim().length > 0;
    const hasName = typeof body.province === 'string' || typeof body.city === 'string';
    if (body.cityDocumentId != null && typeof body.cityDocumentId !== 'string') {
      return ctx.badRequest('شناسهٔ شهر معتبر نیست.');
    }
    if (!hasDocumentId && !hasName) {
      return ctx.badRequest('شناسهٔ شهر یا نام دقیق استان و شهر لازم است.');
    }
    const carrierCityCode = await localities.carrierCityCode(strapi, body);
    if (carrierCityCode == null) {
      return ctx.notFound('شهر در جدول محل یافت نشد.');
    }
    ctx.body = { carrierCityCode };
  },

  /**
   * POST /api/integrations/byemoney/v1/purchases/confirm
   * Receives course purchase confirmation webhook from ByeMoney.
   * Grants user access to the course idempotently.
   */
  async confirmPurchase(ctx) {
    try {
      const payload = ctx.request.body;
      const result = await byeMoneyPurchaseService.confirmPurchase(payload);

      if (result.httpStatus === 200 && result.response?.status === 'granted' && typeof strapi?.service === 'function') {
        try {
          await strapi.service('api::notification.notification')?.notifyByeMoneySinglePurchase({
            purchaseId: result.response.purchaseId,
            buyerExternalUserId: payload?.buyerExternalUserId || payload?.strapiUserId,
            title: payload?.snapshot?.title || payload?.item?.title || null,
          });
        } catch (notifErr) {
          strapi.log?.error?.(`[ByeMoney Purchase Notification] Failed: ${notifErr?.message || notifErr}`);
        }
      }

      ctx.status = result.httpStatus;
      ctx.body = result.response;
      return ctx.body;
    } catch (error) {
      strapi.log?.error?.(`[ByeMoney Purchase Webhook] Unexpected error: ${error.message}`);
      ctx.status = 500;
      ctx.body = {
        success: false,
        purchaseId:
          typeof ctx.request?.body?.purchaseId === 'string'
            ? ctx.request.body.purchaseId
            : typeof ctx.request?.body?.dealId === 'string'
            ? ctx.request.body.dealId
            : '',
        status: 'error',
        message: 'Internal server error while processing purchase confirmation',
      };
      return ctx.body;
    }
  },

  /**
   * POST /api/integrations/byemoney/v1/notifications
   * Receives post-purchase / payment / shipping notification events from ByeMoney.
   */
  async createNotification(ctx) {
    const body = ctx.request.body || {};
    const res = await strapi.service('api::notification.notification').upsertExternalNotification(body);

    if (res.status === 'invalid') {
      return ctx.badRequest(res.message);
    }
    if (res.status === 'user_not_found') {
      return ctx.notFound('کاربر یافت نشد.');
    }

    ctx.status = 200;
    ctx.body = {
      success: true,
      id: res.notification?.documentId || res.notification?.id || null,
    };
    return ctx.body;
  },

  /**
   * POST /api/integrations/byemoney/v1/shipping-origins/upsert
   * Mirrors an active/configured ByeMoney shipping origin into Strapi's shipping_origins relation table
   * so products in Strapi can reference newly created ByeMoney origins immediately.
   */
  async upsertShippingOrigin(ctx) {
    const body = ctx.request.body || {};
    const originId = typeof body.originId === 'string' ? body.originId.trim() : '';
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const cityExternalId = Number(body.cityExternalId);

    if (
      !originId
      || originId.length > 50
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(originId)
      || !displayName
      || displayName.length > 200
      || !Number.isSafeInteger(cityExternalId)
      || cityExternalId < 1
    ) {
      ctx.status = 400;
      ctx.body = { code: 'ORIGIN_INVALID', error: 'اطلاعات مبدأ ارسال معتبر نیست.' };
      return;
    }

    const city = await strapi.db.query('api::city.city').findOne({
      where: { externalId: cityExternalId },
    });
    if (!city) {
      ctx.status = 404;
      ctx.body = { code: 'CITY_NOT_FOUND', error: 'شهر انتخاب‌شده در استرپی یافت نشد.' };
      return;
    }

    const originQuery = strapi.db.query('api::shipping-origin.shipping-origin');
    const existing = await originQuery.findOne({ where: { originId } });
    const data = { originId, displayName, city: city.id };
    const saved = existing
      ? await originQuery.update({ where: { id: existing.id }, data })
      : await originQuery.create({ data });

    ctx.status = existing ? 200 : 201;
    ctx.body = {
      success: true,
      created: !existing,
      originId: saved.originId,
      displayName: saved.displayName,
      cityExternalId,
      documentId: saved.documentId || null,
    };
  },
};
