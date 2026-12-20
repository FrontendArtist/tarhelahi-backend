'use strict';

const fs = require('node:fs');
const path = require('node:path');
const lifecycles = require('../../../src/api/product/content-types/product/lifecycles');
const physicalCartQuote = require('../../../src/services/physicalCartQuote');

describe('Product supply cost privacy and prepare snapshot (Phase 1)', () => {
  it('marks purchasePrice and purchasePriceCurrency as private in product schema', () => {
    const schemaPath = path.join(
      __dirname,
      '../../../src/api/product/content-types/product/schema.json',
    );
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
    expect(schema.attributes.purchasePrice.private).toBe(true);
    expect(schema.attributes.purchasePrice.required).toBe(true);
    expect(schema.attributes.purchasePriceCurrency.private).toBe(true);
    expect(schema.attributes.purchasePriceCurrency.enum).toEqual(['IRR']);
  });

  it('defaults purchasePriceCurrency to IRR and rejects negative cost or invalid currency', async () => {
    const createData = { purchasePrice: 500000, shippingOrigin: { id: 1 } };
    await lifecycles.beforeCreate({ params: { data: createData } });
    expect(createData.purchasePriceCurrency).toBe('IRR');

    const zeroData = { purchasePrice: 0, shippingOrigin: { id: 1 } };
    await lifecycles.beforeCreate({ params: { data: zeroData } });
    expect(zeroData.purchasePriceCurrency).toBe('IRR');

    await expect(
      lifecycles.beforeCreate({ params: { data: { shippingOrigin: { id: 1 } } } }),
    ).rejects.toThrow('قیمت خرید کالا الزامی است.');

    await expect(
      lifecycles.beforeUpdate({ params: { data: { purchasePrice: null } } }),
    ).rejects.toThrow('قیمت خرید کالا الزامی است.');

    await expect(
      lifecycles.beforeUpdate({ params: { data: { purchasePrice: -1 } } }),
    ).rejects.toThrow();

    await expect(
      lifecycles.beforeUpdate({ params: { data: { purchasePriceCurrency: 'USD' } } }),
    ).rejects.toThrow();

    const previous = global.strapi;
    global.strapi = {
      db: {
        query() {
          return { findOne: async () => ({ purchasePrice: null }) };
        },
      },
    };
    await expect(
      lifecycles.beforeUpdate({
        params: { where: { id: 7 }, data: { publishedAt: '2026-12-10T00:00:00.000Z' } },
      }),
    ).rejects.toThrow('قیمت خرید کالا الزامی است.');

    global.strapi = {
      db: {
        query() {
          return {
            findOne: async () => ({
              purchasePrice: 120000,
              shippingOrigin: {
                id: 12,
                originId: 'ramsar',
                displayName: 'رامسر',
                city: { id: 2, externalId: 573, name: 'رامسر' },
              },
            }),
          };
        },
      },
    };
    const publish = { publishedAt: '2026-12-10T00:00:00.000Z' };
    await lifecycles.beforeUpdate({ params: { where: { id: 7 }, data: publish } });
    expect(publish.purchasePriceCurrency).toBeUndefined();
    global.strapi = previous;
  });

  it('includes unitSupplyCostAmount/Currency in physicalCartQuote (distinguishing null vs 0) and preserves discounts', async () => {
    const products = {
      'prod-cost': {
        id: 1,
        documentId: 'prod-cost',
        title: 'کتاب اول',
        slug: 'book-1',
        price: 100,
        discountPercent: 10,
        purchasePrice: 450000,
        purchasePriceCurrency: 'IRR',
        stock: 5,
        isAvailable: true,
        publishedAt: '2026-01-01T00:00:00Z',
        weight: 200,
        boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
        isFragile: false,
        shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: 'رامسر', cityId: 573 },
      },
      'prod-zero': {
        id: 2,
        documentId: 'prod-zero',
        title: 'کتاب رایگان هزینه',
        slug: 'book-zero',
        price: 50,
        discountPercent: 0,
        purchasePrice: 0,
        purchasePriceCurrency: 'IRR',
        stock: 5,
        isAvailable: true,
        publishedAt: '2026-01-01T00:00:00Z',
        weight: 200,
        boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
        isFragile: false,
        shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: 'رامسر', cityId: 573 },
      },
      'prod-null': {
        id: 3,
        documentId: 'prod-null',
        title: 'کتاب بدون هزینه',
        slug: 'book-null',
        price: 50,
        discountPercent: 0,
        purchasePrice: null,
        purchasePriceCurrency: null,
        stock: 5,
        isAvailable: true,
        publishedAt: '2026-01-01T00:00:00Z',
        weight: 200,
        boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
        isFragile: false,
        shippingOrigin: { originId: 'ramsar', displayName: 'رامسر', city: 'رامسر', cityId: 573 },
      },
    };

    const strapi = {
      documents(uid) {
        if (uid === 'api::product.product') {
          return {
            findOne: async ({ documentId }) => products[documentId] || null,
          };
        }
        return { findOne: async () => null };
      },
      db: {
        connection: () => ({ where: () => ({ first: async () => null }) }),
        query(uid) {
          if (uid === 'api::product.product') {
            return {
              findMany: async ({ where }) => {
                const p = products[where.documentId];
                return p ? [p] : [];
              },
              findOne: async ({ where }) => products[where.documentId] || null,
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
            validateAndCalculate: async () => ({
              valid: true,
              discountAmount: 10,
              itemDiscounts: [{ index: 0, discountAmount: 10 }],
            }),
          };
        }
        return {};
      },
    };

    const items = [
      { externalId: 'prod-cost', type: 'product', quantity: 2 },
      { externalId: 'prod-null', type: 'product', quantity: 1 },
      { externalId: 'prod-zero', type: 'product', quantity: 1 },
    ];
    const buyer = { documentId: 'buyer-1', confirmed: true, blocked: false };
    const address = {
      addressSnapshot: { province: 'تهران', city: 'تهران', cityDocumentId: 'city-1' },
      addressVersion: 'v1',
    };

    const snapshot = await physicalCartQuote.quote(
      strapi,
      { cartId: '11111111-1111-1111-1111-111111111111', buyerExternalUserId: 'buyer-1', couponCode: 'OFF10', items },
      items,
      buyer,
      address,
    );

    const byId = Object.fromEntries(snapshot.items.map((x) => [x.externalId, x]));
    expect(byId['prod-cost'].unitSupplyCostAmount).toBe(450000);
    expect(byId['prod-cost'].unitSupplyCostCurrency).toBe('IRR');
    expect(byId['prod-cost'].itemDiscountInNoor).toBe(20);
    expect(byId['prod-cost'].couponDiscountInNoor).toBe(10);

    expect(byId['prod-zero'].unitSupplyCostAmount).toBe(0);
    expect(byId['prod-zero'].unitSupplyCostCurrency).toBe('IRR');

    expect(byId['prod-null'].unitSupplyCostAmount).toBeNull();
    expect(byId['prod-null'].unitSupplyCostCurrency).toBeNull();

    expect(snapshot.packagingAmountInNoor).toBe(5);
    expect(snapshot.shippingAmountInNoor).toBe(25);
    expect(snapshot.estimatedCarrierCostIrr).toBeNull();
  });
});
