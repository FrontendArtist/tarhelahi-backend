'use strict';

const fs = require('node:fs');
const path = require('node:path');
const variantIdentity = require('../../src/services/productVariantIdentity');
const productBoxTypeMiddleware = require('../../src/services/productBoxTypeMiddleware');
const physicalCartQuote = require('../../src/services/physicalCartQuote');
const lifecycles = require('../../src/api/product/content-types/product/lifecycles');
const stockReservation = require('../../src/services/stockReservation');
const pendingCheckout = require('../../src/api/order/services/pending-checkout');

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CART_ID = '33333333-3333-4333-8333-333333333333';

describe('Product variants schema, identity, validation, and cart quote', () => {
  it('marks variant purchasePrice and purchasePriceCurrency as private in component schema and requires purchasePrice in service', () => {
    const schemaPath = path.join(__dirname, '../../src/components/product/variant.json');
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
    expect(schema.attributes.purchasePrice.private).toBe(true);
    expect(schema.attributes.purchasePrice.type).toBe('decimal');
    expect(schema.attributes.price.type).toBe('integer');
    expect(schema.attributes.price.min).toBe(0);
    expect(schema.attributes.purchasePriceCurrency.private).toBe(true);
    expect(schema.attributes.purchasePriceCurrency.enum).toEqual(['IRR']);
    expect(() =>
      variantIdentity.normalizeVariants([{ title: 'بدون قیمت خرید', price: 100, weight: 500, stock: 1 }]),
    ).toThrow('قیمت خرید کالا الزامی است.');
  });

  it('normalizes variant UUIDs, preserves omitted purchasePrice on update, and rolls up parent price/stock', () => {
    const created = variantIdentity.normalizeVariants([
      { title: '۱ کیلویی', price: 100, purchasePrice: 400000, weight: 1000, stock: 5 },
      { title: '۳ کیلویی', price: 280, purchasePrice: 1100000, weight: 3000, stock: 2 },
    ]);
    expect(created).toHaveLength(2);
    expect(variantIdentity.UUID.test(created[0].integrationId)).toBe(true);
    expect(variantIdentity.UUID.test(created[1].integrationId)).toBe(true);
    expect(created[0].isDefault).toBe(true);
    expect(created[1].isDefault).toBe(false);
    expect(created[0].purchasePriceCurrency).toBe('IRR');

    const updated = variantIdentity.normalizeVariants(
      [
        { id: 10, integrationId: created[0].integrationId, title: '۱ کیلویی جدید', price: 120, weight: 1000, stock: 4 },
        { id: 11, integrationId: created[1].integrationId, title: '۳ کیلویی', price: 280, purchasePrice: 1200000, weight: 3000, stock: 0, isAvailable: false },
      ],
      [
        { id: 10, integrationId: created[0].integrationId, purchasePrice: 400000, purchasePriceCurrency: 'IRR' },
        { id: 11, integrationId: created[1].integrationId, purchasePrice: 1100000, purchasePriceCurrency: 'IRR' },
      ],
    );
    expect(updated[0].purchasePrice).toBe(400000);
    expect(updated[1].purchasePrice).toBe(1200000);

    const parentData = { hasVariants: true };
    variantIdentity.rollupParentFromVariants(parentData, updated);
    expect(parentData.price).toBe(120);
    expect(parentData.stock).toBe(4);
    expect(parentData.purchasePrice).toBe(400000);
    expect(parentData.weight).toBe(1000);

    expect(() =>
      variantIdentity.normalizeVariants(
        [{ id: 10, integrationId: V2, title: 'تغییر شناسه', price: 100, purchasePrice: 100, weight: 500, stock: 1 }],
        [{ id: 10, integrationId: V1, purchasePrice: 100 }],
      ),
    ).toThrow('شناسهٔ اتصال تنوع موجود قابل تغییر نیست.');

    expect(() =>
      variantIdentity.normalizeVariants([{ title: 'منفی', price: 100, purchasePrice: -10, weight: 500, stock: 1 }]),
    ).toThrow('هزینه تأمین نمی‌تواند منفی باشد.');
  });

  it('validates all variants on publish in productBoxTypeMiddleware and allows inheriting parent boxTypeId', async () => {
    const draft = {
      documentId: 'prod-cheese',
      hasVariants: true,
      boxTypeId: 'box5: جعبه سایز 2 (15×10×20)',
      variants: [
        { integrationId: V1, title: '۱ کیلویی', price: 100, weight: 1000, boxTypeId: null },
        { integrationId: V2, title: '۳ کیلویی', price: 280, weight: 3000, boxTypeId: 'box7: جعبه سایز 4 (20×20×30)' },
      ],
    };
    const strapi = {
      db: {
        query: () => ({ findOne: async () => draft }),
      },
    };
    const mw = productBoxTypeMiddleware.documentMiddleware(strapi);
    const next = jest.fn(async () => 'ok');

    await expect(mw({ uid: 'api::product.product', action: 'publish', params: { documentId: 'prod-cheese' } }, next)).resolves.toBe('ok');
    expect(next).toHaveBeenCalledTimes(1);

    draft.variants[0].price = 12.5;
    await expect(mw({ uid: 'api::product.product', action: 'publish', params: { documentId: 'prod-cheese' } }, next))
      .rejects.toThrow('قیمت فروش تنوع باید عدد صحیح و نامنفی نور باشد.');
    draft.variants[0].price = 100;

    draft.variants[1].weight = 0;
    await expect(mw({ uid: 'api::product.product', action: 'publish', params: { documentId: 'prod-cheese' } }, next))
      .rejects.toThrow('وزن کالا باید بیشتر از صفر ثبت شود.');

    draft.variants[1].weight = 3000;
    draft.boxTypeId = null;
    await expect(mw({ uid: 'api::product.product', action: 'publish', params: { documentId: 'prod-cheese' } }, next))
      .rejects.toThrow('جعبهٔ کالا تعیین نشده');
  });

  it('quotes two variants of the same product with independent price, weight, supply cost, shared discount, and parent coupon eligibility', async () => {
    const cheese = {
      id: 42,
      documentId: 'prod-cheese',
      title: 'پنیر محلی',
      slug: 'local-cheese',
      hasVariants: true,
      price: 100,
      discountPercent: 10,
      discountUntil: null,
      purchasePrice: 400000,
      purchasePriceCurrency: 'IRR',
      stock: 8,
      isAvailable: true,
      publishedAt: '2026-01-01T00:00:00Z',
      weight: 1000,
      boxTypeId: 'box5: جعبه سایز 2 (15×10×20)',
      isFragile: false,
      shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: { externalId: 573, name: 'رامسر' } },
      variants: [
        {
          id: 1,
          integrationId: V1,
          title: '۱ کیلویی',
          price: 100,
          purchasePrice: 400000,
          purchasePriceCurrency: 'IRR',
          weight: 1000,
          boxTypeId: null,
          stock: 5,
          isAvailable: true,
          isDefault: true,
        },
        {
          id: 2,
          integrationId: V2,
          title: '۳ کیلویی',
          price: 280,
          purchasePrice: 1100000,
          purchasePriceCurrency: 'IRR',
          weight: 3000,
          boxTypeId: 'box7: جعبه سایز 4 (20×20×30)',
          stock: 3,
          isAvailable: true,
          isDefault: false,
        },
      ],
    };

    const capturedCouponItems = [];
    const strapi = {
      documents(uid) {
        if (uid === 'api::product.product') {
          return {
            findOne: async ({ documentId }) => (documentId === 'prod-cheese' ? cheese : null),
          };
        }
        return { findOne: async () => null };
      },
      db: {
        connection: () => ({ where: () => ({ first: async () => null }) }),
        query(uid) {
          if (uid === 'api::product.product') {
            return {
              findOne: async ({ where }) => {
                if (where?.documentId === 'prod-cheese') return cheese;
                const vId = where?.variants?.integrationId;
                if (vId && cheese.variants.some((v) => v.integrationId === vId)) return cheese;
                return null;
              },
              findMany: async () => [cheese],
            };
          }
          if (uid === 'api::shipping-setting.shipping-setting') {
            return {
              findOne: async () => ({
                costMode: 'نرخ ثابت',
                fixedAmountInNoor: 20,
                packagingAmountInNoor: 5,
                rialPerNoorForShipping: 10000,
              }),
            };
          }
          return { findOne: async () => null, findMany: async () => [] };
        },
      },
      service(uid) {
        if (uid === 'api::coupon.coupon') {
          return {
            validateAndCalculate: async (_code, couponItems) => {
              capturedCouponItems.push(...couponItems);
              return { valid: true, discountAmount: 0, itemDiscounts: [] };
            },
          };
        }
        return {};
      },
    };

    const buyer = { documentId: 'buyer-1', confirmed: true, blocked: false };
    const address = {
      addressSnapshot: { province: 'تهران', city: 'تهران', cityDocumentId: 'city-1' },
      addressVersion: 'v1',
    };
    const items = [
      { externalId: V1, type: 'product', quantity: 2 },
      { externalId: V2, type: 'product', quantity: 1 },
    ];

    const snapshot = await physicalCartQuote.quote(
      strapi,
      { cartId: CART_ID, buyerExternalUserId: 'buyer-1', couponCode: 'CHEESE', items },
      items,
      buyer,
      address,
    );

    const byId = Object.fromEntries(snapshot.items.map((x) => [x.externalId, x]));
    expect(byId[V1].title).toBe('پنیر محلی - ۱ کیلویی');
    expect(byId[V1].parentExternalId).toBe('prod-cheese');
    expect(byId[V1].basePriceInNoor).toBe(100);
    expect(byId[V1].itemDiscountInNoor).toBe(20);
    expect(byId[V1].priceInNoor).toBe(180);
    expect(byId[V1].unitSupplyCostAmount).toBe(400000);
    expect(byId[V1].parcel.weightGrams).toBe(2000);
    expect(byId[V1].parcel.boxTypeId).toBe(5);

    expect(byId[V2].title).toBe('پنیر محلی - ۳ کیلویی');
    expect(byId[V2].parentExternalId).toBe('prod-cheese');
    expect(byId[V2].basePriceInNoor).toBe(280);
    expect(byId[V2].itemDiscountInNoor).toBe(28);
    expect(byId[V2].priceInNoor).toBe(252);
    expect(byId[V2].unitSupplyCostAmount).toBe(1100000);
    expect(byId[V2].parcel.weightGrams).toBe(3000);
    expect(byId[V2].parcel.boxTypeId).toBe(7);

    expect(capturedCouponItems.every((ci) => ci.documentId === 'prod-cheese' && ci.productId === 42 && ci.slug === 'local-cheese')).toBe(true);

    // Direct purchase of parent product container must be rejected when hasVariants === true
    await expect(
      physicalCartQuote.quote(
        strapi,
        { cartId: CART_ID, buyerExternalUserId: 'buyer-1', items: [{ externalId: 'prod-cheese', type: 'product', quantity: 1 }] },
        [{ externalId: 'prod-cheese', type: 'product', quantity: 1 }],
        buyer,
        address,
      ),
    ).rejects.toMatchObject({ status: 409, code: 'CART_UNAVAILABLE' });

    cheese.variants[0].price = 12.5;
    await expect(
      physicalCartQuote.quote(
        strapi,
        { cartId: CART_ID, buyerExternalUserId: 'buyer-1', items: [{ externalId: V1, type: 'product', quantity: 1 }] },
        [{ externalId: V1, type: 'product', quantity: 1 }],
        buyer,
        address,
      ),
    ).rejects.toMatchObject({ status: 400, message: 'قیمت پایهٔ قلم معتبر نیست.' });
  });

  it('rejects decimal variant sale prices on create and update and accepts integer Noor', async () => {
    expect(() =>
      variantIdentity.normalizeVariants([{ title: 'اعشاری', price: 12.5, purchasePrice: 1000, weight: 500, stock: 1 }]),
    ).toThrow('قیمت فروش تنوع باید عدد صحیح و نامنفی نور باشد.');

    const saved = variantIdentity.normalizeVariants([
      { title: 'صحیح', price: 12, purchasePrice: 1000, weight: 500, stock: 1 },
    ]);
    expect(saved[0].price).toBe(12);
    expect(Number.isInteger(saved[0].price)).toBe(true);

    await expect(lifecycles.beforeCreate({
      params: {
        data: {
          hasVariants: true,
          shippingOrigin: { id: 1 },
          variants: [{ title: 'اعشاری', price: 12.5, purchasePrice: 1000 }],
        },
      },
    })).rejects.toThrow('قیمت فروش تنوع باید عدد صحیح و نامنفی نور باشد.');

    await expect(lifecycles.beforeUpdate({
      params: { data: { variants: [{ title: 'اعشاری', price: '12.5', purchasePrice: 1000 }] } },
    })).rejects.toThrow('قیمت فروش تنوع باید عدد صحیح و نامنفی نور باشد.');

    const created = {
      hasVariants: true,
      shippingOrigin: { id: 1 },
      variants: [{ title: 'صحیح', price: 12, purchasePrice: 400000 }],
    };
    await lifecycles.beforeCreate({ params: { data: created } });
    expect(created.variants[0].price).toBe(12);

    const updated = { variants: [{ title: 'صحیح', price: '20', purchasePrice: 400000 }] };
    await lifecycles.beforeUpdate({ params: { data: updated } });
    expect(updated.variants[0].price).toBe(20);
    expect(Number.isInteger(updated.variants[0].price)).toBe(true);
  });

  it('allows admin create/update with private purchasePrice and preserves publishedAt: null unpublish', async () => {
    jest.resetModules();
    jest.doMock('@strapi/strapi', () => ({
      factories: {
        createCoreController: (_uid, cfg) => cfg,
      },
    }));
    const factory = require('../../src/api/product/controllers/product');

    const calls = [];
    const strapi = {
      db: {
        query: (uid) => ({
          findOne: async ({ where } = {}) => {
            if (uid === 'api::shipping-origin.shipping-origin' && Number(where?.id) === 12) {
              return {
                id: 12,
                documentId: 'origin-ramsar',
                originId: 'ramsar',
                displayName: 'رامسر',
                city: { id: 2, externalId: 573, name: 'رامسر' },
              };
            }
            return null;
          },
        }),
      },
      documents: () => ({
        create: async (args) => {
          calls.push(['create', args]);
          return { documentId: 'doc-new', ...args.data };
        },
        update: async (args) => {
          calls.push(['update', args]);
          return { documentId: args.documentId, ...args.data };
        },
        publish: async (args) => {
          calls.push(['publish', args]);
          return { entries: [{ documentId: args.documentId, publishedAt: '2026-01-01T00:00:00Z' }] };
        },
        unpublish: async (args) => {
          calls.push(['unpublish', args]);
          return { entries: [{ documentId: args.documentId, publishedAt: null }] };
        },
        findOne: async (args) => ({ documentId: args.documentId }),
      }),
    };

    const controller = {
      ...factory({ strapi }),
      validateQuery: jest.fn(async () => {}),
      sanitizeQuery: jest.fn(async () => ({})),
      validateInput: jest.fn(async (d) => {
        if (Object.prototype.hasOwnProperty.call(d, 'purchasePrice')) {
          throw new Error('Invalid key purchasePrice');
        }
        if (Array.isArray(d.variants) && d.variants.some((v) => Object.prototype.hasOwnProperty.call(v, 'purchasePrice'))) {
          throw new Error('Invalid key purchasePrice');
        }
        if (Array.isArray(d.variants) && d.variants.some((v) => Object.prototype.hasOwnProperty.call(v, 'id'))) {
          throw new Error('Invalid key id');
        }
      }),
      sanitizeInput: jest.fn(async (d) => {
        const { publishedAt: _p, ...rest } = d;
        return rest;
      }),
      sanitizeOutput: jest.fn(async (e) => e),
      transformResponse: jest.fn((e) => ({ data: e })),
    };
    const baseCtx = {
      state: { user: { role: { type: 'administrator' } } },
      query: {},
    };

    // 1. Create with variants + purchasePrice + publishedAt
    const createCtx = {
      ...baseCtx,
      request: {
        body: {
          data: {
            title: 'پنیر',
            hasVariants: true,
            shippingOrigin: { id: 12 },
            variants: [{ title: '۱ کیلویی', price: 100, purchasePrice: 400000, purchasePriceCurrency: 'IRR' }],
            publishedAt: '2026-01-01T00:00:00Z',
          },
        },
      },
    };
    await controller.create(createCtx);
    expect(createCtx.status).toBe(201);
    expect(calls[0][0]).toBe('create');
    expect(calls[0][1].data.variants[0].purchasePrice).toBe(400000);
    expect(calls[1]).toEqual(['publish', { documentId: 'doc-new' }]);

    // 2. Update with variant id + integrationId + purchasePrice + publishedAt: null (must strip id before validateInput & unpublish)
    calls.length = 0;
    const updateCtx = {
      ...baseCtx,
      params: { id: 'doc-new' },
      request: {
        body: {
          data: {
            title: 'پنیر ویرایش‌شده',
            purchasePrice: 450000,
            purchasePriceCurrency: 'IRR',
            variants: [{ id: 55, integrationId: V1, title: '۱ کیلویی', price: 120, purchasePrice: 450000, purchasePriceCurrency: 'IRR' }],
            publishedAt: null,
          },
        },
      },
    };
    await controller.update(updateCtx);
    expect(calls[0][0]).toBe('update');
    expect(calls[0][1].data.purchasePrice).toBe(450000);
    expect(calls[0][1].data.variants[0].purchasePrice).toBe(450000);
    expect(calls[0][1].data.variants[0].integrationId).toBe(V1);
    expect(calls[0][1].data.variants[0].id).toBeUndefined();
    expect(calls[1]).toEqual(['unpublish', { documentId: 'doc-new' }]);
  });

  it('strips component id and __pivot on clone (regenerate=true) and generates fresh UUIDs', () => {
    const cloned = variantIdentity.normalizeVariants(
      [
        { id: 101, __pivot: { field: 'variants' }, integrationId: V1, title: '۱ کیلویی', price: 100, purchasePrice: 400000, weight: 1000, stock: 5 },
      ],
      [{ id: 101, integrationId: V1, purchasePrice: 400000 }],
      true,
    );
    expect(cloned).toHaveLength(1);
    expect(cloned[0].id).toBeUndefined();
    expect(cloned[0].__pivot).toBeUndefined();
    expect(variantIdentity.UUID.test(cloned[0].integrationId)).toBe(true);
    expect(cloned[0].integrationId).not.toBe(V1);
  });

  it('normalizes mixed-case variant UUIDs in physicalCartQuote.selection and rejects case-insensitive duplicates', () => {
    const upperV1 = V1.toUpperCase();
    const sel = physicalCartQuote.selection({
      items: [
        { type: 'product', externalId: upperV1, quantity: 2 },
        { type: 'product', externalId: V2, quantity: 1 },
      ],
    });
    expect(sel.map((i) => i.externalId)).toEqual([V1, V2]);

    expect(() =>
      physicalCartQuote.selection({
        items: [
          { type: 'product', externalId: upperV1, quantity: 1 },
          { type: 'product', externalId: V1, quantity: 1 },
        ],
      }),
    ).toThrow('قلم سبد تکراری است.');
  });

  it('updates draft and published product stock aggregates independently in stockReservation.mirror', async () => {
    const updatedRows = [];
    const trx = (table) => ({
      where(condOrCol, val) {
        return {
          update: async (patch) => {
            updatedRows.push({ table, condOrCol, val, patch });
            return table === 'products' && condOrCol === 'document_id' ? 0 : 1;
          },
          first: async () => {
            if (table === stockReservation.INVENTORY_TABLE) {
              if (condOrCol.document_id === V2) return { available_quantity: 3 };
              if (condOrCol.document_id === '33333333-3333-4333-8333-333333333333') return { available_quantity: 10 };
            }
            return null;
          },
        };
      },
    });
    const strapi = {
      db: {
        metadata: {
          get(uid) {
            if (uid === stockReservation.PRODUCT_UID) {
              return { tableName: 'products', attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } } };
            }
            return { tableName: 'components_product_variants', attributes: { integrationId: { columnName: 'integration_id' }, stock: { columnName: 'stock' } } };
          },
        },
        query: () => ({
          findMany: async () => [
            // Published version has V1 and V2 only
            {
              id: 10,
              documentId: 'prod-cheese',
              publishedAt: '2026-01-01T00:00:00Z',
              variants: [
                { integrationId: V1, stock: 5, isAvailable: true },
                { integrationId: V2, stock: 3, isAvailable: true },
              ],
            },
            // Draft version also has an unpublished 3rd variant with stock 10
            {
              id: 11,
              documentId: 'prod-cheese',
              publishedAt: null,
              variants: [
                { integrationId: V1, stock: 5, isAvailable: true },
                { integrationId: V2, stock: 3, isAvailable: true },
                { integrationId: '33333333-3333-4333-8333-333333333333', stock: 10, isAvailable: true },
              ],
            },
          ],
        }),
      },
    };

    await stockReservation.mirror(strapi, trx, V1.toUpperCase(), 2);

    const publishedUpdate = updatedRows.find((r) => r.table === 'products' && r.condOrCol?.id === 10);
    const draftUpdate = updatedRows.find((r) => r.table === 'products' && r.condOrCol?.id === 11);
    expect(publishedUpdate?.patch).toEqual({ stock: 5 }); // 2 + 3
    expect(draftUpdate?.patch).toEqual({ stock: 15 }); // 2 + 3 + 10
  });

  it('distinguishes two same-priced variants of one product in pending-checkout matchesPendingOrder', () => {
    const now = Date.now();
    const base = {
      currency: 'noor',
      paymentMethod: 'online',
      paymentStatus: 'pending_payment',
      orderStatus: 'pending',
      refNum: null,
      createdAt: new Date(now - 1000).toISOString(),
      address: 'تهران',
      postalCode: '1234567890',
      phone: '09120000000',
      fullName: 'کاربر',
      email: 'u@example.com',
      couponCode: null,
      notes: 'خلاصه\n\nیادداشت',
      totalPrice: 100,
      originalTotalPrice: 100,
      discountAmount: 0,
    };
    const orderV1 = {
      ...base,
      items: [{ __component: 'order.product-order-item', productId: 42, variantId: V1, quantity: 1, price: 100 }],
    };
    const dataV2 = {
      ...base,
      items: [{ __component: 'order.product-order-item', productId: 42, variantId: V2, quantity: 1, price: 100 }],
    };
    const dataV1Upper = {
      ...base,
      items: [{ __component: 'order.product-order-item', productId: 42, variantId: V1.toUpperCase(), quantity: 1, price: 100 }],
    };
    expect(pendingCheckout.matchesPendingOrder(orderV1, dataV2, now)).toBe(false);
    expect(pendingCheckout.matchesPendingOrder(orderV1, dataV1Upper, now)).toBe(true);
  });

  it('preserves existing variant inventory when update payload omits stock', async () => {
    const physicalStockMiddleware = require('../../src/services/physicalStockMiddleware');
    const existingDoc = {
      id: 42,
      documentId: 'prod-cheese',
      hasVariants: true,
      variants: [
        { id: 10, integrationId: V1, title: '۱ کیلویی', price: 100, purchasePrice: 400000, weight: 1000, stock: 7 },
      ],
    };
    const invUpdates = [];
    const trx = Object.assign(
      (table) => ({
        where(cond) {
          return {
            forUpdate: () => ({
              first: async () => (table === stockReservation.INVENTORY_TABLE && cond.document_id === V1
                ? { document_id: V1, available_quantity: 7 }
                : null),
            }),
            first: async () => null,
            update: async (patch) => {
              invUpdates.push({ table, cond, patch });
              return 1;
            },
          };
        },
      }),
      { raw: async () => {} },
    );
    const strapi = {
      db: {
        transaction: (cb) => cb({ trx }),
        metadata: {
          get(uid) {
            if (uid === stockReservation.PRODUCT_UID) {
              return { tableName: 'products', attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } } };
            }
            return { tableName: 'components_product_variants', attributes: { integrationId: { columnName: 'integration_id' }, stock: { columnName: 'stock' } } };
          },
        },
        query: () => ({
          findOne: async () => existingDoc,
          findMany: async () => [existingDoc],
        }),
      },
    };

    const identityMw = variantIdentity.documentMiddleware(strapi);
    const stockMw = physicalStockMiddleware.documentMiddleware(strapi);
    const context = {
      uid: 'api::product.product',
      action: 'update',
      params: {
        documentId: 'prod-cheese',
        data: {
          variants: [{ id: 10, integrationId: V1, title: '۱ کیلویی جدید', price: 150, weight: 1000 }],
        },
      },
    };

    await identityMw(context, () => stockMw(context, async () => ({ documentId: 'prod-cheese' })));

    expect(context.params.data.variants[0].stock).toBe(7);
    expect(context.params.data.stock).toBe(7);
    expect(invUpdates.find((u) => u.table === stockReservation.INVENTORY_TABLE)?.patch).toEqual({ available_quantity: 7 });
  });
});
