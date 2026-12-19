'use strict';

const { computeProductSortFields } = require('../src/services/productSortFields');
const productViewCounter = require('../src/services/productViewCounter');
const stockReservation = require('../src/services/stockReservation');
const productControllerFactory = require('../src/api/product/controllers/product');

const makeFakeStrapi = (connection = null) => ({
  contentType: () => ({
    uid: 'api::product.product',
    kind: 'collectionType',
    info: { singularName: 'product', pluralName: 'products' },
  }),
  db: { connection },
});

const coreController = productControllerFactory({
  strapi: makeFakeStrapi(null),
});

describe('computeProductSortFields', () => {
  const fixedNow = new Date('2026-12-19T00:00:00Z').getTime();

  test('simple product in stock without discount', () => {
    expect(
      computeProductSortFields({ isAvailable: true, stock: 5, price: 100000 }, fixedNow),
    ).toEqual({ inStock: true, effectivePrice: 100000 });
  });

  test('simple product with zero stock is out of stock', () => {
    expect(
      computeProductSortFields({ isAvailable: true, stock: 0, price: 50000 }, fixedNow),
    ).toEqual({ inStock: false, effectivePrice: 50000 });
  });

  test('simple product with isAvailable=false is out of stock even with stock > 0', () => {
    expect(
      computeProductSortFields({ isAvailable: false, stock: 10, price: 50000 }, fixedNow),
    ).toEqual({ inStock: false, effectivePrice: 50000 });
  });

  test('active discount reduces effectivePrice with integer floor', () => {
    expect(
      computeProductSortFields(
        {
          isAvailable: true,
          stock: 3,
          price: 1001,
          discountPercent: 10,
          discountUntil: '2026-12-20T00:00:00Z',
        },
        fixedNow,
      ),
    ).toEqual({ inStock: true, effectivePrice: 901 });
  });

  test('expired discount is ignored', () => {
    expect(
      computeProductSortFields(
        {
          isAvailable: true,
          stock: 3,
          price: 10000,
          discountPercent: 20,
          discountUntil: '2026-12-18T00:00:00Z',
        },
        fixedNow,
      ),
    ).toEqual({ inStock: true, effectivePrice: 10000 });
  });

  test('variant product picks minimum sellable variant price', () => {
    expect(
      computeProductSortFields(
        {
          isAvailable: true,
          hasVariants: true,
          variants: [
            { price: 50000, stock: 0, isAvailable: true },
            { price: 80000, stock: 4, isAvailable: true },
            { price: 65000, stock: 2, isAvailable: true },
            { price: 40000, stock: 5, isAvailable: false },
          ],
        },
        fixedNow,
      ),
    ).toEqual({ inStock: true, effectivePrice: 65000 });
  });

  test('variant product with all variants out of stock is inStock=false and uses min of all variants', () => {
    expect(
      computeProductSortFields(
        {
          isAvailable: true,
          hasVariants: true,
          variants: [
            { price: 90000, stock: 0, isAvailable: true },
            { price: 60000, stock: 0, isAvailable: true },
            { price: 50000, stock: 3, isAvailable: false },
          ],
        },
        fixedNow,
      ),
    ).toEqual({ inStock: false, effectivePrice: 50000 });
  });
});

describe('productViewCounter', () => {
  beforeEach(() => {
    productViewCounter._internal.reset();
  });

  test('rejects invalid documentIds and detects bot user agents', () => {
    expect(productViewCounter.isValidDocumentId('abc_123-XYZ')).toBe(true);
    expect(productViewCounter.isValidDocumentId('')).toBe(false);
    expect(productViewCounter.isValidDocumentId('bad/id')).toBe(false);
    expect(productViewCounter.isValidDocumentId('bad;drop')).toBe(false);

    expect(productViewCounter.isBotUserAgent('Googlebot/2.1')).toBe(true);
    expect(productViewCounter.isBotUserAgent('TelegramBot')).toBe(true);
    expect(productViewCounter.isBotUserAgent('Mozilla/5.0 Chrome/120')).toBe(false);
  });

  test('recordView accumulates counts and flush updates via knex without touching updated_at', async () => {
    const updates = [];
    const knex = (table) => ({
      where(whereClause) {
        return {
          async update(payload) {
            updates.push({ table, whereClause, payload });
            return 2;
          },
        };
      },
    });
    knex.raw = (sql, bindings) => ({ sql, bindings });
    knex.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };

    const strapi = { db: { connection: knex }, log: { warn: jest.fn() } };
    expect(productViewCounter.recordView('doc_1')).toBe(true);
    expect(productViewCounter.recordView('doc_1')).toBe(true);
    expect(productViewCounter.recordView('doc_2')).toBe(true);

    const res = await productViewCounter.flush(strapi);
    expect(res).toEqual({ flushed: 3 });
    expect(updates).toEqual([
      {
        table: 'products',
        whereClause: { document_id: 'doc_1' },
        payload: { view_count: { sql: 'COALESCE(view_count, 0) + ?', bindings: [2] } },
      },
      {
        table: 'products',
        whereClause: { document_id: 'doc_2' },
        payload: { view_count: { sql: 'COALESCE(view_count, 0) + ?', bindings: [1] } },
      },
    ]);
    expect(productViewCounter._internal.pendingViews.size).toBe(0);
  });

  test('re-queues counts when DB update fails', async () => {
    const knex = () => ({
      where() {
        return {
          async update() {
            throw new Error('DB down');
          },
        };
      },
    });
    knex.raw = (sql, bindings) => ({ sql, bindings });
    knex.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };
    const warn = jest.fn();
    const strapi = { db: { connection: knex }, log: { warn } };

    productViewCounter.recordView('doc_retry');
    productViewCounter.recordView('doc_retry');
    const res = await productViewCounter.flush(strapi);

    expect(res).toEqual({ flushed: 0 });
    expect(productViewCounter._internal.pendingViews.get('doc_retry')).toBe(2);
    expect(warn).toHaveBeenCalled();
  });
});

