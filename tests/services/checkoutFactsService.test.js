'use strict';

jest.mock('../../src/services/postexShippingQuote', () => ({
  isConfigured: jest.fn(() => { throw new Error('Postex must NOT be called in checkout-facts preview'); }),
  quoteParcelCostIrr: jest.fn(() => { throw new Error('Postex must NOT be called in checkout-facts preview'); }),
}));

jest.mock('../../src/services/byeMoneyShippingOrigins', () => ({
  isByeMoneyAuthority: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in checkout-facts preview'); }),
  assertOriginIdsActiveInByeMoney: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in checkout-facts preview'); }),
  getActiveCatalogOrigins: jest.fn(() => { throw new Error('byeMoneyShippingOrigins must NOT be called in checkout-facts preview'); }),
}));

const checkoutFactsService = require('../../src/services/checkoutFactsService');
const integrationRoutes = require('../../src/api/integration/routes/integration');
const integrationController = require('../../src/api/integration/controllers/integration');

function makeStrapiMock({
  buyer,
  products = [],
  courses = [],
  inventory = {},
  couponResult = null,
  orders = [],
  purchaseLogs = [],
} = {}) {
  const shippingSettingQuery = jest.fn(() => {
    throw new Error('shipping-setting must NOT be queried in checkout-facts preview');
  });
  const cartMutation = jest.fn(() => {
    throw new Error('byemoney-cart must NOT be mutated in checkout-facts preview');
  });
  const consumeCoupon = jest.fn(() => {
    throw new Error('consumeCoupon must NOT be called in checkout-facts preview');
  });
  const validateAndCalculate = jest.fn(async (code, items) => {
    if (typeof couponResult === 'function') {
      return couponResult(code, items);
    }
    if (couponResult) {
      return couponResult;
    }
    return { valid: true, discountAmount: 0, itemDiscounts: [] };
  });

  const dbQuery = jest.fn((uid) => {
    if (uid === 'api::shipping-setting.shipping-setting') {
      return { findOne: shippingSettingQuery, findMany: shippingSettingQuery };
    }
    if (uid === 'api::byemoney-cart.byemoney-cart') {
      return { create: cartMutation, update: cartMutation, delete: cartMutation };
    }
    if (uid === 'plugin::users-permissions.user') {
      return {
        findOne: jest.fn(async ({ where }) => (buyer && buyer.documentId === where?.documentId ? buyer : null)),
      };
    }
    if (uid === 'api::product.product') {
      return {
        findOne: jest.fn(async ({ where }) => {
          if (where?.documentId) {
            return products.find((p) => p.documentId === where.documentId) || null;
          }
          if (where?.variants?.integrationId) {
            return products.find((p) =>
              Array.isArray(p.variants) &&
              p.variants.some((v) => v.integrationId === where.variants.integrationId),
            ) || null;
          }
          return null;
        }),
      };
    }
    if (uid === 'api::course.course') {
      return {
        findOne: jest.fn(async ({ where }) => {
          if (where?.documentId) {
            return courses.find((c) => c.documentId === where.documentId) || null;
          }
          if (where?.chapters?.integrationId) {
            return courses.find((c) =>
              Array.isArray(c.chapters) &&
              c.chapters.some((ch) => ch.integrationId === where.chapters.integrationId),
            ) || null;
          }
          return null;
        }),
      };
    }
    if (uid === 'api::order.order') {
      return {
        findMany: jest.fn(async () => orders),
        findOne: jest.fn(async () => orders[0] || null),
      };
    }
    if (uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
      return {
        findMany: jest.fn(async () => purchaseLogs),
        findOne: jest.fn(async () => purchaseLogs[0] || null),
      };
    }
    throw new Error(`Unexpected db.query UID: ${uid}`);
  });

  const dbConnection = jest.fn((table) => {
    if (table === 'physical_product_inventory') {
      return {
        where: ({ document_id: docId }) => ({
          first: async () => (Object.prototype.hasOwnProperty.call(inventory, docId)
            ? { document_id: docId, available_quantity: inventory[docId] }
            : null),
        }),
      };
    }
    throw new Error(`Unexpected db.connection table: ${table}`);
  });

  const documents = jest.fn((uid) => {
    if (uid === 'api::product.product') {
      return {
        findOne: jest.fn(async ({ documentId }) =>
          products.find((p) => p.documentId === documentId && p.publishedAt) || null),
      };
    }
    if (uid === 'api::course.course') {
      return {
        findOne: jest.fn(async ({ documentId }) =>
          courses.find((c) => c.documentId === documentId && c.publishedAt) || null),
      };
    }
    throw new Error(`Unexpected documents UID: ${uid}`);
  });

  const service = jest.fn((uid) => {
    if (uid === 'api::coupon.coupon') {
      return { validateAndCalculate, consumeCoupon };
    }
    throw new Error(`Unexpected service UID: ${uid}`);
  });

  return {
    db: { query: dbQuery, connection: dbConnection },
    documents,
    service,
    log: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    __mocks: { shippingSettingQuery, cartMutation, consumeCoupon, validateAndCalculate },
  };
}

