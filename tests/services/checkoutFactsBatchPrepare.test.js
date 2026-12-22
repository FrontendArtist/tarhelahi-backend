'use strict';

jest.mock('../../src/services/postexShippingQuote', () => ({
  isConfigured: jest.fn(() => { throw new Error('Postex must NOT be called in batch-facts-v1'); }),
  quoteParcelCostIrr: jest.fn(() => { throw new Error('Postex must NOT be called in batch-facts-v1'); }),
}));

jest.mock('../../src/services/byeMoneyShippingOrigins', () => ({
  isByeMoneyAuthority: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in batch-facts-v1'); }),
  assertOriginIdsActiveInByeMoney: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in batch-facts-v1'); }),
  getActiveCatalogOrigins: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in batch-facts-v1'); }),
}));

const checkoutFactsService = require('../../src/services/checkoutFactsService');
const cartReservationService = require('../../src/services/cartReservationService');
const integrationRoutes = require('../../src/api/integration/routes/integration');
const integrationController = require('../../src/api/integration/controllers/integration');

const SET_ID = '11111111-1111-4111-8111-111111111111';
const QUOTE_VER = '22222222-2222-4222-8222-222222222222';
const RES_ID_A = '33333333-3333-4333-8333-333333333331';
const RES_ID_B = '33333333-3333-4333-8333-333333333332';
const CART_ID_A = '44444444-4444-4444-8444-444444444441';
const CART_ID_B = '44444444-4444-4444-8444-444444444442';
const PURCHASE_ID_A = '55555555-5555-4555-8555-555555555551';
const PURCHASE_ID_B = '55555555-5555-4555-8555-555555555552';

const futureIso = () => new Date(Date.now() + 15 * 60 * 1000).toISOString();

function makeBuyer() {
  return {
    id: 1,
    documentId: 'buyer-1',
    confirmed: true,
    blocked: false,
    is_foreigner: false,
    courses: [],
    address: {
      postalCode: '1234567890',
      fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
      recipientName: 'مریم',
      recipientPhone: '09120000000',
      cityLink: {
        documentId: 'city-1',
        name: 'تهران',
        externalId: 1001,
        province: { name: 'تهران' },
      },
    },
  };
}

function makeProduct(documentId, originId, overrides = {}) {
  return {
    id: documentId === 'prod-a' ? 1 : 2,
    documentId,
    slug: documentId,
    title: `کالای ${documentId}`,
    price: 1000,
    discountPercent: 0,
    purchasePrice: 400000,
    purchasePriceCurrency: 'IRR',
    stock: 5,
    weight: 300,
    boxTypeId: 4,
    isFragile: false,
    isAvailable: true,
    publishedAt: '2026-01-01T00:00:00.000Z',
    shippingOrigin: { originId, displayName: `مبدأ ${originId}` },
    ...overrides,
  };
}

function makeBatchFactsSnapshot(overrides = {}) {
  return {
    contractVersion: 'batch-facts-v1',
    factsVersion: 'facts-v1',
    shippingOwner: 'byemoney',
    reservationSetId: SET_ID,
    buyerExternalUserId: 'buyer-1',
    state: 'reserved',
    quoteVersion: QUOTE_VER,
    expiresAtUtc: futureIso(),
    couponCode: null,
    addressVersion: 'addr-v1',
    addressSnapshot: null,
    destinationCityCode: '1001',
    groups: [
      {
        groupKey: 'origin:alpha',
        reservationId: RES_ID_A,
        shippingOriginId: 'alpha',
        shippingOriginLabel: 'مبدأ alpha',
        items: [{ type: 'product', externalId: 'prod-a', parentExternalId: null, quantity: 1 }],
        totals: { originalTotalInNoor: 1000, itemDiscountInNoor: 0, couponDiscountInNoor: 0, goodsSubtotalAfterItemDiscountInNoor: 1000, netTotalInNoor: 1000 },
      },
      {
        groupKey: 'origin:beta',
        reservationId: RES_ID_B,
        shippingOriginId: 'beta',
        shippingOriginLabel: 'مبدأ beta',
        items: [{ type: 'product', externalId: 'prod-b', parentExternalId: null, quantity: 1 }],
        totals: { originalTotalInNoor: 1000, itemDiscountInNoor: 0, couponDiscountInNoor: 0, goodsSubtotalAfterItemDiscountInNoor: 1000, netTotalInNoor: 1000 },
      },
    ],
    totals: { originalTotalInNoor: 2000, itemDiscountInNoor: 0, couponDiscountInNoor: 0, goodsSubtotalAfterItemDiscountInNoor: 2000, netTotalInNoor: 2000 },
    ...overrides,
  };
}