describe('product.reorder controller', () => {
  function makeCtx(body) {
    return {
      request: { body },
      badRequest: jest.fn((msg) => ({ status: 400, error: msg })),
      send: jest.fn((payload) => payload),
    };
  }

  test('rejects invalid payloads with badRequest', async () => {
    const badPayloads = [
      {},
      { items: [] },
      { items: [{ documentId: 'bad/id', displayOrder: 1 }] },
      { items: [{ documentId: 'doc_1', displayOrder: 0 }] },
      { items: [{ documentId: 'doc_1', displayOrder: 1.5 }] },
    ];
    for (const body of badPayloads) {
      const ctx = makeCtx(body);
      await coreController.reorder(ctx);
      expect(ctx.badRequest).toHaveBeenCalled();
      expect(ctx.send).not.toHaveBeenCalled();
    }
  });

  test('updates multiple products in a transaction and accepts null displayOrder', async () => {
    const updated = [];
    const trx = (table) => ({
      where(whereClause) {
        return {
          async update(payload) {
            updated.push({ table, whereClause, payload });
            return 2;
          },
        };
      },
    });
    const fakeStrapi = makeFakeStrapi({
      transaction: async (fn) => fn(trx),
    });
    const controller = productControllerFactory({ strapi: fakeStrapi });
    const ctx = makeCtx({
      items: [
        { documentId: 'doc_a', displayOrder: 1 },
        { documentId: 'doc_b', displayOrder: null },
      ],
    });

    const result = await controller.reorder(ctx);
    expect(result).toEqual({ success: true, updatedCount: 2 });
    expect(updated).toEqual([
      { table: 'products', whereClause: { document_id: 'doc_a' }, payload: { display_order: 1 } },
      { table: 'products', whereClause: { document_id: 'doc_b' }, payload: { display_order: null } },
    ]);
  });
});

describe('stockReservation.mirror sort field sync', () => {
  test('updates in_stock atomically for simple product', async () => {
    const updates = [];
    const trx = (table) => ({
      where(col, val) {
        return {
          async update(payload) {
            updates.push({ table, col, val, payload });
            return 2;
          },
        };
      },
    });
    trx.raw = (sql, bindings) => ({ sql, bindings });

    const strapi = {
      db: {
        metadata: {
          get(uid) {
            if (uid === stockReservation.PRODUCT_UID) {
              return {
                tableName: 'products',
                attributes: {
                  documentId: { columnName: 'document_id' },
                  stock: { columnName: 'stock' },
                  isAvailable: { columnName: 'is_available' },
                  inStock: { columnName: 'in_stock' },
                  effectivePrice: { columnName: 'effective_price' },
                },
              };
            }
            return null;
          },
        },
      },
    };

    await stockReservation.mirror(strapi, trx, 'doc_simple', 0);
    expect(updates).toEqual([
      {
        table: 'products',
        col: 'document_id',
        val: 'doc_simple',
        payload: {
          stock: 0,
          in_stock: { sql: 'COALESCE(??, true) AND ? > 0', bindings: ['is_available', 0] },
        },
      },
    ]);
  });

  test('recomputes in_stock and effective_price for variant owner product', async () => {
    const updates = [];
    const variantUuid1 = '11111111-1111-1111-1111-111111111111';
    const variantUuid2 = '22222222-2222-2222-2222-222222222222';
    const trx = (table) => ({
      where(colOrObj, val) {
        return {
          async update(payload) {
            updates.push({ table, where: val === undefined ? colOrObj : { [colOrObj]: val }, payload });
            if (table === 'products' && colOrObj === 'document_id' && val === variantUuid1) {
              return 0;
            }
            return 1;
          },
          async first() {
            if (table === stockReservation.INVENTORY_TABLE && colOrObj?.document_id === variantUuid2) {
              return { available_quantity: 3 };
            }
            return null;
          },
        };
      },
    });
    trx.raw = (sql, bindings) => ({ sql, bindings });

    const strapi = {
      db: {
        metadata: {
          get(uid) {
            if (uid === stockReservation.PRODUCT_UID) {
              return {
                tableName: 'products',
                attributes: {
                  documentId: { columnName: 'document_id' },
                  stock: { columnName: 'stock' },
                  isAvailable: { columnName: 'is_available' },
                  inStock: { columnName: 'in_stock' },
                  effectivePrice: { columnName: 'effective_price' },
                },
              };
            }
            return {
              tableName: 'components_product_variants',
              attributes: {
                integrationId: { columnName: 'integration_id' },
                stock: { columnName: 'stock' },
              },
            };
          },
        },
        query() {
          return {
            async findMany() {
              return [
                {
                  id: 10,
                  documentId: 'owner_doc',
                  isAvailable: true,
                  hasVariants: true,
                  discountPercent: 0,
                  variants: [
                    { integrationId: variantUuid1, price: 50000, stock: 2, isAvailable: true },
                    { integrationId: variantUuid2, price: 80000, stock: 3, isAvailable: true },
                  ],
                },
              ];
            },
          };
        },
      },
    };

    await stockReservation.mirror(strapi, trx, variantUuid1, 0);
    expect(updates).toContainEqual({
      table: 'products',
      where: { id: 10 },
      payload: {
        stock: 3,
        in_stock: true,
        effective_price: 80000,
      },
    });
  });
});