function makeBuyer({ address = undefined, isForeigner = false, courses = [] } = {}) {
  const defaultAddress = {
    cityLink: {
      documentId: 'city-doc-tehran',
      name: 'تهران',
      externalId: 1001,
      province: { name: 'تهران' },
    },
    postalCode: '1234567890',
    fullAddress: 'تهران خیابان ولیعصر پلاک ۱۲۳ طبقه دوم واحد ۴',
    recipientName: 'علی رضایی',
    recipientPhone: '09123456789',
  };
  return {
    documentId: 'buyer-doc-1',
    confirmed: true,
    blocked: false,
    is_foreigner: isForeigner,
    courses,
    address: address === undefined ? defaultAddress : address,
  };
}

function makeProduct(overrides = {}) {
  return {
    id: 1,
    documentId: 'prod-alpha-1',
    title: 'محصول الف',
    slug: 'prod-alpha-1',
    price: 1000,
    discountPercent: 0,
    discountUntil: null,
    purchasePrice: 500000,
    purchasePriceCurrency: 'IRR',
    stock: 10,
    isAvailable: true,
    publishedAt: '2026-01-01T00:00:00.000Z',
    boxTypeId: 4,
    weight: 250,
    isFragile: false,
    shippingOrigin: {
      originId: 'ramsar',
      displayName: 'رامسر',
      city: null, // عمداً بدون city.externalId
    },
    ...overrides,
  };
}

describe('POST /api/integrations/byemoney/v1/cart-facts/preview route & controller', () => {
  test('route is registered with service authentication and auth: false', () => {
    const route = integrationRoutes.routes.find(
      (r) => r.method === 'POST' && r.path === '/integrations/byemoney/v1/cart-facts/preview',
    );
    expect(route).toBeDefined();
    expect(route.handler).toBe('integration.previewCheckoutFacts');
    expect(route.config).toEqual({
      auth: false,
      policies: ['global::is-service-authenticated'],
    });
  });

  test('controller rejects non-object body with 400 BATCH_INVALID', async () => {
    const ctx = { request: { body: [] }, set: jest.fn(), status: 200, body: null };
    await integrationController.previewCheckoutFacts(ctx);
    expect(ctx.status).toBe(400);
    expect(ctx.body).toMatchObject({ code: 'BATCH_INVALID', batchId: null, lines: [] });
  });

  test('controller sets Cache-Control: no-store and returns preview DTO', async () => {
    const prevStrapi = global.strapi;
    global.strapi = makeStrapiMock({
      buyer: makeBuyer(),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
    });
    try {
      const ctx = {
        request: {
          body: {
            buyerExternalUserId: 'buyer-doc-1',
            items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 2 }],
            couponCode: '   ',
          },
        },
        set: jest.fn(),
        status: 200,
        body: null,
      };
      await integrationController.previewCheckoutFacts(ctx);
      expect(ctx.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(ctx.body.contractVersion).toBe('facts-v1');
      expect(ctx.body.route).toBe('Cart');
      expect(ctx.body.couponCode).toBeNull();
      expect(ctx.body.destinationCityCode).toBe('1001');
    } finally {
      global.strapi = prevStrapi;
    }
  });
});