function makeMockStrapi({ existingSet = null, buyer = makeBuyer(), products = [], reservations = {} } = {}) {
  const shippingSettingQuery = jest.fn(() => {
    throw new Error('shipping-setting must NOT be queried in batch-facts-v1');
  });

  const makeTableChain = (tableName) => {
    let whereObj = {};
    const chain = {
      where: (obj) => { whereObj = obj || {}; return chain; },
      whereRaw: () => chain,
      orderBy: () => chain,
      forUpdate: () => chain,
      select: async () => [],
      first: async () => {
        if (tableName === cartReservationService.SETS_TABLE) {
          return existingSet && (!whereObj.reservation_set_id || existingSet.reservation_set_id === whereObj.reservation_set_id)
            ? existingSet
            : null;
        }
        if (tableName === 'physical_stock_reservations') {
          return reservations[whereObj.reservation_id] || null;
        }
        return null;
      },
      update: async () => 1,
      insert: () => ({ returning: async () => [] }),
    };
    return chain;
  };

  const trx = Object.assign((table) => makeTableChain(table), {
    raw: jest.fn(async () => ({})),
  });

  return {
    log: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    db: {
      connection: Object.assign((table) => makeTableChain(table), { raw: jest.fn(async () => ({})) }),
      transaction: jest.fn(async (cb) => cb({ trx })),
      metadata: {
        get: (uid) => {
          if (uid === 'api::coupon.coupon') {
            return { tableName: 'coupons', attributes: { code: { columnName: 'code' } } };
          }
          return { tableName: 'products', attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } } };
        },
      },
      query: (uid) => {
        if (uid === 'api::shipping-setting.shipping-setting') {
          return { findOne: shippingSettingQuery, findMany: shippingSettingQuery };
        }
        if (uid === 'plugin::users-permissions.user') {
          return { findOne: jest.fn(async () => buyer) };
        }
        if (uid === 'api::product.product') {
          return {
            findOne: jest.fn(async ({ where }) => products.find((p) => p.documentId === where?.documentId) || null),
            findMany: jest.fn(async ({ where }) => products.filter((p) => p.documentId === where?.documentId)),
          };
        }
        throw new Error(`Unexpected db.query uid: ${uid}`);
      },
    },
    documents: (uid) => {
      if (uid === 'api::product.product') {
        return {
          findOne: jest.fn(async ({ documentId }) => products.find((p) => p.documentId === documentId) || null),
        };
      }
      throw new Error(`Unexpected documents uid: ${uid}`);
    },
    service: (uid) => {
      if (uid === 'api::coupon.coupon') {
        return {
          validateAndCalculate: jest.fn(async () => ({ valid: true, discountAmount: 0, itemDiscounts: [] })),
          consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
        };
      }
      return null;
    },
  };
}

