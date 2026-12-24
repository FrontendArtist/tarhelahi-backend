'use strict';

const path = require('node:path');
const apiTokenStrategy = require(path.resolve(
  __dirname,
  '../../../node_modules/@strapi/admin/dist/server/server/src/strategies/api-token.js',
));
const customOrderRoutes = require('../../../src/api/order/routes/01-custom-order').routes;
const isAdminOrApiToken = require('../../../src/policies/is-admin-or-api-token');
const orderControllerFactory = require('../../../src/api/order/controllers/order');
const orderDelivery = require('../../../src/api/order/services/order-delivery');
const smsService = require('../../../src/services/smsService');

describe('HOTFIX-COURSE-ACCESS-FINAL-FIX', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('4. recover-delivery route authorization', () => {
    const recoverRoute = customOrderRoutes.find((r) => r.path === '/orders/:id/recover-delivery');

    test('route requires api::order.order.update scope (no empty scope) and admin/token policy', () => {
      expect(recoverRoute).toBeDefined();
      expect(recoverRoute.method).toBe('POST');
      expect(recoverRoute.config.auth).toEqual({ scope: ['api::order.order.update'] });
      expect(recoverRoute.config.policies).toContain('global::is-admin-or-api-token');
    });

    test('Strapi api-token strategy rejects read-only token and custom token without order.update', () => {
      expect(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'read-only', expiresAt: null } },
          recoverRoute.config.auth,
        ),
      ).toThrow();

      const readAbility = { can: (scope) => scope === 'api::order.order.find' };
      expect(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'custom', expiresAt: null }, ability: readAbility },
          recoverRoute.config.auth,
        ),
      ).toThrow();
    });

    test('Strapi api-token strategy allows full-access token and custom token with order.update', () => {
      expect(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'full-access', expiresAt: null } },
          recoverRoute.config.auth,
        ),
      ).not.toThrow();

      const updateAbility = { can: (scope) => scope === 'api::order.order.update' };
      expect(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'custom', expiresAt: null }, ability: updateAbility },
          recoverRoute.config.auth,
        ),
      ).not.toThrow();
    });

    test('policy allows administrator and denies regular authenticated user', async () => {
      await expect(
        isAdminOrApiToken({ state: { user: { id: 1, role: { type: 'administrator' } } } }, {}, { strapi: {} }),
      ).resolves.toBe(true);

      await expect(
        isAdminOrApiToken({ state: { user: { id: 2, role: { type: 'authenticated' } } } }, {}, { strapi: {} }),
      ).rejects.toThrow();
    });
  });

  describe('1. Missing course & invalid item prevent false success', () => {
    test('multi-course order with one missing course throws COURSE_NOT_FOUND before connecting any course', async () => {
      const courseUpdate = jest.fn();
      const mockStrapi = {
        db: {
          inTransaction: () => false,
          transaction: (cb) => cb({ trx: null, onCommit: jest.fn() }),
          query: (uid) => {
            if (uid === 'api::order.order') {
              const orderRow = {
                id: 10,
                documentId: 'ord-10',
                orderStatus: 'paid',
                paymentStatus: 'paid',
                user: { id: 5, documentId: 'u-5' },
                items: [
                  { __component: 'order.course-order-item', courseId: 1, slug: 'c1' },
                  { __component: 'order.course-order-item', courseId: 999, slug: 'missing' },
                ],
              };
              return {
                findOne: async () => orderRow,
                findMany: async () => [orderRow],
              };
            }
            if (uid === 'api::course.course') {
              return {
                findMany: async ({ where }) => {
                  if (where?.$or?.[0]?.id === 1) return [{ id: 1, documentId: 'doc-1', title: 'C1', slug: 'c1' }];
                  return [];
                },
                findOne: async ({ where }) => {
                  if (where?.id === 1) return { id: 1, documentId: 'doc-1', title: 'C1', slug: 'c1' };
                  return null;
                },
                update: courseUpdate,
              };
            }
            if (uid === 'plugin::users-permissions.user') {
              return { findOne: async () => ({ id: 5, documentId: 'u-5' }) };
            }
            return {};
          },
        },
      };

      await expect(
        orderDelivery.syncUserPurchases('ord-10', { strapiInstance: mockStrapi }),
      ).rejects.toMatchObject({ deliveryCode: 'COURSE_NOT_FOUND', status: 404 });

      expect(courseUpdate).not.toHaveBeenCalled();
    });
  });

  describe('2. Missing order user returns ORDER_USER_NOT_FOUND instead of ORDER_NOT_PAID', () => {
    test('controller returns 422 ORDER_USER_NOT_FOUND for paid order without user', async () => {
      const mockStrapi = {
        contentType: jest.fn().mockReturnValue({}),
        service: jest.fn().mockReturnValue({}),
        log: { error: jest.fn(), info: jest.fn() },
        db: {
          inTransaction: () => false,
          transaction: (cb) => cb({ trx: null, onCommit: jest.fn() }),
          query: (uid) => {
            if (uid === 'api::order.order') {
              return {
                findOne: async () => ({
                  id: 20,
                  documentId: 'ord-20',
                  orderStatus: 'paid',
                  paymentStatus: 'paid',
                  user: null,
                  items: [{ __component: 'order.course-order-item', courseId: 1, slug: 'c1' }],
                }),
                findMany: async () => [
                  {
                    id: 20,
                    documentId: 'ord-20',
                    orderStatus: 'paid',
                    paymentStatus: 'paid',
                    user: null,
                    items: [{ __component: 'order.course-order-item', courseId: 1, slug: 'c1' }],
                  },
                ],
              };
            }
            return {};
          },
        },
      };

      const prevStrapi = global.strapi;
      global.strapi = mockStrapi;
      try {
        const controller = orderControllerFactory({ strapi: mockStrapi });
        const ctx = {
          params: { id: '20' },
          state: { auth: { strategy: { name: 'api-token' } } },
          status: 200,
          send: jest.fn((p) => p),
          forbidden: jest.fn((m) => ({ error: m })),
        };
        const res = await controller.recoverDelivery(ctx);
        expect(ctx.status).toBe(422);
        expect(res.code).toBe('ORDER_USER_NOT_FOUND');
        expect(res.success).toBe(false);
      } finally {
        global.strapi = prevStrapi;
      }
    });
  });

  describe('3. Telegram SMS timing via onCommit', () => {
    test('nested transaction registers SMS on onCommit and does not send before commit', async () => {
      const smsSpy = jest.spyOn(smsService, 'sendCourseTelegramLinkSms').mockResolvedValue({ ok: true });
      const commitCallbacks = [];
      let orderNotes = '';

      const mockStrapi = {
        db: {
          inTransaction: () => true,
          transaction: (cb) =>
            cb({
              trx: null,
              onCommit: (fn) => commitCallbacks.push(fn),
            }),
          query: (uid) => {
            if (uid === 'api::order.order') {
              return {
                findOne: async () => ({
                  id: 30,
                  documentId: 'ord-30',
                  orderStatus: 'paid',
                  paymentStatus: 'paid',
                  phone: '09351234567',
                  notes: orderNotes,
                  user: { id: 5, documentId: 'u-5' },
                  items: [{ __component: 'order.course-order-item', courseId: 1, slug: 'c1' }],
                }),
                update: async ({ data }) => {
                  orderNotes = data.notes;
                  return { id: 30, notes: orderNotes };
                },
              };
            }
            if (uid === 'api::course.course') {
              return {
                findMany: async () => [{ id: 1, documentId: 'doc-1', title: 'C1', slug: 'c1', telegramLink: 'https://t.me/test', publishedAt: new Date().toISOString() }],
                findOne: async () => ({ id: 1, documentId: 'doc-1', title: 'C1', slug: 'c1', telegramLink: 'https://t.me/test', publishedAt: new Date().toISOString() }),
                update: async () => ({ id: 1 }),
              };
            }
            if (uid === 'plugin::users-permissions.user') {
              return { findOne: async () => ({ id: 5, documentId: 'u-5', phoneNumber: '09351234567' }) };
            }
            return {};
          },
        },
      };

      await orderDelivery.syncUserPurchases(30, { strapiInstance: mockStrapi });
      // Must NOT have sent SMS yet because outer transaction has not committed
      expect(smsSpy).not.toHaveBeenCalled();
      expect(commitCallbacks).toHaveLength(1);

      // Simulate outer transaction commit
      commitCallbacks[0]();
      await new Promise((r) => setImmediate(r));
      expect(smsSpy).toHaveBeenCalledTimes(1);
      expect(orderNotes).toContain('[TELEGRAM_SMS_SENT:1]');
    });
  });

  describe('HOTFIX-COURSE-ACCESS-REGRESSION-FIX: physical-only orders skip course delivery', () => {
    function makeOrderMock(orderRow) {
      const txSpy = jest.fn((cb) => cb({ trx: null, onCommit: jest.fn() }));
      const courseQuerySpy = jest.fn();
      const userQuerySpy = jest.fn();
      const mockStrapi = {
        db: {
          inTransaction: () => false,
          transaction: txSpy,
          query: (uid) => {
            if (uid === 'api::order.order') {
              return {
                findOne: async () => orderRow,
                findMany: async () => [orderRow],
              };
            }
            if (uid === 'api::course.course') {
              courseQuerySpy();
              return {};
            }
            if (uid === 'plugin::users-permissions.user') {
              userQuerySpy();
              return {};
            }
            return {};
          },
        },
      };
      return { mockStrapi, txSpy, courseQuerySpy, userQuerySpy };
    }

    test('physical-only paid order without user succeeds without entering course delivery logic', async () => {
      const { mockStrapi, txSpy, courseQuerySpy, userQuerySpy } = makeOrderMock({
        id: 40,
        documentId: 'ord-40',
        orderStatus: 'paid',
        paymentStatus: 'paid',
        user: null,
        items: [{ __component: 'order.product-order-item', productId: 101, slug: 'book-1', quantity: 1 }],
      });

      const res = await orderDelivery.syncUserPurchases('ord-40', { strapiInstance: mockStrapi });
      expect(res).toEqual({
        found: true,
        isPaid: true,
        orderId: 40,
        documentId: 'ord-40',
        userId: null,
        coursesConnected: 0,
        chaptersMerged: false,
      });
      expect(txSpy).not.toHaveBeenCalled();
      expect(courseQuerySpy).not.toHaveBeenCalled();
      expect(userQuerySpy).not.toHaveBeenCalled();
    });

    test('physical-only paid order with user skips educational delivery transaction and locks', async () => {
      const { mockStrapi, txSpy, courseQuerySpy, userQuerySpy } = makeOrderMock({
        id: 41,
        documentId: 'ord-41',
        orderStatus: 'paid',
        paymentStatus: 'paid',
        user: { id: 7, documentId: 'u-7' },
        items: [{ __component: 'order.product-order-item', productId: 102, slug: 'course-same-slug', quantity: 1 }],
      });

      const res = await orderDelivery.syncUserPurchases('ord-41', { strapiInstance: mockStrapi });
      expect(res).toEqual({
        found: true,
        isPaid: true,
        orderId: 41,
        documentId: 'ord-41',
        userId: 7,
        coursesConnected: 0,
        chaptersMerged: false,
      });
      expect(txSpy).not.toHaveBeenCalled();
      expect(courseQuerySpy).not.toHaveBeenCalled();
      expect(userQuerySpy).not.toHaveBeenCalled();
    });

    test('mixed (physical + course) paid order without user still throws 422 ORDER_USER_NOT_FOUND', async () => {
      const { mockStrapi } = makeOrderMock({
        id: 42,
        documentId: 'ord-42',
        orderStatus: 'paid',
        paymentStatus: 'paid',
        user: null,
        items: [
          { __component: 'order.product-order-item', productId: 101, slug: 'book-1', quantity: 1 },
          { __component: 'order.course-order-item', courseId: 1, slug: 'c1' },
        ],
      });

      await expect(
        orderDelivery.syncUserPurchases('ord-42', { strapiInstance: mockStrapi }),
      ).rejects.toMatchObject({ deliveryCode: 'ORDER_USER_NOT_FOUND', status: 422 });
    });

    test('chapter-only paid order without user still throws 422 ORDER_USER_NOT_FOUND', async () => {
      const { mockStrapi } = makeOrderMock({
        id: 43,
        documentId: 'ord-43',
        orderStatus: 'paid',
        paymentStatus: 'paid',
        user: null,
        items: [{ __component: 'order.course-order-item', courseId: 1, chapterId: 5 }],
      });

      await expect(
        orderDelivery.syncUserPurchases('ord-43', { strapiInstance: mockStrapi }),
      ).rejects.toMatchObject({ deliveryCode: 'ORDER_USER_NOT_FOUND', status: 422 });
    });
  });
});
