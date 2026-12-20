'use strict';

const byeMoneyOrigins = require('../../src/services/byeMoneyShippingOrigins');
const pricing = require('../../src/services/physicalCartQuote');
const physicalCart = require('../../src/services/physicalCartService');
const cartReservations = require('../../src/services/cartReservationService');

const ACTIVE_ORIGINS = [
  {
    originId: 'ramsar',
    displayName: 'رامسر',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
  {
    originId: 'rasht',
    displayName: 'رشت',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
];

const LOCAL_RAMSAR = {
  id: 12,
  documentId: 'origin-ramsar',
  originId: 'ramsar',
  displayName: 'رامسر',
  city: { id: 2, externalId: 573, name: 'رامسر' },
};

const LOCAL_RASHT = {
  id: 13,
  documentId: 'origin-rasht',
  originId: 'rasht',
  displayName: 'رشت',
  city: { id: 3, externalId: 120, name: 'رشت' },
};

const LOCAL_TABRIZ = {
  id: 41,
  documentId: 'origin-tabriz',
  originId: 'tabriz',
  displayName: 'تبریز',
  city: { id: 1, externalId: 74, name: 'تبریز' },
};

const BUYER = {
  id: 7,
  documentId: 'buyer-1',
  confirmed: true,
  blocked: false,
  is_foreigner: false,
  courses: [],
  address: {
    postalCode: '1234567890',
    fullAddress: 'تهران، خیابان ولیعصر، کوچه اول، پلاک ۱۲',
    recipientName: 'علی رضایی',
    recipientPhone: '09123456789',
    cityLink: {
      documentId: 'city-tehran',
      name: 'تهران',
      province: { name: 'تهران' },
    },
  },
};

function makeProduct(documentId, origin, title = 'کالا', price = 100) {
  return {
    id: documentId === 'prod-ramsar' ? 101 : 102,
    documentId,
    title,
    slug: documentId,
    price,
    purchasePrice: 50000,
    purchasePriceCurrency: 'IRR',
    discountPercent: 0,
    weight: 500,
    boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
    isFragile: false,
    stock: 10,
    isAvailable: true,
    hasVariants: false,
    variants: [],
    shippingOrigin: origin,
    publishedAt: '2026-12-20T00:00:00Z',
  };
}

function makeFakeStrapi({ products = [], existingCart = null, existingSet = null } = {}) {
  const byDocId = new Map(products.map((p) => [p.documentId, p]));
  const setting = {
    costMode: 'fixed',
    fixedAmountInNoor: 20,
    packagingMode: 'manual',
    packagingAmountInNoor: 0,
    freeShippingThresholdInNoor: null,
    rialPerNoorForShipping: '1000',
  };

  const makeTrx = () => {
    const trx = (table) => ({
      where: (clause) => ({
        first: async () => (table === 'checkout_reservation_sets' ? existingSet : null),
        forUpdate: () => ({
          first: async () => (table === 'checkout_reservation_sets' ? existingSet : null),
        }),
      }),
      insert: async () => [1],
      update: async () => 1,
    });
    trx.raw = async () => ({ rows: [] });
    return trx;
  };

  const db = {
    connection: Object.assign(
      (table) => ({
        where: () => ({
          first: async () => (table === 'checkout_reservation_sets' ? existingSet : null),
        }),
      }),
      { raw: async () => ({ rows: [] }) },
    ),
    metadata: {
      get: (uid) => ({
        tableName: uid.includes('coupon') ? 'coupons' : 'products',
        attributes: {
          code: { columnName: 'code' },
          documentId: { columnName: 'document_id' },
        },
      }),
    },
    transaction: async (fn) => fn({ trx: makeTrx() }),
    query: (uid) => {
      if (uid === 'api::shipping-setting.shipping-setting') {
        return { findOne: async () => setting };
      }
      if (uid === 'plugin::users-permissions.user') {
        return { findOne: async () => BUYER };
      }
      if (uid === 'api::byemoney-cart.byemoney-cart') {
        return {
          findOne: async () => existingCart,
          create: async ({ data }) => ({ id: 1, ...data }),
          update: async ({ data }) => ({ id: 1, ...data }),
        };
      }
      if (uid === 'api::course.course') {
        return {
          findOne: async () => ({
            id: 50,
            documentId: 'course-1',
            title: 'دوره اول',
            slug: 'course-1',
            price: 300,
            discountPercent: 0,
            isChaptered: false,
            publishedAt: '2026-12-20T00:00:00Z',
          }),
        };
      }
      return { findOne: async () => null, findMany: async () => [] };
    },
  };

  return {
    db,
    documents: (uid) => {
      if (uid === 'api::product.product') {
        return {
          findOne: async ({ documentId }) => byDocId.get(documentId) || null,
        };
      }
      if (uid === 'api::course.course') {
        return {
          findOne: async ({ documentId }) => (documentId === 'course-1' ? {
            id: 50,
            documentId: 'course-1',
            title: 'دوره اول',
            slug: 'course-1',
            price: 300,
            discountPercent: 0,
            isChaptered: false,
            publishedAt: '2026-12-20T00:00:00Z',
          } : null),
        };
      }
      return { findOne: async () => null };
    },
    service: () => ({
      validateAndCalculate: async () => ({ valid: true, discountAmount: 0, itemDiscounts: [] }),
    }),
    log: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  };
}

describe('shipping origin purchase guards (REGION-02-B)', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BYEMONEY_API_URL: 'https://byemoney.test',
      SHIPPING_ORIGIN_AUTHORITY: 'byemoney',
      BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS: '4000',
    };
    byeMoneyOrigins.clearCache();
    jest.clearAllMocks();
  });

  afterEach(() => {
    byeMoneyOrigins.clearCache();
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('assertPhysicalOriginsActiveInByeMoney skips ByeMoney completely in local mode', async () => {
    process.env.SHIPPING_ORIGIN_AUTHORITY = 'local';
    const fetchMock = jest.fn();
    global.fetch = fetchMock;

    const result = await pricing.assertPhysicalOriginsActiveInByeMoney(['tabriz'], { isMultiOrigin: false });
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates two different origins in the same region in ONE ByeMoney call', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ACTIVE_ORIGINS });
    global.fetch = fetchMock;

    const verified = await pricing.assertPhysicalOriginsActiveInByeMoney(['ramsar', 'rasht'], { isMultiOrigin: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...verified]).toEqual(['ramsar', 'rasht']);
  });

  it('maps inactive origin and outage to I09 (single) and I17 (multi-origin) error codes', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ACTIVE_ORIGINS });

    await expect(pricing.assertPhysicalOriginsActiveInByeMoney(['tabriz'], { isMultiOrigin: false }))
      .rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT' });

    await expect(pricing.assertPhysicalOriginsActiveInByeMoney(['tabriz'], { isMultiOrigin: true }))
      .rejects.toMatchObject({ status: 409, code: 'ORIGIN_INVALID' });

    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));

    await expect(pricing.assertPhysicalOriginsActiveInByeMoney(['ramsar'], { isMultiOrigin: false }))
      .rejects.toMatchObject({ status: 503, code: 'CART_UNAVAILABLE' });

    await expect(pricing.assertPhysicalOriginsActiveInByeMoney(['ramsar'], { isMultiOrigin: true }))
      .rejects.toMatchObject({ status: 503, code: 'BATCH_UNAVAILABLE' });
  });

  it('detects concurrent origin change in memory without network call inside transaction', () => {
    const verified = new Set(['ramsar']);
    expect(() => pricing.assertOriginInVerifiedSet(verified, 'ramsar', { isMultiOrigin: false })).not.toThrow();
    expect(() => pricing.assertOriginInVerifiedSet(verified, 'tabriz', { isMultiOrigin: false }))
      .toThrow(expect.objectContaining({ status: 409, code: 'CART_CONFLICT' }));
    expect(() => pricing.assertOriginInVerifiedSet(verified, 'tabriz', { isMultiOrigin: true }))
      .toThrow(expect.objectContaining({ status: 409, code: 'ORIGIN_INVALID' }));
  });

  it('digital-only preview in multi-origin service does NOT call ByeMoney', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    const strapi = makeFakeStrapi();

    const res = await cartReservations.preview(strapi, {
      buyerExternalUserId: 'buyer-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
      couponCode: null,
    });

    expect(res.route).toBe('Cart');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('multi-origin prepare idempotent retry succeeds during ByeMoney outage without calling ByeMoney', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('offline'));
    global.fetch = fetchMock;

    const batchId = '11111111-1111-4111-8111-111111111111';
    const items = [
      { externalId: 'prod-ramsar', type: 'product', quantity: 1 },
      { externalId: 'prod-rasht', type: 'product', quantity: 1 },
    ];
    const fingerprint = JSON.stringify(['buyer-1', items, null]);
    const storedSnapshot = { reservationSetId: batchId, state: 'reserved', quote: { groups: [] } };

    const strapi = makeFakeStrapi({
      products: [makeProduct('prod-ramsar', LOCAL_RAMSAR), makeProduct('prod-rasht', LOCAL_RASHT)],
      existingSet: {
        reservation_set_id: batchId,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        fingerprint,
        snapshot: storedSnapshot,
      },
    });

    const res = await cartReservations.prepare(strapi, {
      reservationSetId: batchId,
      buyerExternalUserId: 'buyer-1',
      items,
      couponCode: null,
      expiresAtUtc: '2026-12-20T23:00:00Z',
    });

    expect(res).toEqual(storedSnapshot);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('single-cart preview rejects inactive origin with 409 CART_CONFLICT and outage with 503 CART_UNAVAILABLE', async () => {
    const strapi = makeFakeStrapi({
      products: [makeProduct('prod-tabriz', LOCAL_TABRIZ)],
    });

    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ACTIVE_ORIGINS });
    await expect(physicalCart.preview(strapi, {
      buyerExternalUserId: 'buyer-1',
      items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
      couponCode: null,
    })).rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT' });

    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    await expect(physicalCart.preview(strapi, {
      buyerExternalUserId: 'buyer-1',
      items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
      couponCode: null,
    })).rejects.toMatchObject({ status: 503, code: 'CART_UNAVAILABLE' });
  });

  it('multi-origin preview keeps two active origins in the same region as two separate groups with ONE ByeMoney call', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ACTIVE_ORIGINS });
    global.fetch = fetchMock;

    const strapi = makeFakeStrapi({
      products: [
        makeProduct('prod-ramsar', LOCAL_RAMSAR, 'روغن زرد رامسر', 100),
        makeProduct('prod-rasht', LOCAL_RASHT, 'روغن زرد رشت', 120),
      ],
    });

    const res = await cartReservations.preview(strapi, {
      buyerExternalUserId: 'buyer-1',
      items: [
        { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
        { type: 'product', externalId: 'prod-rasht', quantity: 1 },
      ],
      couponCode: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.route).toBe('Batch');
    expect(res.quote.groups.map((g) => g.groupKey)).toEqual(['origin:ramsar', 'origin:rasht']);
  });
});