describe('checkoutFactsService.preview validation & prohibited side effects', () => {
  test.each([
    'status',
    'state',
    'priceInNoor',
    'shippingAmountInNoor',
    'couponOverride',
    'regionCode',
    'externalCourseIds',
    'extraKey',
  ])('rejects disallowed top-level key: %s', async (badKey) => {
    const strapi = makeStrapiMock({ buyer: makeBuyer() });
    await expect(
      checkoutFactsService.preview(strapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
        [badKey]: 'bad',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });
  });

  test('rejects disallowed keys inside items[]', async () => {
    const strapi = makeStrapiMock({ buyer: makeBuyer() });
    await expect(
      checkoutFactsService.preview(strapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1, priceInNoor: 1 }],
      }),
    ).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });
  });

  test('rejects numeric product externalId and duplicate (type, externalId)', async () => {
    const strapi = makeStrapiMock({ buyer: makeBuyer() });
    await expect(
      checkoutFactsService.preview(strapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [{ type: 'product', externalId: '12345', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });

    await expect(
      checkoutFactsService.preview(strapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 1 },
          { type: 'product', externalId: 'prod-a', quantity: 2 },
        ],
      }),
    ).rejects.toMatchObject({ status: 400, code: 'BATCH_INVALID' });
  });

  test('never reads shipping_settings, never calls Postex, never calls ByeMoney, never mutates data', async () => {
    const strapi = makeStrapiMock({
      buyer: makeBuyer(),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
      couponResult: {
        valid: true,
        discountAmount: 100,
        itemDiscounts: [{ index: 0, id: 'product:prod-alpha-1', discountAmount: 100 }],
      },
    });
    const res = await checkoutFactsService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
      couponCode: 'save10',
    });
    expect(res.couponCode).toBe('SAVE10');
    expect(strapi.__mocks.shippingSettingQuery).not.toHaveBeenCalled();
    expect(strapi.__mocks.cartMutation).not.toHaveBeenCalled();
    expect(strapi.__mocks.consumeCoupon).not.toHaveBeenCalled();
  });
});

