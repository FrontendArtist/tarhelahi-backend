'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const knexFactory = require('knex');

const stock = require('../src/services/stockReservation');
const checkoutFactsService = require('../src/services/checkoutFactsService');
const byeMoneyCartService = require('../src/services/byeMoneyCartService');
const physicalCartService = require('../src/services/physicalCartService');
const couponServiceFactory = require('../src/api/coupon/services/coupon');
const stockMigration = require('../database/migrations/2026.10.22T12.00.00.physical-stock-reservations');
const returnsMigration = require('../database/migrations/2026.11.03T12.00.00.physical-stock-returns');

test('SHIP-FACTS-B2 prepare-facts روی PostgreSQL واقعی', {
  skip: process.env.CHECKOUT_FACTS_PG_TESTS !== '1',
}, async (t) => {
  const local = require('dotenv').config({ quiet: true }).parsed || {};
  const config = { ...local, ...process.env };
  const knex = knexFactory({
    client: 'pg',
    connection: {
      host: config.DATABASE_HOST || '127.0.0.1',
      port: Number(config.DATABASE_PORT || 5432),
      database: config.DATABASE_NAME || 'tarhelahi_db',
      user: config.DATABASE_USERNAME || 'postgres',
      password: config.DATABASE_PASSWORD || '123456',
    },
    pool: { min: 0, max: 10 },
  });

  const schema = `facts_b2_test_${randomUUID().replaceAll('-', '')}`;
  const storage = new AsyncLocalStorage();
  const db = () => storage.getStore() || knex;
  const table = (name) => db()(`${schema}.${name}`);
  const transaction = (callback) => (
    storage.getStore()
      ? callback(storage.getStore())
      : knex.transaction(async (trx) => {
        await trx.raw('SET LOCAL search_path TO ??', [schema]);
        return storage.run(trx, () => callback(trx));
      })
  );

  // مبدأ بدون city.externalId تا اثبات شود مسیر facts به city.externalId مبدأ وابسته نیست.
  const ORIGIN_ALPHA = { originId: 'alpha', displayName: 'مبدأ آلفا' };
  const ORIGIN_BETA = { originId: 'beta', displayName: 'مبدأ بتا' };

  let shippingSettingsTouched = 0;
  let nestedConsumeCouponCalled = 0;
  let forceCartDataPruneError = null;
  let failConfirmPurchase = false;

  const mapProductRow = (row) => row && ({
    id: row.id,
    documentId: row.document_id,
    slug: row.document_id,
    title: row.title,
    price: Number(row.price),
    discountPercent: Number(row.discount_percent || 0),
    purchasePrice: row.purchase_price == null ? null : Number(row.purchase_price),
    purchasePriceCurrency: row.purchase_price_currency || 'IRR',
    stock: Number(row.stock),
    weight: Number(row.weight || 300),
    boxTypeId: row.box_type_id == null ? 4 : Number(row.box_type_id),
    isFragile: Boolean(row.is_fragile),
    isAvailable: row.is_available,
    publishedAt: row.published_at,
    shippingOrigin: row.origin_id === 'alpha'
      ? ORIGIN_ALPHA
      : row.origin_id === 'beta'
        ? ORIGIN_BETA
        : null,
  });

  const mapCourseRow = (row) => row && ({
    id: row.id,
    ...row.payload,
  });

  const mapUserRow = (row) => row && ({
    id: row.id,
    documentId: row.document_id,
    confirmed: row.confirmed,
    blocked: row.blocked,
    is_foreigner: row.is_foreigner,
    courses: row.courses || [],
    enrolledChapters: row.enrolled_chapters || [],
    enrolledChapterIntegrationIds: row.enrolled_chapter_uuids || [],
    address: row.address,
    cartData: row.cart_data,
  });

  const mapCartRow = (row) => row && ({
    id: row.id,
    cartId: row.cart_id,
    buyerExternalUserId: row.buyer_external_user_id,
    fingerprint: row.fingerprint,
    couponCode: row.coupon_code,
    state: row.state,
    snapshot: row.snapshot,
    purchaseIds: row.purchase_ids,
    orderDocumentId: row.order_document_id,
  });

  const mapCouponRow = (c) => c && ({
    id: c.id,
    documentId: `coupon-${c.id}`,
    code: c.code,
    discountType: c.discount_type,
    discountValue: Number(c.discount_value),
    appliesToAllProducts: c.applies_to_all_products,
    appliesToAllCourses: c.applies_to_all_courses,
    isActive: c.is_active,
    startDate: c.start_date,
    expiresAt: c.expires_at,
    maxUsage: Number(c.max_usage),
    usedCount: Number(c.used_count),
  });

  const couponService = couponServiceFactory({
    strapi: {
      contentType: () => ({}),
      documents: () => ({
        findMany: async ({ filters }) => (await table('coupons')
          .whereRaw('LOWER(code) = LOWER(?)', [filters.code.$eqi])).map(mapCouponRow),
      }),
    },
  });

  const strapi = {
    log: { warn: () => {}, error: () => {}, info: () => {} },
    db: {
      connection: Object.assign(
        (name) => db()(`${schema}.${name}`),
        { raw: (...args) => db().raw(...args) },
      ),
      transaction: (callback) => transaction((trx) => callback({ trx })),
      metadata: {
        get: (uid) => {
          if (uid === 'api::coupon.coupon') {
            return { tableName: `${schema}.coupons`, attributes: { code: { columnName: 'code' } } };
          }
          if (uid === 'plugin::users-permissions.user') {
            return { tableName: `${schema}.users`, attributes: { documentId: { columnName: 'document_id' } } };
          }
          return {
            tableName: `${schema}.products`,
            attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } },
          };
        },
      },
      query: (uid) => {
        if (uid === 'api::shipping-setting.shipping-setting') {
          return {
            findOne: async () => {
              shippingSettingsTouched += 1;
              throw new Error('shipping_settings must NOT be read in facts-v1');
            },
            findMany: async () => {
              shippingSettingsTouched += 1;
              throw new Error('shipping_settings must NOT be read in facts-v1');
            },
          };
        }
        if (uid === 'api::byemoney-cart.byemoney-cart') {
          return {
            findOne: async ({ where }) => mapCartRow(await table('byemoney_carts').where({ cart_id: where.cartId }).first()),
            create: async ({ data }) => {
              const [row] = await table('byemoney_carts').insert({
                cart_id: data.cartId,
                buyer_external_user_id: data.buyerExternalUserId,
                fingerprint: data.fingerprint ?? null,
                coupon_code: data.couponCode ?? null,
                state: data.state,
                snapshot: data.snapshot == null ? null : JSON.stringify(data.snapshot),
                purchase_ids: data.purchaseIds == null ? null : JSON.stringify(data.purchaseIds),
                order_document_id: data.orderDocumentId ?? null,
              }).returning('*');
              return mapCartRow(row);
            },
            update: async ({ where, data }) => {
              const patch = {};
              if ('state' in data) patch.state = data.state;
              if ('purchaseIds' in data) patch.purchase_ids = data.purchaseIds == null ? null : JSON.stringify(data.purchaseIds);
              if ('snapshot' in data) patch.snapshot = data.snapshot == null ? null : JSON.stringify(data.snapshot);
              const [row] = await table('byemoney_carts').where({ id: where.id }).update(patch).returning('*');
              return mapCartRow(row);
            },
          };
        }
        if (uid === 'api::coupon.coupon') {
          return {
            findMany: async ({ where }) => (await table('coupons')
              .whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi])).map(mapCouponRow),
            findOne: async ({ where }) => mapCouponRow(await table('coupons')
              .whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi]).first()),
            update: async ({ where, data }) => {
              const [row] = await table('coupons').where({ id: where.id }).update({ used_count: data.usedCount }).returning('*');
              return mapCouponRow(row);
            },
          };
        }
        if (uid === 'plugin::users-permissions.user') {
          return {
            findOne: async ({ where, populate }) => {
              if (where.documentId && forceCartDataPruneError && populate === undefined) {
                throw forceCartDataPruneError;
              }
              const row = where.documentId
                ? await table('users').where({ document_id: where.documentId }).first()
                : await table('users').where({ id: where.id }).first();
              if (!row) return null;
              const user = mapUserRow(row);
              if (populate?.courses || (Array.isArray(populate) && populate.includes('courses'))) {
                const courseRows = await table('courses').select();
                user.courses = (user.courses || []).map((cid) => mapCourseRow(courseRows.find((r) => r.id === cid))).filter(Boolean);
              }
              return user;
            },
            update: async ({ where, data }) => {
              const patch = {};
              if ('courses' in data) patch.courses = JSON.stringify(data.courses);
              if ('enrolledChapters' in data) patch.enrolled_chapters = JSON.stringify(data.enrolledChapters);
              if ('enrolledChapterIntegrationIds' in data) patch.enrolled_chapter_uuids = JSON.stringify(data.enrolledChapterIntegrationIds);
              if ('cartData' in data) patch.cart_data = data.cartData == null ? null : JSON.stringify(data.cartData);
              const [row] = await table('users').where({ id: where.id }).update(patch).returning('*');
              return mapUserRow(row);
            },
          };
        }
        if (uid === 'api::product.product') {
          return {
            findMany: async ({ where, orderBy }) => {
              let q = table('products');
              if (where?.documentId) q = q.where({ document_id: where.documentId });
              if (orderBy?.id) q = q.orderBy('id', orderBy.id);
              return (await q).map(mapProductRow);
            },
            findOne: async ({ where }) => {
              let q = table('products');
              if (where?.documentId) q = q.where({ document_id: where.documentId });
              if (where?.publishedAt?.$notNull) q = q.whereNotNull('published_at');
              return mapProductRow(await q.first());
            },
          };
        }
        if (uid === 'api::course.course') {
          return {
            findMany: async ({ where }) => {
              const rows = await table('courses').select();
              return rows.map(mapCourseRow).filter((c) => !where?.documentId || c.documentId === where.documentId);
            },
            findOne: async ({ where }) => {
              const rows = await table('courses').select();
              const list = rows.map(mapCourseRow);
              return list.find((c) => (
                (!where?.documentId || c.documentId === where.documentId) &&
                (!where?.publishedAt?.$notNull || c.publishedAt != null)
              )) || null;
            },
            update: async ({ where, data }) => {
              if (failConfirmPurchase) {
                throw new Error('simulated course update failure');
              }
              const row = await table('courses').where({ id: where.id }).first();
              const merged = { ...row.payload, ...data };
              const [updated] = await table('courses').where({ id: where.id }).update({ payload: JSON.stringify(merged) }).returning('*');
              return mapCourseRow(updated);
            },
          };
        }
        if (uid === 'api::byemoney-purchase-log.byemoney-purchase-log') {
          return {
            findMany: async ({ where }) => {
              const rows = await table('purchase_logs').select();
              return rows.map((r) => ({ id: r.id, ...r.payload })).filter((log) => (
                (!where?.status || log.status === where.status) &&
                (!where?.strapiUserId || (typeof where.strapiUserId === 'string'
                  ? log.strapiUserId === where.strapiUserId
                  : where.strapiUserId.$in?.includes(log.strapiUserId)))
              ));
            },
            findOne: async ({ where }) => {
              const row = await table('purchase_logs').where({ purchase_id: where.purchaseId }).first();
              return row ? { id: row.id, ...row.payload } : null;
            },
            create: async ({ data }) => {
              const [row] = await table('purchase_logs').insert({
                purchase_id: data.purchaseId,
                payload: JSON.stringify(data),
              }).returning('*');
              return { id: row.id, ...row.payload };
            },
          };
        }
        if (uid === 'api::order.order') {
          return { findMany: async () => [], findOne: async () => null };
        }
        throw new Error(`Unexpected uid: ${uid}`);
      },
    },
    documents: (uid) => {
      if (uid === 'api::product.product') {
        return {
          findOne: async ({ documentId }) => mapProductRow(
            await table('products').where({ document_id: documentId }).whereNotNull('published_at').first(),
          ),
        };
      }
      if (uid === 'api::course.course') {
        return {
          findOne: async ({ documentId }) => {
            const rows = await table('courses').select();
            return rows.map(mapCourseRow).find((c) => c.documentId === documentId && c.publishedAt != null) || null;
          },
        };
      }
      if (uid === 'api::coupon.coupon') {
        return {
          findMany: async ({ filters }) => (await table('coupons')
            .whereRaw('LOWER(code) = LOWER(?)', [filters.code.$eqi])).map(mapCouponRow),
        };
      }
      throw new Error(`Unexpected documents uid: ${uid}`);
    },
    service: (uid) => {
      if (uid === 'api::coupon.coupon') {
        return {
          validateAndCalculate: (...args) => couponService.validateAndCalculate(...args),
          consumeCoupon: () => {
            nestedConsumeCouponCalled += 1;
            throw new Error('consumeCoupon (nested transaction) must NOT be called in facts-v1');
          },
        };
      }
      return null;
    },
  };

  const defaultAddress = {
    postalCode: '1234567890',
    fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
    recipientName: 'مریم',
    recipientPhone: '09120000000',
    cityLink: {
      documentId: 'city-1',
      name: 'تهران',
      externalId: 1001,
      province: { name: 'تهران' },
    },
  };

  const reset = async ({ stockA = 5, stockB = 5, couponMax = 1, cartData = null } = {}) => {
    shippingSettingsTouched = 0;
    nestedConsumeCouponCalled = 0;
    forceCartDataPruneError = null;
    failConfirmPurchase = false;
    await table(stock.RETURN_TABLE).delete();
    await table(stock.RESERVATION_TABLE).delete();
    await table(stock.INVENTORY_TABLE).delete();
    await table('byemoney_carts').delete();
    await table('purchase_logs').delete();
    await table('coupons').delete();
    await table('products').delete();
    await table('courses').delete();
    await table('users').delete();

    await table('users').insert([
      {
        document_id: 'buyer-1',
        confirmed: true,
        blocked: false,
        is_foreigner: false,
        courses: JSON.stringify([]),
        enrolled_chapters: JSON.stringify([]),
        enrolled_chapter_uuids: JSON.stringify([]),
        address: JSON.stringify(defaultAddress),
        cart_data: cartData == null ? null : JSON.stringify(cartData),
      },
      {
        document_id: 'buyer-2',
        confirmed: true,
        blocked: false,
        is_foreigner: false,
        courses: JSON.stringify([]),
        enrolled_chapters: JSON.stringify([]),
        enrolled_chapter_uuids: JSON.stringify([]),
        address: JSON.stringify(defaultAddress),
        cart_data: null,
      },
    ]);

    await table('products').insert([
      {
        document_id: 'prod-a', title: 'کالای الف', price: 1000, discount_percent: 10,
        purchase_price: 500000, purchase_price_currency: 'IRR',
        stock: stockA, weight: 350, box_type_id: 4, is_fragile: true,
        is_available: true, origin_id: 'alpha', published_at: new Date(),
      },
      {
        document_id: 'prod-b', title: 'کالای ب', price: 2000, discount_percent: 0,
        purchase_price: 900000, purchase_price_currency: 'IRR',
        stock: stockB, weight: 500, box_type_id: 5, is_fragile: false,
        is_available: true, origin_id: 'beta', published_at: new Date(),
      },
    ]);

    await table('courses').insert([
      {
        payload: JSON.stringify({
          documentId: 'course-1',
          title: 'دوره یک',
          slug: 'course-1',
          price: 500,
          discountPercent: 0,
          isChaptered: false,
          chapters: [],
          users_permissions_users: [],
          publishedAt: new Date().toISOString(),
        }),
      },
    ]);

    await table('coupons').insert({
      code: 'ONE10',
      discount_type: 'percentage',
      discount_value: 10,
      applies_to_all_products: true,
      applies_to_all_courses: true,
      is_active: true,
      start_date: null,
      expires_at: null,
      max_usage: couponMax,
      used_count: 0,
    });
  };

  try {
    await knex.raw('CREATE SCHEMA ??', [schema]);
    await knex.schema.withSchema(schema).createTable('users', (b) => {
      b.increments('id');
      b.string('document_id').unique();
      b.boolean('confirmed');
      b.boolean('blocked');
      b.boolean('is_foreigner');
      b.jsonb('courses');
      b.jsonb('enrolled_chapters');
      b.jsonb('enrolled_chapter_uuids');
      b.jsonb('address');
      b.jsonb('cart_data');
    });
    await knex.schema.withSchema(schema).createTable('products', (b) => {
      b.increments('id');
      b.string('document_id');
      b.string('title');
      b.integer('price');
      b.integer('discount_percent');
      b.decimal('purchase_price');
      b.string('purchase_price_currency');
      b.integer('stock');
      b.integer('weight');
      b.integer('box_type_id');
      b.boolean('is_fragile');
      b.boolean('is_available');
      b.string('origin_id');
      b.timestamp('published_at');
    });
    await knex.schema.withSchema(schema).createTable('courses', (b) => {
      b.increments('id');
      b.jsonb('payload');
    });
    await knex.schema.withSchema(schema).createTable('coupons', (b) => {
      b.increments('id');
      b.string('code').unique();
      b.string('discount_type');
      b.integer('discount_value');
      b.boolean('applies_to_all_products');
      b.boolean('applies_to_all_courses');
      b.boolean('is_active');
      b.timestamp('start_date');
      b.timestamp('expires_at');
      b.integer('max_usage');
      b.integer('used_count');
    });
    await knex.schema.withSchema(schema).createTable('byemoney_carts', (b) => {
      b.increments('id');
      b.string('cart_id').unique();
      b.string('buyer_external_user_id');
      b.text('fingerprint');
      b.string('coupon_code');
      b.string('state');
      b.jsonb('snapshot');
      b.jsonb('purchase_ids');
      b.string('order_document_id');
    });
    await knex.schema.withSchema(schema).createTable('purchase_logs', (b) => {
      b.increments('id');
      b.string('purchase_id').unique();
      b.jsonb('payload');
    });

    await transaction((trx) => stockMigration.up(trx));
    await transaction((trx) => returnsMigration.up(trx));

    await t.test('دیجیتال، فیزیکی تک‌مبدأ و مختلط تک‌مبدأ (یک reservationId و یک سفارش بدون shipping_settings/declaredValueIrr)', async () => {
      await reset({ stockA: 4, couponMax: 3 });

      const digitalCartId = randomUUID();
      const digital = await checkoutFactsService.prepareCart(strapi, {
        cartId: digitalCartId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
        couponCode: 'one10',
      });
      assert.equal(digital.contractVersion, 'facts-v1');
      assert.equal(digital.factsVersion, 'facts-v1');
      assert.equal(digital.shippingOwner, 'byemoney');
      assert.equal(digital.reservationId, digitalCartId);
      assert.equal(digital.shippingOriginId, null);
      assert.equal(digital.destinationCityCode, null);
      assert.equal(digital.totals.netTotalInNoor, 450);

      const mixedCartId = randomUUID();
      const mixed = await checkoutFactsService.prepareCart(strapi, {
        cartId: mixedCartId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'course', externalId: 'course-1', quantity: 1 },
        ],
        couponCode: 'ONE10',
      });
      assert.equal(mixed.contractVersion, 'facts-v1');
      assert.equal(mixed.factsVersion, 'facts-v1');
      assert.equal(mixed.shippingOwner, 'byemoney');
      assert.equal(mixed.cartId, mixedCartId);
      assert.equal(mixed.reservationId, mixedCartId);
      assert.equal(mixed.shippingOriginId, 'alpha');
      assert.equal(mixed.shippingOriginLabel, 'مبدأ آلفا');
      assert.equal(mixed.destinationCityCode, '1001');
      assert.equal(mixed.items.length, 2);
      assert.deepEqual(mixed.items.map((i) => i.type), ['course', 'product']);
      assert.equal(mixed.totals.goodsSubtotalAfterItemDiscountInNoor, 2300);
      const physicalSubtotal = mixed.items.filter((i) => i.type === 'product')
        .reduce((sum, i) => sum + i.basePriceInNoor * i.quantity - i.itemDiscountInNoor, 0);
      assert.equal(physicalSubtotal, 1800);
      assert.equal('declaredValueIrr' in mixed.items[1].parcel, false);
      assert.equal('shippingOriginCityId' in mixed, false);
      assert.equal('shippingAmountInNoor' in mixed, false);
      assert.equal(shippingSettingsTouched, 0);
      assert.equal(nestedConsumeCouponCalled, 0);

      const cartRows = await table('byemoney_carts').where({ cart_id: mixedCartId });
      assert.equal(cartRows.length, 1);
      const inv = await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first();
      assert.equal(inv.available_quantity, 2);
      const coupon = await table('coupons').where({ code: 'ONE10' }).first();
      assert.equal(coupon.used_count, 2);
    });

    await t.test('رد سبد چندمبدأیی پیش از رزرو موجودی و مصرف کوپن', async () => {
      await reset({ stockA: 3, stockB: 3, couponMax: 1 });
      const cartId = randomUUID();
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId,
          buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'ONE10',
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'MULTIPLE_ORIGINS',
      );
      assert.equal(await table('byemoney_carts').count({ c: '*' }).first().then((r) => Number(r.c)), 0);
      assert.equal(await table(stock.RESERVATION_TABLE).count({ c: '*' }).first().then((r) => Number(r.c)), 0);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 0);
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId: randomUUID(), buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'UNKNOWN',
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'MULTIPLE_ORIGINS',
      );
    });

    await t.test('retry idempotent پس از تغییر قیمت، اتمام موجودی، اتمام کوپن و تغییر آدرس', async () => {
      await reset({ stockA: 1, couponMax: 1 });
      const cartId = randomUUID();
      const request = {
        cartId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        couponCode: 'ONE10',
      };
      const first = await checkoutFactsService.prepareCart(strapi, request);

      // تغییر قیمت، صفر شدن موجودی، اتمام کوپن و تغییر آدرس
      await table('products').where({ document_id: 'prod-a' }).update({ price: 99999, stock: 0 });
      await table('users').where({ document_id: 'buyer-1' }).update({
        address: JSON.stringify({ ...defaultAddress, fullAddress: 'آدرس کاملاً جدید پس از رزرو قبلی در خیابان دیگر' }),
      });

      const retried = await checkoutFactsService.prepareCart(strapi, request);
      assert.deepEqual(retried, first);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 1);

      // اثرانگشت متفاوت با همان cartId رد می‌شود
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, { ...request, couponCode: null }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );
    });

    await t.test('رقابت هم‌زمان: همان cartId، رقابت روی آخرین موجودی و رقابت روی آخرین ظرفیت کوپن', async () => {
      // الف) دو درخواست هم‌زمان با همان cartId
      await reset({ stockA: 1, couponMax: 1 });
      const sameId = randomUUID();
      const reqSame = {
        cartId: sameId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        couponCode: 'ONE10',
      };
      const [r1, r2] = await Promise.all([
        checkoutFactsService.prepareCart(strapi, reqSame),
        checkoutFactsService.prepareCart(strapi, reqSame),
      ]);
      assert.deepEqual(r1, r2);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 0);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 1);

      // ب) دو درخواست هم‌زمان برای آخرین واحد موجودی
      await reset({ stockA: 1, couponMax: 5 });
      const stockRace = await Promise.allSettled([
        checkoutFactsService.prepareCart(strapi, {
          cartId: randomUUID(), buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        }),
        checkoutFactsService.prepareCart(strapi, {
          cartId: randomUUID(), buyerExternalUserId: 'buyer-2',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        }),
      ]);
      assert.equal(stockRace.filter((r) => r.status === 'fulfilled').length, 1);
      const stockLost = stockRace.find((r) => r.status === 'rejected');
      assert.equal(stockLost.reason.status, 409);
      assert.equal(stockLost.reason.code, 'CART_UNAVAILABLE');
      assert.equal(stockLost.reason.lineError.reason, 'OUT_OF_STOCK');

      // ج) دو درخواست هم‌زمان برای آخرین ظرفیت کوپن (موجودی بازنده نباید کم بماند)
      await reset({ stockA: 5, couponMax: 1 });
      const couponRace = await Promise.allSettled([
        checkoutFactsService.prepareCart(strapi, {
          cartId: randomUUID(), buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
          couponCode: 'ONE10',
        }),
        checkoutFactsService.prepareCart(strapi, {
          cartId: randomUUID(), buyerExternalUserId: 'buyer-2',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
          couponCode: 'ONE10',
        }),
      ]);
      assert.equal(couponRace.filter((r) => r.status === 'fulfilled').length, 1);
      const couponLost = couponRace.find((r) => r.status === 'rejected');
      assert.equal(couponLost.reason.status, 409);
      assert.equal(couponLost.reason.code, 'CART_CONFLICT');
      assert.equal(couponLost.reason.reason, 'COUPON_INVALID');
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 1);
    });

    await t.test('rollback اتمی هنگام خطای مصرف کوپن پس از رزرو موجودی و خطای pruner در commit', async () => {
      await reset({ stockA: 5, couponMax: 1 });
      // کوپن در میانهٔ مسیر غیرفعال می‌شود تا rollback موجودی آزمون شود
      const origValidate = couponService.validateAndCalculate.bind(couponService);
      let firstCall = true;
      strapi.service = () => ({
        validateAndCalculate: async (...args) => {
          const res = await origValidate(...args);
          if (firstCall) {
            firstCall = false;
            await table('coupons').where({ code: 'ONE10' }).update({ is_active: false });
          }
          return res;
        },
        consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
      });

      const failCartId = randomUUID();
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId: failCartId,
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 2 }],
          couponCode: 'ONE10',
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'COUPON_INVALID',
      );
      assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first(), undefined);
      assert.equal((await table('products').where({ document_id: 'prod-a' }).first()).stock, 5);
      assert.equal(await table(stock.RESERVATION_TABLE).where({ reservation_id: failCartId }).first(), undefined);
      assert.equal(await table('byemoney_carts').where({ cart_id: failCartId }).first(), undefined);

      // بازیابی service عادی
      strapi.service = () => ({
        validateAndCalculate: (...args) => couponService.validateAndCalculate(...args),
        consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
      });

      // rollback commit هنگام خطای DB در cartDataPruner
      await reset({ stockA: 5, couponMax: 2 });
      const cartId = randomUUID();
      await checkoutFactsService.prepareCart(strapi, {
        cartId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
      });
      forceCartDataPruneError = Object.assign(new Error('cartData DB error'), { code: 'XX000' });
      await assert.rejects(
        () => byeMoneyCartService.transition(strapi, {
          cartId,
          buyerExternalUserId: 'buyer-1',
          purchaseIds: [randomUUID()],
        }, 'commit'),
        /cartData DB error/,
      );
      assert.equal((await table('byemoney_carts').where({ cart_id: cartId }).first()).state, 'reserved');
      assert.equal((await table(stock.RESERVATION_TABLE).where({ reservation_id: cartId }).first()).state, 'reserved');
    });

    await t.test('انقضا: check -> RESERVATION_EXPIRED، retry prepare -> snapshot، commit پس از انقضا -> 200، release -> یک‌باره', async () => {
      await reset({ stockA: 3, couponMax: 2 });
      const cartId = randomUUID();
      const request = {
        cartId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        couponCode: 'ONE10',
        expiresAtUtc: new Date(Date.now() + 60_000).toISOString(),
      };
      const prepared = await checkoutFactsService.prepareCart(strapi, request);

      // شبیه‌سازی گذشت زمان انقضا
      const expiredSnapshot = { ...prepared, expiresAtUtc: new Date(Date.now() - 10_000).toISOString() };
      await table('byemoney_carts').where({ cart_id: cartId }).update({ snapshot: JSON.stringify(expiredSnapshot) });

      await assert.rejects(
        () => byeMoneyCartService.transition(strapi, { cartId, buyerExternalUserId: 'buyer-1' }, 'check'),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'RESERVATION_EXPIRED',
      );
      // موجودی و کوپن خودسرانه آزاد نشده‌اند
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 2);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 1);

      const retried = await checkoutFactsService.prepareCart(strapi, request);
      assert.equal(retried.cartId, cartId);

      // commit معتبر حتی پس از انقضا پذیرفته می‌شود (D21)
      const commitRes = await byeMoneyCartService.transition(strapi, {
        cartId,
        buyerExternalUserId: 'buyer-1',
        purchaseIds: [randomUUID()],
      }, 'commit');
      assert.deepEqual(commitRes, { success: true });
    });

    await t.test('commit تکراری، پاک‌سازی cartData با subtractQuantity: true و restock روی سبد facts-v1', async () => {
      const initialCartData = {
        revision: 3,
        state: {
          items: [
            { type: 'product', documentId: 'prod-a', quantity: 5, price: 900 },
            { type: 'product', documentId: 'prod-b', quantity: 2, price: 2000 },
            { type: 'course', documentId: 'course-1', quantity: 1, price: 500 },
          ],
          itemsCount: 3,
          totalPrice: 9000,
        },
      };
      await reset({ stockA: 5, couponMax: 2, cartData: initialCartData });
      const cartId = randomUUID();
      await checkoutFactsService.prepareCart(strapi, {
        cartId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'course', externalId: 'course-1', quantity: 1 },
        ],
        couponCode: 'ONE10',
      });

      const purchaseIdCourse = randomUUID();
      const purchaseIdProd = randomUUID();
      const checkRes = await byeMoneyCartService.transition(strapi, { cartId, buyerExternalUserId: 'buyer-1' }, 'check');
      assert.deepEqual(checkRes, { success: true });
      assert.equal(shippingSettingsTouched, 0);

      const commit1 = await byeMoneyCartService.transition(strapi, {
        cartId,
        buyerExternalUserId: 'buyer-1',
        purchaseIds: [purchaseIdCourse, purchaseIdProd],
      }, 'commit');
      assert.deepEqual(commit1, { success: true });

      // commit تکراری idempotent
      const commit2 = await byeMoneyCartService.transition(strapi, {
        cartId,
        buyerExternalUserId: 'buyer-1',
        purchaseIds: [purchaseIdCourse.toUpperCase(), purchaseIdProd.toUpperCase()],
      }, 'commit');
      assert.deepEqual(commit2, { success: true });

      // commit با purchaseIds متفاوت -> 409
      await assert.rejects(
        () => byeMoneyCartService.transition(strapi, {
          cartId,
          buyerExternalUserId: 'buyer-1',
          purchaseIds: [randomUUID(), randomUUID()],
        }, 'commit'),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );

      // بررسی cartData پس از commit با subtractQuantity: true
      const userAfter = await table('users').where({ document_id: 'buyer-1' }).first();
      assert.equal(userAfter.cart_data.revision, 4);
      assert.deepEqual(
        userAfter.cart_data.state.items.map((i) => [i.documentId, i.quantity]),
        [['prod-a', 3], ['prod-b', 2]],
      );

      // restock جزئی و تکراری روی سبد facts-v1
      const opId = randomUUID();
      const restock1 = await physicalCartService.restock(strapi, {
        cartId,
        operationId: opId,
        items: [{ purchaseId: purchaseIdProd, quantity: 1 }],
      });
      assert.equal(restock1.success, true);
      assert.equal(restock1.restocked, true);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);

      const restock2 = await physicalCartService.restock(strapi, {
        cartId,
        operationId: opId,
        items: [{ purchaseId: purchaseIdProd, quantity: 1 }],
      });
      assert.equal(restock2.success, true);
      assert.equal(restock2.restocked, false);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);

      // release روی سبد committed -> 409
      await assert.rejects(
        () => byeMoneyCartService.transition(strapi, { cartId, buyerExternalUserId: 'buyer-1' }, 'release'),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );
    });

    await t.test('release تکراری، release قبل از prepare (tombstone) و جلوگیری دوطرفه legacy/facts', async () => {
      await reset({ stockA: 3, couponMax: 2 });

      // release تکراری بعد از prepare
      const relCartId = randomUUID();
      await checkoutFactsService.prepareCart(strapi, {
        cartId: relCartId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'product', externalId: 'prod-a', quantity: 2 }],
        couponCode: 'ONE10',
      });
      assert.deepEqual(await byeMoneyCartService.transition(strapi, { cartId: relCartId, buyerExternalUserId: 'buyer-1' }, 'release'), { success: true });
      assert.deepEqual(await byeMoneyCartService.transition(strapi, { cartId: relCartId, buyerExternalUserId: 'buyer-1' }, 'release'), { success: true });
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 3);
      assert.equal((await table('coupons').where({ code: 'ONE10' }).first()).used_count, 0);

      // retry prepare بعد از release -> 409
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId: relCartId,
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 2 }],
          couponCode: 'ONE10',
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'RELEASED',
      );

      // release قبل از prepare -> tombstone
      const tombstoneId = randomUUID();
      assert.deepEqual(await byeMoneyCartService.transition(strapi, { cartId: tombstoneId, buyerExternalUserId: 'buyer-1' }, 'release'), { success: true });
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId: tombstoneId,
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT' && err.reason === 'RELEASED',
      );

      // جلوگیری دوطرفه legacy <-> facts روی یک شناسه
      const factsId = randomUUID();
      await checkoutFactsService.prepareCart(strapi, {
        cartId: factsId,
        buyerExternalUserId: 'buyer-1',
        items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
      });
      await assert.rejects(
        () => byeMoneyCartService.prepare(strapi, {
          cartId: factsId,
          buyerExternalUserId: 'buyer-1',
          externalCourseIds: ['course-1'],
        }),
        (err) => err.status === 409 && err.reason === 'LEGACY_FACTS_CONFLICT',
      );

      const legacyId = randomUUID();
      await byeMoneyCartService.prepare(strapi, {
        cartId: legacyId,
        buyerExternalUserId: 'buyer-1',
        externalCourseIds: ['course-1'],
      });
      await assert.rejects(
        () => checkoutFactsService.prepareCart(strapi, {
          cartId: legacyId,
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'course', externalId: 'course-1', quantity: 1 }],
        }),
        (err) => err.status === 409 && err.reason === 'LEGACY_FACTS_CONFLICT',
      );
      assert.equal(shippingSettingsTouched, 0);
    });
  } finally {
    await knex.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await knex.destroy();
  }
});
