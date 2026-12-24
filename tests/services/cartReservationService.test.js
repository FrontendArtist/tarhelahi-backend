'use strict';

jest.mock('../../src/services/stockReservation', () => {
  const actual = jest.requireActual('../../src/services/stockReservation');
  return {
    ...actual,
    lock: jest.fn(async () => {}),
    lockProducts: jest.fn(async () => {}),
    reserve: jest.fn(async () => ({ expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString() })),
    transition: jest.fn(async () => ({ state: 'reserved' })),
    available: jest.fn(async () => 10),
    assertPublished: jest.fn(),
  };
});

jest.mock('../../src/services/chapterCatalog', () => ({
  resolveItem: jest.fn(),
  assertOwnership: jest.fn(async () => {}),
  quoteChapteredCourse: jest.fn(),
}));

jest.mock('../../src/services/byeMoneyPurchaseService', () => ({
  confirmPurchase: jest.fn(async () => ({ httpStatus: 200, response: { status: 'granted' } })),
}));

const stock = require('../../src/services/stockReservation');
const chapterCatalog = require('../../src/services/chapterCatalog');
const { confirmPurchase } = require('../../src/services/byeMoneyPurchaseService');
const postexQuote = require('../../src/services/postexShippingQuote');
const couponServiceFactory = require('../../src/api/coupon/services/coupon');
const notificationServiceFactory = require('../../src/api/notification/services/notification');
const reservationService = require('../../src/services/cartReservationService');
const byeMoneyCartService = require('../../src/services/byeMoneyCartService');
const integrationController = require('../../src/api/integration/controllers/integration');
const integrationRoutes = require('../../src/api/integration/routes/integration');

const SET_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SET_ID = '99999999-9999-4999-8999-999999999999';
const VARIANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CHAPTER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const FUTURE_EXPIRY = () => new Date(Date.now() + 25 * 60 * 1000).toISOString();

function makeBuyer(overrides = {}) {
  return {
    id: 7,
    documentId: 'buyer-doc-1',
    confirmed: true,
    blocked: false,
    is_foreigner: false,
    courses: [],
    address: {
      postalCode: '1234567890',
      fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
      recipientName: 'مریم رضایی',
      recipientPhone: '09120000000',
      cityLink: {
        documentId: 'city-tehran',
        name: 'تهران',
        province: { name: 'تهران' },
      },
    },
    ...overrides,
  };
}

function makeProduct(docId, origin, overrides = {}) {
  return {
    id: 100,
    documentId: docId,
    slug: docId,
    title: `کالای ${docId}`,
    price: 200,
    discountPercent: 0,
    purchasePrice: 500000,
    purchasePriceCurrency: 'IRR',
    isAvailable: true,
    stock: 10,
    weight: 300,
    boxTypeId: 4,
    isFragile: false,
    shippingOrigin: origin,
    ...overrides,
  };
}

const ORIGIN_TABRIZ = { originId: 'tabriz', displayName: 'تبریز', city: { externalId: 74, name: 'تبریز' } };
const ORIGIN_RAMSAR = { originId: 'ramsar', displayName: 'رامسر', city: { externalId: 573, name: 'رامسر' } };

