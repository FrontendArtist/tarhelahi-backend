'use strict';

jest.mock('../../src/services/postexShippingQuote', () => ({
  isConfigured: jest.fn(() => { throw new Error('Postex must NOT be called in facts-v1'); }),
  quoteParcelCostIrr: jest.fn(() => { throw new Error('Postex must NOT be called in facts-v1'); }),
}));

jest.mock('../../src/services/byeMoneyShippingOrigins', () => ({
  isByeMoneyAuthority: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in facts-v1'); }),
  assertOriginIdsActiveInByeMoney: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in facts-v1'); }),
  getActiveCatalogOrigins: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in facts-v1'); }),
}));

const checkoutFactsService = require('../../src/services/checkoutFactsService');
const byeMoneyCartService = require('../../src/services/byeMoneyCartService');
const physicalCartService = require('../../src/services/physicalCartService');
const integrationRoutes = require('../../src/api/integration/routes/integration');
const integrationController = require('../../src/api/integration/controllers/integration');

const CART_ID = '11111111-1111-4111-8111-111111111111';
const PURCHASE_ID_1 = '22222222-2222-4222-8222-222222222221';

function makeBuyer(overrides = {}) {
  return {
    id: 1,
    documentId: 'buyer-doc-1',
    confirmed: true,
    blocked: false,
    is_foreigner: false,
    courses: [],
    address: {
      postalCode: '1234567890',
      fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
      recipientName: 'علی',
      recipientPhone: '09120000000',
      cityLink: {
        documentId: 'city-tehran',
        name: 'تهران',
        externalId: 1001,
        province: { name: 'تهران' },
      },
    },
    ...overrides,
  };
}

function makeCourse(overrides = {}) {
  return {
    id: 10,
    documentId: 'course-1',
    title: 'دوره اول',
    slug: 'course-1',
    price: 500,
    discountPercent: 0,
    isChaptered: false,
    chapters: [],
    publishedAt: '2026-01-01T00:00:00.000Z',
    users_permissions_users: [],
    ...overrides,
  };
}

function makeSimpleMockStrapi({ existingCart = null, buyer = makeBuyer(), courses = [makeCourse()], couponRow = null } = {}) {
  const shippingSettingQuery = jest.fn(() => {
    throw new Error('shipping-setting must NOT be queried in facts-v1');
  });
  const nestedConsume = jest.fn(() => {
    throw new Error('coupon.consumeCoupon must NOT be called in facts-v1');
  });

  const carts = new Map();
  if (existingCart) carts.set(existingCart.cartId, { ...existingCart });

  const trxFn = Object.assign(
    (table) => {
      const chain = {
        whereRaw: () => chain,
        where: () => chain,
        orderBy: () => chain,
        forUpdate: () => chain,
        select: async () => [],
        first: async () => null,
        update: async () => 1,
        insert: () => ({ returning: async () => [] }),
      };
      return chain;
    },
    { raw: jest.fn(async () => ({})) },
  );

  return {
    carts,
    log: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    db: {
      metadata: {
        get: (uid) => {
          if (uid === 'api::coupon.coupon') {
            return { tableName: 'coupons', attributes: { code: { columnName: 'code' } } };
          }
          if (uid === 'plugin::users-permissions.user') {
            return { tableName: 'up_users', attributes: { documentId: { columnName: 'document_id' } } };
          }
          return { tableName: 'products', attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } } };
        },
      },
      transaction: jest.fn(async (cb) => cb({ trx: trxFn })),
      query: (uid) => {
        if (uid === 'api::shipping-setting.shipping-setting') {
          return { findOne: shippingSettingQuery, findMany: shippingSettingQuery };
        }
        if (uid === 'api::byemoney-cart.byemoney-cart') {
          return {
            findOne: jest.fn(async ({ where }) => carts.get(where.cartId) || null),
            create: jest.fn(async ({ data }) => {
              const row = { id: carts.size + 1, ...data };
              carts.set(data.cartId, row);
              return row;
            }),
            update: jest.fn(async ({ where, data }) => {
              const found = [...carts.values()].find((c) => c.id === where.id);
              Object.assign(found, data);
              return found;
            }),
          };
        }
        if (uid === 'plugin::users-permissions.user') {
          return {
            findOne: jest.fn(async ({ where }) => (buyer && buyer.documentId === where?.documentId ? buyer : null)),
            update: jest.fn(async () => ({})),
          };
        }
        if (uid === 'api::course.course') {
          return {
            findOne: jest.fn(async ({ where }) => courses.find((c) => c.documentId === where?.documentId) || null),
            findMany: jest.fn(async ({ where }) => courses.filter((c) => c.documentId === where?.documentId)),
            update: jest.fn(async () => ({})),
          };
        }
        if (uid === 'api::coupon.coupon') {
          return {
            findMany: jest.fn(async () => (couponRow ? [couponRow] : [])),
            update: jest.fn(async ({ data }) => {
              if (couponRow) couponRow.usedCount = data.usedCount;
              return couponRow;
            }),
          };
        }
        if (uid === 'api::order.order' || uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
          return {
            findMany: jest.fn(async () => []),
            findOne: jest.fn(async () => null),
            create: jest.fn(async ({ data }) => data),
          };
        }
        throw new Error(`Unexpected uid: ${uid}`);
      },
    },
    documents: (uid) => {
      if (uid === 'api::course.course') {
        return {
          findOne: jest.fn(async ({ documentId }) => courses.find((c) => c.documentId === documentId) || null),
        };
      }
      if (uid === 'api::coupon.coupon') {
        return {
          findMany: jest.fn(async () => (couponRow ? [couponRow] : [])),
        };
      }
      throw new Error(`Unexpected documents uid: ${uid}`);
    },
    service: (uid) => {
      if (uid === 'api::coupon.coupon') {
        return {
          validateAndCalculate: jest.fn(async () => ({ valid: true, discountAmount: 0, itemDiscounts: [] })),
          consumeCoupon: nestedConsume,
        };
      }
      return null;
    },
  };
}

