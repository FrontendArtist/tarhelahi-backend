'use strict';

const {
  REQUIRED_PUBLIC_ACTIONS,
  REQUIRED_ADMIN_ACTIONS,
  ensurePublicPermissions,
  ensureAdminPermissions,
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

describe('securityPermissions - ensureAdminPermissions', () => {
  it('grants api::order.order.update to admin roles so recover-delivery works with admin JWT', async () => {
    const created = [];
    const strapi = {
      log: { info: jest.fn() },
      db: {
        query: (uid) => {
          if (uid === 'plugin::users-permissions.role') {
            return {
              findMany: jest.fn().mockResolvedValue([{ id: 3, type: 'administrator' }]),
            };
          }
          if (uid === 'plugin::users-permissions.permission') {
            return {
              findMany: jest.fn().mockResolvedValue([]),
              create: jest.fn().mockImplementation(async ({ data }) => {
                created.push(data);
                return { id: 200 + created.length, ...data };
              }),
            };
          }
          return null;
        },
      },
    };

    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::order.order.update');
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::salek-guide.salek-guide.find');
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::salek-guide.salek-guide.update');
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::salek-guide.salek-guide.delete');
    const result = await ensureAdminPermissions(strapi);
    expect(result.added).toBe(REQUIRED_ADMIN_ACTIONS.length);
    expect(created).toContainEqual({ action: 'api::order.order.update', role: 3 });
    expect(created).toContainEqual({ action: 'api::salek-guide.salek-guide.update', role: 3 });
  });
});
