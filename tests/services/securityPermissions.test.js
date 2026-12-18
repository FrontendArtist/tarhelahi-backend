'use strict';

const {
  REQUIRED_PUBLIC_ACTIONS,
  ensurePublicPermissions,
} = require('../../src/services/securityPermissions');

describe('securityPermissions - ensurePublicPermissions', () => {
  it('grants shipping-origin find and findOne to public and authenticated roles without duplicating existing ones', async () => {
    const created = [];
    const strapi = {
      log: { info: jest.fn() },
      db: {
        query: (uid) => {
          if (uid === 'plugin::users-permissions.role') {
            return {
              findMany: jest.fn().mockResolvedValue([
                { id: 1, type: 'public' },
                { id: 2, type: 'authenticated' },
              ]),
            };
          }
          if (uid === 'plugin::users-permissions.permission') {
            return {
              findMany: jest.fn().mockResolvedValue([
                { id: 10, action: 'api::shipping-origin.shipping-origin.find', role: { id: 1 } },
              ]),
              create: jest.fn().mockImplementation(async ({ data }) => {
                created.push(data);
                return { id: 100 + created.length, ...data };
              }),
            };
          }
          return null;
        },
      },
    };

    const result = await ensurePublicPermissions(strapi);
    expect(REQUIRED_PUBLIC_ACTIONS).toEqual([
      'api::shipping-origin.shipping-origin.find',
      'api::shipping-origin.shipping-origin.findOne',
    ]);
    expect(result.added).toBe(3);
    expect(created).toEqual([
      { action: 'api::shipping-origin.shipping-origin.findOne', role: 1 },
      { action: 'api::shipping-origin.shipping-origin.find', role: 2 },
      { action: 'api::shipping-origin.shipping-origin.findOne', role: 2 },
    ]);
  });
});
