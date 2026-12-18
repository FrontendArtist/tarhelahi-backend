'use strict';

jest.mock('../../src/services/stockReservation', () => ({
  normalizeExternalId: (id) => String(id).trim(),
  assertPublished: jest.fn(),
  available: jest.fn(),
  lineFailure: jest.fn((item, reason) => {
    const err = new Error(reason);
    err.status = 409;
    err.code = 'CART_STOCK_UNAVAILABLE';
    err.lineError = { ...item, reason };
    throw err;
  }),
  conflict: jest.fn((msg) => {
    const err = new Error(msg);
    err.status = 409;
    err.code = 'CART_CONFLICT';
    throw err;
  }),
}));

jest.mock('../../src/services/chapterCatalog', () => ({
  resolveItem: jest.fn(),
  assertOwnership: jest.fn(),
  quoteChapteredCourse: jest.fn(),
}));

jest.mock('../../src/services/cartShipping', () => ({
  setContext: jest.fn(),
  bindContext: jest.fn((_ctx, fn) => fn()),
  requireProductParcelOrConflict: jest.fn(() => ({
    weightGrams: 500,
    boxTypeId: 2,
    isFragile: false,
  })),
  calculate: jest.fn(async (_strapi, _rows, _addr, opts) => ({
    shippingAmountInNoor: opts.originId === 'tabriz' ? 30 : 45,
    packagingAmountInNoor: 0,
    estimatedCarrierCostIrr: null,
    requestPostexPackaging: false,
    shippingRuleLabel: 'ارسال استاندارد',
  })),
  SHIPPING_CONFIG_ERROR: 'SHIPPING_CONFIG_ERROR',
  throwShippingConflict: jest.fn(),
}));

const stock = require('../../src/services/stockReservation');
const chapterCatalog = require('../../src/services/chapterCatalog');
const checkoutBatchService = require('../../src/services/checkoutBatchService');