describe('SHIP-FACTS-B3 route, controller, validation, guards and batch-facts-v1 compatibility', () => {
  test('registers POST /integrations/byemoney/v1/cart-reservations/prepare-facts with service-auth policy and auth:false', () => {
    const route = integrationRoutes.routes.find(
      (r) => r.path === '/integrations/byemoney/v1/cart-reservations/prepare-facts',
    );
    expect(route).toBeDefined();
    expect(route.method).toBe('POST');
    expect(route.handler).toBe('integration.prepareFactsReservationSet');
    expect(route.config).toEqual({
      auth: false,
      policies: ['global::is-service-authenticated'],
    });
  });

  test('controller rejects non-object body with 400 BATCH_INVALID and maps errors with batchId and no-store', async () => {
    const ctxInvalid = { request: { body: null }, set: jest.fn() };
    await integrationController.prepareFactsReservationSet(ctxInvalid);
    expect(ctxInvalid.status).toBe(400);
    expect(ctxInvalid.body).toEqual({
      code: 'BATCH_INVALID',
      error: expect.any(String),
      batchId: null,
      lines: [],
    });

    const snapshot = makeBatchFactsSnapshot();
    const items = [
      { externalId: 'prod-a', type: 'product', quantity: 1 },
      { externalId: 'prod-b', type: 'product', quantity: 1 },
    ];
    const prevStrapi = global.strapi;
    try {
      global.strapi = makeMockStrapi({
        existingSet: {
          reservation_set_id: SET_ID,
          buyer_external_user_id: 'buyer-1',
          state: 'reserved',
          fingerprint: checkoutFactsService.buildBatchFactsFingerprint('buyer-1', items, null),
          snapshot: JSON.stringify(snapshot),
        },
      });
      const ctxOk = {
        request: {
          body: {
            reservationSetId: SET_ID,
            buyerExternalUserId: 'buyer-1',
            items,
            couponCode: null,
            expiresAtUtc: futureIso(),
          },
        },
        set: jest.fn(),
      };
      await integrationController.prepareFactsReservationSet(ctxOk);
      expect(ctxOk.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(ctxOk.body.contractVersion).toBe('batch-facts-v1');
      expect(ctxOk.body.quoteVersion).toBe(QUOTE_VER);
      expect(ctxOk.body.groups).toHaveLength(2);

      const ctxConflict = {
        request: {
          body: {
            reservationSetId: SET_ID,
            buyerExternalUserId: 'buyer-1',
            items,
            couponCode: 'DIFFERENT',
            expiresAtUtc: futureIso(),
          },
        },
        set: jest.fn(),
      };
      await integrationController.prepareFactsReservationSet(ctxConflict);
      expect(ctxConflict.status).toBe(409);
      expect(ctxConflict.body).toMatchObject({
        code: 'BATCH_CONFLICT',
        batchId: SET_ID,
        lines: [],
      });
    } finally {
      global.strapi = prevStrapi;
    }
  });

  test('rejects unknown/forbidden fields, invalid UUID, numeric product id, and missing/invalid expiresAtUtc', async () => {
    const strapi = makeMockStrapi();
    const base = {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      items: [
        { type: 'product', externalId: 'prod-a', quantity: 1 },
        { type: 'product', externalId: 'prod-b', quantity: 1 },
      ],
      expiresAtUtc: futureIso(),
    };

    for (const bad of [
      { ...base, shippingAmountInNoor: 0 },
      { ...base, declaredValueIrr: 1000 },
      { ...base, regionCode: 'north' },
      { ...base, status: 'reserved' },
      { ...base, reservationSetId: 'not-uuid' },
      { ...base, expiresAtUtc: undefined },
      { ...base, expiresAtUtc: 'invalid-date' },
      { ...base, couponCode: 123 },
      { ...base, items: [{ type: 'product', externalId: '12345', quantity: 1 }] },
    ]) {
      await expect(checkoutFactsService.prepareReservationSet(strapi, bad))
        .rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });
    }
  });

  test('buildBatchFactsFingerprint includes batch-facts-v1 and normalized selection only', () => {
    const items = [
      { externalId: 'prod-a', type: 'product', quantity: 1 },
      { externalId: 'prod-b', type: 'product', quantity: 2 },
    ];
    expect(checkoutFactsService.buildBatchFactsFingerprint('buyer-1', items, 'SAVE10'))
      .toBe(JSON.stringify(['batch-facts-v1', 'buyer-1', items, 'SAVE10']));
  });

  test('bidirectional legacy <-> facts guard on reservationSetId', async () => {
    const items = [
      { type: 'product', externalId: 'prod-a', quantity: 1 },
      { type: 'product', externalId: 'prod-b', quantity: 1 },
    ];
    const req = {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      items,
      couponCode: null,
      expiresAtUtc: futureIso(),
    };

    // legacy prepare rejects batch-facts-v1
    const strapiFacts = makeMockStrapi({
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        fingerprint: checkoutFactsService.buildBatchFactsFingerprint('buyer-1', items, null),
        snapshot: JSON.stringify(makeBatchFactsSnapshot()),
      },
    });
    await expect(cartReservationService.prepare(strapiFacts, req))
      .rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT', batchId: SET_ID });

    // prepareReservationSet rejects legacy batch (no contractVersion: 'batch-facts-v1')
    const strapiLegacy = makeMockStrapi({
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        fingerprint: 'legacy-fp',
        snapshot: JSON.stringify({ reservationSetId: SET_ID, details: [], quote: { groups: [] } }),
      },
    });
    await expect(checkoutFactsService.prepareReservationSet(strapiLegacy, req))
      .rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT', batchId: SET_ID });

    // prepareReservationSet rejects tombstone and wrong buyer
    const strapiTombstone = makeMockStrapi({
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'released',
        fingerprint: null,
        snapshot: null,
      },
    });
    await expect(checkoutFactsService.prepareReservationSet(strapiTombstone, req))
      .rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT', batchId: SET_ID });
    await expect(checkoutFactsService.prepareReservationSet(strapiTombstone, { ...req, buyerExternalUserId: 'buyer-2' }))
      .rejects.toMatchObject({ status: 404, code: 'BATCH_NOT_FOUND', batchId: SET_ID });
  });

  test('check reads snapshot.groups in batch-facts-v1 without city.externalId on origin and rejects expired / changed quoteVersion', async () => {
    const products = [makeProduct('prod-a', 'alpha'), makeProduct('prod-b', 'beta')];
    const reservations = {
      [RES_ID_A]: {
        reservation_id: RES_ID_A,
        state: 'reserved',
        items: [{ externalId: 'prod-a', type: 'product', quantity: 1 }],
      },
      [RES_ID_B]: {
        reservation_id: RES_ID_B,
        state: 'reserved',
        items: [{ externalId: 'prod-b', type: 'product', quantity: 1 }],
      },
    };
    const strapiOk = makeMockStrapi({
      products,
      reservations,
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        quote_version: QUOTE_VER,
        snapshot: JSON.stringify(makeBatchFactsSnapshot()),
      },
    });

    const checked = await cartReservationService.check(strapiOk, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      quoteVersion: QUOTE_VER,
    });
    expect(checked).toMatchObject({
      reservationSetId: SET_ID,
      state: 'reserved',
      quoteVersion: QUOTE_VER,
    });

    // Expired batch-facts-v1 -> RESERVATION_EXPIRED
    const strapiExpired = makeMockStrapi({
      products,
      reservations,
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        quote_version: QUOTE_VER,
        snapshot: JSON.stringify(makeBatchFactsSnapshot({ expiresAtUtc: new Date(Date.now() - 5000).toISOString() })),
      },
    });
    await expect(cartReservationService.check(strapiExpired, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      quoteVersion: QUOTE_VER,
    })).rejects.toMatchObject({ status: 409, code: 'RESERVATION_EXPIRED', batchId: SET_ID });

    // Wrong quoteVersion -> QUOTE_CHANGED
    await expect(cartReservationService.check(strapiOk, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      quoteVersion: '99999999-9999-4999-8999-999999999999',
    })).rejects.toMatchObject({ status: 409, code: 'QUOTE_CHANGED', batchId: SET_ID });
  });

  test('commit validates groups against snapshot.groups in batch-facts-v1', async () => {
    const strapi = makeMockStrapi({
      existingSet: {
        reservation_set_id: SET_ID,
        buyer_external_user_id: 'buyer-1',
        state: 'reserved',
        quote_version: QUOTE_VER,
        snapshot: JSON.stringify(makeBatchFactsSnapshot()),
      },
    });

    // Missing one group -> 409 BATCH_CONFLICT
    await expect(cartReservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      quoteVersion: QUOTE_VER,
      groups: [
        { groupKey: 'origin:alpha', reservationId: RES_ID_A, cartId: CART_ID_A, purchaseIds: [PURCHASE_ID_A] },
      ],
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT', batchId: SET_ID });

    // Wrong reservationId -> 409 BATCH_CONFLICT
    await expect(cartReservationService.commit(strapi, {
      reservationSetId: SET_ID,
      buyerExternalUserId: 'buyer-1',
      quoteVersion: QUOTE_VER,
      groups: [
        { groupKey: 'origin:alpha', reservationId: RES_ID_B, cartId: CART_ID_A, purchaseIds: [PURCHASE_ID_A] },
        { groupKey: 'origin:beta', reservationId: RES_ID_A, cartId: CART_ID_B, purchaseIds: [PURCHASE_ID_B] },
      ],
    })).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT', batchId: SET_ID });
  });
});
