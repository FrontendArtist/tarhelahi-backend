'use strict';

const mockSuperFind = jest.fn();
const mockSuperFindOne = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();

const mockDocumentsFindOne = jest.fn();
const mockUserFindOne = jest.fn();

const mockStrapi = {
  db: {
    query: jest.fn(() => ({ findOne: mockUserFindOne })),
  },
  documents: jest.fn(() => ({
    findOne: mockDocumentsFindOne,
  })),
};

jest.mock('@strapi/strapi', () => ({
  factories: {
    createCoreController: (_uid, customizer) => {
      const overrides = customizer({ strapi: mockStrapi });
      const base = {
        find: mockSuperFind,
        findOne: mockSuperFindOne,
        create: mockSuperCreate,
        update: mockSuperUpdate,
        delete: mockSuperDelete,
      };
      return Object.setPrototypeOf(overrides, base);
    },
    createCoreRouter: (uid, options = {}) => ({ uid, options }),
  },
}));

const courseController = require('../../src/api/course/controllers/course');
const messageController = require('../../src/api/message/controllers/message');
const contactMessageController = require('../../src/api/contact-message/controllers/contact-message');
const commentController = require('../../src/api/comment/controllers/comment');
const notificationController = require('../../src/api/notification/controllers/notification');
const mentorFormSettingController = require('../../src/api/mentor-form-setting/controllers/mentor-form-setting');
const usersPermissionsExtension = require('../../src/extensions/users-permissions/strapi-server');
const { RESTRICTED_ACTIONS, REQUIRED_ADMIN_ACTIONS } = require('../../src/services/securityPermissions');

function makeCtx(overrides = {}) {
  return {
    params: {},
    query: {},
    state: {},
    request: { body: {} },
    unauthorized: jest.fn((msg) => ({ status: 401, msg })),
    forbidden: jest.fn((msg) => ({ status: 403, msg })),
    notFound: jest.fn((msg) => ({ status: 404, msg })),
    badRequest: jest.fn((msg) => ({ status: 400, msg })),
    ...overrides,
  };
}

