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

describe('physical prepare shipping (retired direct Postex)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('refuses direct Postex quoting without calling fetch', async () => {
    const record = product();
    const { strapi, carts } = strapiFor(record, {
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
    });
    global.fetch = jest.fn(async () => {
      throw new Error('fetch should not be called');
    });

    await expect(service.prepare(strapi, input())).rejects.toMatchObject({
      status: 409,
      code: 'CART_CONFLICT',
      reason: 'CARRIER_UNAVAILABLE',
    });
    expect(carts).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(stock.reserve).not.toHaveBeenCalled();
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
