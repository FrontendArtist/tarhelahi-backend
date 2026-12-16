'use strict';

const {
  ADMIN_ROLE_TYPES,
  REQUIRED_ADMIN_ACTIONS,
  ensureAdminPermissions,
} = require('../../../src/services/securityPermissions');

describe('Bootstrap admin custom route permissions', () => {
  it('grants custom admin actions only to admin roles when missing', async () => {
    const roleQuery = {
      findMany: jest.fn().mockResolvedValue([
        { id: 3, type: 'administrator' },
      ]),
    };
    const permissionQuery = {
      findMany: jest.fn().mockResolvedValue([
        { id: 601, action: 'api::order.order.revenueStats', role: { id: 3 } },
      ]),
      create: jest.fn().mockResolvedValue({ id: 602 }),
    };

    const mockStrapi = {
      db: {
        query: jest.fn((uid) => {
          if (uid === 'plugin::users-permissions.role') return roleQuery;
          if (uid === 'plugin::users-permissions.permission') return permissionQuery;
          throw new Error(`Unexpected uid: ${uid}`);
        }),
      },
      log: { info: jest.fn() },
    };

    const result = await ensureAdminPermissions(mockStrapi);

    expect(roleQuery.findMany).toHaveBeenCalledWith({
      where: { type: { $in: ADMIN_ROLE_TYPES } },
      select: ['id', 'type'],
    });
    expect(result).toEqual({ added: REQUIRED_ADMIN_ACTIONS.length - 1 });
    expect(permissionQuery.create).toHaveBeenCalledWith({
      data: { action: 'api::visitor-stat.visitor-stat.stats', role: 3 },
    });
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::visitor-stat.visitor-stat.stats');
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::shipping-origin.shipping-origin.find');
    expect(REQUIRED_ADMIN_ACTIONS).toContain('api::shipping-origin.shipping-origin.findOne');
  });

  it('is idempotent when all admin permissions already exist', async () => {
    const roleQuery = {
      findMany: jest.fn().mockResolvedValue([{ id: 3, type: 'administrator' }]),
    };
    const permissionQuery = {
      findMany: jest.fn().mockResolvedValue(
        REQUIRED_ADMIN_ACTIONS.map((action, idx) => ({
          id: 700 + idx,
          action,
          role: { id: 3 },
        })),
      ),
      create: jest.fn(),
    };

    const mockStrapi = {
      db: {
        query: jest.fn((uid) => {
          if (uid === 'plugin::users-permissions.role') return roleQuery;
          if (uid === 'plugin::users-permissions.permission') return permissionQuery;
          throw new Error(`Unexpected uid: ${uid}`);
        }),
      },
      log: { info: jest.fn() },
    };

    const result = await ensureAdminPermissions(mockStrapi);

    expect(result).toEqual({ added: 0 });
    expect(permissionQuery.create).not.toHaveBeenCalled();
  });
});
