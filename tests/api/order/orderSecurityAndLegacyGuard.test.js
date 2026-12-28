'use strict';

const customOrderRoutes = require('../../../src/api/order/routes/01-custom-order');
const controllerFactory = require('../../../src/api/order/controllers/order');
const orderLifecycles = require('../../../src/api/order/content-types/order/lifecycles');

describe('AUDIT-SEC-01 (LOG-001) & AUDIT-LEGACY-01 (LOG-007)', () => {
  describe('01-custom-order.js route auth config', () => {
    it('requires authentication on revenue-stats and bulk-settle', () => {
      const protectedPaths = [
        '/orders/revenue-stats',
        '/orders/bulk-settle',
      ];

      for (const routePath of protectedPaths) {
        const route = customOrderRoutes.routes.find((r) => r.path === routePath);
        expect(route).toBeDefined();
        expect(route.config?.auth).not.toBe(false);
      }
    });
  });

  describe('Order admin controller authorization', () => {
    let controller;

    beforeEach(() => {
      const mockStrapi = {
        contentType: jest.fn().mockReturnValue({}),
        service: jest.fn().mockReturnValue({}),
        db: { query: jest.fn(), connection: jest.fn() },
        log: { info: jest.fn(), error: jest.fn() },
      };
      controller = controllerFactory({ strapi: mockStrapi });
    });

    it.each(['revenueStats', 'bulkSettle'])(
      'forbids non-admin user on %s',
      async (action) => {
        const ctx = {
          state: {
            auth: { strategy: { name: 'users-permissions' } },
            user: { id: 10, role: { type: 'authenticated' } },
          },
          forbidden: jest.fn().mockReturnValue({ status: 403 }),
        };

        await controller[action](ctx);
        expect(ctx.forbidden).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('AUDIT-LEGACY-01 (LOG-007) — block course/chapter/paid orders outside ByeMoney cart', () => {
    let controller;

    beforeEach(() => {
      const mockStrapi = {
        contentType: jest.fn().mockReturnValue({}),
        service: jest.fn().mockReturnValue({}),
      };
      controller = controllerFactory({ strapi: mockStrapi });
    });

    it('blocks order.create with course-order-item even for api-token', async () => {
      const ctx = {
        state: { auth: { strategy: { name: 'api-token' } } },
        request: {
          body: {
            data: {
              paymentMethod: 'online',
              items: [{ __component: 'order.course-order-item', courseId: 7 }],
            },
          },
        },
        badRequest: jest.fn().mockReturnValue({ status: 400 }),
      };

      await controller.create(ctx);
      expect(ctx.badRequest).toHaveBeenCalledTimes(1);
    });

    it('blocks order.create with orderStatus=paid even for administrator', async () => {
      const ctx = {
        state: {
          auth: { strategy: { name: 'users-permissions' } },
          user: { id: 1, role: { type: 'administrator' } },
        },
        request: {
          body: {
            data: {
              paymentMethod: 'online',
              orderStatus: 'paid',
              items: [{ __component: 'order.product-order-item', slug: 'book-1', quantity: 1 }],
            },
          },
        },
        badRequest: jest.fn().mockReturnValue({ status: 400 }),
      };

      await controller.create(ctx);
      expect(ctx.badRequest).toHaveBeenCalledTimes(1);
    });

    it('afterCreate lifecycle does not grant course or chapter access on new paid orders', async () => {
      const originalStrapi = global.strapi;
      const updateSpy = jest.fn();
      const syncOrderNotification = jest.fn().mockResolvedValue(undefined);

      global.strapi = {
        db: {
          query: jest.fn().mockReturnValue({
            findOne: jest.fn().mockResolvedValue({
              id: 99,
              orderStatus: 'paid',
              paymentStatus: 'paid',
              user: { id: 5 },
              items: [{ __component: 'order.course-order-item', courseId: 7, chapterId: 22 }],
            }),
            update: updateSpy,
          }),
        },
        service: jest.fn().mockReturnValue({ syncOrderNotification }),
      };

      try {
        await orderLifecycles.afterCreate({ result: { id: 99 } });
        expect(updateSpy).not.toHaveBeenCalled();
        expect(syncOrderNotification).toHaveBeenCalledWith(99);
      } finally {
        global.strapi = originalStrapi;
      }
    });
  });
});
