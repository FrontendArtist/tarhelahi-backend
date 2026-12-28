'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const knexFactory = require('knex');

const enabled = process.env.COURSE_ACCESS_PG_TESTS === '1';

const backendDir = path.resolve(__dirname, '..');
const TEST_DB = `tarhelahi_course_access_test_${randomUUID().slice(0, 8)}`;

const baseConn = {
  host: process.env.DATABASE_HOST || '127.0.0.1',
  port: Number(process.env.DATABASE_PORT || 5432),
  user: process.env.DATABASE_USERNAME || 'postgres',
  password: process.env.DATABASE_PASSWORD || '123456',
};

async function createTestDatabase() {
  const admin = knexFactory({ client: 'pg', connection: { ...baseConn, database: 'postgres' } });
  try {
    await admin.raw(`DROP DATABASE IF EXISTS "${TEST_DB}"`);
    await admin.raw(`CREATE DATABASE "${TEST_DB}"`);
  } finally {
    await admin.destroy();
  }
}

async function dropTestDatabase() {
  const admin = knexFactory({ client: 'pg', connection: { ...baseConn, database: 'postgres' } });
  try {
    await admin.raw(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()',
      [TEST_DB],
    );
    await admin.raw(`DROP DATABASE IF EXISTS "${TEST_DB}"`);
  } finally {
    await admin.destroy();
  }
}

