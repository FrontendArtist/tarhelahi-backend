'use strict';
// این مجموعه با node --test اجرا می‌شود؛ مجموعه‌های Jest مستقل‌اند.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const knexFactory = require('knex');
const couponFactory = require('../src/api/coupon/services/coupon');
const service = require('../src/services/byeMoneyCartService');

test('رزرو و تحویل سبد روی PostgreSQL مستقل', { skip: process.env.BYEMONEY_CART_PG_TESTS !== '1' }, async t => {
  const local = require('dotenv').config({ quiet: true }).parsed || {};
  const config = { ...local, ...process.env };
  const knex = knexFactory({ client: 'pg', connection: { host: config.DATABASE_HOST || '127.0.0.1',
    port: Number(config.DATABASE_PORT || 5432), database: config.DATABASE_NAME || 'tarhelahi_db',
    user: config.DATABASE_USERNAME || 'postgres', password: config.DATABASE_PASSWORD || '123456' }, pool: { min: 0, max: 8 } });
  const schema = 'cart_test_' + randomUUID().replaceAll('-', '');
  const storage = new AsyncLocalStorage();
  const table = name => (storage.getStore() || knex)(`${schema}.${name}`);
  const names = { 'api::byemoney-cart.byemoney-cart': 'carts', 'api::course.course': 'courses',
    'plugin::users-permissions.user': 'users', 'api::byemoney-purchase-log.byemoney-purchase-log': 'logs',
    'api::order.order': 'orders' };
  const matchValue = (actual, expected) => {
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('$notNull' in expected) return expected.$notNull ? actual != null : actual == null;
      if ('$in' in expected) return Array.isArray(expected.$in) && expected.$in.includes(actual);
      if (actual && typeof actual === 'object') {
        return Object.entries(expected).every(([k, v]) => matchValue(actual[k], v));
      }
      return 'id' in expected && Object.keys(expected).length === 1 && actual === expected.id;
    }
    return actual === expected;
  };
  const match = (item, where) => !where || Object.entries(where).every(([key, value]) =>
    key === '$or' ? Array.isArray(value) && value.some(clause => match(item, clause)) :
    key === 'chapters' ? (item.chapters || []).some(chapter => chapter.integrationId === value.integrationId) :
    matchValue(item[key], value));
  let couponService;
  const strapi = {
    contentType: () => ({}),
    documents: uid => ({ findMany: async () => (await table('coupons').select()).map(row => ({
      id: row.id, documentId: 'coupon', code: row.code, usedCount: row.used_count, maxUsage: 1, isActive: true,
      discountType: 'percentage', discountValue: 10, appliesToAllCourses: true,
    })), findOne: async ({ documentId }) => {
      const rows = await table(names[uid]).select();
      return rows.map(row => ({ ...row.payload, id: row.id })).find(row => row.documentId === documentId && row.publishedAt);
    } }),
    service: () => couponService,
    db: {
      metadata: { get: () => ({ tableName: `${schema}.coupons`, attributes: { code: { columnName: 'code' } } }) },
      transaction: fn => storage.getStore() ? fn({ trx: storage.getStore() }) : knex.transaction(trx => storage.run(trx, () => fn({ trx }))),
      query: uid => uid === 'api::coupon.coupon' ? {
        findMany: async ({ where }) => (await table('coupons').whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi])).map(row => ({
          id: row.id, code: row.code, usedCount: row.used_count, maxUsage: 1, isActive: true,
        })),
        update: ({ where, data }) => table('coupons').where(where).update({ used_count: data.usedCount }),
      } : {
        findMany: async ({ where }) => (await table(names[uid]).select())
          .map(row => ({ ...row.payload, id: row.id })).filter(row => match(row, where)),
        findOne: async ({ where, populate }) => {
          const result = (await table(names[uid]).select()).map(row => ({ ...row.payload, id: row.id })).find(row => match(row, where));
          if (result && uid === 'plugin::users-permissions.user' && populate?.includes('courses')) {
            const courses = (await table('courses').select()).map(row => ({ ...row.payload, id: row.id }));
            result.courses = (result.courses || []).map(course => typeof course === 'object' ? course : courses.find(row => row.id === course));
          }
          return result;
        },
        create: async ({ data }) => {
          const [row] = await table(names[uid]).insert({ payload: data,
            ...(uid.includes('byemoney-cart') ? { cart_id: data.cartId } : {}),
            ...(uid.includes('purchase-log') ? { purchase_id: data.purchaseId } : {}),
          }).returning('*');
          return { ...row.payload, id: row.id };
        },
        update: async ({ where, data }) => {
          if (uid === 'api::course.course' && data?.users_permissions_users && typeof data.users_permissions_users === 'object' && !Array.isArray(data.users_permissions_users)) {
            const { users_permissions_users: relationOp, ...restData } = data;
            const courseRow = await table('courses').where({ id: where.id }).forUpdate().first();
            if (!courseRow) return null;
            const currentUsers = Array.isArray(courseRow.payload.users_permissions_users)
              ? courseRow.payload.users_permissions_users
              : [];
            const connectIds = Array.isArray(relationOp.connect)
              ? relationOp.connect.map(entry => (entry && typeof entry === 'object' ? entry.id : entry)).filter(id => id != null)
              : [];
            const mergedUsers = [...new Set([...currentUsers, ...connectIds])];
            const nextCoursePayload = { ...courseRow.payload, ...restData, users_permissions_users: mergedUsers };
            const [updatedCourse] = await table('courses')
              .where({ id: where.id })
              .update({ payload: JSON.stringify(nextCoursePayload) })
              .returning('*');
            for (const userId of connectIds) {
              const userRow = await table('users').where({ id: userId }).forUpdate().first();
              if (userRow) {
                const currentCourses = Array.isArray(userRow.payload.courses) ? userRow.payload.courses : [];
                const mergedCourses = [...new Set([...currentCourses, where.id])];
                const nextUserPayload = { ...userRow.payload, courses: mergedCourses };
                await table('users')
                  .where({ id: userId })
                  .update({ payload: JSON.stringify(nextUserPayload) });
              }
            }
            return { ...updatedCourse.payload, id: updatedCourse.id };
          }
          const [row] = await table(names[uid]).where({ id: where.id }).update({ payload: knex.raw('payload || ?::jsonb', [JSON.stringify(data)]) }).returning('*');
          return { ...row.payload, id: row.id };
        },
      },
    },
  };
  couponService = couponFactory({ strapi });
  const input = () => ({ cartId: randomUUID(), buyerExternalUserId: 'user-a', externalCourseIds: ['course-b', 'course-a'], couponCode: 'OFF' });
  const reset = async () => {
    for (const name of ['carts', 'coupons', 'courses', 'users', 'logs', 'orders']) await table(name).delete();
    await table('coupons').insert({ code: 'OFF', used_count: 0 });
    await table('users').insert([{ payload: { documentId: 'user-a', confirmed: true, blocked: false, courses: [] } },
      { payload: { documentId: 'user-b', confirmed: true, blocked: false, courses: [] } }]);
    await table('courses').insert(['a', 'b'].map(id => ({ payload: { documentId: `course-${id}`, price: 105,
      title: `دوره ${id}`, slug: id, publishedAt: new Date().toISOString(), chapters: [], users_permissions_users: [] } })));
  };
  try {
    await knex.raw('CREATE SCHEMA ??', [schema]);
    for (const name of ['carts', 'courses', 'users', 'logs', 'orders']) await knex.schema.withSchema(schema).createTable(name, b => {
      b.increments('id'); b.jsonb('payload');
      if (name === 'carts') b.string('cart_id').unique();
      if (name === 'logs') b.string('purchase_id').unique();
    });
    await knex.schema.withSchema(schema).createTable('coupons', b => { b.increments('id'); b.string('code'); b.integer('used_count'); });
    const stripSupplyCost = items => items.map(({ unitSupplyCostAmount, unitSupplyCostCurrency, ...rest }) => rest);
    const assertSupplyCostContract = (previewItems, preparedItems) => {
      for (const item of previewItems) {
        assert.equal(Object.hasOwn(item, 'unitSupplyCostAmount'), false);
        assert.equal(Object.hasOwn(item, 'unitSupplyCostCurrency'), false);
      }
      for (const item of preparedItems) {
        assert.equal(Object.hasOwn(item, 'unitSupplyCostAmount'), true);
        assert.equal(Object.hasOwn(item, 'unitSupplyCostCurrency'), true);
        assert.equal(item.unitSupplyCostAmount, null);
        assert.equal(item.unitSupplyCostCurrency, null);
      }
      assert.deepEqual(stripSupplyCost(preparedItems), previewItems);
    };
    await t.test('پیش‌نمایش مکرر رکورد یا رزرو ایجاد نمی‌کند و پرداخت همان قیمت را تثبیت می‌کند', async () => {
      await reset(); const request = input();
      const previews = await Promise.all(Array.from({ length: 5 }, () => service.preview(strapi, request)));
      for (const quote of previews) {
        assert.equal(quote.priceInNoor, 189);
        for (const item of quote.courses) {
          assert.equal(Object.hasOwn(item, 'unitSupplyCostAmount'), false);
          assert.equal(Object.hasOwn(item, 'unitSupplyCostCurrency'), false);
        }
      }
      assert.equal((await table('carts').select()).length, 0);
      assert.equal((await table('coupons').first()).used_count, 0);
      const reserved = await service.prepare(strapi, request);
      assertSupplyCostContract(previews[0].courses, reserved.items);
      assert.equal((await table('carts').select()).length, 1);
      assert.equal((await table('coupons').first()).used_count, 1);

      const chapterId = randomUUID();
      await table('courses').whereRaw("payload->>'documentId' = 'course-a'").update({
        payload: knex.raw('payload || ?::jsonb', [JSON.stringify({ isChaptered: true,
          chapters: [{ id: 201, integrationId: chapterId, title: 'فصل ۱', price: 105 }] })]),
      });
      const chapterRequest = { ...input(), couponCode: null, externalCourseIds: [chapterId] };
      const chapterPreview = await service.preview(strapi, chapterRequest);
      const chapterReserved = await service.prepare(strapi, chapterRequest);
      assertSupplyCostContract(chapterPreview.courses, chapterReserved.items);
    });
    await t.test('تکرار و رقابت همان سبد فقط یک رزرو می‌سازند و قیمت ۱۸۹ ثابت می‌ماند', async () => {
      await reset(); const request = input();
      const results = await Promise.all(Array.from({ length: 5 }, () => service.prepare(strapi, request)));
      for (const quote of results) assert.equal(quote.items.reduce((sum, row) => sum + row.priceInNoor, 0), 189);
      assert.equal((await table('carts').select()).length, 1);
      assert.equal((await table('coupons').first()).used_count, 1);
      await table('courses').update({ payload: knex.raw("payload || '{\"price\":999}'::jsonb") });
      assert.deepEqual(await service.prepare(strapi, request), results[0]);
    });
    await t.test('قیمت رزرو قبلی ثابت و قیمت سبد جایگزین پس از آزادسازی به‌روز است', async () => {
      await reset();
      const previous = input();
      const frozen = await service.prepare(strapi, previous);
      await table('courses').update({ payload: knex.raw("jsonb_set(payload, '{price}', '205'::jsonb)") });
      await service.transition(strapi, previous, 'check');
      assert.deepEqual(await service.prepare(strapi, previous), frozen);
      await service.transition(strapi, previous, 'release');
      const fresh = await service.prepare(strapi, { ...previous, cartId: randomUUID() });
      assert.equal(fresh.items.reduce((sum, item) => sum + item.priceInNoor, 0), 369);
      assert.equal(Number((await table('coupons').first()).used_count), 1);
    });
    await t.test('حذف انتشار دوره، بررسی پیش از خرید سبد آماده را رد می‌کند', async () => {
      await reset();
      const cart = input();
      await service.prepare(strapi, cart);
      await table('courses').update({ payload: knex.raw("jsonb_set(payload, '{publishedAt}', 'null'::jsonb)") });
      await assert.rejects(service.transition(strapi, cart, 'check'), error => error.status === 409);
      assert.equal(await table('logs').count('* as count').first().then(row => Number(row.count)), 0);
    });
    await t.test('آخرین ظرفیت کوپن میان دو سبد فقط به یکی می‌رسد و آزادسازی تکراری یک بار است', async () => {
      await reset(); const first = input(); const second = { ...input(), buyerExternalUserId: 'user-b' };
      const results = await Promise.allSettled([service.prepare(strapi, first), service.prepare(strapi, second)]);
      assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
      const winner = results[0].status === 'fulfilled' ? first : second;
      await service.transition(strapi, winner, 'release'); await service.transition(strapi, winner, 'release');
      assert.equal((await table('coupons').first()).used_count, 0);
      await assert.rejects(service.prepare(strapi, winner));
    });
    await t.test('تحویل تمام دوره‌ها و کوپن در تکرار و رقابت یک بار نهایی می‌شوند', async () => {
      await reset();
      const courseABefore = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      const courseBBefore = await table('courses').whereRaw("payload->>'documentId' = 'course-b'").first();
      const userABefore = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      const userBBefore = await table('users').whereRaw("payload->>'documentId' = 'user-b'").first();
      await strapi.db.query('api::course.course').update({
        where: { id: courseABefore.id },
        data: { users_permissions_users: { connect: [userBBefore.id] } },
      });
      const request = input(); await service.prepare(strapi, request);
      const commit = { ...request, purchaseIds: [randomUUID(), randomUUID()] };
      await Promise.all([service.transition(strapi, commit, 'commit'), service.transition(strapi, commit, 'commit')]);
      assert.equal((await table('logs').select()).length, 2);
      assert.equal((await table('coupons').first()).used_count, 1);
      const user = await strapi.db.query('plugin::users-permissions.user').findOne({ where: { documentId: 'user-a' }, populate: ['courses'] });
      assert.deepEqual(user.courses.map(course => course.documentId).sort(), ['course-a', 'course-b']);
      const userARow = await table('users').where({ id: userABefore.id }).first();
      const userBRow = await table('users').where({ id: userBBefore.id }).first();
      const courseARow = await table('courses').where({ id: courseABefore.id }).first();
      const courseBRow = await table('courses').where({ id: courseBBefore.id }).first();
      assert.deepEqual([...userARow.payload.courses].sort((a, b) => a - b), [courseABefore.id, courseBBefore.id].sort((a, b) => a - b));
      assert.deepEqual(userBRow.payload.courses, [courseABefore.id]);
      assert.deepEqual([...courseARow.payload.users_permissions_users].sort((a, b) => a - b), [userABefore.id, userBBefore.id].sort((a, b) => a - b));
      assert.deepEqual(courseBRow.payload.users_permissions_users, [userABefore.id]);
      await strapi.db.query('api::course.course').update({
        where: { id: courseABefore.id },
        data: { users_permissions_users: { connect: [userABefore.id] } },
      });
      const courseAAfterRepeat = await table('courses').where({ id: courseABefore.id }).first();
      const userAAfterRepeat = await table('users').where({ id: userABefore.id }).first();
      assert.deepEqual([...courseAAfterRepeat.payload.users_permissions_users].sort((a, b) => a - b), [userABefore.id, userBBefore.id].sort((a, b) => a - b));
      assert.deepEqual([...userAAfterRepeat.payload.courses].sort((a, b) => a - b), [courseABefore.id, courseBBefore.id].sort((a, b) => a - b));
      await assert.rejects(service.transition(strapi, commit, 'release'));
      await assert.rejects(service.transition(strapi, { ...commit, purchaseIds: [randomUUID(), randomUUID()] }, 'commit'));
    });
    await t.test('خطای قلم دوم کل تحویل را rollback می‌کند و رزرو برای بازیابی می‌ماند', async () => {
      await reset();
      const courseABefore = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      const userBBefore = await table('users').whereRaw("payload->>'documentId' = 'user-b'").first();
      await strapi.db.query('api::course.course').update({
        where: { id: courseABefore.id },
        data: { users_permissions_users: { connect: [userBBefore.id] } },
      });
      const request = input(); await service.prepare(strapi, request);
      await table('courses').whereRaw("payload->>'documentId' = 'course-b'").delete();
      await assert.rejects(service.transition(strapi, { ...request, purchaseIds: [randomUUID(), randomUUID()] }, 'commit'));
      assert.equal((await table('logs').select()).length, 0);
      const user = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      const userBAfter = await table('users').where({ id: userBBefore.id }).first();
      const courseAAfter = await table('courses').where({ id: courseABefore.id }).first();
      const cart = await table('carts').first();
      assert.deepEqual(user.payload.courses, []);
      assert.deepEqual(userBAfter.payload.courses, [courseABefore.id]);
      assert.deepEqual(courseAAfter.payload.users_permissions_users, [userBBefore.id]);
      assert.equal(cart.payload.state, 'reserved');
      assert.equal(cart.payload.purchaseIds, undefined);
      assert.equal((await table('coupons').first()).used_count, 1);
    });
    await t.test('آزادسازی پیش از پاسخ آماده‌سازی، رزرو دیرهنگام نمی‌سازد', async () => {
      await reset(); const request = input(); await service.transition(strapi, request, 'release');
      await assert.rejects(service.prepare(strapi, request));
      assert.equal((await table('coupons').first()).used_count, 0);
    });
    await t.test('مالکیت قدیمی یک دوره کل سبد را بدون مصرف کوپن رد می‌کند', async () => {
      await reset();
      const course = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      await table('users').whereRaw("payload->>'documentId' = 'user-a'").update({
        payload: knex.raw('payload || ?::jsonb', [JSON.stringify({ courses: [course.id] })]),
      });
      await assert.rejects(service.prepare(strapi, input()));
      assert.equal((await table('coupons').first()).used_count, 0);
      assert.equal((await table('carts').select()).length, 0);
    });
    await t.test('خرید هم‌زمان دو کاربر رابطهٔ مشترک دوره را از دست نمی‌دهد', async () => {
      await reset();
      const first = { ...input(), couponCode: null };
      const second = { ...input(), couponCode: null, buyerExternalUserId: 'user-b' };
      await Promise.all([service.prepare(strapi, first), service.prepare(strapi, second)]);
      await Promise.all([first, second].map(request => service.transition(strapi,
        { ...request, purchaseIds: [randomUUID(), randomUUID()] }, 'commit')));
      const courses = await table('courses').select();
      const users = await table('users').select();
      const expectedUserIds = users.map(u => u.id).sort((a, b) => a - b);
      const expectedCourseIds = courses.map(c => c.id).sort((a, b) => a - b);
      for (const course of courses) {
        assert.deepEqual([...course.payload.users_permissions_users].sort((a, b) => a - b), expectedUserIds);
      }
      for (const user of users) {
        assert.deepEqual([...user.payload.courses].sort((a, b) => a - b), expectedCourseIds);
      }
    });
    const chapterFixture = async () => {
      await reset();
      const chapters = [randomUUID(), randomUUID()];
      await table('courses').whereRaw("payload->>'documentId' = 'course-a'").update({
        payload: knex.raw('payload || ?::jsonb', [JSON.stringify({ isChaptered: true,
          chapters: chapters.map((integrationId, index) => ({ id: 101 + index, integrationId,
            title: `فصل ${index + 1}`, price: 105 })) })]),
      });
      return chapters;
    };
    await t.test('تحویل هم‌زمان دو فصل به یک خریدار آرایهٔ دسترسی را از دست نمی‌دهد', async () => {
      const chapters = await chapterFixture();
      const requests = chapters.map(externalId => ({ ...input(), couponCode: null, externalCourseIds: [externalId] }));
      await Promise.all(requests.map(request => service.prepare(strapi, request)));
      await Promise.all(requests.map(request => service.transition(strapi,
        { ...request, purchaseIds: [randomUUID()] }, 'commit')));
      const buyer = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.deepEqual(buyer.payload.enrolledChapters.sort(), [101, 102]);
      assert.deepEqual(buyer.payload.enrolledChapterIntegrationIds.sort(), chapters.sort());
      assert.deepEqual(buyer.payload.courses, []);
      assert.equal((await table('logs').select()).length, 2);
    });
    await t.test('رقابت و تکرار commit فصل تنها یک سابقه و یک دسترسی می‌سازد', async () => {
      const chapters = await chapterFixture();
      const request = { ...input(), couponCode: null, externalCourseIds: [chapters[0]] };
      await service.prepare(strapi, request);
      const commit = { ...request, purchaseIds: [randomUUID()] };
      await Promise.all(Array.from({ length: 4 }, () => service.transition(strapi, commit, 'commit')));
      const buyer = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.deepEqual(buyer.payload.enrolledChapters, [101]);
      assert.deepEqual(buyer.payload.enrolledChapterIntegrationIds, [chapters[0]]);
      assert.deepEqual(buyer.payload.courses, []);
      assert.equal((await table('logs').select()).length, 1);
    });
    await t.test('خطای فصل دوم، دسترسی و سابقهٔ فصل اول را هم rollback می‌کند', async () => {
      const chapters = await chapterFixture();
      const request = { ...input(), couponCode: null, externalCourseIds: chapters };
      await service.prepare(strapi, request);
      const course = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      await table('courses').where({ id: course.id }).update({ payload: {
        ...course.payload, chapters: course.payload.chapters.filter(chapter => chapter.integrationId === [...chapters].sort()[0]),
      } });
      await assert.rejects(service.transition(strapi,
        { ...request, purchaseIds: [randomUUID(), randomUUID()] }, 'commit'));
      const buyer = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.deepEqual(buyer.payload.courses, []);
      assert.equal(buyer.payload.enrolledChapters, undefined);
      assert.equal((await table('logs').select()).length, 0);
      assert.equal((await table('carts').first()).payload.state, 'reserved');
    });
    await t.test('سفارش پرداخت‌شدهٔ دوره، خرید مجدد را بدون مصرف کوپن رد می‌کند', async () => {
      await reset();
      const userA = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      const courseA = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      await table('orders').insert({ payload: {
        user: { id: userA.id, documentId: 'user-a' },
        orderStatus: 'paid',
        paymentStatus: 'paid',
        items: [{ __component: 'order.course-order-item', courseId: courseA.id, documentId: 'course-a', slug: 'a' }],
      } });
      await assert.rejects(
        service.prepare(strapi, { ...input(), externalCourseIds: ['course-a'] }),
        error => error.status === 409 && error.reason === 'ALREADY_OWNED',
      );
      assert.equal((await table('coupons').first()).used_count, 0);
      assert.equal((await table('carts').select()).length, 0);
    });
    await t.test('لاگ خرید پردازش‌شدهٔ دوره، خرید مجدد را بدون مصرف کوپن رد می‌کند', async () => {
      await reset();
      await table('logs').insert({ purchase_id: randomUUID(), payload: {
        strapiUserId: 'user-a',
        status: 'processed',
        itemType: 'course',
        courseId: 'course-a',
      } });
      await assert.rejects(
        service.prepare(strapi, { ...input(), externalCourseIds: ['course-a'] }),
        error => error.status === 409 && error.reason === 'ALREADY_OWNED',
      );
      assert.equal((await table('coupons').first()).used_count, 0);
      assert.equal((await table('carts').select()).length, 0);
    });
    await t.test('سفارش پرداخت‌شده و لاگ پردازش‌شدهٔ فصل، خرید مجدد همان فصل را رد می‌کنند', async () => {
      const chapters = await chapterFixture();
      const userA = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      const courseA = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      await table('orders').insert({ payload: {
        user: { id: userA.id, documentId: 'user-a' },
        orderStatus: 'delivered',
        paymentStatus: 'paid',
        items: [{ __component: 'order.course-order-item', courseId: courseA.id, chapterId: 101, chapterIntegrationId: chapters[0] }],
      } });
      await table('logs').insert({ purchase_id: randomUUID(), payload: {
        strapiUserId: 'user-a',
        status: 'processed',
        itemType: 'course_chapter',
        chapterExternalId: chapters[1],
      } });
      await assert.rejects(
        service.prepare(strapi, { ...input(), externalCourseIds: [chapters[0]] }),
        error => error.status === 409 && error.reason === 'ALREADY_OWNED',
      );
      await assert.rejects(
        service.prepare(strapi, { ...input(), externalCourseIds: [chapters[1]] }),
        error => error.status === 409 && error.reason === 'ALREADY_OWNED',
      );
      assert.equal((await table('coupons').first()).used_count, 0);
      assert.equal((await table('carts').select()).length, 0);
    });
    await t.test('سفارش پرداخت‌نشده یا متعلق به کاربر دیگر باعث رد خرید دوره یا فصل نمی‌شود', async () => {
      const chapters = await chapterFixture();
      const userA = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      const userB = await table('users').whereRaw("payload->>'documentId' = 'user-b'").first();
      const courseA = await table('courses').whereRaw("payload->>'documentId' = 'course-a'").first();
      const courseB = await table('courses').whereRaw("payload->>'documentId' = 'course-b'").first();
      await table('orders').insert([
        { payload: {
          user: { id: userA.id, documentId: 'user-a' },
          orderStatus: 'pending',
          paymentStatus: 'unpaid',
          items: [
            { __component: 'order.course-order-item', courseId: courseB.id, documentId: 'course-b', slug: 'b' },
            { __component: 'order.course-order-item', courseId: courseA.id, chapterId: 101, chapterIntegrationId: chapters[0] },
          ],
        } },
        { payload: {
          user: { id: userA.id, documentId: 'user-a' },
          orderStatus: 'canceled',
          paymentStatus: 'failed',
          items: [
            { __component: 'order.course-order-item', courseId: courseB.id, documentId: 'course-b', slug: 'b' },
          ],
        } },
        { payload: {
          user: { id: userB.id, documentId: 'user-b' },
          orderStatus: 'paid',
          paymentStatus: 'paid',
          items: [
            { __component: 'order.course-order-item', courseId: courseB.id, documentId: 'course-b', slug: 'b' },
            { __component: 'order.course-order-item', courseId: courseA.id, chapterId: 101, chapterIntegrationId: chapters[0] },
          ],
        } },
      ]);
      await table('logs').insert({ purchase_id: randomUUID(), payload: {
        strapiUserId: 'user-b',
        status: 'processed',
        itemType: 'course',
        courseId: 'course-b',
      } });
      const request = { ...input(), externalCourseIds: ['course-b', chapters[0]] };
      const reserved = await service.prepare(strapi, request);
      assert.equal(reserved.items.length, 2);
      assert.equal((await table('coupons').first()).used_count, 1);
    });
    await t.test('HF-OWNERSHIP-DB: خطای واقعی PostgreSQL در خواندن مالکیت در پیش‌نمایش و prepare منتشر و rollback می‌شود', async () => {
      await reset();
      await knex.raw(`ALTER TABLE "${schema}".orders RENAME TO orders_offline`);
      try {
        await assert.rejects(
          service.preview(strapi, { buyerExternalUserId: 'user-a', externalCourseIds: ['course-a'] }),
          error => error.code === '42P01',
        );
        await assert.rejects(
          service.prepare(strapi, { ...input(), externalCourseIds: ['course-a'] }),
          error => error.code === '42P01',
        );
        assert.equal((await table('coupons').first()).used_count, 0);
        assert.equal((await table('carts').select()).length, 0);
      } finally {
        await knex.raw(`ALTER TABLE "${schema}".orders_offline RENAME TO orders`);
      }
      const reserved = await service.prepare(strapi, { ...input(), externalCourseIds: ['course-a'] });
      assert.equal(reserved.items.length, 1);
      assert.equal((await table('coupons').first()).used_count, 1);
    });
    await t.test('HF-CART-PRUNER-DB: خطای واقعی PostgreSQL در پاک‌سازی cartData داخل تراکنش commit را rollback می‌کند و تکرار بعدی امن است', async () => {
      await reset();
      const initialCartData = {
        state: {
          items: [
            { type: 'course', id: 1, documentId: 'course-a', price: 105, quantity: 1 },
            { type: 'course', id: 2, documentId: 'course-b', price: 105, quantity: 1 },
          ],
          itemsCount: 2,
          totalPrice: 210,
        },
        revision: 2,
      };
      await table('users')
        .whereRaw("payload->>'documentId' = 'user-a'")
        .update({ payload: knex.raw('payload || ?::jsonb', [JSON.stringify({ cartData: initialCartData })]) });

      const request = { ...input(), externalCourseIds: ['course-a'] };
      const reserved = await service.prepare(strapi, request);
      const purchaseIds = [randomUUID()];

      await knex.raw(`
        CREATE FUNCTION "${schema}".fail_cart_prune() RETURNS trigger AS $$
        BEGIN
          IF NEW.payload->'cartData' IS DISTINCT FROM OLD.payload->'cartData' THEN
            RAISE EXCEPTION 'forced cartData prune failure' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_cart_prune BEFORE UPDATE ON "${schema}".users
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_cart_prune();
      `);

      try {
        await assert.rejects(
          service.transition(strapi, {
            cartId: request.cartId,
            buyerExternalUserId: 'user-a',
            action: 'commit',
            purchaseIds,
          }),
          error => error.code === 'P0001' && /forced cartData prune failure/.test(error.message),
        );
      } finally {
        await knex.raw(`DROP TRIGGER IF EXISTS trg_fail_cart_prune ON "${schema}".users`);
        await knex.raw(`DROP FUNCTION IF EXISTS "${schema}".fail_cart_prune()`);
      }

      const cartAfterFail = await table('carts').where({ cart_id: reserved.cartId }).first();
      assert.equal(cartAfterFail.payload.state, 'reserved');
      assert.equal((await table('logs').select()).length, 0);
      const userAfterFail = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.equal(userAfterFail.payload.courses.length, 0);
      assert.equal(userAfterFail.payload.cartData.state.items.length, 2);

      const committed = await service.transition(strapi, {
        cartId: request.cartId,
        buyerExternalUserId: 'user-a',
        action: 'commit',
        purchaseIds,
      });
      assert.equal(committed.success, true);

      const cartAfterSuccess = await table('carts').where({ cart_id: reserved.cartId }).first();
      assert.equal(cartAfterSuccess.payload.state, 'committed');
      assert.equal((await table('logs').select()).length, 1);
      const userAfterSuccess = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.deepEqual(
        userAfterSuccess.payload.cartData.state.items.map(item => item.documentId),
        ['course-b'],
      );
      assert.equal(userAfterSuccess.payload.cartData.revision, 3);

      const repeated = await service.transition(strapi, {
        cartId: request.cartId,
        buyerExternalUserId: 'user-a',
        action: 'commit',
        purchaseIds,
      });
      assert.equal(repeated.success, true);
      assert.equal((await table('logs').select()).length, 1);
      const userAfterRepeat = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      assert.equal(userAfterRepeat.payload.cartData.revision, 3);
    });
    await t.test('شکست کوئری سفارش داخل تراکنش بلعیده نمی‌شود و تراکنش بدون ۲۵P02 rollback می‌شود', async () => {
      await reset();
      const { collectUserOwnedChapters } = require('../src/services/chapterCatalog');
      const request = input();
      const failingStrapi = {
        ...strapi,
        db: {
          ...strapi.db,
          query: uid => uid === 'api::order.order' ? {
            findMany: async () => {
              await table('nonexistent_orders_table').select();
            },
          } : strapi.db.query(uid),
        },
      };
      await assert.rejects(service.prepare(failingStrapi, request), error => error.code === '42P01');
      assert.equal((await table('carts').select()).length, 0);
      assert.equal((await table('coupons').first()).used_count, 0);

      const buyer = await table('users').whereRaw("payload->>'documentId' = 'user-a'").first();
      await assert.rejects(
        strapi.db.transaction(() => collectUserOwnedChapters(failingStrapi, { ...buyer.payload, id: buyer.id }, 'course-a')),
        error => error.code === '42P01',
      );
    });
  } finally {
    await knex.raw('DROP SCHEMA ?? CASCADE', [schema]); await knex.destroy();
  }
});