describe('checkoutFactsService grouping, pricing, coupon reconciliation, and address handling', () => {
  test('rejects full course and its chapter together before evaluating coupon', async () => {
    const chapterId = '11111111-1111-4111-8111-111111111111';
    const course = {
      id: 10, documentId: 'course-1', title: 'Course', price: 500,
      isChaptered: true, publishedAt: '2026-01-01T00:00:00Z',
      chapters: [{ id: 101, integrationId: chapterId, title: 'Chapter', price: 300 }],
    };
    const strapi = makeStrapiMock({ buyer: makeBuyer(), courses: [course] });
    await expect(checkoutFactsService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'course', externalId: 'course-1', quantity: 1 },
        { type: 'course_chapter', externalId: chapterId, quantity: 1 },
      ],
      couponCode: 'INVALID',
    })).rejects.toMatchObject({
      code: 'BATCH_CONFLICT', lines: [{ reason: 'OVERLAPPING_ITEMS', externalId: chapterId }],
    });
    expect(strapi.__mocks.validateAndCalculate).not.toHaveBeenCalled();
  });

  test('rejects same externalId only when it would share one order', async () => {
    const course = { id: 10, documentId: 'prod-alpha-1', title: 'Course', price: 500, publishedAt: '2026-01-01T00:00:00Z' };
    const strapi = makeStrapiMock({
      buyer: makeBuyer(), courses: [course],
      products: [makeProduct(), makeProduct({ id: 2, documentId: 'prod-beta', shippingOrigin: { originId: 'beta' } })],
      inventory: { 'prod-alpha-1': 5, 'prod-beta': 5 },
    });
    const items = [
      { type: 'course', externalId: 'prod-alpha-1', quantity: 1 },
      { type: 'product', externalId: 'prod-alpha-1', quantity: 1 },
    ];
    const request = { buyerExternalUserId: 'buyer-doc-1', items, couponCode: 'SAVE' };
    await expect(checkoutFactsService.preview(strapi, request)).rejects.toMatchObject({ code: 'BATCH_CONFLICT' });
    expect(strapi.__mocks.validateAndCalculate).not.toHaveBeenCalled();
    const batch = await checkoutFactsService.preview(strapi, {
      ...request, items: [...items, { type: 'product', externalId: 'prod-beta', quantity: 1 }],
    });
    expect(batch.route).toBe('Batch');
    expect(batch.groups).toHaveLength(3);
  });

  test('route mismatch takes priority over an invalid coupon before reservation', async () => {
    const strapi = makeStrapiMock({
      buyer: makeBuyer(), products: [makeProduct()], inventory: { 'prod-alpha-1': 5 },
      couponResult: { valid: false },
    });
    await expect(checkoutFactsService.collectCheckoutFacts(strapi, {
      buyerExternalUserId: 'buyer-doc-1', expectedRoute: 'Batch',
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }], couponCode: 'INVALID',
    })).rejects.toMatchObject({ code: 'ROUTE_CHANGED' });
    expect(strapi.__mocks.validateAndCalculate).not.toHaveBeenCalled();
  });

  test.each(['2030-01-01', '2030-02-30T00:00:00Z', '2030-01-01T00:00:00', '2030-01-01T00:00:00+03:30'])(
    'rejects non-UTC or invalid expiry %s on both prepare contracts', (expiresAtUtc) => {
      const id = '11111111-1111-4111-8111-111111111111';
      const request = { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'course', externalId: 'course-1', quantity: 1 }], expiresAtUtc };
      expect(() => checkoutFactsService.validatePrepareCartInput({ ...request, cartId: id })).toThrow();
      expect(() => checkoutFactsService.validatePrepareReservationSetInput({ ...request, reservationSetId: id })).toThrow();
    },
  );

  test.each(['2030-01-01T00:00:00Z', '2030-01-01T00:00:00.1234567+00:00'])(
    'accepts valid UTC expiry %s on both prepare contracts', (expiresAtUtc) => {
      const id = '11111111-1111-4111-8111-111111111111';
      const request = { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'course', externalId: 'course-1', quantity: 1 }], expiresAtUtc };
      expect(checkoutFactsService.validatePrepareCartInput({ ...request, cartId: id }).requestedExpiresAt).toBeInstanceOf(Date);
      expect(checkoutFactsService.validatePrepareReservationSetInput({ ...request, reservationSetId: id }).requestedExpiresAt).toBeInstanceOf(Date);
    },
  );

  test('multi-origin physical + digital items produce Batch route with strict origin grouping and exact totals', async () => {
    const prodRamsar = makeProduct({
      id: 1,
      documentId: 'prod-ramsar',
      title: 'روغن شرق',
      price: 1000,
      discountPercent: 10, // discounted unit = 900, line original = 1800, itemDiscount = 200
      weight: 300,
      boxTypeId: 'box5: جعبه سایز 2 (15×10×20)',
      isFragile: true,
      shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: null },
    });
    const prodTabriz = makeProduct({
      id: 2,
      documentId: 'prod-tabriz',
      title: 'روغن غرب',
      price: 500,
      discountPercent: 0,
      weight: 200,
      boxTypeId: 4,
      purchasePrice: null,
      purchasePriceCurrency: null,
      shippingOrigin: { originId: 'tabriz', displayName: 'تبریز' },
    });
    const course = {
      id: 10,
      documentId: 'course-1',
      title: 'دوره اول',
      slug: 'course-1',
      price: 400,
      discountPercent: 0,
      isChaptered: false,
      publishedAt: '2026-01-01T00:00:00.000Z',
    };

    const strapi = makeStrapiMock({
      buyer: makeBuyer(),
      products: [prodRamsar, prodTabriz],
      courses: [course],
      inventory: { 'prod-ramsar': 5, 'prod-tabriz': 5 },
      couponResult: (code, couponItems) => {
        expect(code).toBe('OFF300');
        // Sorted order: course:course-1 (0), product:prod-ramsar (1), product:prod-tabriz (2)
        expect(couponItems.map((i) => i.id)).toEqual([
          'course:course-1',
          'product:prod-ramsar',
          'product:prod-tabriz',
        ]);
        return {
          valid: true,
          discountAmount: 300,
          itemDiscounts: [
            { index: 0, discountAmount: 50 },
            { index: 1, discountAmount: 150 },
            { index: 2, discountAmount: 100 },
          ],
        };
      },
    });

    const res = await checkoutFactsService.preview(strapi, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [
        { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
        { type: 'course', externalId: 'course-1', quantity: 1 },
        { type: 'product', externalId: 'prod-ramsar', quantity: 2 },
      ],
      couponCode: 'off300',
    });

    expect(res.contractVersion).toBe('facts-v1');
    expect(res.route).toBe('Batch');
    expect(res.destinationCityCode).toBe('1001');
    expect(res.groups.map((g) => g.groupKey)).toEqual(['origin:ramsar', 'origin:tabriz', 'digital']);

    // Check no forbidden legacy / shipping / region fields appear anywhere
    const serialized = JSON.stringify(res);
    for (const forbidden of [
      'declaredValueIrr',
      'shippingOriginCityId',
      'shippingAmountInNoor',
      'shippingRuleLabel',
      'packagingAmountInNoor',
      'estimatedCarrierCostIrr',
      'requestPostexPackaging',
      'regionCode',
      'regionId',
      'regionDisplayName',
    ]) {
      expect(serialized).not.toContain(`"${forbidden}"`);
    }

    const ramsarGroup = res.groups[0];
    expect(ramsarGroup.reservationId).toBeNull();
    expect(ramsarGroup.shippingOriginId).toBe('ramsar');
    expect(ramsarGroup.shippingOriginLabel).toBe('رامسر');
    expect(ramsarGroup.totals).toEqual({
      originalTotalInNoor: 2000,
      itemDiscountInNoor: 200,
      couponDiscountInNoor: 150,
      goodsSubtotalAfterItemDiscountInNoor: 1800,
      netTotalInNoor: 1650,
    });
    expect(ramsarGroup.items[0].parcel).toEqual({
      weightGrams: 600,
      lengthCm: 15,
      widthCm: 10,
      heightCm: 20,
      isFragile: true,
      boxTypeId: 5,
    });

    const tabrizGroup = res.groups[1];
    expect(tabrizGroup.items[0].unitSupplyCostAmount).toBeNull();
    expect(tabrizGroup.items[0].unitSupplyCostCurrency).toBeNull();

    const digitalGroup = res.groups[2];
    expect(digitalGroup.shippingOriginId).toBeNull();
    expect(digitalGroup.shippingOriginLabel).toBeNull();
    expect(digitalGroup.items[0].parcel).toBeNull();

    expect(res.totals).toEqual({
      originalTotalInNoor: 2900,
      itemDiscountInNoor: 200,
      couponDiscountInNoor: 300,
      goodsSubtotalAfterItemDiscountInNoor: 2700,
      netTotalInNoor: 2400,
    });
  });

  test('supports incomplete address in preview without failing', async () => {
    const strapiNoAddr = makeStrapiMock({
      buyer: makeBuyer({ address: null }),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
    });
    const resNoAddr = await checkoutFactsService.preview(strapiNoAddr, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
    });
    expect(resNoAddr.addressSnapshot).toBeNull();
    expect(resNoAddr.addressVersion).toBeNull();
    expect(resNoAddr.destinationCityCode).toBeNull();

    const strapiPartial = makeStrapiMock({
      buyer: makeBuyer({
        address: {
          cityLink: { documentId: 'c1', name: 'تهران', externalId: 1001, province: { name: 'تهران' } },
          fullAddress: 'کوتاه',
          recipientName: '',
          recipientPhone: '',
        },
      }),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
    });
    const resPartial = await checkoutFactsService.preview(strapiPartial, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
    });
    expect(resPartial.addressVersion).toBeNull();
    expect(resPartial.destinationCityCode).toBe('1001');
    expect(resPartial.addressSnapshot.cityDocumentId).toBe('c1');

    const strapiNoCityCode = makeStrapiMock({
      buyer: makeBuyer({
        address: {
          cityLink: { documentId: 'c1', name: 'تهران', externalId: null, province: { name: 'تهران' } },
          fullAddress: 'تهران خیابان ولیعصر پلاک ۱۲۳ طبقه دوم واحد ۴',
          recipientName: 'علی رضایی',
          recipientPhone: '09123456789',
        },
      }),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
    });
    const resNoCityCode = await checkoutFactsService.preview(strapiNoCityCode, {
      buyerExternalUserId: 'buyer-doc-1',
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
    });
    expect(resNoCityCode.destinationCityCode).toBeNull();
  });

  test('validates missing box, missing weight, invalid supply cost, and non-IRR currency', async () => {
    const noBox = makeProduct({ boxTypeId: null });
    await expect(
      checkoutFactsService.preview(
        makeStrapiMock({ buyer: makeBuyer(), products: [noBox], inventory: { 'prod-alpha-1': 5 } }),
        { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }] },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'BATCH_CONFLICT',
      lines: [expect.objectContaining({ externalId: 'prod-alpha-1', reason: 'MISSING_BOX' })],
    });

    const noWeight = makeProduct({ weight: 0 });
    await expect(
      checkoutFactsService.preview(
        makeStrapiMock({ buyer: makeBuyer(), products: [noWeight], inventory: { 'prod-alpha-1': 5 } }),
        { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }] },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'BATCH_CONFLICT',
      lines: [expect.objectContaining({ externalId: 'prod-alpha-1', reason: 'MISSING_WEIGHT' })],
    });

    const badCost = makeProduct({ purchasePrice: -10 });
    await expect(
      checkoutFactsService.preview(
        makeStrapiMock({ buyer: makeBuyer(), products: [badCost], inventory: { 'prod-alpha-1': 5 } }),
        { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }] },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'BATCH_CONFLICT',
      lines: [expect.objectContaining({ externalId: 'prod-alpha-1', groupKey: 'origin:ramsar', reason: 'INVALID_SUPPLY_COST' })],
    });

    const badCurrency = makeProduct({ purchasePrice: 1000, purchasePriceCurrency: 'USD' });
    await expect(
      checkoutFactsService.preview(
        makeStrapiMock({ buyer: makeBuyer(), products: [badCurrency], inventory: { 'prod-alpha-1': 5 } }),
        { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }] },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'BATCH_CONFLICT',
      lines: [expect.objectContaining({ externalId: 'prod-alpha-1', groupKey: 'origin:ramsar', reason: 'INVALID_SUPPLY_COST_CURRENCY' })],
    });
  });

  test('rejects missing shippingOrigin with 409 ORIGIN_INVALID', async () => {
    const noOrigin = makeProduct({ shippingOrigin: null });
    await expect(
      checkoutFactsService.preview(
        makeStrapiMock({ buyer: makeBuyer(), products: [noOrigin], inventory: { 'prod-alpha-1': 5 } }),
        { buyerExternalUserId: 'buyer-doc-1', items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }] },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: 'ORIGIN_INVALID',
      lines: [expect.objectContaining({ externalId: 'prod-alpha-1', reason: 'ORIGIN_INVALID' })],
    });
  });

  test('rejects coupon total mismatch and over-allocated coupon share', async () => {
    const mismatchStrapi = makeStrapiMock({
      buyer: makeBuyer(),
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
      couponResult: {
        valid: true,
        discountAmount: 200,
        itemDiscounts: [{ index: 0, discountAmount: 100 }],
      },
    });
    await expect(
      checkoutFactsService.preview(mismatchStrapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
        couponCode: 'BAD',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });

    const overAllocStrapi = makeStrapiMock({
      buyer: makeBuyer(),
      products: [makeProduct({ price: 100 })],
      inventory: { 'prod-alpha-1': 5 },
      couponResult: {
        valid: true,
        discountAmount: 150,
        itemDiscounts: [{ index: 0, discountAmount: 150 }],
      },
    });
    await expect(
      checkoutFactsService.preview(overAllocStrapi, {
        buyerExternalUserId: 'buyer-doc-1',
        items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
        couponCode: 'TOO_BIG',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'BATCH_CONFLICT' });
  });

  test('collectCheckoutFacts supports reuse with pre-loaded buyer/address inside transactions (isPreview: false)', async () => {
    const buyer = makeBuyer();
    const strapi = makeStrapiMock({
      buyer,
      products: [makeProduct()],
      inventory: { 'prod-alpha-1': 5 },
    });
    const address = checkoutFactsService.resolveFactsAddress(
      buyer,
      [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
      { isPreview: false },
    );
    const facts = await checkoutFactsService.collectCheckoutFacts(strapi, {
      buyerExternalUserId: buyer.documentId,
      items: [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
      couponCode: null,
      isPreview: false,
      buyer,
      address,
      batchId: '00000000-0000-4000-8000-000000000001',
    });
    expect(facts.route).toBe('Cart');
    expect(facts.destinationCityCode).toBe('1001');
    expect(facts.address.addressVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(facts.groups).toHaveLength(1);
    expect(facts.totals.netTotalInNoor).toBe(1000);
  });

  test('rejects missing or invalid destinationCityCode when isPreview is false', () => {
    const buyerWithoutCode = makeBuyer({
      address: {
        postalCode: '1234567890',
        fullAddress: 'تهران خیابان ولیعصر پلاک ۱۲۳ طبقه دوم واحد ۴',
        recipientName: 'علی رضایی',
        recipientPhone: '09123456789',
        cityLink: { documentId: 'c1', name: 'تهران', externalId: null, province: { name: 'تهران' } },
      },
    });
    expect(() =>
      checkoutFactsService.resolveFactsAddress(
        buyerWithoutCode,
        [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
        { isPreview: false },
      ),
    ).toThrow(expect.objectContaining({ status: 400 }));

    const previewResult = checkoutFactsService.resolveFactsAddress(
      buyerWithoutCode,
      [{ type: 'product', externalId: 'prod-alpha-1', quantity: 1 }],
      { isPreview: true },
    );
    expect(previewResult.destinationCityCode).toBeNull();
  });
});
