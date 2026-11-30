'use strict';

const {
  REQUIRED_AUTHENTICATED_ACTIONS,
  ensureAuthenticatedPermissions,
} = require('../../../src/services/securityPermissions');

describe('Bootstrap authenticated cityLink permission', () => {
  it('grants api::city.city.find to all non-public roles when missing', async () => {
    const roleQuery = {
      findMany: jest.fn().mockResolvedValue([
        { id: 2, type: 'authenticated' },
        { id: 3, type: 'administrator' },
      ]),
    };
    const permissionQuery = {
      findMany: jest.fn().mockResolvedValue([
        { id: 501, action: 'api::city.city.find', role: { id: 2 } },
      ]),
      create: jest.fn().mockResolvedValue({ id: 502 }),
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

    const result = await ensureAuthenticatedPermissions(mockStrapi);

    expect(result).toEqual({ added: 1 });
    expect(roleQuery.findMany).toHaveBeenCalledWith({
      where: { type: { $ne: 'public' } },
      select: ['id', 'type'],
    });
    expect(permissionQuery.create).toHaveBeenCalledTimes(1);
    expect(permissionQuery.create).toHaveBeenCalledWith({
      data: { action: 'api::city.city.find', role: 3 },
    });
  });

  it('is idempotent when api::city.city.find already exists for all non-public roles', async () => {
    const roleQuery = {
      findMany: jest.fn().mockResolvedValue([{ id: 2, type: 'authenticated' }]),
    };
    const permissionQuery = {
      findMany: jest.fn().mockResolvedValue([
        { id: 501, action: 'api::city.city.find', role: { id: 2 } },
      ]),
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

    const result = await ensureAuthenticatedPermissions(mockStrapi);

    expect(result).toEqual({ added: 0 });
    expect(permissionQuery.create).not.toHaveBeenCalled();
    expect(REQUIRED_AUTHENTICATED_ACTIONS).toContain('api::city.city.find');
  });
});
