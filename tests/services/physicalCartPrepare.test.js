'use strict';

jest.mock('../../src/services/stockReservation', () => {
  const actual = jest.requireActual('../../src/services/stockReservation');
  return {
    ...actual,
    lock: jest.fn(async () => {}),
    lockProducts: jest.fn(async () => {}),
    reserve: jest.fn(async () => ({ expires_at: '2026-11-21T12:00:00.000Z' })),
    available: jest.fn(async () => 5),
  };
});

const stock = require('../../src/services/stockReservation');
const postexQuote = require('../../src/services/postexShippingQuote');
const service = require('../../src/services/physicalCartService');

const CART = '11111111-1111-4111-8111-111111111111';
const SHIPPING_CHANGED = 'قیمت یا مشخصات ارسال سبد تغییر کرده است. دوباره تلاش کنید.';

function buyer() {
  return {
    documentId: 'buyer-1',
    confirmed: true,
    blocked: false,
    is_foreigner: false,
    address: {
      postalCode: '1234567890',
      fullAddress: 'خیابان ساحلی پلاک ۱',
      recipientName: 'مریم',
      recipientPhone: '09120000000',
      cityLink: {
        documentId: 'city-tehran',
        name: 'تهران',
        province: { name: 'تهران' },
      },
    },
  };
}

function product(price = 100) {
  return {
    documentId: 'prod-a',
    title: 'کالا',
    price,
    discountPercent: 0,
    isAvailable: true,
    stock: 5,
    weight: 250,
    boxTypeId: 5,
    isFragile: false,
    shippingOrigin: {
      originId: 'mashhad',
      displayName: 'انبار مشهد',
      city: { externalId: 259, name: 'مشهد' },
    },
  };
}

function strapiFor(record, settings) {
  const carts = [];
  const consumeCoupon = jest.fn(async () => ({ success: true }));
  const strapi = {
    db: {
      metadata: {
        get: () => ({ tableName: 'coupons', attributes: { code: { columnName: 'code' } } }),
      },
      transaction: async (callback) => callback({
        trx: Object.assign(
          () => ({
            whereRaw: () => ({
              orderBy: () => ({
                forUpdate: () => ({ select: async () => [] }),
              }),
            }),
          }),
          { raw: async () => {} },
        ),
      }),
      query(uid) {
        if (uid === 'api::byemoney-cart.byemoney-cart') {
          return {
            findOne: async ({ where }) => carts.find((cart) => cart.cartId === where.cartId) || null,
            create: async ({ data }) => {
              carts.push({ id: carts.length + 1, ...data });
              return carts[carts.length - 1];
            },
          };
        }
        if (uid === 'api::shipping-setting.shipping-setting') {
          return { findOne: async () => settings };
        }
        if (uid === 'api::city.city') {
          return { findOne: async () => ({ externalId: 1 }) };
        }
        if (uid === 'plugin::users-permissions.user') {
          return { findOne: async () => buyer() };
        }
        return { findOne: async () => null };
      },
    },
    documents() {
      return { findOne: async () => record };
    },
    service: () => ({
      consumeCoupon,
      validateAndCalculate: jest.fn(async () => ({
        valid: true,
        discountAmount: 0,
        itemDiscounts: [],
      })),
    }),
  };
  return { strapi, carts, consumeCoupon };
}

function input(extra = {}) {
  return {
    cartId: CART,
    buyerExternalUserId: 'buyer-1',
    items: [{ externalId: 'prod-a', type: 'product', quantity: 1 }],
    ...extra,
  };
}

