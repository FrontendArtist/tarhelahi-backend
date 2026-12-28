'use strict';

const {
  parseCliArgs,
  isPaidOrderRow,
  isFullCourseOrderItem,
  planCourseAccessBackfill,
} = require('../../scripts/backfill-course-access');
const orderDelivery = require('../../src/api/order/services/order-delivery');
const smsService = require('../../src/services/smsService');

describe('backfill-course-access script & courseDocumentId delivery', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('parseCliArgs parses mode and multiple --map entries', () => {
    const { mode, manualMap } = parseCliArgs([
      '--dry-run',
      '--map',
      'کار عاشقانه=doc-kimiyagari',
      '--map=old-slug=doc-other',
    ]);
    expect(mode).toBe('--dry-run');
    expect(manualMap.get('کار عاشقانه')).toBe('doc-kimiyagari');
    expect(manualMap.get('old-slug')).toBe('doc-other');
  });

  test('isPaidOrderRow handles Persian and English statuses and rejects canceled/pending orders', () => {
    expect(isPaidOrderRow({ order_status: 'پرداخت شده', payment_status: 'در انتظار پرداخت' })).toBe(true);
    expect(isPaidOrderRow({ order_status: 'در انتظار', payment_status: 'پرداخت شده' })).toBe(true);
    expect(isPaidOrderRow({ order_status: 'ارسال شده', payment_status: 'پرداخت شده' })).toBe(true);
    expect(isPaidOrderRow({ order_status: 'paid', payment_status: 'paid' })).toBe(true);
    expect(isPaidOrderRow({ order_status: 'لغو شده', payment_status: 'پرداخت شده' })).toBe(false);
    expect(isPaidOrderRow({ order_status: 'canceled', payment_status: 'paid' })).toBe(false);
    expect(isPaidOrderRow({ order_status: 'در انتظار', payment_status: 'در انتظار پرداخت' })).toBe(false);
  });

  test('isFullCourseOrderItem strictly excludes chapter items', () => {
    expect(isFullCourseOrderItem({ title: 'کیمیاگری روح', slug: 'kimiyagari', course_id: 10 })).toBe(true);
    expect(isFullCourseOrderItem({ title: 'خاک تا افلاک - فصل ۱', slug: 'khak-chapter-5', chapter_id: 5 })).toBe(false);
    expect(isFullCourseOrderItem({ title: 'فصل 2', slug: 'khak', chapter_integration_id: 'uuid-1' })).toBe(false);
    expect(isFullCourseOrderItem({ title: 'خاک تا افلاک - فصل ۳', slug: 'khak' })).toBe(false);
  });

  test('planCourseAccessBackfill syncs Draft/Published links, recovers renamed course via --map, and uses ByeMoney logs safely', () => {
    const courses = [
      // Course renamed from "کار عاشقانه" (old slug: kare-asheghaneh, old numeric id: 10)
      // to "کیمیاگری روح" (new slug: kimiyagari-rooh, draft id: 40, published id: 41)
      { id: 40, document_id: 'doc-kimiya', title: 'کیمیاگری روح', slug: 'kimiyagari-rooh', published_at: null },
      { id: 41, document_id: 'doc-kimiya', title: 'کیمیاگری روح', slug: 'kimiyagari-rooh', published_at: '2026-12-20T10:00:00Z' },
      // Another course with Draft=50, Published=51
      { id: 50, document_id: 'doc-other', title: 'دوره دوم', slug: 'course-2', published_at: null },
      { id: 51, document_id: 'doc-other', title: 'دوره دوم', slug: 'course-2', published_at: '2026-12-20T10:00:00Z' },
    ];

    const users = [
      { id: 1, document_id: 'u-1' }, // existing published-only link on doc-other (needs Draft sync)
      { id: 2, document_id: 'u-2' }, // paid order for renamed "کار عاشقانه" (wiped on Publish!)
      { id: 3, document_id: 'u-3' }, // canceled order for "کار عاشقانه" (must NOT be granted)
      { id: 4, document_id: 'u-4' }, // chapter-only buyer (must NOT get full course)
      { id: 5, document_id: 'u-5' }, // ByeMoney full-course buyer (wiped on Publish!)
    ];

    const existingLinks = [
      // User 1 is only linked to Published row 51 of doc-other (missing Draft row 50)
      { courseId: 51, userId: 1 },
    ];

    const orderItemRows = [
      // User 2: paid order with old title & old slug & old numeric id
      {
        item_id: 101,
        title: 'کار عاشقانه',
        slug: 'kare-asheghaneh',
        course_id: 10,
        chapter_id: null,
        course_document_id: null,
        order_id: 1001,
        order_document_id: 'ord-1001',
        order_status: 'پرداخت شده',
        payment_status: 'پرداخت شده',
        order_published_at: '2026-11-01T10:00:00Z',
        user_id: 2,
      },
      // User 3: stale paid draft row + canceled published row -> MUST NOT grant access
      {
        item_id: 102,
        title: 'کار عاشقانه',
        slug: 'kare-asheghaneh',
        course_id: 10,
        chapter_id: null,
        course_document_id: null,
        order_id: 1002,
        order_document_id: 'ord-1002',
        order_status: 'پرداخت شده',
        payment_status: 'پرداخت شده',
        order_published_at: null,
        user_id: 3,
      },
      {
        item_id: 103,
        title: 'کار عاشقانه',
        slug: 'kare-asheghaneh',
        course_id: 10,
        chapter_id: null,
        course_document_id: null,
        order_id: 1003,
        order_document_id: 'ord-1002',
        order_status: 'لغو شده',
        payment_status: 'پرداخت شده',
        order_published_at: '2026-11-02T10:00:00Z',
        user_id: 3,
      },
      // User 4: chapter purchase with missing course_document_id -> backfills doc id only, NEVER grants full course
      {
        item_id: 104,
        title: 'دوره دوم - فصل ۱',
        slug: 'course-2-chapter-99',
        course_id: 51,
        chapter_id: 99,
        chapter_integration_id: 'ch-uuid-99',
        course_document_id: null,
        order_id: 1004,
        order_document_id: 'ord-1004',
        order_status: 'پرداخت شده',
        payment_status: 'پرداخت شده',
        order_published_at: '2026-11-03T10:00:00Z',
        user_id: 4,
      },
    ];

    const byeMoneyLogs = [
      {
        purchase_id: 'bm-1',
        strapi_user_id: 'u-5',
        course_id: 'doc-kimiya',
        item_type: 'دوره',
        status: 'پردازش شده',
      },
      // Chapter ByeMoney log must be ignored
      {
        purchase_id: 'bm-2',
        strapi_user_id: '4',
        course_id: 'doc-other',
        item_type: 'فصل دوره',
        status: 'پردازش شده',
      },
    ];

    const { manualMap } = parseCliArgs(['--dry-run', '--map', 'کار عاشقانه=doc-kimiya']);
    const chapterDocIdByUuid = new Map([['ch-uuid-99', 'doc-other']]);
    const plan = planCourseAccessBackfill({
      courses,
      existingLinks,
      orderItemRows,
      byeMoneyLogs,
      users,
      chapterDocIdByUuid,
      manualMap,
    });

    // User 1 was unbalanced (only on Published 51, missing Draft 50)
    expect(plan.unbalancedExistingPairs).toBe(1);

    // Order item 101, 102, 103 should get course_document_id = doc-kimiya via manual-map
    expect(plan.itemDocUpdates.map((u) => [u.itemId, u.courseDocumentId])).toEqual([
      [101, 'doc-kimiya'],
      [102, 'doc-kimiya'],
      [103, 'doc-kimiya'],
    ]);

    // Chapter item 104 should get course_document_id = doc-other via chapterDocIdByUuid
    expect(plan.chapterItemDocUpdates).toEqual([
      { itemId: 104, courseDocumentId: 'doc-other' },
    ]);

    // Check exact join rows to insert:
    // - User 1 -> Draft 50 (doc-other)
    // - User 2 -> Draft 40 & Published 41 (doc-kimiya)
    // - User 5 -> Draft 40 & Published 41 (doc-kimiya)
    // - User 3 (canceled) & User 4 (chapter-only) -> NOTHING
    const insertedPairs = plan.linksToInsert
      .map((l) => `${l.userId}:${l.courseId}`)
      .sort();
    expect(insertedPairs).toEqual(['1:50', '2:40', '2:41', '5:40', '5:41']);

    // Users 2 and 5 had NO existing links on doc-kimiya -> counted as recovered
    expect(plan.recoveredUserCourses.map((r) => r.userId).sort()).toEqual([2, 5]);
  });

  test('order-delivery resolves full course by courseDocumentId even when old numeric courseId and slug changed', async () => {
    jest.spyOn(smsService, 'sendCourseTelegramLinkSms').mockResolvedValue({});

    const courseUpdate = jest.fn().mockResolvedValue({});
    const courseVersions = [
      { id: 40, documentId: 'doc-kimiya', title: 'کیمیاگری روح', slug: 'kimiyagari-rooh', publishedAt: null, chapters: [] },
      { id: 41, documentId: 'doc-kimiya', title: 'کیمیاگری روح', slug: 'kimiyagari-rooh', publishedAt: '2026-12-20T10:00:00Z', chapters: [] },
    ];

    const mockStrapi = {
      db: {
        inTransaction: () => false,
        transaction: (cb) => cb({ trx: null, onCommit: jest.fn() }),
        query: (uid) => {
          if (uid === 'api::order.order') {
            const orderRow = {
              id: 20,
              documentId: 'ord-20',
              orderStatus: 'پرداخت شده',
              paymentStatus: 'پرداخت شده',
              user: { id: 7, documentId: 'u-7' },
              items: [
                {
                  __component: 'order.course-order-item',
                  courseDocumentId: 'doc-kimiya',
                  courseId: 10, // old numeric ID (no longer exists)
                  slug: 'kare-asheghaneh', // old slug (changed!)
                },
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
                if (where?.documentId === 'doc-kimiya') return courseVersions;
                return [];
              },
              findOne: async ({ where }) => {
                if (where?.documentId === 'doc-kimiya') return courseVersions[1];
                return null;
              },
              update: courseUpdate,
            };
          }
          if (uid === 'plugin::users-permissions.user') {
            return {
              findOne: async () => ({ id: 7, documentId: 'u-7' }),
            };
          }
          return {};
        },
      },
    };

    const result = await orderDelivery.syncUserPurchases(20, { strapiInstance: mockStrapi });
    expect(result.isPaid).toBe(true);
    expect(result.coursesConnected).toBe(1);
    // Connected on BOTH Draft (40) and Published (41) versions!
    expect(courseUpdate).toHaveBeenCalledTimes(2);
    expect(courseUpdate).toHaveBeenCalledWith({
      where: { id: 40 },
      data: { users_permissions_users: { connect: [7] } },
    });
    expect(courseUpdate).toHaveBeenCalledWith({
      where: { id: 41 },
      data: { users_permissions_users: { connect: [7] } },
    });
  });
});