test('Course access persistence on real Strapi 5 + isolated PostgreSQL', { skip: !enabled }, async (t) => {
  await createTestDatabase();

  process.env.DATABASE_HOST = baseConn.host;
  process.env.DATABASE_PORT = String(baseConn.port);
  process.env.DATABASE_NAME = TEST_DB;
  process.env.DATABASE_USERNAME = baseConn.user;
  process.env.DATABASE_PASSWORD = baseConn.password;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'course-access-test-jwt-secret-key-at-least-32-bytes';
  process.env.ADMIN_JWT_SECRET = 'course-access-test-admin-jwt-secret-32-bytes';
  process.env.API_TOKEN_SALT = 'course-access-test-api-token-salt';
  process.env.TRANSFER_TOKEN_SALT = 'course-access-test-transfer-token-salt';
  process.env.APP_KEYS = 'test1,test2,test3,test4';
  process.env.BYEMONEY_SERVICE_KEY = 'course-access-test-service-key';

  const prevCwd = process.cwd();
  process.chdir(backendDir);

  const { createStrapi } = require('@strapi/strapi');
  const app = await createStrapi({ distDir: backendDir, appDir: backendDir }).load();
  global.strapi = app;

  const { confirmPurchase } = require('../src/services/byeMoneyPurchaseService');
  const byeMoneyCartService = require('../src/services/byeMoneyCartService');
  const physicalCartService = require('../src/services/physicalCartService');

  const courseMeta = app.db.metadata.get('api::course.course');
  const joinTable = courseMeta.attributes.users_permissions_users.joinTable;

  async function getCourseLinks(documentId) {
    const versions = await app.db.query('api::course.course').findMany({
      where: { documentId },
      select: ['id', 'publishedAt'],
    });
    const versionIds = versions.map((v) => v.id);
    if (versionIds.length === 0) return { draftId: null, pubId: null, draftUsers: [], pubUsers: [] };
    const rows = await app.db
      .connection(joinTable.name)
      .whereIn(joinTable.joinColumn.name, versionIds)
      .select(joinTable.joinColumn.name, joinTable.inverseJoinColumn.name);
    const draft = versions.find((v) => !v.publishedAt);
    const pub = versions.find((v) => v.publishedAt);
    const draftUsers = draft
      ? rows.filter((r) => Number(r[joinTable.joinColumn.name]) === Number(draft.id)).map((r) => Number(r[joinTable.inverseJoinColumn.name])).sort((a, b) => a - b)
      : [];
    const pubUsers = pub
      ? rows.filter((r) => Number(r[joinTable.joinColumn.name]) === Number(pub.id)).map((r) => Number(r[joinTable.inverseJoinColumn.name])).sort((a, b) => a - b)
      : [];
    return { draftId: draft?.id || null, pubId: pub?.id || null, draftUsers, pubUsers, rawCount: rows.length };
  }

  async function createTestUser(label = 'u') {
    const suffix = randomUUID().slice(0, 8);
    return app.db.query('plugin::users-permissions.user').create({
      data: {
        username: `${label}_${suffix}`,
        email: `${label}_${suffix}@example.com`,
        confirmed: true,
        blocked: false,
      },
    });
  }

  async function createPublishedCourse({ title = 'Course', price = 100, isChaptered = false, chapters = undefined } = {}) {
    const suffix = randomUUID().slice(0, 8);
    const data = {
      title: `${title} ${suffix}`,
      slug: `course-${suffix}`,
      price,
      isChaptered,
      ...(chapters ? { chapters } : {}),
    };
    const doc = await app.documents('api::course.course').create({ data, populate: ['chapters'] });
    await app.documents('api::course.course').publish({ documentId: doc.documentId });
    const published = await app.documents('api::course.course').findOne({
      documentId: doc.documentId,
      status: 'published',
      populate: ['chapters'],
    });
    return published;
  }

  try {
    await t.test('1. Full course purchase connects both Draft and Published and survives consecutive republishes', async () => {
      const user = await createTestUser('full');
      const course = await createPublishedCourse({ title: 'FullPersist' });

      const res = await confirmPurchase(
        { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );
      assert.equal(res.httpStatus, 200);
      assert.equal(res.response.status, 'granted');

      const afterPurchase = await getCourseLinks(course.documentId);
      assert.deepEqual(afterPurchase.draftUsers, [user.id]);
      assert.deepEqual(afterPurchase.pubUsers, [user.id]);

      for (let i = 1; i <= 3; i += 1) {
        await app.documents('api::course.course').update({
          documentId: course.documentId,
          data: { title: `FullPersist Edited ${i}` },
        });
        await app.documents('api::course.course').publish({ documentId: course.documentId });
        const afterPublish = await getCourseLinks(course.documentId);
        assert.deepEqual(afterPublish.draftUsers, [user.id], `draft lost access on republish ${i}`);
        assert.deepEqual(afterPublish.pubUsers, [user.id], `published lost access on republish ${i}`);
      }
    });

    await t.test('2. Concurrent purchases by multiple users on the same course keep all relations', async () => {
      const course = await createPublishedCourse({ title: 'ConcurrentUsers' });
      const users = await Promise.all([createTestUser('cu1'), createTestUser('cu2'), createTestUser('cu3'), createTestUser('cu4')]);
      const expectedIds = users.map((u) => Number(u.id)).sort((a, b) => a - b);

      const results = await Promise.all(
        users.map((u) =>
          confirmPurchase(
            { purchaseId: randomUUID(), buyerExternalUserId: u.documentId, item: { type: 'Course', externalId: course.documentId } },
            { strapiInstance: app },
          ),
        ),
      );
      for (const r of results) {
        assert.equal(r.httpStatus, 200);
        assert.equal(r.response.status, 'granted');
      }

      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, expectedIds);
      assert.deepEqual(links.pubUsers, expectedIds);
    });

    await t.test('3. Concurrent purchases of multiple courses by the same user keep all courses', async () => {
      const user = await createTestUser('mc');
      const courses = await Promise.all([
        createPublishedCourse({ title: 'MC1' }),
        createPublishedCourse({ title: 'MC2' }),
        createPublishedCourse({ title: 'MC3' }),
      ]);

      const results = await Promise.all(
        courses.map((c) =>
          confirmPurchase(
            { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: c.documentId } },
            { strapiInstance: app },
          ),
        ),
      );
      for (const r of results) {
        assert.equal(r.httpStatus, 200);
        assert.equal(r.response.status, 'granted');
      }

      for (const c of courses) {
        const links = await getCourseLinks(c.documentId);
        assert.deepEqual(links.draftUsers, [user.id]);
        assert.deepEqual(links.pubUsers, [user.id]);
      }
    });

    await t.test('4. Duplicate webhook returns already_granted and does NOT resurrect manually revoked access', async () => {
      const user = await createTestUser('replay');
      const course = await createPublishedCourse({ title: 'ReplayRevoke' });
      const purchaseId = randomUUID();

      const first = await confirmPurchase(
        { purchaseId, buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );
      assert.equal(first.httpStatus, 200);
      assert.equal(first.response.status, 'granted');

      const replay = await confirmPurchase(
        { purchaseId, buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );
      assert.equal(replay.httpStatus, 200);
      assert.equal(replay.response.status, 'already_granted');

      // Admin manually revokes user from Draft and publishes
      await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: { users_permissions_users: { disconnect: [user.documentId] } },
      });
      await app.documents('api::course.course').publish({ documentId: course.documentId });
      const afterRevoke = await getCourseLinks(course.documentId);
      assert.deepEqual(afterRevoke.draftUsers, []);
      assert.deepEqual(afterRevoke.pubUsers, []);

      // Replay webhook after manual revoke MUST NOT restore access
      const replayAfterRevoke = await confirmPurchase(
        { purchaseId, buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );
      assert.equal(replayAfterRevoke.httpStatus, 200);
      assert.equal(replayAfterRevoke.response.status, 'already_granted');

      const stillRevoked = await getCourseLinks(course.documentId);
      assert.deepEqual(stillRevoked.draftUsers, []);
      assert.deepEqual(stillRevoked.pubUsers, []);
    });

    await t.test('5. Pre-existing manual grant is preserved when another user purchases and course republishes', async () => {
      const manualUser = await createTestUser('manual');
      const buyerUser = await createTestUser('buyer');
      const course = await createPublishedCourse({ title: 'ManualPreserved' });

      // Manual grant via Content Manager (Draft update + Publish)
      await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: { users_permissions_users: { connect: [manualUser.documentId] } },
      });
      await app.documents('api::course.course').publish({ documentId: course.documentId });

      await confirmPurchase(
        { purchaseId: randomUUID(), buyerExternalUserId: buyerUser.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );

      await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: { title: 'ManualPreserved Edited' },
      });
      await app.documents('api::course.course').publish({ documentId: course.documentId });

      const links = await getCourseLinks(course.documentId);
      const expected = [Number(manualUser.id), Number(buyerUser.id)].sort((a, b) => a - b);
      assert.deepEqual(links.draftUsers, expected);
      assert.deepEqual(links.pubUsers, expected);
    });

    await t.test('6. Mid-operation failure rolls back course access and purchase log atomically', async () => {
      const user = await createTestUser('rollback');
      const course = await createPublishedCourse({ title: 'RollbackCourse' });
      const origQuery = app.db.query.bind(app.db);
      const logError = new Error('simulated-log-failure');

      app.db.query = (uid) => {
        const repo = origQuery(uid);
        if (uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
          return {
            ...repo,
            create: async () => {
              throw logError;
            },
          };
        }
        return repo;
      };

      try {
        await assert.rejects(
          () =>
            confirmPurchase(
              { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
              { strapiInstance: app },
            ),
          /simulated-log-failure/,
        );
      } finally {
        app.db.query = origQuery;
      }

      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, []);
      assert.deepEqual(links.pubUsers, []);
    });

    await t.test('7. Concurrent purchase and publish on the same course serialize cleanly', async () => {
      const user = await createTestUser('racepub');
      const course = await createPublishedCourse({ title: 'RacePub' });

      const [purchaseRes] = await Promise.all([
        confirmPurchase(
          { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
          { strapiInstance: app },
        ),
        (async () => {
          await app.documents('api::course.course').update({
            documentId: course.documentId,
            data: { title: 'RacePub Updated' },
          });
          await app.documents('api::course.course').publish({ documentId: course.documentId });
        })(),
      ]);

      assert.equal(purchaseRes.httpStatus, 200);
      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, [user.id]);
      assert.deepEqual(links.pubUsers, [user.id]);
    });

    await t.test('8. Unpublish removes Published row without public exposure; republish restores access', async () => {
      const user = await createTestUser('unpub');
      const course = await createPublishedCourse({ title: 'UnpubCourse' });

      await confirmPurchase(
        { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
        { strapiInstance: app },
      );

      await app.documents('api::course.course').unpublish({ documentId: course.documentId });
      const pubWhileUnpublished = await app.documents('api::course.course').findOne({
        documentId: course.documentId,
        status: 'published',
      });
      assert.equal(pubWhileUnpublished, null);
      const linksUnpub = await getCourseLinks(course.documentId);
      assert.equal(linksUnpub.pubId, null);
      assert.deepEqual(linksUnpub.draftUsers, [user.id]);

      await app.documents('api::course.course').publish({ documentId: course.documentId });
      const linksRepub = await getCourseLinks(course.documentId);
      assert.ok(linksRepub.pubId);
      assert.deepEqual(linksRepub.draftUsers, [user.id]);
      assert.deepEqual(linksRepub.pubUsers, [user.id]);
    });

    await t.test('9. Independent chapter purchase does NOT grant full course and rejects unpublished draft chapter', async () => {
      const user = await createTestUser('chap');
      const course = await createPublishedCourse({
        title: 'ChapteredCourse',
        price: 500,
        isChaptered: true,
        chapters: [
          { title: 'Ch1', price: 100 },
          { title: 'Ch2', price: 150 },
        ],
      });
      const ch1 = course.chapters[0];

      // Add an unpublished chapter to Draft only
      const draftBefore = await app.documents('api::course.course').findOne({
        documentId: course.documentId,
        status: 'draft',
        populate: ['chapters'],
      });
      const updatedDraft = await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: {
          chapters: [
            ...draftBefore.chapters.map((c) => ({ id: c.id, title: c.title, price: c.price, integrationId: c.integrationId })),
            { title: 'DraftOnlyCh', price: 200 },
          ],
        },
        populate: ['chapters'],
      });
      const draftOnlyChapter = updatedDraft.chapters.find((c) => c.title === 'DraftOnlyCh');
      assert.ok(draftOnlyChapter?.integrationId);

      // Buying unpublished draft chapter MUST fail 404
      const draftAttempt = await confirmPurchase(
        {
          purchaseId: randomUUID(),
          buyerExternalUserId: user.documentId,
          item: { type: 'course_chapter', externalId: draftOnlyChapter.integrationId, parentExternalId: course.documentId },
        },
        { strapiInstance: app },
      );
      assert.equal(draftAttempt.httpStatus, 404);

      // Buying published chapter succeeds without granting full course
      const res = await confirmPurchase(
        {
          purchaseId: randomUUID(),
          buyerExternalUserId: user.documentId,
          item: { type: 'course_chapter', externalId: ch1.integrationId, parentExternalId: course.documentId },
        },
        { strapiInstance: app },
      );
      assert.equal(res.httpStatus, 200);
      assert.equal(res.response.status, 'granted');

      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, []);
      assert.deepEqual(links.pubUsers, []);

      const freshUser = await app.db.query('plugin::users-permissions.user').findOne({ where: { id: user.id } });
      assert.deepEqual(freshUser.enrolledChapters, [Number(ch1.id)]);
      assert.deepEqual(freshUser.enrolledChapterIntegrationIds, [ch1.integrationId.toLowerCase()]);
    });

    await t.test('10. Course cart commit persists full-course access across republish', async () => {
      const user = await createTestUser('cart');
      const course = await createPublishedCourse({ title: 'CartCourse', price: 200 });
      const cartId = randomUUID();

      await byeMoneyCartService.prepare(app, {
        cartId,
        buyerExternalUserId: user.documentId,
        externalCourseIds: [course.documentId],
      });
      await byeMoneyCartService.transition(
        app,
        { cartId, buyerExternalUserId: user.documentId, purchaseIds: [randomUUID()] },
        'commit',
      );

      await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: { title: 'CartCourse Republished' },
      });
      await app.documents('api::course.course').publish({ documentId: course.documentId });

      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, [user.id]);
      assert.deepEqual(links.pubUsers, [user.id]);
    });

    await t.test('11. Mixed cart commit (course + chapter + product) grants course persistently, chapter only, and handles product', async () => {
      const user = await createTestUser('mixed');
      const origin = await app.documents('api::shipping-origin.shipping-origin').findFirst({});
      let city = await app.documents('api::city.city').findFirst({ populate: ['province'] });
      if (!city) {
        const province =
          (await app.documents('api::province.province').findFirst({})) ||
          (await app.documents('api::province.province').create({
            data: { name: 'Tehran', externalId: 991001 },
          }));
        city = await app.documents('api::city.city').create({
          data: { name: 'Tehran', externalId: 992001, province: province.documentId },
          populate: ['province'],
        });
      }
      const address = await app.documents('api::address.address').create({
        data: {
          province: city.province?.name || 'Tehran',
          city: city.name || 'Tehran',
          cityLink: city.id,
          fullAddress: 'تهران، خیابان آزادی، پلاک ۱۲۳، واحد ۴',
          recipientName: 'Mixed Buyer',
          recipientPhone: '09120000001',
          postalCode: '1234567890',
          user: user.documentId,
        },
      });
      assert.ok(address.documentId);

      // Ensure fixed shipping mode with a configured amount
      const existingSetting = await app.db.query('api::shipping-setting.shipping-setting').findOne({});
      if (existingSetting) {
        await app.db.query('api::shipping-setting.shipping-setting').update({
          where: { id: existingSetting.id },
          data: { costMode: 'fixed', fixedAmountInNoor: 25, freeShippingThresholdInNoor: null },
        });
      } else {
        await app.db.query('api::shipping-setting.shipping-setting').create({
          data: { costMode: 'fixed', fixedAmountInNoor: 25, rialPerNoorForShipping: 10 },
        });
      }

      const fullCourse = await createPublishedCourse({ title: 'MixedFull', price: 300 });
      const chapCourse = await createPublishedCourse({
        title: 'MixedChap',
        price: 400,
        isChaptered: true,
        chapters: [{ title: 'MixedCh1', price: 120 }],
      });
      const productDoc = await app.documents('api::product.product').create({
        data: {
          title: `MixedProd ${randomUUID().slice(0, 6)}`,
          slug: `mixed-prod-${randomUUID().slice(0, 6)}`,
          price: 50,
          purchasePrice: 300000,
          stock: 5,
          isAvailable: true,
          boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
          weight: 500,
          ...(origin ? { shippingOrigin: origin.documentId } : {}),
        },
      });
      await app.documents('api::product.product').publish({ documentId: productDoc.documentId });

      const cartId = randomUUID();
      await physicalCartService.prepare(app, {
        cartId,
        buyerExternalUserId: user.documentId,
        items: [
          { type: 'course', externalId: fullCourse.documentId, quantity: 1 },
          { type: 'course_chapter', externalId: chapCourse.chapters[0].integrationId, quantity: 1 },
          { type: 'product', externalId: productDoc.documentId, quantity: 1 },
        ],
      });

      const purchaseIds = [randomUUID(), randomUUID(), randomUUID()];
      await byeMoneyCartService.transition(
        app,
        { cartId, buyerExternalUserId: user.documentId, purchaseIds },
        'commit',
      );

      // Republish both courses
      await app.documents('api::course.course').update({
        documentId: fullCourse.documentId,
        data: { title: 'MixedFull Republished' },
      });
      await app.documents('api::course.course').publish({ documentId: fullCourse.documentId });

      const fullLinks = await getCourseLinks(fullCourse.documentId);
      assert.deepEqual(fullLinks.draftUsers, [user.id]);
      assert.deepEqual(fullLinks.pubUsers, [user.id]);

      const chapLinks = await getCourseLinks(chapCourse.documentId);
      assert.deepEqual(chapLinks.draftUsers, []);
      assert.deepEqual(chapLinks.pubUsers, []);

      const freshUser = await app.db.query('plugin::users-permissions.user').findOne({ where: { id: user.id } });
      assert.ok(freshUser.enrolledChapters.includes(Number(chapCourse.chapters[0].id)));
      assert.ok(freshUser.enrolledChapterIntegrationIds.includes(chapCourse.chapters[0].integrationId.toLowerCase()));
    });

    await t.test('12. Order lifecycle atomic rollback on Draft/Published connect failure (does not swallow error)', async () => {
      const user = await createTestUser('ordrb');
      const course = await createPublishedCourse({
        title: 'OrderRollbackCourse',
        price: 200,
        isChaptered: true,
        chapters: [{ title: 'OrdCh1', price: 100 }],
      });

      const orderDoc = await app.documents('api::order.order').create({
        data: {
          fullName: 'Test Buyer',
          address: 'Tehran Test Address',
          postalCode: '1234567890',
          phone: '09120000099',
          email: user.email,
          totalPrice: 200,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              courseId: course.id,
              title: course.title,
              slug: course.slug,
              price: 200,
              quantity: 1,
            },
          ],
        },
      });

      const linksBefore = await getCourseLinks(course.documentId);
      assert.ok(linksBefore.draftId && linksBefore.pubId);

      // Fail on the 2nd version update (Published version) after the 1st version (Draft) already ran
      const origQuery = app.db.query.bind(app.db);
      let courseUpdateCount = 0;
      app.db.query = (uid) => {
        const repo = origQuery(uid);
        if (uid === 'api::course.course') {
          return {
            ...repo,
            update: async (args) => {
              courseUpdateCount += 1;
              if (courseUpdateCount === 2) {
                throw new Error('simulated-published-version-connect-failure');
              }
              return repo.update(args);
            },
          };
        }
        return repo;
      };

      try {
        await assert.rejects(
          () =>
            app.documents('api::order.order').update({
              documentId: orderDoc.documentId,
              data: {
                orderStatus: 'پرداخت شده',
                paymentStatus: 'پرداخت شده',
              },
            }),
          /simulated-published-version-connect-failure/,
        );
      } finally {
        app.db.query = origQuery;
      }

      // Neither Draft nor Published should have the user connected (atomic rollback!)
      const linksAfterFail = await getCourseLinks(course.documentId);
      assert.deepEqual(linksAfterFail.draftUsers, []);
      assert.deepEqual(linksAfterFail.pubUsers, []);

      // Chapters should NOT have been merged
      const freshUser = await app.db.query('plugin::users-permissions.user').findOne({ where: { id: user.id } });
      assert.deepEqual(freshUser.enrolledChapters || [], []);

      // Order itself should NOT have been committed as paid (physicalStockMiddleware outer trx rolled back!)
      const orderAfterFail = await app.documents('api::order.order').findOne({ documentId: orderDoc.documentId });
      assert.equal(orderAfterFail.paymentStatus, 'pending_payment');
      assert.equal(orderAfterFail.orderStatus, 'pending');
    });

    await t.test('13. Legacy order delivery recovery grants paid order idempotently and refuses unpaid orders', async () => {
      const orderControllerFactory = require('../src/api/order/controllers/order');
      const orderDelivery = require('../src/api/order/services/order-delivery');
      const user = await createTestUser('recover');
      const course = await createPublishedCourse({
        title: 'RecoverCourse',
        price: 150,
        isChaptered: true,
        chapters: [{ title: 'RecCh1', price: 150 }],
      });

      const orderDoc = await app.documents('api::order.order').create({
        data: {
          fullName: 'Recover Buyer',
          address: 'Tehran Recover',
          postalCode: '1234567890',
          phone: '09120000088',
          email: user.email,
          totalPrice: 150,
          couponCode: 'COUPON_NO_TOUCH',
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              courseId: course.id,
              title: course.title,
              slug: course.slug,
              price: 150,
              quantity: 1,
            },
          ],
        },
      });

      // Helper to invoke controller action directly
      const controller = orderControllerFactory({ strapi: app });
      function makeCtx(id) {
        return {
          params: { id },
          state: { auth: { strategy: { name: 'api-token' } } },
          status: 200,
          body: null,
          send(payload) {
            this.body = payload;
            return payload;
          },
          forbidden(msg) {
            this.status = 403;
            this.body = { error: msg };
            return this.body;
          },
        };
      }

      // 1) Unpaid order MUST be refused with 409 ORDER_NOT_PAID
      const unpaidCtx = makeCtx(orderDoc.documentId);
      const unpaidRes = await controller.recoverDelivery(unpaidCtx);
      assert.equal(unpaidCtx.status, 409);
      assert.equal(unpaidRes.code, 'ORDER_NOT_PAID');
      const linksUnpaid = await getCourseLinks(course.documentId);
      assert.deepEqual(linksUnpaid.draftUsers, []);
      assert.deepEqual(linksUnpaid.pubUsers, []);

      // 2) Mark order paid directly via raw Knex (bypasses lifecycle hooks to simulate a historical paid order with missing access)
      await app.db.connection('orders').where({ id: orderDoc.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      const paidLinksBefore = await getCourseLinks(course.documentId);
      assert.deepEqual(paidLinksBefore.draftUsers, []);

      // 3) Recover delivery succeeds and connects Draft + Published + published chapters without touching coupon/financial fields
      const paidCtx = makeCtx(orderDoc.documentId);
      const paidRes = await controller.recoverDelivery(paidCtx);
      assert.equal(paidCtx.status, 200);
      assert.equal(paidRes.success, true);
      assert.equal(paidRes.deliveryStatus, 'delivered');
      assert.equal(paidRes.coursesConnected, 1);

      const paidLinksAfter = await getCourseLinks(course.documentId);
      assert.deepEqual(paidLinksAfter.draftUsers, [user.id]);
      assert.deepEqual(paidLinksAfter.pubUsers, [user.id]);

      const orderAfter = await app.db.query('api::order.order').findOne({ where: { id: orderDoc.id } });
      assert.equal(orderAfter.couponCode, 'COUPON_NO_TOUCH');
      assert.equal(Number(orderAfter.totalPrice), 150);

      // 4) Second recovery call is idempotent
      const replayOutcome = await orderDelivery.syncUserPurchases(orderDoc.documentId);
      assert.equal(replayOutcome.isPaid, true);
      assert.equal(replayOutcome.coursesConnected, 1);
      const linksReplay = await getCourseLinks(course.documentId);
      assert.deepEqual(linksReplay.draftUsers, [user.id]);
      assert.deepEqual(linksReplay.pubUsers, [user.id]);
    });

    await t.test('Legacy concurrent chapter orders preserve both chapter lists without granting full course', async () => {
      const user = await createTestUser('legacychapters');
      const course = await createPublishedCourse({
        title: 'LegacyChapterRace',
        isChaptered: true,
        chapters: [{ title: 'Existing', price: 100 }, { title: 'First', price: 100 }, { title: 'Second', price: 100 }],
      });
      const [existing, first, second] = course.chapters;
      const userRepo = app.db.query('plugin::users-permissions.user');
      await userRepo.update({
        where: { id: user.id },
        data: {
          enrolledChapters: [existing.id],
          enrolledChapterIntegrationIds: [existing.integrationId.toLowerCase()],
        },
      });
      const orders = [];
      for (const chapter of [first, second]) {
        orders.push(await app.documents('api::order.order').create({
          data: {
            fullName: 'Test Buyer',
            address: 'Tehran Test Address',
            postalCode: '1234567890',
            phone: '09120000099',
            email: user.email,
            totalPrice: 100,
            orderStatus: 'در انتظار',
            paymentStatus: 'در انتظار پرداخت',
            user: user.documentId,
            items: [{
              __component: 'order.course-order-item',
              courseId: course.id,
              chapterId: chapter.id,
              chapterIntegrationId: chapter.integrationId,
              title: chapter.title,
              slug: course.slug,
              price: 100,
            }],
          },
        }));
      }
      const pay = (order) => app.documents('api::order.order').update({
        documentId: order.documentId,
        data: { orderStatus: 'پرداخت شده', paymentStatus: 'پرداخت شده' },
      });
      await Promise.all(orders.map(pay));

      const assertAccess = async () => {
        const fresh = await userRepo.findOne({ where: { id: user.id } });
        assert.deepEqual([...fresh.enrolledChapters].sort((a, b) => a - b),
          [existing.id, first.id, second.id].sort((a, b) => a - b));
        assert.deepEqual([...fresh.enrolledChapterIntegrationIds].sort(),
          [existing, first, second].map((chapter) => chapter.integrationId.toLowerCase()).sort());
        const links = await getCourseLinks(course.documentId);
        assert.deepEqual(links.draftUsers, []);
        assert.deepEqual(links.pubUsers, []);
        for (const order of orders) {
          const saved = await app.documents('api::order.order').findOne({ documentId: order.documentId });
          assert.equal(saved.paymentStatus, 'paid');
          assert.equal(Number(saved.totalPrice), 100);
        }
      };
      await assertAccess();
      for (const order of [...orders].reverse()) await pay(order);
      await assertAccess();
    });

    await t.test('14. Numeric ID and documentId confirmPurchase serialize on the same canonical locks', async () => {
      const userA = await createTestUser('numlockA');
      const userB = await createTestUser('numlockB');
      const course = await createPublishedCourse({ title: 'NumLockCourse' });

      const lockLog = [];
      const origTx = app.db.transaction.bind(app.db);
      app.db.transaction = (cb) => {
        if (typeof cb !== 'function') {
          return origTx();
        }
        return origTx(async ({ trx }) => {
          const proxiedTrx = new Proxy(trx, {
            get(target, prop, receiver) {
              if (prop === 'raw') {
                return (sql, bindings) => {
                  if (typeof sql === 'string' && sql.includes('pg_advisory_xact_lock')) {
                    lockLog.push({ sql, bindings });
                  }
                  return target.raw(sql, bindings);
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return cb({ trx: proxiedTrx });
        });
      };

      try {
        const [resNum, resDoc] = await Promise.all([
          confirmPurchase(
            {
              purchaseId: randomUUID(),
              strapiUserId: String(userA.id),
              courseId: String(course.id),
            },
            { strapiInstance: app },
          ),
          confirmPurchase(
            {
              purchaseId: randomUUID(),
              strapiUserId: userB.documentId,
              courseId: course.documentId,
            },
            { strapiInstance: app },
          ),
        ]);
        assert.equal(resNum.httpStatus, 200);
        assert.equal(resDoc.httpStatus, 200);
      } finally {
        app.db.transaction = origTx;
      }

      const courseLockArgs = lockLog
        .filter((l) => Array.isArray(l.bindings) && l.bindings[0] === 1869767799)
        .map((l) => l.bindings[1]);
      assert.ok(courseLockArgs.length >= 2);
      for (const arg of courseLockArgs) {
        assert.equal(arg, course.documentId, `Expected canonical course documentId lock key, got ${arg}`);
      }

      const links = await getCourseLinks(course.documentId);
      const expected = [Number(userA.id), Number(userB.id)].sort((a, b) => a - b);
      assert.deepEqual(links.draftUsers, expected);
      assert.deepEqual(links.pubUsers, expected);
    });

    await t.test('15. Concurrent purchase with publish, unpublish, discardDraft, and update(published) completes deadlock-free', async () => {
      const user = await createTestUser('lockall');
      const course = await createPublishedCourse({ title: 'LockAllCourse' });

      // Update draft so discardDraft has something to discard
      await app.documents('api::course.course').update({
        documentId: course.documentId,
        data: { title: 'LockAllCourse Draft Edit' },
      });

      const [purchaseRes] = await Promise.all([
        confirmPurchase(
          { purchaseId: randomUUID(), buyerExternalUserId: user.documentId, item: { type: 'Course', externalId: course.documentId } },
          { strapiInstance: app },
        ),
        app.documents('api::course.course').discardDraft({ documentId: course.documentId }),
        app.documents('api::course.course').update({
          documentId: course.documentId,
          status: 'published',
          data: { title: 'LockAllCourse Implicit Pub' },
        }),
      ]);

      assert.equal(purchaseRes.httpStatus, 200);
      const links = await getCourseLinks(course.documentId);
      assert.deepEqual(links.draftUsers, [user.id]);
      assert.deepEqual(links.pubUsers, [user.id]);

      // Unpublish concurrently with a second buyer purchase (deadlock-free)
      const user2 = await createTestUser('lockunpub');
      await Promise.all([
        confirmPurchase(
          { purchaseId: randomUUID(), buyerExternalUserId: user2.documentId, item: { type: 'Course', externalId: course.documentId } },
          { strapiInstance: app },
        ),
        app.documents('api::course.course').unpublish({ documentId: course.documentId }),
      ]);

      const afterUnpub = await getCourseLinks(course.documentId);
      assert.ok(afterUnpub.draftUsers.includes(user.id));
      assert.ok(afterUnpub.draftUsers.includes(user2.id));
    });

    await t.test('16. Real PostgreSQL 23505 rolls back failed delivery artifacts and never queries aborted trx', async () => {
      const winner = await createTestUser('win23505');
      const loser = await createTestUser('lose23505');
      const course = await createPublishedCourse({
        title: 'Unique23505Course',
        price: 100,
        isChaptered: true,
        chapters: [{ title: 'UCh1', price: 100 }],
      });
      const purchaseId = randomUUID();

      // Strapi 5 does not auto-create a DB-level UNIQUE index for schema `unique: true`.
      // Create one temporarily inside this test to exercise a genuine PostgreSQL 23505 error.
      const tempIdx = 'tmp_byemoney_purchase_logs_purchase_id_uidx';
      await app.db.connection.raw(`CREATE UNIQUE INDEX "${tempIdx}" ON "byemoney_purchase_logs" ("purchase_id")`);

      try {
        // Seed winning purchase log committed by winner
        await app.db.query('api::byemoney-purchase-log.byemoney-purchase-log').create({
          data: {
            purchaseId,
            strapiUserId: winner.documentId,
            courseId: course.documentId,
            itemType: 'course',
            status: 'processed',
          },
        });

        // Force the pre-check findOne to miss once so execution reaches insert and hits REAL PG 23505!
        const origQuery = app.db.query.bind(app.db);
        let logFindCount = 0;
        app.db.query = (uid) => {
          const repo = origQuery(uid);
          if (uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
            return {
              ...repo,
              findOne: async (args) => {
                logFindCount += 1;
                if (logFindCount === 1) {
                  return null;
                }
                return repo.findOne(args);
              },
            };
          }
          return repo;
        };

        let conflictRes;
        try {
          conflictRes = await confirmPurchase(
            { purchaseId, buyerExternalUserId: loser.documentId, item: { type: 'Course', externalId: course.documentId } },
            { strapiInstance: app },
          );
        } finally {
          app.db.query = origQuery;
        }

        // Should cleanly return 409 conflict (NOT 25P02 aborted transaction error!)
        assert.equal(
          conflictRes.httpStatus,
          409,
          `Expected 409 conflict, got ${conflictRes.httpStatus}: ${JSON.stringify(conflictRes.response)}`,
        );
        assert.equal(conflictRes.response.status, 'conflict');

        // Loser's Draft & Published course access AND chapter merge MUST be rolled back!
        const links = await getCourseLinks(course.documentId);
        assert.deepEqual(links.draftUsers, []);
        assert.deepEqual(links.pubUsers, []);
        const loserFresh = await app.db.query('plugin::users-permissions.user').findOne({ where: { id: loser.id } });
        assert.deepEqual(loserFresh.enrolledChapters || [], []);

        // Replay case: same user/course hits REAL PG 23505 -> returns 200 already_granted cleanly
        logFindCount = 0;
        app.db.query = (uid) => {
          const repo = origQuery(uid);
          if (uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
            return {
              ...repo,
              findOne: async (args) => {
                logFindCount += 1;
                if (logFindCount === 1) {
                  return null;
                }
                return repo.findOne(args);
              },
            };
          }
          return repo;
        };

        let replayRes;
        try {
          replayRes = await confirmPurchase(
            { purchaseId, buyerExternalUserId: winner.documentId, item: { type: 'Course', externalId: course.documentId } },
            { strapiInstance: app },
          );
        } finally {
          app.db.query = origQuery;
        }

        assert.equal(replayRes.httpStatus, 200);
        assert.equal(replayRes.response.status, 'already_granted');
        // Because transaction rolled back, no new access row was committed by the 23505 race attempt
        const linksAfterReplay = await getCourseLinks(course.documentId);
        assert.deepEqual(linksAfterReplay.draftUsers, []);
        assert.deepEqual(linksAfterReplay.pubUsers, []);
      } finally {
        await app.db.connection.raw(`DROP INDEX IF EXISTS "${tempIdx}"`);
      }
    });

    await t.test('17. Missing course, multi-course partial failure, invalid course item, and concurrent course disappearance fail explicitly without partial access', async () => {
      const orderControllerFactory = require('../src/api/order/controllers/order');
      const orderDelivery = require('../src/api/order/services/order-delivery');
      const controller = orderControllerFactory({ strapi: app });
      const user = await createTestUser('missingc');
      const existingCourse = await createPublishedCourse({ title: 'ExistingCourse', price: 100 });

      function makeCtx(id) {
        return {
          params: { id },
          state: { auth: { strategy: { name: 'api-token' } } },
          status: 200,
          body: null,
          send(payload) {
            this.body = payload;
            return payload;
          },
          forbidden(msg) {
            this.status = 403;
            this.body = { error: msg };
            return this.body;
          },
        };
      }

      // 1) Multi-course order where 1 course exists and 1 course does not exist -> 404 COURSE_NOT_FOUND, zero partial access
      const multiOrder = await app.documents('api::order.order').create({
        data: {
          fullName: 'Multi Missing',
          address: 'Tehran',
          postalCode: '1234567890',
          phone: '09120000077',
          email: user.email,
          totalPrice: 200,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              courseId: existingCourse.id,
              title: existingCourse.title,
              slug: existingCourse.slug,
              price: 100,
              quantity: 1,
            },
            {
              __component: 'order.course-order-item',
              courseId: 99999999,
              title: 'Ghost Course',
              slug: 'ghost-course-does-not-exist',
              price: 100,
              quantity: 1,
            },
          ],
        },
      });
      await app.db.connection('orders').where({ id: multiOrder.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      const multiCtx = makeCtx(multiOrder.documentId);
      const multiRes = await controller.recoverDelivery(multiCtx);
      assert.equal(multiCtx.status, 404);
      assert.equal(multiRes.success, false);
      assert.equal(multiRes.code, 'COURSE_NOT_FOUND');

      const linksAfterMulti = await getCourseLinks(existingCourse.documentId);
      assert.deepEqual(linksAfterMulti.draftUsers, []);
      assert.deepEqual(linksAfterMulti.pubUsers, []);

      // 2) Invalid course item (neither courseId/slug nor chapterId/chapterIntegrationId) -> 422 INVALID_COURSE_ITEM
      const invalidOrder = await app.documents('api::order.order').create({
        data: {
          fullName: 'Invalid Item',
          address: 'Tehran',
          postalCode: '1234567890',
          phone: '09120000076',
          email: user.email,
          totalPrice: 100,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              title: 'Corrupt Item',
              price: 100,
              quantity: 1,
            },
          ],
        },
      });
      await app.db.connection('orders').where({ id: invalidOrder.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      const invalidCtx = makeCtx(invalidOrder.documentId);
      const invalidRes = await controller.recoverDelivery(invalidCtx);
      assert.equal(invalidCtx.status, 422);
      assert.equal(invalidRes.success, false);
      assert.equal(invalidRes.code, 'INVALID_COURSE_ITEM');

      // 3) Concurrent disappearance of 2nd course after lock -> rolls back 1st course access too!
      const secondCourse = await createPublishedCourse({ title: 'DisappearingCourse', price: 100 });
      const raceOrder = await app.documents('api::order.order').create({
        data: {
          fullName: 'Race Disappear',
          address: 'Tehran',
          postalCode: '1234567890',
          phone: '09120000075',
          email: user.email,
          totalPrice: 200,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              courseId: existingCourse.id,
              title: existingCourse.title,
              slug: existingCourse.slug,
              price: 100,
              quantity: 1,
            },
            {
              __component: 'order.course-order-item',
              courseId: secondCourse.id,
              title: secondCourse.title,
              slug: secondCourse.slug,
              price: 100,
              quantity: 1,
            },
          ],
        },
      });
      await app.db.connection('orders').where({ id: raceOrder.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      // Simulate secondCourse disappearing right when grantFullCourseAccess runs
      const origQuery = app.db.query.bind(app.db);
      let resolvedPhaseDone = false;
      app.db.query = (uid) => {
        const repo = origQuery(uid);
        if (uid === 'api::course.course') {
          return {
            ...repo,
            findMany: async (args) => {
              if (args?.where?.documentId === secondCourse.documentId && resolvedPhaseDone) {
                return [];
              }
              return repo.findMany(args);
            },
            findOne: async (args) => {
              if (Number(args?.where?.id) === Number(secondCourse.id) && resolvedPhaseDone) {
                return null;
              }
              return repo.findOne(args);
            },
          };
        }
        if (uid === 'plugin::users-permissions.user') {
          return {
            ...repo,
            findOne: async (args) => {
              resolvedPhaseDone = true;
              return repo.findOne(args);
            },
          };
        }
        return repo;
      };

      try {
        await assert.rejects(
          () => orderDelivery.syncUserPurchases(raceOrder.documentId),
          (err) => err.deliveryCode === 'COURSE_NOT_FOUND' && err.status === 404,
        );
      } finally {
        app.db.query = origQuery;
      }

      const linksAfterDisappear = await getCourseLinks(existingCourse.documentId);
      assert.deepEqual(linksAfterDisappear.draftUsers, []);
      assert.deepEqual(linksAfterDisappear.pubUsers, []);
    });

    await t.test('18. Missing order user and concurrent user deletion return ORDER_USER_NOT_FOUND instead of ORDER_NOT_PAID or false success', async () => {
      const orderControllerFactory = require('../src/api/order/controllers/order');
      const orderDelivery = require('../src/api/order/services/order-delivery');
      const controller = orderControllerFactory({ strapi: app });
      const course = await createPublishedCourse({ title: 'NoUserCourse', price: 100 });

      function makeCtx(id) {
        return {
          params: { id },
          state: { auth: { strategy: { name: 'api-token' } } },
          status: 200,
          body: null,
          send(payload) {
            this.body = payload;
            return payload;
          },
          forbidden(msg) {
            this.status = 403;
            this.body = { error: msg };
            return this.body;
          },
        };
      }

      // 1) Paid order with no user relation -> 422 ORDER_USER_NOT_FOUND (NOT 409 ORDER_NOT_PAID)
      const orphanOrder = await app.documents('api::order.order').create({
        data: {
          fullName: 'Orphan Buyer',
          address: 'Tehran',
          postalCode: '1234567890',
          phone: '09120000074',
          email: 'orphan@example.com',
          totalPrice: 100,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          items: [
            {
              __component: 'order.course-order-item',
              courseId: course.id,
              title: course.title,
              slug: course.slug,
              price: 100,
              quantity: 1,
            },
          ],
        },
      });
      await app.db.connection('orders').where({ id: orphanOrder.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      const orphanCtx = makeCtx(orphanOrder.documentId);
      const orphanRes = await controller.recoverDelivery(orphanCtx);
      assert.equal(orphanCtx.status, 422);
      assert.equal(orphanRes.success, false);
      assert.equal(orphanRes.code, 'ORDER_USER_NOT_FOUND');

      const linksAfterOrphan = await getCourseLinks(course.documentId);
      assert.deepEqual(linksAfterOrphan.draftUsers, []);
      assert.deepEqual(linksAfterOrphan.pubUsers, []);

      // 2) Concurrent user disappearance after loadOrderForSync -> 422 ORDER_USER_NOT_FOUND
      const user = await createTestUser('vanishuser');
      const vanishOrder = await app.documents('api::order.order').create({
        data: {
          fullName: 'Vanish Buyer',
          address: 'Tehran',
          postalCode: '1234567890',
          phone: '09120000073',
          email: user.email,
          totalPrice: 100,
          orderStatus: 'در انتظار',
          paymentStatus: 'در انتظار پرداخت',
          user: user.documentId,
          items: [
            {
              __component: 'order.course-order-item',
              courseId: course.id,
              title: course.title,
              slug: course.slug,
              price: 100,
              quantity: 1,
            },
          ],
        },
      });
      await app.db.connection('orders').where({ id: vanishOrder.id }).update({
        order_status: 'paid',
        payment_status: 'paid',
      });

      const origQuery = app.db.query.bind(app.db);
      app.db.query = (uid) => {
        const repo = origQuery(uid);
        if (uid === 'plugin::users-permissions.user') {
          return {
            ...repo,
            findOne: async () => null,
          };
        }
        return repo;
      };

      try {
        await assert.rejects(
          () => orderDelivery.syncUserPurchases(vanishOrder.documentId),
          (err) => err.deliveryCode === 'ORDER_USER_NOT_FOUND' && err.status === 422,
        );
      } finally {
        app.db.query = origQuery;
      }

      const linksAfterVanish = await getCourseLinks(course.documentId);
      assert.deepEqual(linksAfterVanish.draftUsers, []);
      assert.deepEqual(linksAfterVanish.pubUsers, []);
    });

    await t.test('19. Telegram SMS runs strictly after outer commit, never on rollback, never rolls back access on SMS error, and skips duplicates without re-triggering afterUpdate', async () => {
      const smsService = require('../src/services/smsService');
      const orderDelivery = require('../src/api/order/services/order-delivery');
      const origSendSms = smsService.sendCourseTelegramLinkSms;
      const sentCalls = [];
      let shouldFailSms = false;

      smsService.sendCourseTelegramLinkSms = async (phone, payload) => {
        if (shouldFailSms) {
          throw new Error('simulated-sms-gateway-error');
        }
        sentCalls.push({ phone, payload });
        return { ok: true };
      };

      try {
        const user = await createTestUser('smstest');
        const suffix = randomUUID().slice(0, 8);
        const courseDoc = await app.documents('api::course.course').create({
          data: {
            title: `SmsCourse ${suffix}`,
            slug: `sms-course-${suffix}`,
            price: 120,
            telegramLink: 'https://t.me/testgroup',
          },
        });
        await app.documents('api::course.course').publish({ documentId: courseDoc.documentId });
        const course = await app.documents('api::course.course').findOne({
          documentId: courseDoc.documentId,
          status: 'published',
        });

        const orderDoc = await app.documents('api::order.order').create({
          data: {
            fullName: 'SMS Buyer',
            address: 'Tehran',
            postalCode: '1234567890',
            phone: '09351234567',
            email: user.email,
            totalPrice: 120,
            orderStatus: 'در انتظار',
            paymentStatus: 'در انتظار پرداخت',
            user: user.documentId,
            items: [
              {
                __component: 'order.course-order-item',
                courseId: course.id,
                title: course.title,
                slug: course.slug,
                price: 120,
                quantity: 1,
              },
            ],
          },
        });

        // 1) Outer transaction rollback -> ZERO SMS sent, ZERO tag written!
        await assert.rejects(
          () =>
            app.db.transaction(async () => {
              await app.db.connection('orders').where({ id: orderDoc.id }).update({
                order_status: 'paid',
                payment_status: 'paid',
              });
              await orderDelivery.syncUserPurchases(orderDoc.documentId);
              throw new Error('outer-tx-rollback-after-sync');
            }),
          /outer-tx-rollback-after-sync/,
        );

        await new Promise((r) => setTimeout(r, 80));
        assert.equal(sentCalls.length, 0, 'SMS MUST NOT be sent when outer transaction rolls back');
        const orderAfterRollback = await app.db.query('api::order.order').findOne({ where: { id: orderDoc.id } });
        assert.ok(!(orderAfterRollback.notes || '').includes('[TELEGRAM_SMS_SENT:'));

        // 2) SMS failure does NOT roll back granted course access
        await app.db.connection('orders').where({ id: orderDoc.id }).update({
          order_status: 'paid',
          payment_status: 'paid',
        });
        shouldFailSms = true;
        const outcomeFailSms = await orderDelivery.syncUserPurchases(orderDoc.documentId);
        assert.equal(outcomeFailSms.coursesConnected, 1);
        const linksAfterSmsFail = await getCourseLinks(course.documentId);
        assert.deepEqual(linksAfterSmsFail.draftUsers, [user.id]);
        assert.deepEqual(linksAfterSmsFail.pubUsers, [user.id]);
        const orderAfterSmsFail = await app.db.query('api::order.order').findOne({ where: { id: orderDoc.id } });
        assert.ok(!(orderAfterSmsFail.notes || '').includes('[TELEGRAM_SMS_SENT:'));

        // 3) Succeeding SMS sends once after commit and saves tag; replay does not send duplicate
        shouldFailSms = false;
        await orderDelivery.syncUserPurchases(orderDoc.documentId);
        assert.equal(sentCalls.length, 1);
        const orderAfterSmsOk = await app.db.query('api::order.order').findOne({ where: { id: orderDoc.id } });
        assert.ok((orderAfterSmsOk.notes || '').includes(`[TELEGRAM_SMS_SENT:${course.id}]`));

        await orderDelivery.syncUserPurchases(orderDoc.documentId);
        assert.equal(sentCalls.length, 1, 'Duplicate Telegram SMS MUST be skipped');
      } finally {
        smsService.sendCourseTelegramLinkSms = origSendSms;
      }
    });

    await t.test('20. Real Strapi api-token strategy rejects read-only and scoped-out custom tokens on recover-delivery route', async () => {
      const apiTokenStrategy = require(path.resolve(
        backendDir,
        'node_modules/@strapi/admin/dist/server/server/src/strategies/api-token.js',
      ));
      const customOrderRoutes = require('../src/api/order/routes/01-custom-order').routes;
      const recoverRoute = customOrderRoutes.find((r) => r.path === '/orders/:id/recover-delivery');
      assert.ok(recoverRoute);
      assert.deepEqual(recoverRoute.config.auth.scope, ['api::order.order.update']);

      // 1) Read-only token -> ForbiddenError
      assert.throws(
        () =>
          apiTokenStrategy.verify(
            { credentials: { type: 'read-only', expiresAt: null } },
            recoverRoute.config.auth,
          ),
        (err) => err.name === 'ForbiddenError',
      );

      // 2) Custom token without api::order.order.update -> ForbiddenError
      const readOnlyAbility = await app.contentAPI.permissions.engine.generateAbility([
        { action: 'api::order.order.find' },
      ]);
      assert.throws(
        () =>
          apiTokenStrategy.verify(
            { credentials: { type: 'custom', expiresAt: null }, ability: readOnlyAbility },
            recoverRoute.config.auth,
          ),
        (err) => err.name === 'ForbiddenError',
      );

      // 3) Custom token WITH api::order.order.update -> allowed
      const updateAbility = await app.contentAPI.permissions.engine.generateAbility([
        { action: 'api::order.order.update' },
      ]);
      assert.doesNotThrow(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'custom', expiresAt: null }, ability: updateAbility },
          recoverRoute.config.auth,
        ),
      );

      // 4) Full-access token -> allowed
      assert.doesNotThrow(() =>
        apiTokenStrategy.verify(
          { credentials: { type: 'full-access', expiresAt: null } },
          recoverRoute.config.auth,
        ),
      );
    });
  } finally {
    await app.destroy();
    delete global.strapi;
    process.chdir(prevCwd);
    await dropTestDatabase();
  }
});