function makeDb({ buyer = makeBuyer(), coupons = [], settings = { costMode: 'fixed', fixedAmountInNoor: 40, freeShippingThresholdInNoor: null, rialPerNoorForShipping: 10000 } } = {}) {
  const sets = new Map();
  const members = new Map();
  const carts = new Map();
  const couponRows = coupons.map((c, idx) => ({ id: idx + 1, usedCount: 0, isActive: true, ...c }));
  let nextCartId = 1;

  const cloneTableRow = (row) => (row ? { ...row } : null);

  function tableApi(tableName, state) {
    return {
      where(criteria) {
        return {
          forUpdate() {
            return {
              first: async () => {
                if (tableName === reservationService.SETS_TABLE) {
                  return cloneTableRow(state.sets.get(criteria.reservation_set_id));
                }
                return null;
              },
            };
          },
          first: async () => {
            if (tableName === reservationService.SETS_TABLE) {
              return cloneTableRow(state.sets.get(criteria.reservation_set_id));
            }
            return null;
          },
          orderBy: async () => {
            if (tableName === reservationService.MEMBERS_TABLE) {
              return [...state.members.values()]
                .filter((m) => m.reservation_set_id === criteria.reservation_set_id)
                .sort((a, b) => (a.reservation_id < b.reservation_id ? -1 : 1));
            }
            return [];
          },
          update: async (patch) => {
            if (tableName === reservationService.SETS_TABLE) {
              const existing = state.sets.get(criteria.reservation_set_id);
              if (existing) state.sets.set(criteria.reservation_set_id, { ...existing, ...patch });
            }
          },
        };
      },
      whereRaw() {
        return {
          orderBy: () => ({
            forUpdate: () => ({
              select: async () => [{ id: 1 }],
            }),
          }),
        };
      },
      insert: async (data) => {
        if (tableName === reservationService.SETS_TABLE) {
          state.sets.set(data.reservation_set_id, { ...data });
        } else if (tableName === reservationService.MEMBERS_TABLE) {
          const rows = Array.isArray(data) ? data : [data];
          for (const row of rows) state.members.set(row.reservation_id, { ...row });
        }
      },
    };
  }

  const liveState = { sets, members, carts, couponRows, buyerCartData: buyer.cartData ?? null };
  const snapshotState = (s) => ({
    sets: new Map([...s.sets.entries()].map(([k, v]) => [k, { ...v }])),
    members: new Map([...s.members.entries()].map(([k, v]) => [k, { ...v }])),
    carts: new Map([...s.carts.entries()].map(([k, v]) => [k, { ...v }])),
    couponRows: s.couponRows.map((c) => ({ ...c })),
    buyerCartData: s.buyerCartData ? JSON.parse(JSON.stringify(s.buyerCartData)) : null,
  });

  const makeTrx = (state) => Object.assign((tbl) => tableApi(tbl, state), { raw: jest.fn(async () => {}) });

  let activeState = liveState;
  const query = (uid) => {
    if (uid === 'plugin::users-permissions.user') {
      return {
        findOne: async () => ({ ...buyer, cartData: activeState.buyerCartData }),
        update: async ({ data }) => {
          if (Object.prototype.hasOwnProperty.call(data, 'cartData')) {
            activeState.buyerCartData = data.cartData;
            buyer.cartData = data.cartData;
          }
          return { ...buyer, cartData: activeState.buyerCartData };
        },
      };
    }
    if (uid === 'api::shipping-setting.shipping-setting') {
      return { findOne: async () => settings };
    }
    if (uid === 'api::city.city') {
      return { findOne: async () => ({ externalId: 1 }) };
    }
    if (uid === 'api::coupon.coupon') {
      return {
        findMany: async ({ where }) => {
          const code = String(where?.code?.$eqi || '').toLowerCase();
          return activeState.couponRows.filter((c) => String(c.code || '').toLowerCase() === code);
        },
        findOne: async ({ where }) => {
          const code = String(where?.code?.$eqi || '').toLowerCase();
          return activeState.couponRows.find((c) => String(c.code || '').toLowerCase() === code) || null;
        },
        update: async ({ where, data }) => {
          const idx = activeState.couponRows.findIndex((c) => c.id === where.id);
          if (idx >= 0) {
            activeState.couponRows[idx] = { ...activeState.couponRows[idx], ...data };
            return activeState.couponRows[idx];
          }
          return null;
        },
      };
    }
    if (uid === 'api::byemoney-cart.byemoney-cart') {
      return {
        findOne: async ({ where }) => [...activeState.carts.values()].find((c) => c.cartId === where.cartId) || null,
        findMany: async ({ where }) => {
          const ids = where?.cartId?.$in || [];
          return [...activeState.carts.values()].filter((c) => ids.includes(c.cartId));
        },
        create: async ({ data }) => {
          const row = { id: nextCartId++, ...data };
          activeState.carts.set(row.cartId, row);
          return row;
        },
        update: async ({ where, data }) => {
          const entry = [...activeState.carts.values()].find((c) => c.id === where.id);
          if (entry) activeState.carts.set(entry.cartId, { ...entry, ...data });
        },
      };
    }
    return { findOne: async () => null, findMany: async () => [] };
  };

  const couponService = couponServiceFactory({
    strapi: {
      contentType: () => ({}),
      documents: () => ({
        findMany: async ({ filters }) => {
          const code = String(filters?.code?.$eqi || '').toLowerCase();
          return activeState.couponRows.filter((c) => String(c.code || '').toLowerCase() === code);
        },
      }),
    },
  });

  const notifyByeMoneyCartCommitted = jest.fn(async () => ({ status: 'ok' }));
  const notificationService = { notifyByeMoneyCartCommitted };

  const strapi = {
    log: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    db: {
      metadata: {
        get: () => ({ tableName: 'coupons', attributes: { code: { columnName: 'code' } } }),
      },
      connection: Object.assign((tbl) => tableApi(tbl, liveState), { raw: jest.fn(async () => {}) }),
      transaction: async (cb) => {
        const backup = snapshotState(liveState);
        activeState = liveState;
        try {
          return await cb({ trx: makeTrx(liveState) });
        } catch (err) {
          // Simulate PostgreSQL rollback in unit tests.
          liveState.sets.clear();
          backup.sets.forEach((v, k) => liveState.sets.set(k, v));
          liveState.members.clear();
          backup.members.forEach((v, k) => liveState.members.set(k, v));
          liveState.carts.clear();
          backup.carts.forEach((v, k) => liveState.carts.set(k, v));
          liveState.couponRows.length = 0;
          backup.couponRows.forEach((c) => liveState.couponRows.push(c));
          liveState.buyerCartData = backup.buyerCartData;
          buyer.cartData = backup.buyerCartData;
          throw err;
        }
      },
      query,
    },
    service: (uid) => {
      if (uid === 'api::coupon.coupon') return couponService;
      if (uid === 'api::notification.notification') return notificationService;
      return null;
    },
  };

  return { strapi, state: liveState, notifyByeMoneyCartCommitted };
}

