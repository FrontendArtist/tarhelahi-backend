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

    expect(result).toEqual({ pruned: 3, remainingCount: 2 });
    expect(savedData.state.items).toHaveLength(2);
    expect(savedData.state.items.map((i) => i.documentId)).toEqual(['prod-ramsar', 'course-1']);
    expect(savedData.state.itemsCount).toBe(2);
    expect(savedData.state.totalPrice).toBe(500);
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

    expect(result).toEqual({ pruned: 1, remainingCount: 0 });
    expect(savedData).toBeNull();
  });
});
