'use strict';

const {
  pruneCommittedItemsFromUserCartData,
} = require('../../src/services/cartDataPruner');

describe('cartDataPruner', () => {
  it('removes only committed product/variant/course/chapter items and keeps remaining origins untouched', async () => {
    let savedData = null;
    const strapi = {
      log: { warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockResolvedValue({
            id: 42,
            cartData: {
              state: {
                items: [
                  { type: 'product', id: 1, documentId: 'prod-tabriz', price: 100, quantity: 2 },
                  { type: 'product', id: 'var-1', documentId: 'prod-var', variantId: 'var-uuid-1', price: 50, quantity: 1 },
                  { type: 'product', id: 2, documentId: 'prod-ramsar', price: 200, quantity: 1 },
                  { type: 'course', id: 3, documentId: 'course-1', price: 300, quantity: 1 },
                  { type: 'chapter', id: 'chapter-ch-1', integrationId: 'ch-1', price: 80, quantity: 1 },
                ],
                totalPrice: 730,
                itemsCount: 5,
              },
              version: 1,
            },
          }),
          update: jest.fn().mockImplementation(async ({ data }) => {
            savedData = data.cartData;
          }),
        }),
      },
    };

    const result = await pruneCommittedItemsFromUserCartData(strapi, 'user-doc-1', [
      { type: 'product', externalId: 'prod-tabriz' },
      { type: 'product', externalId: 'var-uuid-1' },
      { type: 'course_chapter', externalId: 'ch-1' },
    ]);

    expect(result).toEqual({ pruned: 3, remainingCount: 2, revision: 1 });
    expect(savedData.state.items).toHaveLength(2);
    expect(savedData.state.items.map((i) => i.documentId)).toEqual(['prod-ramsar', 'course-1']);
    expect(savedData.state.itemsCount).toBe(2);
    expect(savedData.state.totalPrice).toBe(500);
    expect(savedData.revision).toBe(1);
  });

  it('sets cartData to null when all items in cartData are committed', async () => {
    let savedData = 'unchanged';
    const strapi = {
      log: { warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockResolvedValue({
            id: 42,
            cartData: {
              state: {
                items: [{ type: 'course', id: 3, documentId: 'course-1', price: 300, quantity: 1 }],
                totalPrice: 300,
                itemsCount: 1,
              },
            },
          }),
          update: jest.fn().mockImplementation(async ({ data }) => {
            savedData = data.cartData;
          }),
        }),
      },
    };

    const result = await pruneCommittedItemsFromUserCartData(strapi, 'user-doc-1', [
      { type: 'course', externalCourseId: 'course-1' },
    ]);

    expect(result).toEqual({ pruned: 1, remainingCount: 0, revision: 1 });
    expect(savedData).toBeNull();
  });

  it('decrements purchased quantity, keeps surplus quantity and newly added items, and increments revision', async () => {
    let savedData = null;
    const strapi = {
      log: { warn: jest.fn() },
      db: {
        metadata: {
          get: () => ({
            tableName: 'up_users',
            attributes: { documentId: { columnName: 'document_id' } },
          }),
        },
        query: () => ({
          findOne: jest.fn().mockResolvedValue({
            id: 42,
            cartData: {
              state: {
                items: [
                  { type: 'product', id: 1, documentId: 'prod-tabriz', price: 100, quantity: 5 },
                  { type: 'product', id: 'var-1', documentId: 'prod-parent', variantId: 'var-uuid-1', price: 50, quantity: 2 },
                  { type: 'product', id: 'var-2', documentId: 'prod-parent', variantId: 'var-uuid-2', price: 60, quantity: 1 },
                  { type: 'product', id: 9, documentId: 'prod-new', price: 40, quantity: 1 },
                  { type: 'course', id: 3, documentId: 'course-1', price: 300, quantity: 1 },
                ],
                totalPrice: 1000,
                itemsCount: 5,
              },
              version: 0,
              revision: 3,
            },
          }),
          update: jest.fn().mockImplementation(async ({ data }) => {
            savedData = data.cartData;
          }),
        }),
      },
    };
    const forUpdateMock = jest.fn(() => ({ select: jest.fn().mockResolvedValue([{ id: 42 }]) }));
    const trx = jest.fn(() => ({ where: jest.fn(() => ({ forUpdate: forUpdateMock })) }));

    const result = await pruneCommittedItemsFromUserCartData(
      strapi,
      'user-doc-1',
      [
        { type: 'product', externalId: 'prod-tabriz', quantity: 2 },
        { type: 'product', externalId: 'var-uuid-1', quantity: 2 },
        { type: 'course', externalId: 'course-1', quantity: 1 },
      ],
      { trx, subtractQuantity: true },
    );

    expect(forUpdateMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ pruned: 3, remainingCount: 3, revision: 4 });
    expect(savedData.revision).toBe(4);
    expect(savedData.updatedAt).toBeTruthy();
    expect(savedData.state.items).toEqual([
      { type: 'product', id: 1, documentId: 'prod-tabriz', price: 100, quantity: 3 },
      { type: 'product', id: 'var-2', documentId: 'prod-parent', variantId: 'var-uuid-2', price: 60, quantity: 1 },
      { type: 'product', id: 9, documentId: 'prod-new', price: 40, quantity: 1 },
    ]);
    expect(savedData.state.itemsCount).toBe(3);
    expect(savedData.state.totalPrice).toBe(400);
  });

  it('skips pruning when expectedRevision does not match current cartData revision', async () => {
    const updateMock = jest.fn();
    const strapi = {
      log: { warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockResolvedValue({
            id: 42,
            cartData: {
              state: {
                items: [{ type: 'product', id: 1, documentId: 'prod-tabriz', price: 100, quantity: 2 }],
                totalPrice: 200,
                itemsCount: 1,
              },
              revision: 5,
            },
          }),
          update: updateMock,
        }),
      },
    };

    const result = await pruneCommittedItemsFromUserCartData(
      strapi,
      'user-doc-1',
      [{ type: 'product', externalId: 'prod-tabriz', quantity: 2 }],
      { subtractQuantity: true, expectedRevision: 4 },
    );

    expect(result).toEqual({ pruned: 0, skipped: 'revision_mismatch' });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rethrows database errors from findOne, update, and FOR UPDATE lock instead of returning pruned: 0', async () => {
    const dbErr = Object.assign(new Error('relation up_users failed'), { code: '42P01' });

    const strapiFindErr = {
      log: { error: jest.fn(), warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockRejectedValue(dbErr),
          update: jest.fn(),
        }),
      },
    };
    await expect(
      pruneCommittedItemsFromUserCartData(strapiFindErr, 'user-doc-1', [{ type: 'course', externalId: 'c-1' }]),
    ).rejects.toBe(dbErr);
    expect(strapiFindErr.log.error).toHaveBeenCalled();

    const updateErr = Object.assign(new Error('write failed'), { code: 'XX000' });
    const strapiUpdateErr = {
      log: { error: jest.fn(), warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockResolvedValue({
            id: 42,
            cartData: {
              state: { items: [{ type: 'course', id: 1, documentId: 'c-1', price: 100, quantity: 1 }] },
            },
          }),
          update: jest.fn().mockRejectedValue(updateErr),
        }),
      },
    };
    await expect(
      pruneCommittedItemsFromUserCartData(strapiUpdateErr, 'user-doc-1', [{ type: 'course', externalId: 'c-1' }]),
    ).rejects.toBe(updateErr);
    expect(strapiUpdateErr.log.error).toHaveBeenCalled();

    const lockErr = Object.assign(new Error('lock timeout'), { code: '55P03' });
    const strapiLockErr = {
      log: { error: jest.fn(), warn: jest.fn() },
      db: {
        metadata: {
          get: () => ({ tableName: 'up_users', attributes: { documentId: { columnName: 'document_id' } } }),
        },
        query: () => ({ findOne: jest.fn(), update: jest.fn() }),
      },
    };
    const trx = jest.fn(() => ({
      where: jest.fn(() => ({
        forUpdate: jest.fn(() => ({
          select: jest.fn().mockRejectedValue(lockErr),
        })),
      })),
    }));
    await expect(
      pruneCommittedItemsFromUserCartData(strapiLockErr, 'user-doc-1', [{ type: 'course', externalId: 'c-1' }], { trx }),
    ).rejects.toBe(lockErr);
    expect(strapiLockErr.log.error).toHaveBeenCalled();
  });

  it('returns pruned: 0 cleanly when user or cartData is missing', async () => {
    const strapi = {
      log: { error: jest.fn(), warn: jest.fn() },
      db: {
        query: () => ({
          findOne: jest.fn().mockResolvedValue({ id: 42, cartData: null }),
          update: jest.fn(),
        }),
      },
    };
    const result = await pruneCommittedItemsFromUserCartData(strapi, 'user-doc-1', [{ type: 'course', externalId: 'c-1' }]);
    expect(result).toEqual({ pruned: 0 });
    expect(strapi.log.error).not.toHaveBeenCalled();
  });
});