describe('cartReservationService (I17 / MO-03)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    postexQuote.resetCityCacheForTests();
    delete process.env.POSTEX_API_KEY;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.POSTEX_API_KEY;
  });

  test('routes single-origin + digital to Cart and multi-origin + digital to Batch with no private fields in preview', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));
    chapterCatalog.resolveItem.mockResolvedValue({
      type: 'course',
      parentExternalId: null,
      course: { id: 30, documentId: 'c-1', slug: 'c-1', title: 'دوره ۱', price: 300 },
      chapter: null,
    });

    const { strapi } = makeDb();

    const single = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'course', externalId: 'c-1', quantity: 1 },
      ],
      couponCode: null,
    });
    expect(single.route).toBe('Cart');
    expect(single.quote.groups.map((g) => g.groupKey)).toEqual(['origin:tabriz', 'digital']);

    const multi = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'course', externalId: 'c-1', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
    });
    expect(multi.route).toBe('Batch');
    expect(multi.quote.groups.map((g) => g.groupKey)).toEqual(['origin:ramsar', 'origin:tabriz', 'digital']);
    expect(multi.quote.totals).toEqual({
      originalTotalInNoor: 600,
      itemDiscountInNoor: 0,
      couponDiscountInNoor: 0,
      shippingAmountInNoor: 80,
      priceInNoor: 680,
    });

    // Ensure digital group has null shipping fields and zero shipping cost.
    const digital = multi.quote.groups.find((g) => g.groupKey === 'digital');
    expect(digital.shippingOriginId).toBeNull();
    expect(digital.shippingOriginLabel).toBeNull();
    expect(digital.shippingRuleLabel).toBeNull();
    expect(digital.totals.shippingAmountInNoor).toBe(0);

    // Ensure no internal costs or parcel data leak into Preview.
    for (const g of multi.quote.groups) {
      expect(g.shippingOriginCityId).toBeUndefined();
      expect(g.estimatedCarrierCostIrr).toBeUndefined();
      for (const line of g.items) {
        expect(line.unitSupplyCostAmount).toBeUndefined();
        expect(line.parcel).toBeUndefined();
      }
    }
  });

  test('rejects missing origin with 409 ORIGIN_INVALID', async () => {
    stock.assertPublished.mockResolvedValue(makeProduct('p-no-origin', null));
    const { strapi } = makeDb();

    await expect(reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'p-no-origin', quantity: 1 }],
      couponCode: null,
    })).rejects.toMatchObject({
      status: 409,
      code: 'ORIGIN_INVALID',
      lines: [{ type: 'product', externalId: 'p-no-origin', reason: 'ORIGIN_INVALID' }],
    });
  });

  test('validates coupon once across all items, allocates accurately, caps at item total, and never discounts shipping', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 105, discountPercent: 0 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 105, discountPercent: 0 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    // 1) Percentage general coupon: 10% on 210 = 21 (not 10 + 10 = 20), shipping untouched.
    const { strapi: s1 } = makeDb({
      coupons: [{ code: 'ALL10', discountType: 'percentage', discountValue: 10, appliesToAllProducts: true, maxUsage: 5 }],
      settings: { costMode: 'fixed', fixedAmountInNoor: 50, freeShippingThresholdInNoor: null, rialPerNoorForShipping: 10000 },
    });
    const validateSpy = jest.spyOn(s1.service('api::coupon.coupon'), 'validateAndCalculate');

    const r1 = await reservationService.preview(s1, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: '  all10 ',
    });
    expect(validateSpy).toHaveBeenCalledTimes(1);
    expect(r1.quote.couponCode).toBe('ALL10');
    expect(r1.quote.totals.couponDiscountInNoor).toBe(21);
    expect(r1.quote.totals.shippingAmountInNoor).toBe(100);
    expect(r1.quote.totals.priceInNoor).toBe(210 - 21 + 100);
    expect(r1.quote.groups.reduce((s, g) => s + g.totals.couponDiscountInNoor, 0)).toBe(21);

    // 2) Fixed coupon larger than items (999 > 210): capped at 210, shipping (100) still fully charged!
    const { strapi: s2 } = makeDb({
      coupons: [{ code: 'BIG', discountType: 'fixed', discountValue: 999, appliesToAllProducts: true }],
      settings: { costMode: 'fixed', fixedAmountInNoor: 50, freeShippingThresholdInNoor: null, rialPerNoorForShipping: 10000 },
    });
    const r2 = await reservationService.preview(s2, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'BIG',
    });
    expect(r2.quote.totals.couponDiscountInNoor).toBe(210);
    expect(r2.quote.totals.shippingAmountInNoor).toBe(100);
    expect(r2.quote.totals.priceInNoor).toBe(100);

    // 3) minOrderAmount excludes shipping (items = 210, shipping = 100, min = 250 -> invalid).
    const { strapi: s3 } = makeDb({
      coupons: [{ code: 'MIN250', discountType: 'fixed', discountValue: 20, appliesToAllProducts: true, minOrderAmount: 250 }],
      settings: { costMode: 'fixed', fixedAmountInNoor: 50, freeShippingThresholdInNoor: null, rialPerNoorForShipping: 10000 },
    });
    await expect(reservationService.preview(s3, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'MIN250',
    })).rejects.toMatchObject({ status: 409, code: 'COUPON_INVALID' });
  });

  test('applies free shipping threshold independently per origin in fixed mode', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 300 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 100 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const { strapi } = makeDb({
      settings: { costMode: 'fixed', fixedAmountInNoor: 50, freeShippingThresholdInNoor: 250, rialPerNoorForShipping: 10000 },
    });
    const res = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
    });
    const tabriz = res.quote.groups.find((g) => g.groupKey === 'origin:tabriz');
    const ramsar = res.quote.groups.find((g) => g.groupKey === 'origin:ramsar');
    expect(tabriz.totals.shippingAmountInNoor).toBe(0);
    expect(tabriz.shippingRuleLabel).toBe('ارسال رایگان');
    expect(ramsar.totals.shippingAmountInNoor).toBe(50);
    expect(ramsar.shippingRuleLabel).toBe('ارسال ثابت داخلی');
    expect(res.quote.totals.shippingAmountInNoor).toBe(50);
  });

  test('quotes Postex independently per origin outside lock and aborts on fingerprint drift without reserving or consuming coupon', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 100 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    global.fetch = jest.fn(async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const cost = body.from_city_code === 74 ? 200000 : 350000;
      return { ok: true, text: async () => JSON.stringify({ total_cost: cost }) };
    });

    const { strapi, state } = makeDb({
      coupons: [{ code: 'POSTEX10', discountType: 'percentage', discountValue: 10, appliesToAllProducts: true }],
      settings: { costMode: 'postex', rialPerNoorForShipping: 10000 },
    });

    const prepared = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'POSTEX10',
      expiresAtUtc: FUTURE_EXPIRY(),
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(prepared.quote.totals.shippingAmountInNoor).toBe(55);
    expect(prepared.details.map((d) => d.estimatedCarrierCostIrr)).toEqual([350000, 200000]);
    expect(state.couponRows[0].usedCount).toBe(1);

    // Drift during Postex quote -> rollback with zero reserve and zero coupon consume.
    stock.reserve.mockClear();
    global.fetch = jest.fn(async () => {
      pTabriz.price = 999;
      return { ok: true, text: async () => JSON.stringify({ total_cost: 200000 }) };
    });
    await expect(reservationService.prepare(strapi, {
      reservationSetId: OTHER_SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'POSTEX10',
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(state.couponRows[0].usedCount).toBe(1);
  });

  test('handles prepare idempotency, check without coupon re-eval, commit after expiry, release once, and blocks legacy single-cart transition', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));
    chapterCatalog.resolveItem.mockResolvedValue({
      type: 'course_chapter',
      parentExternalId: 'course-parent',
      course: { id: 10, documentId: 'course-parent', slug: 'parent', title: 'دوره والد', isChaptered: true },
      chapter: { id: 11, integrationId: CHAPTER_ID, title: 'فصل ۱', price: 50 },
    });

    const { strapi, state, notifyByeMoneyCartCommitted } = makeDb({
      coupons: [{ code: 'ONCE', discountType: 'fixed', discountValue: 30, appliesToAllProducts: true, maxUsage: 1 }],
    });

    const req = {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
        { type: 'course_chapter', externalId: CHAPTER_ID, quantity: 1 },
      ],
      couponCode: 'once',
      expiresAtUtc: FUTURE_EXPIRY(),
    };

    const first = await reservationService.prepare(strapi, req);
    const replay = await reservationService.prepare(strapi, req);
    expect(replay).toEqual(first);
    expect(state.couponRows[0].usedCount).toBe(1);
    expect(stock.reserve).toHaveBeenCalledTimes(2);

    // Different payload with same reservationSetId -> 409.
    await expect(reservationService.prepare(strapi, { ...req, couponCode: null })).rejects.toMatchObject({
      status: 409,
      code: 'BATCH_CONFLICT',
    });

    // Wrong owner -> 404.
    await expect(reservationService.check(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'other-buyer',
      quoteVersion: first.quoteVersion,
    })).rejects.toMatchObject({ status: 404, code: 'BATCH_NOT_FOUND' });

    // Legacy single-cart transition MUST reject member reservation.
    const memberCartId = first.details[0].reservationId;
    await expect(byeMoneyCartService.transition(strapi, {
      cartId: memberCartId,
      buyerExternalUserId: 'buyer-doc-1',
    }, 'release')).rejects.toMatchObject({ status: 409 });

    // Check succeeds even though coupon maxUsage is now reached (no re-eval).
    const checked = await reservationService.check(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: first.quoteVersion,
    });
    expect(checked).toEqual({
      reservationSetId: SET_ID,
      state: 'reserved',
      quoteVersion: first.quoteVersion,
      expiresAtUtc: first.expiresAtUtc,
    });

    // Simulate local expiration — valid commit MUST still succeed (D21).
    state.sets.get(SET_ID).expires_at = new Date(0);
    const commitGroups = first.details.map((d) => ({
      groupKey: d.groupKey,
      reservationId: d.reservationId,
      cartId: require('node:crypto').randomUUID(),
      purchaseIds: [require('node:crypto').randomUUID()],
    }));
    const committed = await reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: first.quoteVersion,
      groups: commitGroups,
    });
    expect(committed).toEqual({ reservationSetId: SET_ID, state: 'committed' });
    expect(confirmPurchase).toHaveBeenCalledTimes(1);

    // commit_fingerprint stores cartId separately from reservationId.
    const savedCommitFp = JSON.parse(state.sets.get(SET_ID).commit_fingerprint);
    for (const g of commitGroups) {
      const savedGroup = savedCommitFp.groups.find((sg) => sg.groupKey === g.groupKey);
      expect(savedGroup.cartId).toBe(g.cartId);
      expect(savedGroup.reservationId).toBe(g.reservationId);
      expect(savedGroup.cartId).not.toBe(savedGroup.reservationId);
    }

    // Notifications must use ByeMoney cartId, not Strapi reservationId.
    expect(notifyByeMoneyCartCommitted).toHaveBeenCalledTimes(commitGroups.length);
    for (const g of commitGroups) {
      expect(notifyByeMoneyCartCommitted).toHaveBeenCalledWith(expect.objectContaining({
        cartId: g.cartId,
        buyerExternalUserId: 'buyer-doc-1',
      }));
    }

    // Stock transitions and cart locks still use reservationId only.
    for (const g of commitGroups.filter((grp) => grp.groupKey !== 'digital')) {
      expect(stock.transition).toHaveBeenCalledWith(strapi, expect.anything(), g.reservationId, 'commit');
    }

    // Idempotent commit replay succeeds without double-granting.
    const commitReplay = await reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: first.quoteVersion,
      groups: [...commitGroups].reverse(),
    });
    expect(commitReplay).toEqual({ reservationSetId: SET_ID, state: 'committed' });
    expect(confirmPurchase).toHaveBeenCalledTimes(1);

    // Replay with a different cartId MUST conflict (409 BATCH_CONFLICT).
    const mutatedGroups = commitGroups.map((g, idx) => (
      idx === 0 ? { ...g, cartId: require('node:crypto').randomUUID() } : g
    ));
    await expect(reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: first.quoteVersion,
      groups: mutatedGroups,
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });

    // Release after commit -> 409.
    await expect(reservationService.release(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });
  });

  test('supports pre-prepare release tombstone and idempotent release returning coupon once', async () => {
    const { strapi, state } = makeDb({
      coupons: [{ code: 'REL', discountType: 'fixed', discountValue: 10, appliesToAllProducts: true, maxUsage: 1 }],
    });
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    // 1) Pre-prepare release blocks late prepare.
    const releasedEarly = await reservationService.release(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
    });
    expect(releasedEarly).toEqual({ reservationSetId: SET_ID, state: 'released' });
    await expect(reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'p-tabriz', quantity: 1 }],
      couponCode: 'REL',
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });
    expect(state.couponRows[0].usedCount).toBe(0);

    // 2) Normal multi-origin prepare -> release -> release decrements coupon exactly once.
    await reservationService.prepare(strapi, {
      reservationSetId: OTHER_SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'REL',
      expiresAtUtc: FUTURE_EXPIRY(),
    });
    expect(state.couponRows[0].usedCount).toBe(1);
    await reservationService.release(strapi, { reservationSetId: OTHER_SET_ID, buyerExternalUserId: 'buyer-doc-1' });
    await reservationService.release(strapi, { reservationSetId: OTHER_SET_ID, buyerExternalUserId: 'buyer-doc-1' });
    expect(state.couponRows[0].usedCount).toBe(0);
    expect(stock.transition).toHaveBeenCalledTimes(2);
  });

  test('rolls back entire transaction when a second item fails in prepare', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    stock.assertPublished.mockResolvedValue(pTabriz);
    stock.available.mockImplementation(async (_s, extId) => (extId === 'p-bad' ? 0 : 5));
    const { strapi, state } = makeDb({
      coupons: [{ code: 'ROLL', discountType: 'fixed', discountValue: 10, appliesToAllProducts: true }],
    });

    await expect(reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-bad', quantity: 1 },
      ],
      couponCode: 'ROLL',
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 409, code: 'STOCK_UNAVAILABLE' });

    expect(state.sets.size).toBe(0);
    expect(state.members.size).toBe(0);
    expect(state.carts.size).toBe(0);
    expect(state.couponRows[0].usedCount).toBe(0);
  });

  test('rejects forbidden identity/status fields and numeric product IDs', async () => {
    const { strapi } = makeDb();
    await expect(reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'p-1', quantity: 1 }],
      couponCode: null,
      status: 'paid',
    })).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });

    await expect(reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: '42', quantity: 1 }],
      couponCode: null,
    })).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });

    // Variant ID works cleanly with parentExternalId.
    stock.assertPublished.mockResolvedValue(
      makeProduct(VARIANT_ID, ORIGIN_TABRIZ, {
        parentDocumentId: 'parent-prod',
        variantIntegrationId: VARIANT_ID,
        price: 150,
      }),
    );
    const variantRes = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: VARIANT_ID.toUpperCase(), quantity: 2 }],
      couponCode: null,
    });
    expect(variantRes.quote.groups[0].items[0]).toMatchObject({
      externalId: VARIANT_ID,
      parentExternalId: 'parent-prod',
      quantity: 2,
      basePriceInNoor: 150,
      priceInNoor: 300,
    });
  });

  test('MO-07: returns 409 ROUTE_CHANGED in prepare when origins drop below 2 without reserving or consuming coupon, while preview returns Cart', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const { strapi, state } = makeDb({
      coupons: [{ code: 'ROUTE10', discountType: 'fixed', discountValue: 20, appliesToAllProducts: true, maxUsage: 1 }],
    });

    const items = [
      { type: 'product', externalId: 'p-tabriz', quantity: 1 },
      { type: 'product', externalId: 'p-ramsar', quantity: 1 },
    ];

    const previewBefore = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'ROUTE10',
    });
    expect(previewBefore.route).toBe('Batch');

    // Origin of second product changes to match the first -> now only 1 physical origin.
    pRamsar.shippingOrigin = ORIGIN_TABRIZ;

    const previewAfter = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'ROUTE10',
    });
    expect(previewAfter.route).toBe('Cart');

    stock.reserve.mockClear();
    await expect(reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'ROUTE10',
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 409, code: 'ROUTE_CHANGED' });

    expect(stock.reserve).not.toHaveBeenCalled();
    expect(state.sets.size).toBe(0);
    expect(state.members.size).toBe(0);
    expect(state.carts.size).toBe(0);
    expect(state.couponRows[0].usedCount).toBe(0);
  });

  test('MO-07: validates missing/invalid/duplicate cartId in commit', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const { strapi, state } = makeDb();
    const prepared = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
      expiresAtUtc: FUTURE_EXPIRY(),
    });

    // Missing cartId -> 400 BATCH_INVALID
    await expect(reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: prepared.quoteVersion,
      groups: prepared.details.map((d) => ({
        groupKey: d.groupKey,
        reservationId: d.reservationId,
        purchaseIds: [require('node:crypto').randomUUID()],
      })),
    })).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });

    // Duplicate cartId across groups -> 409 BATCH_CONFLICT
    const sharedCartId = require('node:crypto').randomUUID();
    await expect(reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: prepared.quoteVersion,
      groups: prepared.details.map((d) => ({
        groupKey: d.groupKey,
        reservationId: d.reservationId,
        cartId: sharedCartId,
        purchaseIds: [require('node:crypto').randomUUID()],
      })),
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });

    expect(state.sets.get(SET_ID).state).toBe('reserved');
  });

  test('MO-07: physical notification after commit links to ByeMoney cartId (/profile/orders/cart:<cartId>), not reservationId', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const createdNotifications = [];
    const { strapi } = makeDb();
    const realNotificationService = notificationServiceFactory({
      strapi: {
        contentType: () => ({}),
        log: strapi.log,
        db: {
          query: (uid) => {
            if (uid === 'plugin::users-permissions.user') {
              return { findOne: async () => ({ id: 7, phoneNumber: '09120000000' }) };
            }
            if (uid === 'api::notification.notification') {
              return {
                findMany: async () => [],
                updateMany: async () => {},
                create: async ({ data }) => {
                  createdNotifications.push(data);
                  return { id: createdNotifications.length, ...data };
                },
              };
            }
            return { findOne: async () => null, findMany: async () => [] };
          },
        },
      },
    });
    const origService = strapi.service;
    strapi.service = (uid) => (uid === 'api::notification.notification' ? realNotificationService : origService(uid));

    const prepared = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
      expiresAtUtc: FUTURE_EXPIRY(),
    });

    const commitGroups = prepared.details.map((d) => ({
      groupKey: d.groupKey,
      reservationId: d.reservationId,
      cartId: require('node:crypto').randomUUID(),
      purchaseIds: [require('node:crypto').randomUUID()],
    }));

    await reservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: prepared.quoteVersion,
      groups: commitGroups,
    });

    expect(createdNotifications).toHaveLength(2);
    for (const g of commitGroups) {
      expect(createdNotifications.some((n) => n.link === `/profile/orders/cart:${g.cartId}`)).toBe(true);
      expect(createdNotifications.some((n) => n.link === `/profile/orders/cart:${g.reservationId}`)).toBe(false);
    }
  });

  test('integration routes protect all I17 endpoints with I03 policy and controller blocks unsafe legacy mutations', async () => {
    const expectedPaths = [
      '/integrations/byemoney/v1/cart-reservations/preview',
      '/integrations/byemoney/v1/cart-reservations/prepare',
      '/integrations/byemoney/v1/cart-reservations/:reservationSetId/check',
      '/integrations/byemoney/v1/cart-reservations/:reservationSetId/commit',
      '/integrations/byemoney/v1/cart-reservations/:reservationSetId/release',
    ];
    for (const path of expectedPaths) {
      const route = integrationRoutes.routes.find((r) => r.path === path && r.method === 'POST');
      expect(route).toBeDefined();
      expect(route.config.auth).toBe(false);
      expect(route.config.policies).toContain('global::is-service-authenticated');
    }

    global.strapi = {
      plugin: () => ({
        service: () => ({
          getToken: async () => ({ documentId: 'buyer-doc-1' }),
        }),
      }),
    };

    // Legacy /course-carts/batch* routes and controller actions must be removed.
    const legacyPaths = integrationRoutes.routes
      .map((r) => r.path)
      .filter((p) => p.includes('/course-carts/batch'));
    expect(legacyPaths).toEqual([]);
    expect(integrationController.previewBatchCart).toBeUndefined();
    expect(integrationController.createBatchCart).toBeUndefined();
    expect(integrationController.getActiveBatchCart).toBeUndefined();
    expect(integrationController.getBatchCart).toBeUndefined();
    expect(integrationController.patchBatchCart).toBeUndefined();

    // Mismatched reservationSetId in body vs path rejected with 400.
    const ctxMismatch = {
      params: { reservationSetId: SET_ID },
      request: { body: { reservationSetId: OTHER_SET_ID, buyerExternalUserId: 'buyer-doc-1' } },
      set: jest.fn(),
    };
    await integrationController.releaseReservationSet(ctxMismatch);
    expect(ctxMismatch.status).toBe(400);
    expect(ctxMismatch.body.code).toBe('BATCH_INVALID');
  });

  test('commit prunes user cartData by quantity inside transaction, preserves surplus/new items, and is idempotent on retry', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const buyer = makeBuyer({
      cartData: {
        state: {
          items: [
            { type: 'product', id: 1, documentId: 'p-tabriz', price: 100, quantity: 3 },
            { type: 'product', id: 2, documentId: 'p-ramsar', price: 200, quantity: 1 },
            { type: 'product', id: 3, documentId: 'p-fresh', price: 50, quantity: 1 },
          ],
          itemsCount: 3,
          totalPrice: 550,
        },
        version: 0,
        revision: 2,
      },
    });
    const { strapi, state } = makeDb({ buyer });

    const prepared = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 2 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
      expiresAtUtc: FUTURE_EXPIRY(),
    });

    // prepare must not mutate user cartData.
    expect(state.buyerCartData.revision).toBe(2);
    expect(state.buyerCartData.state.items).toHaveLength(3);

    const commitGroups = prepared.details.map((d) => ({
      groupKey: d.groupKey,
      reservationId: d.reservationId,
      cartId: require('node:crypto').randomUUID(),
      purchaseIds: [require('node:crypto').randomUUID()],
    }));

    const commitPayload = {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      quoteVersion: prepared.quoteVersion,
      groups: commitGroups,
    };

    await reservationService.commit(strapi, commitPayload);

    expect(state.buyerCartData.revision).toBe(3);
    expect(state.buyerCartData.state.items).toEqual([
      { type: 'product', id: 1, documentId: 'p-tabriz', price: 100, quantity: 1 },
      { type: 'product', id: 3, documentId: 'p-fresh', price: 50, quantity: 1 },
    ]);
    expect(state.buyerCartData.state.itemsCount).toBe(2);
    expect(state.buyerCartData.state.totalPrice).toBe(150);

    // Repeating commit must NOT deduct again or bump revision.
    await reservationService.commit(strapi, commitPayload);
    expect(state.buyerCartData.revision).toBe(3);
    expect(state.buyerCartData.state.items[0].quantity).toBe(1);
  });

  test('release and failed commit leave user cartData untouched', async () => {
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    const initialCartData = {
      state: {
        items: [
          { type: 'product', id: 1, documentId: 'p-tabriz', price: 100, quantity: 2 },
          { type: 'product', id: 2, documentId: 'p-ramsar', price: 200, quantity: 1 },
        ],
        itemsCount: 2,
        totalPrice: 400,
      },
      version: 0,
      revision: 1,
    };
    const buyer = makeBuyer({ cartData: JSON.parse(JSON.stringify(initialCartData)) });
    const { strapi, state } = makeDb({ buyer });

    await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 2 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
      expiresAtUtc: FUTURE_EXPIRY(),
    });

    await reservationService.release(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
    });

    expect(state.buyerCartData).toEqual(initialCartData);
  });

  test('HOTFIX-POSTEX-FALLBACK: multi-origin keeps successful origin quote while falling back only the failing origin', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));

    global.fetch = jest.fn(async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.from_city_code === 74) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ total_cost: 250000 }) };
      }
      return { ok: false, status: 503, text: async () => '<html>Down</html>' };
    });

    const { strapi, state } = makeDb({
      coupons: [{ code: 'FB10', discountType: 'fixed', discountValue: 10, appliesToAllProducts: true }],
      settings: {
        costMode: 'postex',
        packagingMode: 'پستکس',
        fixedAmountInNoor: '170000',
        packagingAmountInNoor: '20000',
        rialPerNoorForShipping: 10000,
      },
    });

    const items = [
      { type: 'product', externalId: 'p-tabriz', quantity: 1 },
      { type: 'product', externalId: 'p-ramsar', quantity: 1 },
    ];

    const previewed = await reservationService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'FB10',
    });
    const prevTabriz = previewed.quote.groups.find((g) => g.groupKey === 'origin:tabriz');
    const prevRamsar = previewed.quote.groups.find((g) => g.groupKey === 'origin:ramsar');
    expect(prevTabriz.shippingRuleLabel).toBe('برآورد پستکس');
    expect(prevTabriz.totals.shippingAmountInNoor).toBe(25);
    expect(prevRamsar.shippingRuleLabel).toBe('نرخ ثابت جایگزین');
    expect(prevRamsar.totals.shippingAmountInNoor).toBe(190000);

    global.fetch.mockClear();
    strapi.log.warn.mockClear();
    stock.reserve.mockClear();

    const prepared = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'FB10',
      expiresAtUtc: FUTURE_EXPIRY(),
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(stock.reserve).toHaveBeenCalledTimes(2);
    expect(state.couponRows[0].usedCount).toBe(1);

    const prepTabriz = prepared.quote.groups.find((g) => g.groupKey === 'origin:tabriz');
    const prepRamsar = prepared.quote.groups.find((g) => g.groupKey === 'origin:ramsar');
    const detailTabriz = prepared.details.find((d) => d.groupKey === 'origin:tabriz');
    const detailRamsar = prepared.details.find((d) => d.groupKey === 'origin:ramsar');

    expect(prepTabriz.shippingRuleLabel).toBe('برآورد پستکس');
    expect(prepTabriz.totals.shippingAmountInNoor).toBe(25);
    expect(detailTabriz).toMatchObject({
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: 250000,
      requestPostexPackaging: true,
    });

    expect(prepRamsar.shippingRuleLabel).toBe('نرخ ثابت جایگزین');
    expect(prepRamsar.totals.shippingAmountInNoor).toBe(190000);
    expect(detailRamsar).toMatchObject({
      packagingAmountInNoor: 20000,
      estimatedCarrierCostIrr: null,
      requestPostexPackaging: true,
    });
    expect(prepared.quote.totals.shippingAmountInNoor).toBe(190025);

    // Retry same reservationSetId does not call Postex or consume coupon/stock again.
    const replay = await reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items,
      couponCode: 'FB10',
      expiresAtUtc: FUTURE_EXPIRY(),
    });
    expect(replay).toEqual(prepared);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(stock.reserve).toHaveBeenCalledTimes(2);
    expect(state.couponRows[0].usedCount).toBe(1);
  });

  test('HOTFIX-POSTEX-FALLBACK: multi-origin returns 503 BATCH_UNAVAILABLE when fallback rate is invalid', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, text: async () => '' }));

    const { strapi, state } = makeDb({
      coupons: [{ code: 'NOFB', discountType: 'fixed', discountValue: 10, appliesToAllProducts: true }],
      settings: {
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor: 0,
        packagingAmountInNoor: 0,
        rialPerNoorForShipping: 10000,
      },
    });

    await expect(reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: 'NOFB',
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 503, code: 'BATCH_UNAVAILABLE' });

    expect(state.sets.size).toBe(0);
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(state.couponRows[0].usedCount).toBe(0);
  });

  test('HOTFIX-POSTEX-FALLBACK: multi-origin refuses network call inside transaction when costMode flips to postex after gate', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const pTabriz = makeProduct('p-tabriz', ORIGIN_TABRIZ, { price: 100 });
    const pRamsar = makeProduct('p-ramsar', ORIGIN_RAMSAR, { price: 200 });
    stock.assertPublished.mockImplementation(async (_s, item) => (item.externalId === 'p-tabriz' ? pTabriz : pRamsar));
    const settings = {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      packagingAmountInNoor: 5,
      rialPerNoorForShipping: 10000,
    };
    const { strapi, state } = makeDb({ settings });
    const origTransaction = strapi.db.transaction;
    strapi.db.transaction = async (cb) => {
      settings.costMode = 'postex';
      return origTransaction(cb);
    };
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ total_cost: 250000 }),
    }));

    await expect(reservationService.prepare(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'p-tabriz', quantity: 1 },
        { type: 'product', externalId: 'p-ramsar', quantity: 1 },
      ],
      couponCode: null,
      expiresAtUtc: FUTURE_EXPIRY(),
    })).rejects.toMatchObject({ status: 503, code: 'BATCH_UNAVAILABLE' });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(state.sets.size).toBe(0);
    expect(stock.reserve).not.toHaveBeenCalled();
  });
});