describe('physical prepare shipping quote outside the lock (S1-02)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    postexQuote.resetCityCacheForTests();
    process.env.POSTEX_API_KEY = 'test-key';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.POSTEX_API_KEY;
  });

  it('stores the quoted shipping amount and does not call Postex again for the same fingerprint', async () => {
    const record = product();
    const { strapi, carts } = strapiFor(record, {
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 250000 }),
    }));

    const first = await service.prepare(strapi, input());
    const second = await service.prepare(strapi, input());

    expect(first.shippingAmountInNoor).toBe(25);
    expect(second).toBe(first);
    expect(carts).toHaveLength(1);
    expect(carts[0].snapshot.shippingAmountInNoor).toBe(25);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(stock.reserve).toHaveBeenCalledTimes(1);
  });

  it('does not reserve or consume a coupon when the fingerprint changes after the quote', async () => {
    const record = product();
    const { strapi, carts, consumeCoupon } = strapiFor(record, {
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => {
      record.price = 180;
      return {
        ok: true,
        text: async () => JSON.stringify({ total_cost: 250000 }),
      };
    });

    await expect(service.prepare(strapi, input({ couponCode: 'off' }))).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
      message: SHIPPING_CHANGED,
    });
    expect(carts).toHaveLength(0);
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(consumeCoupon).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the fixed-mode path on the stored amount without calling Postex', async () => {
    const record = product();
    const { strapi, carts } = strapiFor(record, {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => {
      throw new Error('postex should not be called');
    });

    const prepared = await service.prepare(strapi, input());

    expect(prepared.shippingAmountInNoor).toBe(40);
    expect(prepared.shippingRuleLabel).toBe('ارسال ثابت داخلی');
    expect(prepared.requestPostexPackaging).toBe(false);
    expect(carts).toHaveLength(1);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(stock.reserve).toHaveBeenCalledTimes(1);
  });

  it('returns requestPostexPackaging from preview and prepare without the manual fee', async () => {
    const record = product();
    const { strapi } = strapiFor(record, {
      costMode: 'postex',
      packagingMode: 'postex',
      packagingAmountInNoor: 12,
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 250000 }),
    }));

    const previewed = await service.preview(strapi, input());
    const prepared = await service.prepare(strapi, input());

    expect(previewed).toMatchObject({
      packagingAmountInNoor: 0,
      requestPostexPackaging: true,
    });
    expect(prepared).toMatchObject({
      packagingAmountInNoor: 0,
      requestPostexPackaging: true,
    });
    expect(global.fetch.mock.calls.map((call) => JSON.parse(call[1].body).value_added_service.request_packaging))
      .toEqual([true, true]);
  });

  it('invalidates an open cart when effective Postex packaging flips', async () => {
    const record = product();
    const settings = {
      costMode: 'postex',
      packagingMode: 'manual',
      packagingAmountInNoor: 12,
      rialPerNoorForShipping: 10000,
    };
    const { strapi, carts } = strapiFor(record, settings);
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 250000 }),
    }));

    const first = await service.prepare(strapi, input());
    expect(first).toMatchObject({
      shippingAmountInNoor: 37,
      packagingAmountInNoor: 12,
      requestPostexPackaging: false,
    });

    settings.packagingMode = 'postex';
    await expect(service.prepare(strapi, input())).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
    });
    expect(carts).toHaveLength(1);
    expect(carts[0].snapshot.requestPostexPackaging).toBe(false);
    expect(carts[0].snapshot.packagingAmountInNoor).toBe(12);
  });

  it('uses fallback outside the lock, logs once, preserves frozen snapshot on retry, and recovers for new cartId', async () => {
    const record = product();
    const settings = {
      costMode: 'postex',
      packagingMode: 'پستکس',
      fixedAmountInNoor: '170000',
      packagingAmountInNoor: '20000',
      rialPerNoorForShipping: 10000,
    };
    const { strapi, carts } = strapiFor(record, settings);
    strapi.log = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      text: async () => '<html>Down</html>',
    }));

    const previewed = await service.preview(strapi, input());
    expect(previewed).toMatchObject({
      shippingAmountInNoor: 190000,
      packagingAmountInNoor: 20000,
      shippingRuleLabel: 'نرخ ثابت جایگزین',
      requestPostexPackaging: true,
    });
    expect(previewed.estimatedCarrierCostIrr).toBeUndefined();

    strapi.log.warn.mockClear();
    global.fetch.mockClear();

    const first = await service.prepare(strapi, input());
    expect(first).toMatchObject({
      shippingAmountInNoor: 190000,
      packagingAmountInNoor: 20000,
      estimatedCarrierCostIrr: null,
      shippingRuleLabel: 'نرخ ثابت جایگزین',
      requestPostexPackaging: true,
      priceInNoor: 100 + 190000,
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(stock.reserve).toHaveBeenCalledTimes(1);

    // Service recovers; retrying same cartId keeps frozen fallback snapshot without re-calling Postex or reserving again.
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ total_cost: 250000 }),
    }));
    const retry = await service.prepare(strapi, input());
    expect(retry).toBe(first);
    expect(retry.shippingAmountInNoor).toBe(190000);
    expect(retry.shippingRuleLabel).toBe('نرخ ثابت جایگزین');
    expect(retry.requestPostexPackaging).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(stock.reserve).toHaveBeenCalledTimes(1);
    expect(carts).toHaveLength(1);

    // New cartId after recovery queries Postex online automatically.
    const freshCartId = '22222222-2222-4222-8222-222222222222';
    const fresh = await service.prepare(strapi, input({ cartId: freshCartId }));
    expect(fresh).toMatchObject({
      shippingAmountInNoor: 25,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: 250000,
      shippingRuleLabel: 'برآورد پستکس',
      requestPostexPackaging: true,
      priceInNoor: 125,
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(settings.costMode).toBe('postex');
  });

  it('aborts prepare without reserving or consuming coupon when packagingAmountInNoor changes during fallback quote', async () => {
    const record = product();
    const settings = {
      costMode: 'postex',
      packagingMode: 'پستکس',
      fixedAmountInNoor: 170000,
      packagingAmountInNoor: 20000,
      rialPerNoorForShipping: 10000,
    };
    const { strapi, carts, consumeCoupon } = strapiFor(record, settings);
    strapi.log = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
    global.fetch = jest.fn(async () => {
      settings.packagingAmountInNoor = 25000;
      return { ok: false, status: 503, text: async () => '' };
    });

    await expect(service.prepare(strapi, input({ couponCode: 'off' }))).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
      message: SHIPPING_CHANGED,
    });
    expect(carts).toHaveLength(0);
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(consumeCoupon).not.toHaveBeenCalled();
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it('aborts prepare without reserving or consuming coupon when fallback rate is invalid', async () => {
    const record = product();
    const { strapi, carts, consumeCoupon } = strapiFor(record, {
      costMode: 'postex',
      packagingMode: 'دستی',
      fixedAmountInNoor: 0,
      packagingAmountInNoor: 20000,
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, text: async () => '' }));

    await expect(service.prepare(strapi, input({ couponCode: 'off' }))).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
      reason: 'CARRIER_UNAVAILABLE',
    });
    expect(carts).toHaveLength(0);
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(consumeCoupon).not.toHaveBeenCalled();
  });

  it('does not call Postex for digital-only carts or free-shipping carts', async () => {
    const record = product(500);
    const { strapi } = strapiFor(record, {
      costMode: 'postex',
      packagingMode: 'پستکس',
      fixedAmountInNoor: 170000,
      packagingAmountInNoor: 20000,
      freeShippingThresholdInNoor: 300,
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => {
      throw new Error('must not be called');
    });

    const free = await service.prepare(strapi, input());
    expect(free).toMatchObject({
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      shippingRuleLabel: 'ارسال رایگان',
      requestPostexPackaging: true,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not call Postex inside the transaction if costMode flips from fixed to postex after shippingGate', async () => {
    const record = product();
    const settings = {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      packagingAmountInNoor: 5,
      rialPerNoorForShipping: 10000,
    };
    const { strapi, carts } = strapiFor(record, settings);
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

    await expect(service.prepare(strapi, input())).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
      reason: 'CARRIER_UNAVAILABLE',
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(carts).toHaveLength(0);
    expect(stock.reserve).not.toHaveBeenCalled();
  });
});
