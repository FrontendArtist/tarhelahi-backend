'use strict';

const {
  COURSE_UID,
  assertOwnership,
  collectUserOwnedChapters,
  quoteChapteredCourse,
} = require('../../src/services/chapterCatalog');

const LOG_UID = 'api::byemoney-purchase-log.byemoney-purchase-log';
const ORDER_UID = 'api::order.order';

const buyer = {
  id: 7,
  documentId: 'buyer-doc-7',
  courses: [],
  enrolledChapters: [],
  enrolledChapterIntegrationIds: [],
};

const baseCourse = {
  id: 10,
  documentId: 'course-doc-10',
  slug: 'course-10',
  price: 1000,
  isChaptered: false,
  chapters: [],
};

function makeStrapi(handlers = {}) {
  return {
    db: {
      query(uid) {
        if (handlers[uid]) return handlers[uid];
        return { findMany: async () => [] };
      },
    },
  };
}

describe('chapterCatalog DB error propagation (HF-OWNERSHIP-DB)', () => {
  it.each([COURSE_UID, LOG_UID, ORDER_UID])(
    'assertOwnership propagates real DB error from %s without treating it as not owned',
    async (failingUid) => {
      const dbError = Object.assign(new Error(`db failure on ${failingUid}`), { code: 'XX000' });
      const strapi = makeStrapi({
        [failingUid]: { findMany: jest.fn().mockRejectedValue(dbError) },
      });

      await expect(
        assertOwnership(strapi, buyer, { course: baseCourse, chapter: null }),
      ).rejects.toBe(dbError);
    },
  );

  it.each([LOG_UID, ORDER_UID, COURSE_UID])(
    'collectUserOwnedChapters propagates real DB error from %s',
    async (failingUid) => {
      const dbError = Object.assign(new Error(`db failure on ${failingUid}`), { code: '42P01' });
      const strapi = makeStrapi({
        [failingUid]: { findMany: jest.fn().mockRejectedValue(dbError) },
      });

      await expect(
        collectUserOwnedChapters(strapi, buyer, baseCourse.documentId),
      ).rejects.toBe(dbError);
    },
  );

  it('quoteChapteredCourse propagates DB error from collectUserOwnedChapters instead of 400 INVALID_PRICE', async () => {
    const dbError = Object.assign(new Error('order query failed'), { code: '57P01' });
    const chapteredCourse = {
      ...baseCourse,
      isChaptered: true,
      chapters: [{ id: 101, integrationId: 'ch-101', price: 500 }],
    };
    const strapi = makeStrapi({
      [ORDER_UID]: { findMany: jest.fn().mockRejectedValue(dbError) },
    });

    await expect(
      quoteChapteredCourse(strapi, buyer, chapteredCourse, false),
    ).rejects.toBe(dbError);
  });

  it('assertOwnership propagates DB error when checking partial ownership of a chaptered course', async () => {
    const dbError = Object.assign(new Error('chapter ownership query failed'), { code: '25P02' });
    const chapteredCourse = {
      ...baseCourse,
      isChaptered: true,
      chapters: [{ id: 101, integrationId: 'ch-101', price: 500 }],
    };
    let orderCalls = 0;
    const strapi = makeStrapi({
      [ORDER_UID]: {
        findMany: jest.fn(async () => {
          orderCalls += 1;
          if (orderCalls === 2) throw dbError;
          return [];
        }),
      },
    });

    await expect(
      assertOwnership(strapi, buyer, { course: chapteredCourse, chapter: null }),
    ).rejects.toBe(dbError);
  });

  it('preserves 400 INVALID_PRICE when pricing fails with valid empty DB results', async () => {
    const invalidCourse = {
      ...baseCourse,
      price: 'invalid',
      isChaptered: true,
      chapters: [{ id: 101, integrationId: 'ch-101', price: 500 }],
    };
    const strapi = makeStrapi();

    await expect(
      quoteChapteredCourse(strapi, buyer, invalidCourse, false),
    ).rejects.toMatchObject({ status: 400, reason: 'INVALID_PRICE' });
  });

  it('preserves 409 ALREADY_OWNED from purchase log and paid order, and allows unowned buyer', async () => {
    await expect(
      assertOwnership(makeStrapi(), buyer, { course: baseCourse, chapter: null }),
    ).resolves.toBeUndefined();

    const ownedByLog = makeStrapi({
      [LOG_UID]: {
        findMany: async () => [{ itemType: 'course', courseId: baseCourse.documentId, status: 'processed' }],
      },
    });
    await expect(
      assertOwnership(ownedByLog, buyer, { course: baseCourse, chapter: null }),
    ).rejects.toMatchObject({ status: 409, reason: 'ALREADY_OWNED' });

    const ownedByOrder = makeStrapi({
      [ORDER_UID]: {
        findMany: async () => [{
          orderStatus: 'paid',
          paymentStatus: 'paid',
          items: [{ __component: 'order.course-order-item', courseId: baseCourse.id }],
        }],
      },
    });
    await expect(
      assertOwnership(ownedByOrder, buyer, { course: baseCourse, chapter: null }),
    ).rejects.toMatchObject({ status: 409, reason: 'ALREADY_OWNED' });
  });
});