describe('SHIP-FACTS-B2 route, controller, validation and guards', () => {
  test('registers POST /integrations/byemoney/v1/carts/facts/prepare with service-auth policy and auth:false', () => {
    const route = integrationRoutes.routes.find(
      (r) => r.path === '/integrations/byemoney/v1/carts/facts/prepare',
    );
    expect(route).toBeDefined();
    expect(route.method).toBe('POST');
    expect(route.handler).toBe('integration.prepareFactsCart');
    expect(route.config).toEqual({
      auth: false,
      policies: ['global::is-service-authenticated'],
    });
  });

  test('controller rejects non-object body with 400 CART_INVALID and sets no-store on valid requests', async () => {
    const ctxInvalid = { request: { body: [] }, set: jest.fn() };
    await integrationController.prepareFactsCart(ctxInvalid);
    expect(ctxInvalid.status).toBe(400);
    expect(ctxInvalid.body.code).toBe('CART_INVALID');

    const prevStrapi = global.strapi;
    try {
      global.strapi = makeSimpleMockStrapi();
      const ctxOk = {
        request: {
          body: {
            cartId: CART_ID,
            buyerExternalUserId: 'buyer-doc-1',
            items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
            couponCode: null,
          },
        },
        set: jest.fn(),
      };
      await integrationController.prepareFactsCart(ctxOk);
      expect(ctxOk.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(ctxOk.body.contractVersion).toBe('facts-v1');
      expect(ctxOk.body.factsVersion).toBe('facts-v1');
      expect(ctxOk.body.shippingOwner).toBe('byemoney');
      expect(ctxOk.body.reservationId).toBe(CART_ID);
    } finally {
      global.strapi = prevStrapi;
    }
  });

  test('rejects unknown/forbidden fields, invalid UUID, numeric product id, and invalid expiresAtUtc', async () => {
    const strapi = makeSimpleMockStrapi();
    const base = {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
    };

    await expect(checkoutFactsService.prepareCart(strapi, { ...base, shippingAmountInNoor: 0 }))
      .rejects.toMatchObject({ status: 400, code: 'CART_INVALID' });
    await expect(checkoutFactsService.prepareCart(strapi, { ...base, status: 'reserved' }))
      .rejects.toMatchObject({ status: 400, code: 'CART_INVALID' });
    await expect(checkoutFactsService.prepareCart(strapi, { ...base, cartId: 'not-a-uuid' }))
      .rejects.toMatchObject({ status: 400, code: 'CART_INVALID' });
    await expect(checkoutFactsService.prepareCart(strapi, {
      ...base,
      items: [{ type: 'product', externalId: '12345', quantity: 1 }],
    })).rejects.toMatchObject({ status: 400, code: 'CART_INVALID' });
    await expect(checkoutFactsService.prepareCart(strapi, { ...base, expiresAtUtc: 'invalid-date' }))
      .rejects.toMatchObject({ status: 400, code: 'CART_INVALID' });
  });

  test('fingerprint depends only on normalized buyer selection and facts-v1', () => {
    const items = [{ externalId: 'course-1', type: 'course', quantity: 1 }];
    const fp1 = checkoutFactsService.buildFactsFingerprint('buyer-1', items, 'OFF10');
    const fp2 = checkoutFactsService.buildFactsFingerprint('buyer-1', items, 'OFF10');
    const fp3 = checkoutFactsService.buildFactsFingerprint('buyer-1', items, null);
    expect(fp1).toBe(fp2);
    expect(fp1).toBe(JSON.stringify(['facts-v1', 'buyer-1', items, 'OFF10']));
    expect(fp1).not.toBe(fp3);
  });

  test('legacy prepare rejects existing facts-v1 cartId without mutating or calling shipping_settings', async () => {
    const factsSnapshot = {
      contractVersion: 'facts-v1',
      factsVersion: 'facts-v1',
      shippingOwner: 'byemoney',
      cartId: CART_ID,
      reservationId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
    };
    const strapi = makeSimpleMockStrapi({
      existingCart: {
        id: 1,
        cartId: CART_ID,
        buyerExternalUserId: 'buyer-doc-1',
        state: 'reserved',
        fingerprint: JSON.stringify(['facts-v1', 'buyer-doc-1', [{ externalId: 'course-1', type: 'course', quantity: 1 }], null]),
        snapshot: factsSnapshot,
      },
    });

    await expect(byeMoneyCartService.prepare(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      externalCourseIds: ['course-1'],
    })).rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT', reason: 'LEGACY_FACTS_CONFLICT' });

    await expect(physicalCartService.prepare(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'prod-1', quantity: 1 }],
    })).rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT', reason: 'LEGACY_FACTS_CONFLICT' });
  });

  test('prepareCart rejects existing legacy digital, physical-v1, and batch-facts-v1 cartIds', async () => {
    const base = {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
    };

    for (const snapshot of [
      { cartId: CART_ID, buyerExternalUserId: 'buyer-doc-1', items: [] },
      { contractVersion: 'physical-v1', cartId: CART_ID, buyerExternalUserId: 'buyer-doc-1', items: [] },
      { contractVersion: 'batch-facts-v1', reservationSetId: CART_ID, buyerExternalUserId: 'buyer-doc-1', items: [] },
    ]) {
      const strapi = makeSimpleMockStrapi({
        existingCart: {
          id: 1,
          cartId: CART_ID,
          buyerExternalUserId: 'buyer-doc-1',
          state: 'reserved',
          fingerprint: 'legacy-fp',
          snapshot,
        },
      });
      await expect(checkoutFactsService.prepareCart(strapi, base))
        .rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT' });
    }
  });

  test('digital prepareCart uses no nested consumeCoupon, stores shippingOwner and factsVersion, and commits/releases idempotently', async () => {
    const couponRow = {
      id: 7,
      code: 'SAVE10',
      discountType: 'percentage',
      discountValue: 10,
      appliesToAllCourses: true,
      isActive: true,
      maxUsage: 5,
      usedCount: 0,
    };
    const strapi = makeSimpleMockStrapi({ couponRow });
    strapi.service = (uid) => {
      if (uid === 'api::coupon.coupon') {
        return {
          validateAndCalculate: jest.fn(async () => ({
            valid: true,
            discountAmount: 50,
            itemDiscounts: [{ index: 0, discountAmount: 50 }],
          })),
          consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
        };
      }
      return null;
    };

    const prepared = await checkoutFactsService.prepareCart(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
      couponCode: ' save10 ',
    });
    expect(prepared.contractVersion).toBe('facts-v1');
    expect(prepared.factsVersion).toBe('facts-v1');
    expect(prepared.shippingOwner).toBe('byemoney');
    expect(prepared.shippingOriginId).toBeNull();
    expect(prepared.totals.netTotalInNoor).toBe(450);
    expect(couponRow.usedCount).toBe(1);

    const committed = await byeMoneyCartService.transition(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      purchaseIds: [PURCHASE_ID_1],
    }, 'commit');
    expect(committed).toEqual({ success: true });

    const retriedAfterCommit = await checkoutFactsService.prepareCart(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
      couponCode: 'SAVE10',
    });
    expect(retriedAfterCommit.state).toBe('committed');
    expect(couponRow.usedCount).toBe(1);
  });

  test('transition rejects batch-facts-v1 single-cart call', async () => {
    const strapi = makeSimpleMockStrapi({
      existingCart: {
        id: 1,
        cartId: CART_ID,
        buyerExternalUserId: 'buyer-doc-1',
        state: 'reserved',
        snapshot: { contractVersion: 'batch-facts-v1' },
      },
    });
    await expect(byeMoneyCartService.transition(strapi, {
      cartId: CART_ID,
      buyerExternalUserId: 'buyer-doc-1',
    }, 'check')).rejects.toMatchObject({ status: 409, code: 'CART_CONFLICT', reason: 'LEGACY_FACTS_CONFLICT' });
  });
});
