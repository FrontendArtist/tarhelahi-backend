'use strict';

/**
 * order controller
 */

const { createCoreController } = require('@strapi/strapi').factories;
const revenueStatsService = require('../services/revenue-stats');
const { cancelAfterCartRemoval } = require('../services/abandoned-order');
const { toCode } = require('../../../services/financialEnums');
const { syncUserPurchases } = require('../services/order-delivery');

const canManageOrders = ctx => ctx.state?.auth?.strategy?.name === 'api-token' ||
  ctx.state?.user?.role?.type === 'administrator';

function formatAdminActorName(user) {
  if (!user || typeof user !== 'object') return null;
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return fullName || user.username || user.email || (user.id != null ? String(user.id) : null);
}

const KNOWN_DELIVERY_ERROR_CODES = new Set([
  'COURSE_NOT_FOUND',
  'INVALID_COURSE_ITEM',
  'ORDER_USER_NOT_FOUND',
]);

async function stockResponse(ctx, action) {
  try {
    return await action();
  } catch (error) {
    if (error?.isCourseAccessDeliveryError || error?.deliveryCode) {
      const hasKnownCode = KNOWN_DELIVERY_ERROR_CODES.has(error?.deliveryCode);
      ctx.status = error.status || 500;
      return {
        code: hasKnownCode ? error.deliveryCode : 'COURSE_ACCESS_DELIVERY_FAILED',
        error: hasKnownCode
          ? error.message
          : 'ثبت دسترسی دوره با خطا مواجه شد و تغییر سفارش بازگردانده شد.',
      };
    }
    if (!error.status || !error.code?.startsWith('CART_')) {
      throw error;
    }
    ctx.status = error.status;
    return {
      code: error.code,
      error: error.message,
      ...(error.lineError ? { lineError: error.lineError } : {}),
    };
  }
}

function getStatusRank(order) {
  const attrs = order?.attributes || order || {};
  const orderStatus = String(toCode('api::order.order', 'orderStatus', attrs.orderStatus) || '').trim().toLowerCase();
  const paymentStatus = String(toCode('api::order.order', 'paymentStatus', attrs.paymentStatus) || '').trim().toLowerCase();
  const paymentMethod = String(toCode('api::order.order', 'paymentMethod', attrs.paymentMethod) || '').trim().toLowerCase();
  const hasReceipt = Boolean(attrs.receiptImage || attrs.receiptImageUrl);

  const isWaitingReceipt =
    (paymentMethod === 'card_to_card' && paymentStatus === 'pending_verification') ||
    (hasReceipt && orderStatus === 'pending');

  if (isWaitingReceipt) return 1;
  if (orderStatus === 'pending') return 2;
  if (['paid', 'shipped', 'delivered'].includes(orderStatus) || paymentStatus === 'paid') return 3;
  if (orderStatus === 'canceled') return 4;
  return 5;
}