describe('Security Audit Hardening (SEC-01 to SEC-05, SEC-11)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('SEC-01: course controller strips paid lesson media for non-privileged callers', () => {
    const samplePaidCourse = () => ({
      id: 1,
      documentId: 'course-1',
      price: 500,
      internationalPrice: 20,
      isFree: false,
      curriculum: [
        { id: 10, isFree: false, audioUrl: 'https://dl.test/paid-1.mp3', videoUrl: 'https://dl.test/paid-1.mp4' },
        { id: 11, isFree: true, audioUrl: 'https://dl.test/free-1.mp3', videoUrl: 'https://dl.test/free-1.mp4' },
      ],
      chapters: [
        {
          id: 20,
          price: 200,
          lessons: [
            { id: 21, isFree: false, audioUrl: 'https://dl.test/ch-paid.mp3', videoUrl: 'https://dl.test/ch-paid.mp4' },
            { id: 22, isFree: true, audioUrl: 'https://dl.test/ch-free.mp3', videoUrl: 'https://dl.test/ch-free.mp4' },
          ],
        },
        {
          id: 30,
          price: 0,
          lessons: [
            { id: 31, isFree: false, audioUrl: 'https://dl.test/zero-ch.mp3', videoUrl: 'https://dl.test/zero-ch.mp4' },
          ],
        },
      ],
    });

    test('strips paid media on find/findOne for public and authenticated users while keeping free media', async () => {
      mockSuperFind.mockResolvedValueOnce({ data: [samplePaidCourse()] });
      const findRes = await courseController.find(makeCtx());
      expect(findRes.data[0].curriculum[0].audioUrl).toBeNull();
      expect(findRes.data[0].curriculum[0].videoUrl).toBeNull();
      expect(findRes.data[0].curriculum[1].audioUrl).toBe('https://dl.test/free-1.mp3');
      expect(findRes.data[0].chapters[0].lessons[0].audioUrl).toBeNull();
      expect(findRes.data[0].chapters[0].lessons[0].videoUrl).toBeNull();
      expect(findRes.data[0].chapters[0].lessons[1].audioUrl).toBe('https://dl.test/ch-free.mp3');
      expect(findRes.data[0].chapters[1].lessons[0].audioUrl).toBe('https://dl.test/zero-ch.mp3');

      mockSuperFindOne.mockResolvedValueOnce({ data: samplePaidCourse() });
      const findOneRes = await courseController.findOne(
        makeCtx({ state: { user: { id: 5, role: { type: 'authenticated' } } } })
      );
      expect(findOneRes.data.chapters[0].lessons[0].audioUrl).toBeNull();
    });

    test('preserves paid media for api-token and administrator', async () => {
      mockSuperFindOne.mockResolvedValueOnce({ data: samplePaidCourse() });
      const tokenRes = await courseController.findOne(
        makeCtx({ state: { auth: { strategy: { name: 'api-token' } } } })
      );
      expect(tokenRes.data.chapters[0].lessons[0].audioUrl).toBe('https://dl.test/ch-paid.mp3');

      mockSuperFindOne.mockResolvedValueOnce({ data: samplePaidCourse() });
      const adminRes = await courseController.findOne(
        makeCtx({ state: { user: { id: 1, role: { type: 'administrator' } } } })
      );
      expect(adminRes.data.curriculum[0].videoUrl).toBe('https://dl.test/paid-1.mp4');
    });
  });

  describe('SEC-02: message and contact-message IDOR protection', () => {
    test('message.findOne checks DB ownership even without populate=user query', async () => {
      mockDocumentsFindOne.mockResolvedValueOnce({ id: 100, user: { id: 99 } });
      const ctx = makeCtx({
        params: { id: 'msg-doc-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });

      await messageController.findOne(ctx);
      expect(ctx.forbidden).toHaveBeenCalledTimes(1);
      expect(mockSuperFindOne).not.toHaveBeenCalled();
    });

    test('message.findOne allows owner and mentor/admin', async () => {
      mockDocumentsFindOne.mockResolvedValueOnce({ id: 100, user: { id: 10 } });
      mockSuperFindOne.mockResolvedValueOnce({ data: { id: 100 } });
      const ownerCtx = makeCtx({
        params: { id: 'msg-doc-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });
      await messageController.findOne(ownerCtx);
      expect(ownerCtx.forbidden).not.toHaveBeenCalled();
      expect(mockSuperFindOne).toHaveBeenCalledTimes(1);

      mockSuperFindOne.mockResolvedValueOnce({ data: { id: 100 } });
      const mentorCtx = makeCtx({
        params: { id: 'msg-doc-1' },
        state: { user: { id: 2, role: { type: 'mentor' } } },
      });
      await messageController.findOne(mentorCtx);
      expect(mentorCtx.forbidden).not.toHaveBeenCalled();
    });

    test('message.delete blocks non-owner and unauthenticated callers', async () => {
      const anonCtx = makeCtx({ params: { id: 'msg-1' } });
      await messageController.delete(anonCtx);
      expect(anonCtx.unauthorized).toHaveBeenCalledTimes(1);

      mockDocumentsFindOne.mockResolvedValueOnce({ id: 100, user: { id: 99 } });
      const otherCtx = makeCtx({
        params: { id: 'msg-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });
      await messageController.delete(otherCtx);
      expect(otherCtx.forbidden).toHaveBeenCalledTimes(1);
      expect(mockSuperDelete).not.toHaveBeenCalled();
    });

    test('contact-message.findOne blocks guest messages (user: null) for regular users', async () => {
      mockDocumentsFindOne.mockResolvedValueOnce({ id: 55, user: null });
      const ctx = makeCtx({
        params: { id: 'cm-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });
      await contactMessageController.findOne(ctx);
      expect(ctx.forbidden).toHaveBeenCalledTimes(1);
      expect(mockSuperFindOne).not.toHaveBeenCalled();
    });

    test('contact-message.delete is restricted to admins/api-token', async () => {
      const userCtx = makeCtx({
        params: { id: 'cm-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });
      await contactMessageController.delete(userCtx);
      expect(userCtx.forbidden).toHaveBeenCalledTimes(1);
      expect(mockSuperDelete).not.toHaveBeenCalled();
    });
  });

  describe('SEC-03: built-in Strapi auth/local* routes are blocked', () => {
    test('blocks register (without light), callback, forgotPassword, resetPassword', async () => {
      const originalRegister = jest.fn();
      const originalCallback = jest.fn();
      const plugin = usersPermissionsExtension({
        controllers: {
          user: { update: jest.fn(), find: jest.fn() },
          auth: {
            register: originalRegister,
            callback: originalCallback,
            forgotPassword: jest.fn(),
            resetPassword: jest.fn(),
          },
        },
        routes: { 'content-api': { routes: [] } },
      });

      const registerCtx = makeCtx({ request: { body: { username: '09120000000', password: 'Password1!' } } });
      await plugin.controllers.auth.register(registerCtx);
      expect(registerCtx.forbidden).toHaveBeenCalledTimes(1);
      expect(originalRegister).not.toHaveBeenCalled();

      for (const action of ['callback', 'forgotPassword', 'resetPassword']) {
        const ctx = makeCtx();
        await plugin.controllers.auth[action](ctx);
        expect(ctx.forbidden).toHaveBeenCalledTimes(1);
      }
      expect(originalCallback).not.toHaveBeenCalled();
    });
  });

  describe('SEC-04: securityPermissions, notification, and mentor-form-setting guards', () => {
    test('RESTRICTED_ACTIONS includes sensitive internal, upload, auth, and write actions', () => {
      for (const action of [
        'plugin::users-permissions.auth.register',
        'plugin::users-permissions.auth.callback',
        'plugin::upload.content-api.find',
        'plugin::upload.content-api.destroy',
        'api::gateway-payment-attempt.gateway-payment-attempt.claim',
        'api::settlement.settlement.find',
        'api::bank-setting.bank-setting.update',
        'api::mentor-form-setting.mentor-form-setting.update',
        'api::comment.comment.create',
        'api::course.course.update',
      ]) {
        expect(RESTRICTED_ACTIONS).toContain(action);
      }
      expect(REQUIRED_ADMIN_ACTIONS).toContain('api::settlement.settlement.find');
      expect(REQUIRED_ADMIN_ACTIONS).toContain('api::bank-setting.bank-setting.update');
    });

    test('notification create/findOne/delete deny unauthorized users', async () => {
      const createCtx = makeCtx({ state: { user: { id: 10, role: { type: 'authenticated' } } } });
      await notificationController.create(createCtx);
      expect(createCtx.forbidden).toHaveBeenCalledTimes(1);

      mockDocumentsFindOne.mockResolvedValueOnce({ id: 5, users_permissions_user: { id: 99 } });
      const findOneCtx = makeCtx({
        params: { id: 'n-1' },
        state: { user: { id: 10, role: { type: 'authenticated' } } },
      });
      await notificationController.findOne(findOneCtx);
      expect(findOneCtx.forbidden).toHaveBeenCalledTimes(1);
    });

    test('mentor-form-setting update denies regular users and allows mentor/admin', async () => {
      const userCtx = makeCtx({ state: { user: { id: 10, role: { type: 'authenticated' } } } });
      await mentorFormSettingController.update(userCtx);
      expect(userCtx.forbidden).toHaveBeenCalledTimes(1);
      expect(mockSuperUpdate).not.toHaveBeenCalled();

      mockSuperUpdate.mockResolvedValueOnce({ data: { id: 1 } });
      const mentorCtx = makeCtx({ state: { user: { id: 2, role: { type: 'mentor' } } } });
      await mentorFormSettingController.update(mentorCtx);
      expect(mentorCtx.forbidden).not.toHaveBeenCalled();
      expect(mockSuperUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe('SEC-05: comment controller enforces isApproved=true and masks phone usernames', () => {
    test('enforces isApproved filter and masks phone usernames for public find', async () => {
      mockSuperFind.mockResolvedValueOnce({
        data: [
          {
            id: 1,
            isApproved: true,
            user: { id: 5, username: '09123456789', phoneNumber: '09123456789', email: 'a@b.com' },
            comment_replies: [
              { id: 2, isApproved: true, user: { id: 6, username: '+989351112233' } },
              { id: 3, isApproved: true, user: { id: 7, username: 'ali_rez' } },
            ],
          },
        ],
      });

      const ctx = makeCtx({ query: { filters: { product: { documentId: { $eq: 'p1' } } } } });
      const res = await commentController.find(ctx);

      expect(ctx.query.filters).toEqual({
        $and: [
          { product: { documentId: { $eq: 'p1' } } },
          { isApproved: { $eq: true } },
        ],
      });
      expect(res.data[0].user.username).toBe('0912***6789');
      expect(res.data[0].user.phoneNumber).toBeUndefined();
      expect(res.data[0].user.email).toBeUndefined();
      expect(res.data[0].comment_replies[0].user.username).toBe('0935***2233');
      expect(res.data[0].comment_replies[1].user.username).toBe('ali_rez');
    });

    test('findOne hides unapproved comment from public callers', async () => {
      mockSuperFindOne.mockResolvedValueOnce({ data: { id: 9, isApproved: false } });
      const ctx = makeCtx({ params: { id: 'c-9' } });
      await commentController.findOne(ctx);
      expect(ctx.notFound).toHaveBeenCalledTimes(1);
    });
  });
});