describe('checkoutBatchService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function buildMockStrapi({ couponResult, batches = [], siblingCarts = [], onCouponUpdate } = {}) {
    const dbBatches = [...batches];
    const couponRow = { id: 1, code: 'SAVE10', usedCount: 1 };
    const trx = {
      raw: jest.fn().mockResolvedValue({}),
    };
    const trxChain = () => ({
      whereRaw: () => ({
        orderBy: () => ({
          forUpdate: () => ({
            select: async () => [{ id: 1 }],
          }),
        }),
      }),
    });
    Object.assign(trx, {
      __proto__: Function.prototype,
    });
    const trxFn = Object.assign(() => trxChain(), { raw: trx.raw });

    const couponService = {
      validateAndCalculate: jest.fn(async (_code, couponItems, total) => {
        if (typeof couponResult === 'function') {
          return couponResult(couponItems, total);
        }
        return couponResult || { valid: false, message: 'کد نامعتبر' };
      }),
      consumeCoupon: jest.fn(async () => ({ success: true })),
    };

    const strapi = {
      db: {
        metadata: {
          get: () => ({ tableName: 'coupons', attributes: { code: { columnName: 'code' } } }),
        },
        transaction: async (cb) => cb({ trx: trxFn }),
        query: (uid) => {
          if (uid === 'plugin::users-permissions.user') {
            return {
              findOne: jest.fn().mockResolvedValue({
                documentId: 'buyer-1',
                confirmed: true,
                blocked: false,
                is_foreigner: false,
                courses: [],
                address: {
                  postalCode: '1234567890',
                  fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
                  recipientName: 'علی رضایی',
                  recipientPhone: '09123456789',
                  cityLink: { documentId: 'city-1', name: 'تهران', province: { name: 'تهران' } },
                },
              }),
            };
          }
          if (uid === 'api::checkout-batch.checkout-batch') {
            return {
              findOne: jest.fn(async ({ where }) => {
                if (where.id) return dbBatches.find((b) => b.id === where.id) || null;
                if (where.batchId) return dbBatches.find((b) => b.batchId === where.batchId) || null;
                if (where.topUpRequestId) return dbBatches.find((b) => b.topUpRequestId === where.topUpRequestId) || null;
                return null;
              }),
              findMany: jest.fn(async () => dbBatches),
              create: jest.fn(async ({ data }) => {
                const row = { id: dbBatches.length + 1, ...data };
                dbBatches.push(row);
                return row;
              }),
              update: jest.fn(async ({ where, data }) => {
                const idx = dbBatches.findIndex((b) => b.id === where.id);
                if (idx >= 0) {
                  dbBatches[idx] = { ...dbBatches[idx], ...data };
                  return dbBatches[idx];
                }
                return null;
              }),
            };
          }
          if (uid === 'api::byemoney-cart.byemoney-cart') {
            return {
              findMany: jest.fn(async () => siblingCarts),
            };
          }
          if (uid === 'api::coupon.coupon') {
            return {
              findOne: jest.fn(async () => couponRow),
              update: jest.fn(async ({ data }) => {
                couponRow.usedCount = data.usedCount;
                onCouponUpdate?.(data.usedCount);
                return couponRow;
              }),
            };
          }
          return null;
        },
      },
      service: (uid) => (uid === 'api::coupon.coupon' ? couponService : null),
    };

    return { strapi, couponService, dbBatches, couponRow };
  }

  it('groups multi-origin physical items and digital items and splits global coupon across groups', async () => {
    stock.assertPublished.mockImplementation(async (_s, item) => {
      if (item.externalId === 'p-tabriz') {
        return {
          id: 10, documentId: 'p-tabriz', slug: 'p-tabriz', title: 'محصول تبریز',
          price: 100, shippingOrigin: { originId: 'tabriz', displayName: 'تبریز', city: { externalId: 74 } },
        };
      }
      return {
        id: 20, documentId: 'p-ramsar', slug: 'p-ramsar', title: 'محصول رامسر',
        price: 200, shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: { externalId: 88 } },
      };
    });
    stock.available.mockResolvedValue(5);
    chapterCatalog.resolveItem.mockResolvedValue({
      type: 'course',
      parentExternalId: null,
      course: { id: 30, documentId: 'c-1', slug: 'c-1', title: 'دوره ۱', price: 300 },
      chapter: null,
    });
    chapterCatalog.assertOwnership.mockResolvedValue(true);

    const { strapi, couponService } = buildMockStrapi({
      couponResult: (couponItems) => ({
        valid: true,
        discountAmount: 60,
        itemDiscounts: couponItems.map((ci) => ({
          id: ci.id,
          discountAmount: Math.round((ci.price / 600) * 60),
        })),
      }),
    });

    const preview = await checkoutBatchService.previewBatch(strapi, {
      buyerExternalUserId: 'buyer-1',
      couponCode: 'SAVE10',
      items: [
        { externalId: 'p-tabriz', type: 'product', quantity: 1 },
        { externalId: 'p-ramsar', type: 'product', quantity: 1 },
        { externalId: 'c-1', type: 'course', quantity: 1 },
      ],
    });

    expect(preview.isMultiOrder).toBe(true);
    expect(preview.groups).toHaveLength(3);
    expect(preview.groups.map((g) => g.groupKey)).toEqual(['origin:ramsar', 'origin:tabriz', 'digital']);
    expect(preview.couponDiscountInNoor).toBe(60);
    expect(preview.shippingAmountInNoor).toBe(75);
    expect(preview.priceInNoor).toBe(600 - 60 + 75);
    expect(couponService.validateAndCalculate).toHaveBeenCalledTimes(1);
  });

  it('consumes batch coupon only once across multiple prepare calls and releases only when all siblings are released', async () => {
    const batch = {
      id: 1,
      batchId: '11111111-1111-1111-1111-111111111111',
      buyerExternalUserId: 'buyer-1',
      couponCode: 'SAVE10',
      couponConsumed: false,
      status: 'awaiting_topup',
      groups: [
        { groupKey: 'origin:tabriz', cartId: 'cart-1', status: 'pending' },
        { groupKey: 'origin:ramsar', cartId: 'cart-2', status: 'pending' },
      ],
    };

    const updatedCounts = [];
    const trxFn = Object.assign(
      () => ({
        whereRaw: () => ({
          orderBy: () => ({
            forUpdate: () => ({
              select: async () => [{ id: 1 }],
            }),
          }),
        }),
      }),
      { raw: jest.fn().mockResolvedValue({}) },
    );

    const { strapi, couponService } = buildMockStrapi({
      batches: [batch],
      siblingCarts: [
        { cartId: 'cart-1', state: 'released' },
        { cartId: 'cart-2', state: 'reserved' },
      ],
      onCouponUpdate: (c) => updatedCounts.push(c),
    });

    const r1 = await checkoutBatchService.consumeBatchCouponOnce(strapi, trxFn, batch, 'SAVE10');
    const r2 = await checkoutBatchService.consumeBatchCouponOnce(strapi, trxFn, batch, 'SAVE10');
    expect(r1.success).toBe(true);
    expect(r2.alreadyConsumed).toBe(true);
    expect(couponService.consumeCoupon).toHaveBeenCalledTimes(1);

    // Release cart-1 while cart-2 is still reserved -> coupon must NOT be decremented
    await checkoutBatchService.releaseBatchCouponIfAllReleased(strapi, trxFn, batch.batchId, 'cart-1');
    expect(updatedCounts).toEqual([]);

    // Release cart-2 when cart-1 is already released -> coupon IS decremented
    await checkoutBatchService.releaseBatchCouponIfAllReleased(strapi, trxFn, batch.batchId, 'cart-2');
    expect(updatedCounts).toEqual([0]);
  });
});