module.exports = createCoreController('api::order.order', ({ strapi }) => ({
  async cancelAbandoned(ctx) {
    if (ctx.state?.auth?.strategy?.name !== 'api-token') return ctx.forbidden('لغو سفارش از این مسیر فقط برای سرویس سایت مجاز است.');
    const result = await cancelAfterCartRemoval(strapi, ctx.request?.body?.data || {});
    if (result.error) return ctx.badRequest(result.error);
    return result;
  },
  // Closed: new purchases go through the ByeMoney cart; Strapi no longer creates pending orders.
  async checkout(ctx) {
    ctx.status = 410;
    return {
      code: 'ORDER_CHECKOUT_CLOSED',
      error: 'ثبت سفارش جدید در این مسیر بسته شده است؛ خرید از سبد انجام می‌شود.',
    };
  },

  async update(ctx) {
    if (!canManageOrders(ctx)) return ctx.forbidden('تغییر مستقیم سفارش برای کاربر مجاز نیست.');
    const editorName = ctx.state?.user ? formatAdminActorName(ctx.state.user) : null;
    const bodyData = ctx.request?.body?.data;
    if (editorName && bodyData && typeof bodyData === 'object' && !Array.isArray(bodyData)) {
      bodyData.lastEditedBy = editorName;
    }
    return stockResponse(ctx, () => super.update(ctx));
  },

  /**
   * Safely re-run course/chapter delivery for an already-paid legacy order
   * without touching payment status, coupons, inventory reservations, or financial records.
   * POST /api/orders/:id/recover-delivery
   */
  async recoverDelivery(ctx) {
    if (!canManageOrders(ctx)) {
      return ctx.forbidden('بازیابی تحویل سفارش فقط برای ادمین یا سرویس سایت مجاز است.');
    }

    const orderIdentifier = ctx.params?.id;
    if (!orderIdentifier) {
      ctx.status = 400;
      return {
        success: false,
        code: 'INVALID_ORDER_ID',
        error: 'شناسهٔ سفارش الزامی است.',
      };
    }

    try {
      const outcome = await syncUserPurchases(orderIdentifier);
      if (!outcome?.found) {
        ctx.status = 404;
        return {
          success: false,
          code: 'ORDER_NOT_FOUND',
          error: 'سفارش مورد نظر یافت نشد.',
        };
      }
      if (!outcome.isPaid) {
        ctx.status = 409;
        return {
          success: false,
          code: 'ORDER_NOT_PAID',
          error: 'بازیابی تحویل فقط برای سفارش‌های پرداخت‌شده مجاز است.',
        };
      }

      return ctx.send({
        success: true,
        orderId: outcome.orderId,
        documentId: outcome.documentId,
        deliveryStatus: 'delivered',
        coursesConnected: outcome.coursesConnected,
        chaptersMerged: outcome.chaptersMerged,
      });
    } catch (error) {
      strapi.log.error('[recoverDelivery] Error:', error);
      const hasKnownCode = KNOWN_DELIVERY_ERROR_CODES.has(error?.deliveryCode);
      ctx.status = error?.status || 500;
      return {
        success: false,
        code: hasKnownCode ? error.deliveryCode : 'COURSE_ACCESS_DELIVERY_FAILED',
        error: hasKnownCode
          ? error.message
          : 'بازیابی دسترسی دوره با خطا مواجه شد.',
      };
    }
  },
  /**
   * Create an order with validation:
   * Blocks direct client/user creation of light_topup orders with card_to_card.
   * Noor top-up for users is online-only through the SEP gateway.
   * Card-to-card for Noor remains strictly an admin-assisted flow inside ByeMoney.
   * POST /api/orders
   */
  async create(ctx) {
    if (!canManageOrders(ctx)) return ctx.forbidden('ثبت مستقیم سفارش برای کاربر مجاز نیست.');
    const data = ctx.request?.body?.data || ctx.request?.body || {};
    const paymentMethod = String(toCode('api::order.order', 'paymentMethod', data.paymentMethod) || '').trim().toLowerCase();
    const items = Array.isArray(data.items) ? data.items : [];
    const notes = typeof data.notes === 'string' ? data.notes : '';

    const isLightTopup =
      items.some(
        (item) =>
          item &&
          (item.slug === 'light-topup' ||
            item.type === 'light_topup' ||
            (typeof item.title === 'string' && item.title.includes('شارژ نور')))
      ) ||
      notes.includes('[LIGHT_AMOUNT:') ||
      notes.includes('[TOPUP_ID:');

    if (paymentMethod === 'card_to_card' && isLightTopup) {
      return ctx.badRequest(
        'شارژ نور از طریق کارت به کارت مستقیم کاربر غیرفعال است. لطفاً از درگاه پرداخت آنلاین استفاده فرمایید.'
      );
    }

    const orderStatus = (data.orderStatus || '').trim().toLowerCase();
    const paymentStatus = (data.paymentStatus || '').trim().toLowerCase();
    const paidStatuses = ['paid', 'confirmed', 'processing', 'shipped', 'delivered'];
    const hasCourseOrChapterItem = items.some(
      (item) =>
        item &&
        (item.__component === 'order.course-order-item' ||
          Boolean(item.courseId) ||
          Boolean(item.chapterId) ||
          Boolean(item.chapterIntegrationId))
    );

    if (hasCourseOrChapterItem || paidStatuses.includes(orderStatus) || paymentStatus === 'paid') {
      return ctx.badRequest(
        'ثبت سفارش دوره، فصل یا سفارش پرداخت‌شده خارج از سبد بای‌مانی مجاز نیست.'
      );
    }

    return stockResponse(ctx, () => super.create(ctx));
  },

  /**
   * Find orders with optional multi-tier statusPriority sorting across entire database
   * GET /api/orders
   */
  async find(ctx) {
    if (!canManageOrders(ctx)) {
      return ctx.forbidden('دسترسی به فهرست سفارش‌ها فقط برای ادمین یا سرویس سایت مجاز است.');
    }

    const isPrioritySort = ctx.query.statusPriority === 'true' || ctx.query.statusPriority === true;

    if (!isPrioritySort) {
      return super.find(ctx);
    }

    try {
      const originalQuery = { ...ctx.query };
      const limit = Math.min(
        100,
        Math.max(
          1,
          parseInt(
            originalQuery.pagination?.limit ??
              originalQuery.limit ??
              originalQuery.pagination?.pageSize ??
              '20',
            10
          ) || 20
        )
      );
      let start = 0;
      if (originalQuery.pagination?.start !== undefined || originalQuery.start !== undefined) {
        start = Math.max(0, parseInt(originalQuery.pagination?.start ?? originalQuery.start ?? '0', 10) || 0);
      } else if (originalQuery.pagination?.page !== undefined) {
        const page = Math.max(1, parseInt(originalQuery.pagination.page, 10) || 1);
        start = (page - 1) * limit;
      }

      // فاز ۱: دریافت سبک فقط فیلدهای لازم برای مرتب‌سازی اولویت‌دار (جلوگیری از بارگذاری populate سنگین روی ۱۰۰۰ سفارش)
      ctx.query = {
        ...(originalQuery.filters ? { filters: originalQuery.filters } : {}),
        ...(originalQuery.status ? { status: originalQuery.status } : {}),
        ...(originalQuery.locale ? { locale: originalQuery.locale } : {}),
        fields: ['orderStatus', 'paymentStatus', 'paymentMethod', 'receiptImageUrl', 'createdAt'],
        populate: { receiptImage: { fields: ['id'] } },
        pagination: { limit: 1000 },
      };

      const stubResponse = await super.find(ctx);
      const allStubs = [...(stubResponse?.data || [])];

      allStubs.sort((a, b) => {
        const rankA = getStatusRank(a);
        const rankB = getStatusRank(b);
        if (rankA !== rankB) {
          return rankA - rankB;
        }
        const dateA = new Date(a.createdAt || a.attributes?.createdAt || 0).getTime();
        const dateB = new Date(b.createdAt || b.attributes?.createdAt || 0).getTime();
        return dateB - dateA;
      });

      const pageStubs = allStubs.slice(start, start + limit);
      const paginationMeta = {
        start,
        limit,
        total: allStubs.length,
        page: Math.floor(start / limit) + 1,
        pageSize: limit,
        pageCount: Math.ceil(allStubs.length / limit) || 1,
      };

      if (pageStubs.length === 0) {
        return {
          data: [],
          meta: { pagination: paginationMeta },
        };
      }

      const pageDocIds = pageStubs.map((item) => item?.documentId).filter(Boolean);
      if (pageDocIds.length === pageStubs.length) {
        // فاز ۲: واکشی کامل (populate) فقط برای سفارش‌های همان صفحه
        const idFilter = { documentId: { $in: pageDocIds } };
        const nextQuery = {
          ...originalQuery,
          filters: originalQuery.filters ? { $and: [originalQuery.filters, idFilter] } : idFilter,
          pagination: { limit: pageDocIds.length },
        };
        delete nextQuery.statusPriority;
        delete nextQuery.start;
        delete nextQuery.limit;
        ctx.query = nextQuery;

        const pageResponse = await super.find(ctx);
        const rankByDocId = new Map(pageDocIds.map((id, idx) => [id, idx]));
        const orderedPageData = [...(pageResponse?.data || [])].sort(
          (a, b) => (rankByDocId.get(a?.documentId) ?? 0) - (rankByDocId.get(b?.documentId) ?? 0)
        );

        return {
          data: orderedPageData,
          meta: { pagination: paginationMeta },
        };
      }

      return {
        data: pageStubs,
        meta: { pagination: paginationMeta },
      };
    } catch (err) {
      console.error('[OrderController find Error]:', err);
      return super.find(ctx);
    }
  },

  /**
   * Find single order by id/documentId (admin or service token only)
   * GET /api/orders/:id
   */
  async findOne(ctx) {
    if (!canManageOrders(ctx)) {
      return ctx.forbidden('دسترسی به جزئیات سفارش فقط برای ادمین یا سرویس سایت مجاز است.');
    }

    return super.findOne(ctx);
  },

  /**
   * Get real-time revenue and sales statistics (daily, weekly, monthly, Persian month, and KPI metrics)
   * GET /api/orders/revenue-stats
   */
  async revenueStats(ctx) {
    if (!canManageOrders(ctx)) return ctx.forbidden('دسترسی به آمار درآمد سفارش‌ها فقط برای ادمین مجاز است.');
    try {
      const orders = await strapi.db.query('api::order.order').findMany({
        select: [
          'id',
          'totalPrice',
          'currency',
          'paymentStatus',
          'orderStatus',
          'paymentMethod',
          'isFree',
          'createdAt',
          'updatedAt',
        ],
        populate: ['items'],
        orderBy: { id: 'desc' },
      });

      const stats = revenueStatsService.calculateRevenueMetrics(orders || []);
      return ctx.send(stats);
    } catch (err) {
      strapi.log.error('[revenueStats] Error:', err);
      ctx.throw(500, 'خطا در محاسبه آمار درآمد');
    }
  },

  /**
   * Bulk settle orders in a single DB transaction — avoids N individual PUT requests
   * POST /api/orders/bulk-settle
   *
   * Body: { orderDocumentIds: string[], settlementDocumentId: string, settledAt: string }
   *
   * Returns: { settled: number } — count of rows actually updated
   */
  async bulkSettle(ctx) {
    if (!canManageOrders(ctx)) return ctx.forbidden('دسترسی به تسویه دسته‌ای سفارش‌ها فقط برای ادمین مجاز است.');
    try {
      const { orderDocumentIds, settlementDocumentId, settledAt } = ctx.request.body;

      // ── اعتبارسنجی ورودی ────────────────────────────────────────────────────
      if (!Array.isArray(orderDocumentIds) || orderDocumentIds.length === 0) {
        return ctx.badRequest('orderDocumentIds آرایه‌ای خالی یا نامعتبر است');
      }
      if (!settlementDocumentId) {
        return ctx.badRequest('settlementDocumentId اجباری است');
      }

      const settledAtDate = settledAt ? new Date(settledAt) : new Date();

      // ── یافتن رکورد settlement از طریق documentId ──────────────────────────
      const settlementRecord = await strapi.db.query('api::settlement.settlement').findOne({
        where: { documentId: settlementDocumentId },
        select: ['id', 'documentId'],
      });

      if (!settlementRecord) {
        return ctx.notFound(`تسویه با documentId="${settlementDocumentId}" یافت نشد`);
      }

      const settlementNumericId = settlementRecord.id;
      const knex = strapi.db.connection;

      // ── یافتن شناسه عددی سفارش‌های واجد شرایط (تسویه‌نشده) ─────────────────
      const targetOrders = await knex('orders')
        .whereIn('document_id', orderDocumentIds)
        .whereNull('settled_at')
        .select('id');

      if (targetOrders.length === 0) {
        return ctx.send({ settled: 0 });
      }

      const targetOrderIds = targetOrders.map((o) => o.id);

      // ── ۱. به‌روزرسانی تاریخ تسویه در جدول orders ─────────────────────────
      const updatedCount = await knex('orders')
        .whereIn('id', targetOrderIds)
        .update({
          settled_at: settledAtDate,
          updated_at: settledAtDate,
        });

      // ── ۲. ثبت رابطه در جدول پیوند orders_settlement_lnk ──────────────────
      await knex('orders_settlement_lnk')
        .whereIn('order_id', targetOrderIds)
        .delete();

      const lnkRows = targetOrderIds.map((orderId, idx) => ({
        order_id: orderId,
        settlement_id: settlementNumericId,
        order_ord: idx + 1,
      }));

      await knex.batchInsert('orders_settlement_lnk', lnkRows, 500);

      strapi.log.info(`[bulkSettle] Successfully settled ${updatedCount} orders → settlement #${settlementNumericId}`);

      return ctx.send({ settled: updatedCount });
    } catch (err) {
      strapi.log.error('[bulkSettle] Error:', err);
      ctx.throw(500, 'خطا در تسویه دسته‌ای سفارش‌ها');
    }
  },
}));

