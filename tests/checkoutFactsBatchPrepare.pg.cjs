'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const knexFactory = require('knex');

const stock = require('../src/services/stockReservation');
const checkoutFactsService = require('../src/services/checkoutFactsService');
const cartReservationService = require('../src/services/cartReservationService');
const byeMoneyCartService = require('../src/services/byeMoneyCartService');
const physicalCartService = require('../src/services/physicalCartService');
const couponServiceFactory = require('../src/api/coupon/services/coupon');
const stockMigration = require('../database/migrations/2026.10.22T12.00.00.physical-stock-reservations');
const returnsMigration = require('../database/migrations/2026.11.03T12.00.00.physical-stock-returns');
const setsMigration = require('../database/migrations/2026.12.19T12.00.00.checkout-reservation-sets');

test('SHIP-FACTS-B3 cart-reservations/facts/prepare روی PostgreSQL واقعی', {
  skip: process.env.CHECKOUT_FACTS_BATCH_PG_TESTS !== '1',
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
    pool: { min: 0, max: 12 },
  });

  const schema = `facts_b3_test_${randomUUID().replaceAll('-', '')}`;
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

  // مبدأها عمداً فاقد city.externalId هستند تا عدم وابستگی مسیر facts اثبات شود.
  const ORIGIN_ALPHA = { originId: 'alpha', displayName: 'مبدأ آلفا' };
  const ORIGIN_BETA = { originId: 'beta', displayName: 'مبدأ بتا' };

  let shippingSettingsTouched = 0;
  let nestedConsumeCouponCalled = 0;
  let forceCartDataPruneError = null;
  let recordedLocks = null;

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

  const mapCourseRow = (row) => row && ({ id: row.id, ...row.payload });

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

  const wrapTrx = (trx) => {
    if (!recordedLocks) return trx;
    const origRaw = trx.raw.bind(trx);
    const wrapped = (tableName) => {
      const qb = trx(tableName);
      if (tableName === `${schema}.coupons`) {
        const origForUpdate = qb.forUpdate.bind(qb);
        qb.forUpdate = (...args) => {
          recordedLocks.push(['COUPON_FOR_UPDATE', 'coupons']);
          return origForUpdate(...args);
        };
      }
      return qb;
    };
    Object.setPrototypeOf(wrapped, trx);
    Object.defineProperty(wrapped, 'raw', {
      configurable: true,
      value: (sql, bindings) => {
        if (typeof sql === 'string' && sql.includes('pg_advisory_xact_lock') && Array.isArray(bindings)) {
          const ns = bindings[0];
          const label = ns === cartReservationService.RESERVATION_SET_LOCK
            ? 'SET'
            : ns === stock.PRODUCT_LOCK
              ? 'PRODUCT'
              : ns === stock.RESERVATION_LOCK
                ? 'RESERVATION'
                : String(ns);
          recordedLocks.push([label, bindings[1]]);
        }
        return origRaw(sql, bindings);
      },
    });
    return wrapped;
  };

  const strapi = {
    log: { warn: () => {}, error: () => {}, info: () => {} },
    db: {
      connection: Object.assign(
        (name) => db()(`${schema}.${name}`),
        { raw: (...args) => db().raw(...args) },
      ),
      transaction: (callback) => transaction((trx) => callback({ trx: wrapTrx(trx) })),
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
              throw new Error('shipping_settings must NOT be read in batch-facts-v1');
            },
            findMany: async () => {
              shippingSettingsTouched += 1;
              throw new Error('shipping_settings must NOT be read in batch-facts-v1');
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
              return rows.map(mapCourseRow).find((c) => (
                (!where?.documentId || c.documentId === where.documentId) &&
                (!where?.publishedAt?.$notNull || c.publishedAt != null)
              )) || null;
            },
            update: async ({ where, data }) => {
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
            throw new Error('consumeCoupon (nested transaction) must NOT be called in batch-facts-v1');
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

  const future = () => new Date(Date.now() + 20 * 60 * 1000).toISOString();

  const reset = async ({ stockA = 5, stockA2 = 5, stockB = 5, couponMax = 1, couponType = 'fixed', couponValue = 300, cartData = null } = {}) => {
    shippingSettingsTouched = 0;
    nestedConsumeCouponCalled = 0;
    forceCartDataPruneError = null;
    recordedLocks = null;
    await table(stock.RETURN_TABLE).delete();
    await table(stock.RESERVATION_TABLE).delete();
    await table(stock.INVENTORY_TABLE).delete();
    await table(setsMigration.MEMBERS_TABLE).delete();
    await table(setsMigration.SETS_TABLE).delete();
    await table('byemoney_carts').delete();
    await table('purchase_logs').delete();
    await table('coupons').delete();
    await table('products').delete();
    await table('courses').delete();
    await table('users').delete();

    await table('users').insert([
      {
        document_id: 'buyer-1', confirmed: true, blocked: false, is_foreigner: false,
        courses: JSON.stringify([]), enrolled_chapters: JSON.stringify([]), enrolled_chapter_uuids: JSON.stringify([]),
        address: JSON.stringify(defaultAddress),
        cart_data: cartData == null ? null : JSON.stringify(cartData),
      },
      {
        document_id: 'buyer-2', confirmed: true, blocked: false, is_foreigner: false,
        courses: JSON.stringify([]), enrolled_chapters: JSON.stringify([]), enrolled_chapter_uuids: JSON.stringify([]),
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
        document_id: 'prod-a2', title: 'کالای الف دو', price: 500, discount_percent: 0,
        purchase_price: 250000, purchase_price_currency: 'IRR',
        stock: stockA2, weight: 200, box_type_id: 4, is_fragile: false,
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
          price: 600,
          discountPercent: 0,
          isChaptered: false,
          chapters: [],
          users_permissions_users: [],
          publishedAt: new Date().toISOString(),
        }),
      },
    ]);

    await table('coupons').insert({
      code: 'BATCH1',
      discount_type: couponType,
      discount_value: couponValue,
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
    await transaction((trx) => setsMigration.up(trx));

    await t.test('رزرو چندمبدأیی + دیجیتال، ترتیب ثابت قفل، مصرف یک‌بارهٔ کوپن و سهم تخفیف بدون shipping_settings', async () => {
      await reset({ stockA: 5, stockB: 4, couponMax: 1, couponType: 'fixed', couponValue: 350 });
      recordedLocks = [];
      const setId = randomUUID();
      const res = await checkoutFactsService.prepareReservationSet(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-b', quantity: 1 },
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'course', externalId: 'course-1', quantity: 1 },
        ],
        couponCode: 'batch1',
        expiresAtUtc: future(),
      });

      assert.equal(res.contractVersion, 'batch-facts-v1');
      assert.equal(res.factsVersion, 'facts-v1');
      assert.equal(res.shippingOwner, 'byemoney');
      assert.equal(res.reservationSetId, setId);
      assert.equal(res.state, 'reserved');
      assert.equal(typeof res.quoteVersion, 'string');
      assert.equal(res.couponCode, 'BATCH1');
      assert.equal(res.destinationCityCode, '1001');
      assert.deepEqual(res.groups.map((g) => g.groupKey), ['origin:alpha', 'origin:beta', 'digital']);
      assert.equal(new Set(res.groups.map((g) => g.reservationId)).size, 3);
      assert.equal('shippingOriginCityId' in res, false);
      assert.equal('shippingAmountInNoor' in res, false);
      for (const g of res.groups) {
        assert.equal('shippingOriginCityId' in g, false);
        for (const item of g.items) {
          if (item.parcel) {
            assert.equal('declaredValueIrr' in item.parcel, false);
          }
          assert.equal(item.basePriceInNoor * item.quantity - item.itemDiscountInNoor - item.couponDiscountInNoor, item.netAmountInNoor);
        }
        assert.equal(
          g.totals.couponDiscountInNoor,
          g.items.reduce((s, i) => s + i.couponDiscountInNoor, 0),
        );
      }
      assert.equal(res.totals.couponDiscountInNoor, 350);
      assert.equal(res.groups.reduce((s, g) => s + g.totals.couponDiscountInNoor, 0), 350);

      // ترتیب ثابت قفل: SET -> COUPON -> PRODUCT (مرتب صعودی)
      assert.deepEqual(recordedLocks.slice(0, 4), [
        ['SET', setId],
        ['COUPON_FOR_UPDATE', 'coupons'],
        ['PRODUCT', 'prod-a'],
        ['PRODUCT', 'prod-b'],
      ]);

      // کوپن فقط یک‌بار روی checkout_reservation_sets مصرف شده و روی اعضا null است
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);
      const setRow = await table(setsMigration.SETS_TABLE).where({ reservation_set_id: setId }).first();
      assert.equal(setRow.coupon_code, 'BATCH1');
      assert.equal(setRow.coupon_consumed, true);
      for (const g of res.groups) {
        const memberCart = await table('byemoney_carts').where({ cart_id: g.reservationId }).first();
        assert.equal(memberCart.coupon_code, null);
        assert.equal(memberCart.snapshot.couponCode, null);
        assert.equal(memberCart.snapshot.reservationSetId, setId);
        assert.equal(memberCart.snapshot.contractVersion, 'batch-facts-v1');
      }
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 3);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 3);
      assert.equal(shippingSettingsTouched, 0);
      assert.equal(nestedConsumeCouponCalled, 0);
    });

    await t.test('ROUTE_CHANGED بدون تغییر موجودی و کوپن (تک‌مبدأ، تک‌مبدأ+دیجیتال، فقط دیجیتال)', async () => {
      await reset({ stockA: 3, stockA2: 3, stockB: 3, couponMax: 1 });
      const cases = [
        [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
        [{ type: 'product', externalId: 'prod-a', quantity: 1 }, { type: 'course', externalId: 'course-1', quantity: 1 }],
        [{ type: 'product', externalId: 'prod-a', quantity: 1 }, { type: 'product', externalId: 'prod-a2', quantity: 1 }],
        [{ type: 'course', externalId: 'course-1', quantity: 1 }],
      ];
      for (const items of cases) {
        await assert.rejects(
          () => checkoutFactsService.prepareReservationSet(strapi, {
            reservationSetId: randomUUID(),
            buyerExternalUserId: 'buyer-1',
            items,
            couponCode: 'BATCH1',
            expiresAtUtc: future(),
          }),
          (err) => err.status === 409 && err.code === 'ROUTE_CHANGED',
        );
      }
      assert.equal(Number((await table(setsMigration.SETS_TABLE).count({ c: '*' }).first()).c), 0);
      assert.equal(Number((await table('byemoney_carts').count({ c: '*' }).first()).c), 0);
      assert.equal(Number((await table(stock.RESERVATION_TABLE).count({ c: '*' }).first()).c), 0);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 0);
      await assert.rejects(
        () => checkoutFactsService.prepareReservationSet(strapi, {
          reservationSetId: randomUUID(), buyerExternalUserId: 'buyer-1',
          items: cases[0], couponCode: 'UNKNOWN', expiresAtUtc: future(),
        }),
        (err) => err.status === 409 && err.code === 'ROUTE_CHANGED',
      );
    });

    await t.test('ترتیب سراسری قفل محصولات در check/commit/release و رقابت با prepare', async () => {
      const items = [
        { type: 'product', externalId: 'prod-a', quantity: 1 },
        { type: 'product', externalId: 'prod-b', quantity: 1 },
      ];
      for (const action of ['check', 'commit', 'release']) {
        for (const concurrent of [false, true]) {
          await reset({ stockA: 5, stockB: 5 });
          // ترتیب مبدأها عمداً خلاف ترتیب شناسهٔ کالا است.
          await table('products').where({ document_id: 'prod-a' }).update({ origin_id: 'beta' });
          await table('products').where({ document_id: 'prod-b' }).update({ origin_id: 'alpha' });
          const request = {
            reservationSetId: randomUUID(), buyerExternalUserId: 'buyer-1', items, expiresAtUtc: future(),
          };
          const prepared = await checkoutFactsService.prepareReservationSet(strapi, request);
          const transition = {
            reservationSetId: request.reservationSetId, buyerExternalUserId: 'buyer-1',
            ...(action === 'release' ? {} : { quoteVersion: prepared.quoteVersion }),
            ...(action === 'commit' ? {
              groups: prepared.groups.map((g) => ({
                groupKey: g.groupKey, reservationId: g.reservationId,
                cartId: randomUUID(), purchaseIds: g.items.map(() => randomUUID()),
              })),
            } : {}),
          };
          if (concurrent) {
            await Promise.all([
              cartReservationService[action](strapi, transition),
              checkoutFactsService.prepareReservationSet(strapi, {
                ...request, reservationSetId: randomUUID(), buyerExternalUserId: 'buyer-2',
              }),
            ]);
          } else {
            recordedLocks = [];
            await cartReservationService[action](strapi, transition);
            assert.deepEqual(recordedLocks.filter(([kind]) => kind === 'PRODUCT').slice(0, 2),
              [['PRODUCT', 'prod-a'], ['PRODUCT', 'prod-b']], action);
            recordedLocks = null;
          }
          const expectedState = { check: 'reserved', commit: 'committed', release: 'released' }[action];
          assert.equal((await table(setsMigration.SETS_TABLE).where({ reservation_set_id: request.reservationSetId }).first()).state, expectedState);
          const expectedStock = 5 - (action === 'release' ? 0 : 1) - (concurrent ? 1 : 0);
          for (const document_id of ['prod-a', 'prod-b']) {
            assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id }).first()).available_quantity, expectedStock);
          }
        }
      }
    });

    await t.test('rollback اتمی هنگام شکست یک قلم در مبدأ دوم یا خطای مصرف کوپن', async () => {
      await reset({ stockA: 5, stockB: 0, couponMax: 1 });
      const failStockId = randomUUID();
      await assert.rejects(
        () => checkoutFactsService.prepareReservationSet(strapi, {
          reservationSetId: failStockId,
          buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 2 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        }),
        (err) => err.status === 409 && err.code === 'STOCK_UNAVAILABLE' && err.lines[0]?.groupKey === 'origin:beta',
      );
      assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first(), undefined);
      assert.equal((await table('products').where({ document_id: 'prod-a' }).first()).stock, 5);
      assert.equal(Number((await table(stock.RESERVATION_TABLE).count({ c: '*' }).first()).c), 0);
      assert.equal(Number((await table('byemoney_carts').count({ c: '*' }).first()).c), 0);
      assert.equal(Number((await table(setsMigration.SETS_TABLE).count({ c: '*' }).first()).c), 0);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 0);

      // غیرفعال شدن کوپن بین validate و consumeCouponInTrx
      await reset({ stockA: 5, stockB: 5, couponMax: 1 });
      const origValidate = couponService.validateAndCalculate.bind(couponService);
      let firstCall = true;
      strapi.service = () => ({
        validateAndCalculate: async (...args) => {
          const out = await origValidate(...args);
          if (firstCall) {
            firstCall = false;
            await table('coupons').where({ code: 'BATCH1' }).update({ is_active: false });
          }
          return out;
        },
        consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
      });
      await assert.rejects(
        () => checkoutFactsService.prepareReservationSet(strapi, {
          reservationSetId: randomUUID(),
          buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        }),
        (err) => err.status === 409 && err.code === 'COUPON_INVALID',
      );
      strapi.service = () => ({
        validateAndCalculate: (...args) => couponService.validateAndCalculate(...args),
        consumeCoupon: () => { throw new Error('nested consumeCoupon must NOT be called'); },
      });
      assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first(), undefined);
      assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first(), undefined);
      assert.equal(Number((await table(stock.RESERVATION_TABLE).count({ c: '*' }).first()).c), 0);
      assert.equal(Number((await table('byemoney_carts').count({ c: '*' }).first()).c), 0);
    });

    await t.test('retry هم‌زمان و snapshot فریزشده پس از تغییر قیمت، اتمام موجودی و تغییر آدرس', async () => {
      await reset({ stockA: 1, stockB: 1, couponMax: 1 });
      const setId = randomUUID();
      const req = {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 1 },
          { type: 'product', externalId: 'prod-b', quantity: 1 },
        ],
        couponCode: 'BATCH1',
        expiresAtUtc: future(),
      };
      const [r1, r2] = await Promise.all([
        checkoutFactsService.prepareReservationSet(strapi, req),
        checkoutFactsService.prepareReservationSet(strapi, req),
      ]);
      assert.deepEqual(r1, r2);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 0);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 0);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);

      await table('products').where({ document_id: 'prod-a' }).update({ price: 99999, stock: 0 });
      await table('users').where({ document_id: 'buyer-1' }).update({
        address: JSON.stringify({ ...defaultAddress, fullAddress: 'نشانی جدید پس از رزرو گروهی' }),
      });

      const retried = await checkoutFactsService.prepareReservationSet(strapi, req);
      assert.deepEqual(retried, r1);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);

      await assert.rejects(
        () => checkoutFactsService.prepareReservationSet(strapi, { ...req, couponCode: null }),
        (err) => err.status === 409 && err.code === 'BATCH_CONFLICT',
      );
    });

    await t.test('رقابت Cart و Batch بر سر آخرین موجودی کالا', async () => {
      const seenWinners = new Set();
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await reset({ stockA: 1, stockB: 5, couponMax: 5 });
        const cartReq = {
          cartId: randomUUID(),
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
          couponCode: 'BATCH1',
        };
        const batchReq = {
          reservationSetId: randomUUID(),
          buyerExternalUserId: 'buyer-2',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        };
        const [cartOut, batchOut] = attempt % 2 === 0
          ? await Promise.allSettled([
            checkoutFactsService.prepareCart(strapi, cartReq),
            checkoutFactsService.prepareReservationSet(strapi, batchReq),
          ])
          : (await Promise.allSettled([
            checkoutFactsService.prepareReservationSet(strapi, batchReq),
            checkoutFactsService.prepareCart(strapi, cartReq),
          ])).reverse();

        const winners = [cartOut, batchOut].filter((x) => x.status === 'fulfilled');
        assert.equal(winners.length, 1);
        assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 0);
        assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);

        if (cartOut.status === 'fulfilled') {
          seenWinners.add('cart');
          assert.equal(batchOut.reason.status, 409);
          assert.equal(batchOut.reason.code, 'STOCK_UNAVAILABLE');
          assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first(), undefined);
          assert.equal(Number((await table(setsMigration.SETS_TABLE).count({ c: '*' }).first()).c), 0);
        } else {
          seenWinners.add('batch');
          assert.equal(cartOut.reason.status, 409);
          assert.equal(cartOut.reason.code, 'CART_UNAVAILABLE');
          assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 4);
          assert.equal(await table('byemoney_carts').where({ cart_id: cartReq.cartId }).first(), undefined);
        }
      }
      assert.equal(seenWinners.size >= 1, true);
    });

    await t.test('رقابت Cart و Batch بر سر آخرین ظرفیت کوپن (بدون نشت موجودی بازنده)', async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await reset({ stockA: 5, stockB: 5, couponMax: 1 });
        const cartReq = {
          cartId: randomUUID(),
          buyerExternalUserId: 'buyer-1',
          items: [{ type: 'product', externalId: 'prod-a', quantity: 1 }],
          couponCode: 'BATCH1',
        };
        const batchReq = {
          reservationSetId: randomUUID(),
          buyerExternalUserId: 'buyer-2',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        };
        const [cartOut, batchOut] = attempt % 2 === 0
          ? await Promise.allSettled([
            checkoutFactsService.prepareCart(strapi, cartReq),
            checkoutFactsService.prepareReservationSet(strapi, batchReq),
          ])
          : (await Promise.allSettled([
            checkoutFactsService.prepareReservationSet(strapi, batchReq),
            checkoutFactsService.prepareCart(strapi, cartReq),
          ])).reverse();

        assert.equal([cartOut, batchOut].filter((x) => x.status === 'fulfilled').length, 1);
        assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);
        assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);

        if (cartOut.status === 'fulfilled') {
          assert.equal(batchOut.reason.status, 409);
          assert.equal(batchOut.reason.code, 'COUPON_INVALID');
          assert.equal(await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first(), undefined);
          assert.equal(Number((await table(setsMigration.SETS_TABLE).count({ c: '*' }).first()).c), 0);
        } else {
          assert.equal(cartOut.reason.status, 409);
          assert.equal(cartOut.reason.code, 'CART_CONFLICT');
          assert.equal(cartOut.reason.reason, 'COUPON_INVALID');
          assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 4);
          assert.equal(await table('byemoney_carts').where({ cart_id: cartReq.cartId }).first(), undefined);
        }
      }
    });

    await t.test('چرخهٔ کامل check، commit (حتی پس از انقضا)، پاک‌سازی cartData و restock مستقل هر سفارش با operationId یکتا', async () => {
      const initialCartData = {
        revision: 1,
        state: {
          items: [
            { type: 'product', documentId: 'prod-a', quantity: 4, price: 900 },
            { type: 'product', documentId: 'prod-b', quantity: 2, price: 2000 },
            { type: 'course', documentId: 'course-1', quantity: 1, price: 600 },
          ],
          itemsCount: 3,
          totalPrice: 8200,
        },
      };
      await reset({ stockA: 5, stockB: 5, couponMax: 2, cartData: initialCartData });
      const setId = randomUUID();
      const prepared = await checkoutFactsService.prepareReservationSet(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'product', externalId: 'prod-b', quantity: 1 },
          { type: 'course', externalId: 'course-1', quantity: 1 },
        ],
        couponCode: 'BATCH1',
        expiresAtUtc: future(),
      });

      const grpAlpha = prepared.groups.find((g) => g.groupKey === 'origin:alpha');
      const grpBeta = prepared.groups.find((g) => g.groupKey === 'origin:beta');
      const grpDigital = prepared.groups.find((g) => g.groupKey === 'digital');

      // check موفق
      const checked = await cartReservationService.check(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        quoteVersion: prepared.quoteVersion,
      });
      assert.equal(checked.state, 'reserved');
      assert.equal(checked.quoteVersion, prepared.quoteVersion);

      // شبیه‌سازی انقضا -> check باید RESERVATION_EXPIRED بدهد بدون آزادسازی
      await table(setsMigration.SETS_TABLE).where({ reservation_set_id: setId }).update({
        snapshot: JSON.stringify({ ...prepared, expiresAtUtc: new Date(Date.now() - 5000).toISOString() }),
      });
      await assert.rejects(
        () => cartReservationService.check(strapi, {
          reservationSetId: setId,
          buyerExternalUserId: 'buyer-1',
          quoteVersion: prepared.quoteVersion,
        }),
        (err) => err.status === 409 && err.code === 'RESERVATION_EXPIRED',
      );
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 3);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);

      // rollback commit هنگام خطای DB در cartDataPruner
      const pidA = randomUUID();
      const pidB = randomUUID();
      const pidCourse = randomUUID();
      const commitGroups = [
        { groupKey: 'origin:alpha', reservationId: grpAlpha.reservationId, cartId: randomUUID(), purchaseIds: [pidA] },
        { groupKey: 'origin:beta', reservationId: grpBeta.reservationId, cartId: randomUUID(), purchaseIds: [pidB] },
        { groupKey: 'digital', reservationId: grpDigital.reservationId, cartId: randomUUID(), purchaseIds: [pidCourse] },
      ];
      forceCartDataPruneError = Object.assign(new Error('prune boom'), { code: 'XX000' });
      await assert.rejects(
        () => cartReservationService.commit(strapi, {
          reservationSetId: setId,
          buyerExternalUserId: 'buyer-1',
          quoteVersion: prepared.quoteVersion,
          groups: commitGroups,
        }),
        /prune boom/,
      );
      assert.equal((await table(setsMigration.SETS_TABLE).where({ reservation_set_id: setId }).first()).state, 'reserved');
      assert.equal((await table(stock.RESERVATION_TABLE).where({ reservation_id: grpAlpha.reservationId }).first()).state, 'reserved');
      forceCartDataPruneError = null;

      // commit معتبر حتی پس از انقضا (D21)
      const committed = await cartReservationService.commit(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        quoteVersion: prepared.quoteVersion,
        groups: commitGroups,
      });
      assert.deepEqual(committed, { reservationSetId: setId, state: 'committed' });

      // retry idempotent روی commit و prepare
      assert.deepEqual(
        await cartReservationService.commit(strapi, {
          reservationSetId: setId,
          buyerExternalUserId: 'buyer-1',
          quoteVersion: prepared.quoteVersion,
          groups: commitGroups,
        }),
        { reservationSetId: setId, state: 'committed' },
      );
      const retryPrepared = await checkoutFactsService.prepareReservationSet(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'product', externalId: 'prod-b', quantity: 1 },
          { type: 'course', externalId: 'course-1', quantity: 1 },
        ],
        couponCode: 'BATCH1',
        expiresAtUtc: future(),
      });
      assert.equal(retryPrepared.state, 'committed');
      assert.equal(retryPrepared.quoteVersion, prepared.quoteVersion);

      // پاک‌سازی cartData با subtractQuantity: true
      const userAfter = await table('users').where({ document_id: 'buyer-1' }).first();
      assert.equal(userAfter.cart_data.revision, 2);
      assert.deepEqual(
        userAfter.cart_data.state.items.map((i) => [i.documentId, i.quantity]),
        [['prod-a', 2], ['prod-b', 1]],
      );

      // restock مستقل هر سفارش با operationId یکتا
      const opA = randomUUID();
      const opB = randomUUID();
      const rsA1 = await physicalCartService.restock(strapi, {
        cartId: grpAlpha.reservationId,
        operationId: opA,
        items: [{ purchaseId: pidA, quantity: 1 }],
      });
      assert.deepEqual(rsA1, { success: true, restocked: true });
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 4);

      // تکرار همان operationId بدون اثر
      const rsA2 = await physicalCartService.restock(strapi, {
        cartId: grpAlpha.reservationId,
        operationId: opA,
        items: [{ purchaseId: pidA, quantity: 1 }],
      });
      assert.deepEqual(rsA2, { success: true, restocked: false });
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 4);

      // استفاده مجدد opA برای سفارش B رد می‌شود
      await assert.rejects(
        () => physicalCartService.restock(strapi, {
          cartId: grpBeta.reservationId,
          operationId: opA,
          items: [{ purchaseId: pidB, quantity: 1 }],
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );

      // restock مستقل سفارش B با opB
      const rsB = await physicalCartService.restock(strapi, {
        cartId: grpBeta.reservationId,
        operationId: opB,
        items: [{ purchaseId: pidB, quantity: 1 }],
      });
      assert.deepEqual(rsB, { success: true, restocked: true });
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 5);

      // purchaseId گروه B روی گروه A رد می‌شود و restock روی دیجیتال رد می‌شود
      await assert.rejects(
        () => physicalCartService.restock(strapi, {
          cartId: grpAlpha.reservationId,
          operationId: randomUUID(),
          items: [{ purchaseId: pidB, quantity: 1 }],
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );
      await assert.rejects(
        () => physicalCartService.restock(strapi, {
          cartId: grpDigital.reservationId,
          operationId: randomUUID(),
          items: [{ purchaseId: pidCourse, quantity: 1 }],
        }),
        (err) => err.status === 409 && err.code === 'CART_CONFLICT',
      );

      // release روی committed رد می‌شود و کوپن دست‌نخورده می‌ماند
      await assert.rejects(
        () => cartReservationService.release(strapi, { reservationSetId: setId, buyerExternalUserId: 'buyer-1' }),
        (err) => err.status === 409 && err.code === 'BATCH_CONFLICT',
      );
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 1);

      // جلوگیری از دستکاری عضو از مسیر تک‌سبد
      await assert.rejects(
        () => byeMoneyCartService.transition(strapi, {
          cartId: grpAlpha.reservationId,
          buyerExternalUserId: 'buyer-1',
        }, 'release'),
        (err) => err.status === 409,
      );
    });

    await t.test('release یک‌باره، tombstone پیش از prepare و جلوگیری دوطرفه legacy/facts', async () => {
      await reset({ stockA: 3, stockB: 3, couponMax: 2 });
      const relSetId = randomUUID();
      await checkoutFactsService.prepareReservationSet(strapi, {
        reservationSetId: relSetId,
        buyerExternalUserId: 'buyer-1',
        items: [
          { type: 'product', externalId: 'prod-a', quantity: 2 },
          { type: 'product', externalId: 'prod-b', quantity: 1 },
        ],
        couponCode: 'BATCH1',
        expiresAtUtc: future(),
      });

      assert.deepEqual(
        await cartReservationService.release(strapi, { reservationSetId: relSetId, buyerExternalUserId: 'buyer-1' }),
        { reservationSetId: relSetId, state: 'released' },
      );
      assert.deepEqual(
        await cartReservationService.release(strapi, { reservationSetId: relSetId, buyerExternalUserId: 'buyer-1' }),
        { reservationSetId: relSetId, state: 'released' },
      );
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-a' }).first()).available_quantity, 3);
      assert.equal((await table(stock.INVENTORY_TABLE).where({ document_id: 'prod-b' }).first()).available_quantity, 3);
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 0);

      // tombstone پیش از prepare
      const tombId = randomUUID();
      assert.deepEqual(
        await cartReservationService.release(strapi, { reservationSetId: tombId, buyerExternalUserId: 'buyer-1' }),
        { reservationSetId: tombId, state: 'released' },
      );
      await assert.rejects(
        () => checkoutFactsService.prepareReservationSet(strapi, {
          reservationSetId: tombId,
          buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 1 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        }),
        (err) => err.status === 409 && err.code === 'BATCH_CONFLICT',
      );
      assert.equal((await table('coupons').where({ code: 'BATCH1' }).first()).used_count, 0);

      // legacy prepare روی رکورد batch-facts-v1
      await assert.rejects(
        () => cartReservationService.prepare(strapi, {
          reservationSetId: relSetId,
          buyerExternalUserId: 'buyer-1',
          items: [
            { type: 'product', externalId: 'prod-a', quantity: 2 },
            { type: 'product', externalId: 'prod-b', quantity: 1 },
          ],
          couponCode: 'BATCH1',
          expiresAtUtc: future(),
        }),
        (err) => err.status === 409 && err.code === 'BATCH_CONFLICT',
      );
      assert.equal(shippingSettingsTouched, 0);
    });
  } finally {
    await knex.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await knex.destroy();
  }
});
