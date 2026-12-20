'use strict';

const http = require('node:http');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const knexFactory = require('knex');

const stock = require('../src/services/stockReservation');
const reservationService = require('../src/services/cartReservationService');
const byeMoneyCartService = require('../src/services/byeMoneyCartService');
const byeMoneyOrigins = require('../src/services/byeMoneyShippingOrigins');
const physicalCartService = require('../src/services/physicalCartService');
const couponServiceFactory = require('../src/api/coupon/services/coupon');
const migration = require('../database/migrations/2026.12.19T12.00.00.checkout-reservation-sets');

test('رزرو چندمبدأیی I17 روی PostgreSQL واقعی', {
  skip: process.env.CART_RESERVATIONS_PG_TESTS !== '1',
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
    pool: { min: 0, max: 8 },
  });
  const schema = `cart_res_test_${randomUUID().replaceAll('-', '')}`;
  const storage = new AsyncLocalStorage();
  const db = () => storage.getStore() || knex;
  const table = (name) => db()(`${schema}.${name}`);
  const transaction = (callback) => knex.transaction(async (trx) => {
    await trx.raw('SET LOCAL search_path TO ??', [schema]);
    return storage.run(trx, () => callback(trx));
  });

  const ORIGIN_TABRIZ = { originId: 'tabriz', displayName: 'تبریز', city: { externalId: 74, name: 'تبریز' } };
  const ORIGIN_RAMSAR = { originId: 'ramsar', displayName: 'رامسر', city: { externalId: 573, name: 'رامسر' } };
  const ORIGIN_RASHT = { originId: 'rasht', displayName: 'رشت', city: { externalId: 120, name: 'رشت' } };
  const buyer = {
    id: 1,
    documentId: 'buyer-pg-1',
    confirmed: true,
    blocked: false,
    is_foreigner: false,
    courses: [],
    address: {
      postalCode: '1234567890',
      fullAddress: 'تهران، خیابان ولیعصر، پلاک ۱۰، واحد ۲',
      recipientName: 'مریم',
      recipientPhone: '09120000000',
      cityLink: { documentId: 'city-1', name: 'تهران', province: { name: 'تهران' } },
    },
  };

  const toProductDto = (row) => row && ({
    id: row.id,
    documentId: row.document_id,
    slug: row.document_id,
    title: row.title,
    price: Number(row.price),
    discountPercent: 0,
    stock: Number(row.stock),
    weight: 300,
    boxTypeId: 4,
    isFragile: false,
    isAvailable: row.is_available,
    publishedAt: row.published_at,
    shippingOrigin: row.origin_id === 'tabriz'
      ? ORIGIN_TABRIZ
      : row.origin_id === 'ramsar'
        ? ORIGIN_RAMSAR
        : row.origin_id === 'rasht'
          ? ORIGIN_RASHT
          : null,
  });

  const mapCouponRow = (c) => c && ({
    id: c.id,
    code: c.code,
    discountType: c.discount_type,
    discountValue: Number(c.discount_value),
    appliesToAllProducts: c.applies_to_all_products,
    isActive: c.is_active,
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
          return {
            tableName: `${schema}.products`,
            attributes: { documentId: { columnName: 'document_id' }, stock: { columnName: 'stock' } },
          };
        },
      },
      query: (uid) => {
        if (uid === 'plugin::users-permissions.user') {
          return { findOne: async () => buyer };
        }
        if (uid === 'api::shipping-setting.shipping-setting') {
          return { findOne: async () => ({ costMode: 'fixed', fixedAmountInNoor: 40, rialPerNoorForShipping: 10000 }) };
        }
        if (uid === 'api::city.city') {
          return { findOne: async () => ({ externalId: 1 }) };
        }
        if (uid === 'api::coupon.coupon') {
          return {
            findMany: async ({ where }) => table('coupons').whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi]),
            findOne: async ({ where }) => table('coupons').whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi]).first(),
            update: async ({ where, data }) => table('coupons').where({ id: where.id }).update({ used_count: data.usedCount }),
          };
        }
        if (uid === 'api::byemoney-cart.byemoney-cart') {
          return {
            findOne: async ({ where }) => {
              const row = await table('byemoney_carts').where({ cart_id: where.cartId }).first();
              if (!row) return null;
              return {
                id: row.id,
                cartId: row.cart_id,
                buyerExternalUserId: row.buyer_external_user_id,
                fingerprint: row.fingerprint,
                couponCode: row.coupon_code,
                state: row.state,
                snapshot: typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot,
                purchaseIds: typeof row.purchase_ids === 'string' ? JSON.parse(row.purchase_ids) : row.purchase_ids,
              };
            },
            create: async ({ data }) => table('byemoney_carts').insert({
              cart_id: data.cartId,
              buyer_external_user_id: data.buyerExternalUserId,
              fingerprint: data.fingerprint,
              coupon_code: data.couponCode,
              state: data.state,
              snapshot: JSON.stringify(data.snapshot),
            }),
            update: async ({ where, data }) => table('byemoney_carts').where({ id: where.id }).update({
              ...(data.state ? { state: data.state } : {}),
              ...(data.purchaseIds ? { purchase_ids: JSON.stringify(data.purchaseIds) } : {}),
            }),
          };
        }
        if (uid === 'api::product.product') {
          return {
            findMany: async ({ where }) => (await table('products').where({ document_id: where.documentId }).orderBy('id')).map(toProductDto),
          };
        }
        return { findOne: async () => null, findMany: async () => [] };
      },
    },
    documents: () => ({
      findOne: async ({ documentId }) => toProductDto(
        await table('products').where({ document_id: documentId }).whereNotNull('published_at').first(),
      ),
    }),
    service: (uid) => (uid === 'api::coupon.coupon' ? couponService : null),
  };

  const reset = async ({ stockA = 1, stockB = 2, maxUsage = 1 } = {}) => {
    await table('physical_stock_returns').delete();
    await table('physical_stock_reservations').delete();
    await table('physical_product_inventory').delete();
    await table(migration.MEMBERS_TABLE).delete();
    await table(migration.SETS_TABLE).delete();
    await table('byemoney_carts').delete();
    await table('coupons').delete();
    await table('products').delete();
    await table('products').insert([
      { document_id: 'prod-tabriz', title: 'کالا تبریز', price: 100, stock: stockA, origin_id: 'tabriz', published_at: new Date(), is_available: true },
      { document_id: 'prod-ramsar', title: 'کالا رامسر', price: 200, stock: stockB, origin_id: 'ramsar', published_at: new Date(), is_available: true },
    ]);
    await table('coupons').insert({
      code: 'ONE',
      discount_type: 'fixed',
      discount_value: 30,
      applies_to_all_products: true,
      is_active: true,
      max_usage: maxUsage,
      used_count: 0,
    });
  };

  const future = () => new Date(Date.now() + 20 * 60 * 1000).toISOString();

  // Map snake_case DB coupon fields into camelCase for couponService.
  const origCouponQuery = strapi.db.query;
  strapi.db.query = (uid) => {
    if (uid !== 'api::coupon.coupon') return origCouponQuery(uid);
    const mapCoupon = (c) => c && ({
      id: c.id,
      code: c.code,
      discountType: c.discount_type,
      discountValue: Number(c.discount_value),
      appliesToAllProducts: c.applies_to_all_products,
      isActive: c.is_active,
      maxUsage: Number(c.max_usage),
      usedCount: Number(c.used_count),
    });
    return {
      findMany: async ({ where }) => (await table('coupons').whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi])).map(mapCoupon),
      findOne: async ({ where }) => mapCoupon(await table('coupons').whereRaw('LOWER(code) = LOWER(?)', [where.code.$eqi]).first()),
      update: async ({ where, data }) => table('coupons').where({ id: where.id }).update({ used_count: data.usedCount }),
    };
  };
  const origDocuments = strapi.documents;
  strapi.documents = (uid) => {
    if (uid === 'api::coupon.coupon') {
      return {
        findMany: async ({ filters }) => (await table('coupons').whereRaw('LOWER(code) = LOWER(?)', [filters.code.$eqi])).map((c) => ({
          id: c.id,
          code: c.code,
          discountType: c.discount_type,
          discountValue: Number(c.discount_value),
          appliesToAllProducts: c.applies_to_all_products,
          isActive: c.is_active,
          maxUsage: Number(c.max_usage),
          usedCount: Number(c.used_count),
        })),
      };
    }
    return origDocuments(uid);
  };

  try {
    await knex.schema.createSchema(schema);
    await knex.schema.withSchema(schema).createTable('products', (b) => {
      b.increments('id');
      b.string('document_id');
      b.string('title');
      b.decimal('price');
      b.integer('stock');
      b.string('origin_id');
      b.timestamp('published_at');
      b.boolean('is_available');
    });
    await knex.schema.withSchema(schema).createTable('coupons', (b) => {
      b.increments('id');
      b.string('code');
      b.string('discount_type');
      b.decimal('discount_value');
      b.boolean('applies_to_all_products');
      b.boolean('is_active');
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
    });
    await transaction((trx) => require('../database/migrations/2026.10.22T12.00.00.physical-stock-reservations').up(trx));
    await transaction((trx) => require('../database/migrations/2026.11.03T12.00.00.physical-stock-returns').up(trx));
    await transaction((trx) => migration.up(trx));

    await t.test('migration down و up بدون خطا اجرا می‌شوند', async () => {
      await transaction((trx) => migration.down(trx));
      assert.equal(await knex.schema.withSchema(schema).hasTable(migration.SETS_TABLE), false);
      await transaction((trx) => migration.up(trx));
      assert.equal(await knex.schema.withSchema(schema).hasTable(migration.SETS_TABLE), true);
      assert.equal(await knex.schema.withSchema(schema).hasTable(migration.MEMBERS_TABLE), true);
    });

    await t.test('رقابت دو prepare روی آخرین موجودی و آخرین ظرفیت کوپن', async () => {
      await reset({ stockA: 1, stockB: 2, maxUsage: 1 });
      const items = [
        { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
        { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
      ];
      const results = await Promise.allSettled([
        reservationService.prepare(strapi, { reservationSetId: randomUUID(), buyerExternalUserId: buyer.documentId, items, couponCode: 'ONE', expiresAtUtc: future() }),
        reservationService.prepare(strapi, { reservationSetId: randomUUID(), buyerExternalUserId: buyer.documentId, items, couponCode: 'ONE', expiresAtUtc: future() }),
      ]);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const coupon = await table('coupons').first();
      assert.equal(Number(coupon.used_count), 1);
      const invA = await table('physical_product_inventory').where({ document_id: 'prod-tabriz' }).first();
      const invB = await table('physical_product_inventory').where({ document_id: 'prod-ramsar' }).first();
      assert.equal(invA.available_quantity, 0);
      assert.equal(invB.available_quantity, 1);
    });

    await t.test('commit، مسدودسازی مسیر قدیمی و restock مستقل عضو با reservationId', async () => {
      await reset({ stockA: 2, stockB: 2, maxUsage: 2 });
      const setId = randomUUID();
      const prepared = await reservationService.prepare(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: buyer.documentId,
        items: [
          { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
          { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
        ],
        couponCode: 'ONE',
        expiresAtUtc: future(),
      });
      const member = prepared.details.find((d) => d.groupKey === 'origin:tabriz');
      await assert.rejects(() => byeMoneyCartService.transition(strapi, {
        cartId: member.reservationId,
        buyerExternalUserId: buyer.documentId,
      }, 'release'), { status: 409 });

      const commitGroups = prepared.details.map((d) => ({
        groupKey: d.groupKey,
        reservationId: d.reservationId,
        cartId: randomUUID(),
        purchaseIds: [randomUUID()],
      }));
      await reservationService.commit(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: buyer.documentId,
        quoteVersion: prepared.quoteVersion,
        groups: commitGroups,
      });

      const tabrizCommit = commitGroups.find((g) => g.groupKey === 'origin:tabriz');
      const restockRes = await physicalCartService.restock(strapi, {
        cartId: tabrizCommit.reservationId,
        operationId: randomUUID(),
        items: [{ purchaseId: tabrizCommit.purchaseIds[0], quantity: 1 }],
      });
      assert.deepEqual(restockRes, { success: true, restocked: true });
      const invA = await table('physical_product_inventory').where({ document_id: 'prod-tabriz' }).first();
      const invB = await table('physical_product_inventory').where({ document_id: 'prod-ramsar' }).first();
      assert.equal(invA.available_quantity, 2);
      assert.equal(invB.available_quantity, 1);
    });

    await t.test('آزادسازی پیش‌دستانه مانع prepare دیررس و آزادسازی تکراری کوپن را یک‌بار برمی‌گرداند', async () => {
      await reset({ stockA: 2, stockB: 2, maxUsage: 1 });
      const earlyId = randomUUID();
      await reservationService.release(strapi, { reservationSetId: earlyId, buyerExternalUserId: buyer.documentId });
      await assert.rejects(() => reservationService.prepare(strapi, {
        reservationSetId: earlyId,
        buyerExternalUserId: buyer.documentId,
        items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
        couponCode: 'ONE',
        expiresAtUtc: future(),
      }), { status: 409, code: 'BATCH_CONFLICT' });
      assert.equal(Number((await table('coupons').first()).used_count), 0);

      const normalId = randomUUID();
      await reservationService.prepare(strapi, {
        reservationSetId: normalId,
        buyerExternalUserId: buyer.documentId,
        items: [
          { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
          { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
        ],
        couponCode: 'ONE',
        expiresAtUtc: future(),
      });
      assert.equal(Number((await table('coupons').first()).used_count), 1);
      await Promise.all([
        reservationService.release(strapi, { reservationSetId: normalId, buyerExternalUserId: buyer.documentId }),
        reservationService.release(strapi, { reservationSetId: normalId, buyerExternalUserId: buyer.documentId }),
      ]);
      assert.equal(Number((await table('coupons').first()).used_count), 0);
      assert.equal((await table('physical_product_inventory').where({ document_id: 'prod-tabriz' }).first()).available_quantity, 2);
      assert.equal((await table('physical_product_inventory').where({ document_id: 'prod-ramsar' }).first()).available_quantity, 2);
    });

    await t.test('رقابت commit و release دقیقاً یک برنده دارد و commit پس از انقضا پذیرفته می‌شود', async () => {
      await reset({ stockA: 1, stockB: 1, maxUsage: 1 });
      const setId = randomUUID();
      const prepared = await reservationService.prepare(strapi, {
        reservationSetId: setId,
        buyerExternalUserId: buyer.documentId,
        items: [
          { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
          { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
        ],
        couponCode: 'ONE',
        expiresAtUtc: future(),
      });
      await table(migration.SETS_TABLE).where({ reservation_set_id: setId }).update({ expires_at: new Date(0) });
      const commitGroups = prepared.details.map((d) => ({
        groupKey: d.groupKey,
        reservationId: d.reservationId,
        cartId: randomUUID(),
        purchaseIds: [randomUUID()],
      }));
      const race = await Promise.allSettled([
        reservationService.commit(strapi, {
          reservationSetId: setId,
          buyerExternalUserId: buyer.documentId,
          quoteVersion: prepared.quoteVersion,
          groups: commitGroups,
        }),
        reservationService.release(strapi, {
          reservationSetId: setId,
          buyerExternalUserId: buyer.documentId,
        }),
      ]);
      assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
      const setRow = await table(migration.SETS_TABLE).where({ reservation_set_id: setId }).first();
      const invA = (await table('physical_product_inventory').where({ document_id: 'prod-tabriz' }).first()).available_quantity;
      const couponUsed = Number((await table('coupons').first()).used_count);
      assert.equal(invA, setRow.state === 'committed' ? 0 : 1);
      assert.equal(couponUsed, setRow.state === 'committed' ? 1 : 0);
    });

    await t.test('rollback کامل هنگام شکست قلم دوم روی PostgreSQL', async () => {
      await reset({ stockA: 1, stockB: 0, maxUsage: 1 });
      await assert.rejects(() => reservationService.prepare(strapi, {
        reservationSetId: randomUUID(),
        buyerExternalUserId: buyer.documentId,
        items: [
          { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
          { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
        ],
        couponCode: 'ONE',
        expiresAtUtc: future(),
      }), { status: 409, code: 'STOCK_UNAVAILABLE' });
      assert.equal(Number((await table('coupons').first()).used_count), 0);
      assert.equal((await table(migration.SETS_TABLE)).length, 0);
      assert.equal((await table('byemoney_carts')).length, 0);
      assert.equal((await table('physical_stock_reservations')).length, 0);
      assert.equal((await table('products').where({ document_id: 'prod-tabriz' }).first()).stock, 1);
    });

    await t.test('REGION-02-REVIEW: تک‌مبدأ و چندمبدأ در حالت local/byemoney، خطای مبدأ غیرفعال و تکرار/check/commit/release هنگام قطعی', async () => {
      const originalAuthority = process.env.SHIPPING_ORIGIN_AUTHORITY;
      const originalApiUrl = process.env.BYEMONEY_API_URL;
      const originalTimeout = process.env.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS;
      let serverMode = 'active';
      let calls = 0;
      const activeOrigins = [
        { originId: 'ramsar', displayName: 'رامسر (مرجع)', region: { id: 'reg-north', code: 'north', displayName: 'شمال' } },
        { originId: 'rasht', displayName: 'رشت (مرجع)', region: { id: 'reg-north', code: 'north', displayName: 'شمال' } },
      ];
      const server = http.createServer((req, res) => {
        if (req.url === '/api/shipping-origins') {
          calls += 1;
          if (serverMode === 'outage') {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'unavailable' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(activeOrigins));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      const apiUrl = `http://127.0.0.1:${port}`;

      const seedWithRasht = async () => {
        await reset({ stockA: 3, stockB: 3, maxUsage: 5 });
        await table('products').insert({
          document_id: 'prod-rasht',
          title: 'کالا رشت',
          price: 150,
          stock: 3,
          origin_id: 'rasht',
          published_at: new Date(),
          is_available: true,
        });
      };

      try {
        // ۱) حالت local: بدون تماس با بای‌مانی حتی در زمان قطعی
        process.env.SHIPPING_ORIGIN_AUTHORITY = 'local';
        process.env.BYEMONEY_API_URL = apiUrl;
        process.env.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS = '2000';
        byeMoneyOrigins.clearCache();
        serverMode = 'outage';
        calls = 0;
        await seedWithRasht();

        const localSingleId = randomUUID();
        const localSinglePreview = await physicalCartService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
          couponCode: null,
        });
        assert.equal(localSinglePreview.shippingOriginId, 'tabriz');
        const localSinglePrepared = await physicalCartService.prepare(strapi, {
          cartId: localSingleId,
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
          couponCode: null,
        });
        assert.equal(localSinglePrepared.shippingOriginId, 'tabriz');
        await byeMoneyCartService.transition(strapi, { cartId: localSingleId, buyerExternalUserId: buyer.documentId }, 'check');
        await byeMoneyCartService.transition(strapi, { cartId: localSingleId, buyerExternalUserId: buyer.documentId, purchaseIds: [randomUUID()] }, 'commit');

        const localMultiId = randomUUID();
        const localMultiPreview = await reservationService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
          ],
          couponCode: null,
        });
        assert.equal(localMultiPreview.route, 'Batch');
        const localMultiPrepared = await reservationService.prepare(strapi, {
          reservationSetId: localMultiId,
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
          ],
          couponCode: null,
          expiresAtUtc: future(),
        });
        await reservationService.commit(strapi, {
          reservationSetId: localMultiId,
          buyerExternalUserId: buyer.documentId,
          quoteVersion: localMultiPrepared.quoteVersion,
          groups: localMultiPrepared.details.map((d) => ({
            groupKey: d.groupKey,
            reservationId: d.reservationId,
            cartId: randomUUID(),
            purchaseIds: [randomUUID()],
          })),
        });
        assert.equal(calls, 0);

        // ۲) حالت byemoney: فعال + رد مبدأ غیرفعال + دو مبدأ هم‌منطقه با یک تماس
        process.env.SHIPPING_ORIGIN_AUTHORITY = 'byemoney';
        serverMode = 'active';
        byeMoneyOrigins.clearCache();
        await seedWithRasht();

        // رد تبریز غیرفعال در تک‌سبد و چندمبدأ بدون ایجاد اثر جانبی
        await assert.rejects(() => physicalCartService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
          couponCode: null,
        }), { status: 409, code: 'CART_CONFLICT' });
        await assert.rejects(() => physicalCartService.prepare(strapi, {
          cartId: randomUUID(),
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-tabriz', quantity: 1 }],
          couponCode: 'ONE',
        }), { status: 409, code: 'CART_CONFLICT' });
        await assert.rejects(() => reservationService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
          ],
          couponCode: null,
        }), { status: 409, code: 'ORIGIN_INVALID' });
        await assert.rejects(() => reservationService.prepare(strapi, {
          reservationSetId: randomUUID(),
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-tabriz', quantity: 1 },
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
          ],
          couponCode: 'ONE',
          expiresAtUtc: future(),
        }), { status: 409, code: 'ORIGIN_INVALID' });
        assert.equal(Number((await table('coupons').first()).used_count), 0);
        assert.equal((await table('byemoney_carts')).length, 0);
        assert.equal((await table(migration.SETS_TABLE)).length, 0);
        assert.equal((await table('physical_stock_reservations')).length, 0);

        // خرید تک‌مبدأ فعال، سپس قطعی بای‌مانی و اجرای موفق تکرار prepare و check/commit
        calls = 0;
        const singleId = randomUUID();
        const singleReq = {
          cartId: singleId,
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-ramsar', quantity: 1 }],
          couponCode: null,
        };
        const singlePrepared = await physicalCartService.prepare(strapi, singleReq);
        assert.equal(calls, 1);

        // خرید چندمبدأ با دو مبدأ هم‌منطقه (ramsar و rasht در north) — دو گروه مجزا، یک تماس
        calls = 0;
        const multiId = randomUUID();
        const multiReq = {
          reservationSetId: multiId,
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
            { type: 'product', externalId: 'prod-rasht', quantity: 1 },
          ],
          couponCode: 'ONE',
          expiresAtUtc: future(),
        };
        const multiPreview = await reservationService.preview(strapi, {
          buyerExternalUserId: multiReq.buyerExternalUserId,
          items: multiReq.items,
          couponCode: multiReq.couponCode,
        });
        assert.equal(calls, 1);
        assert.equal(multiPreview.route, 'Batch');
        assert.deepEqual(multiPreview.quote.groups.map((g) => g.groupKey), ['origin:ramsar', 'origin:rasht']);

        calls = 0;
        const multiPrepared = await reservationService.prepare(strapi, multiReq);
        assert.equal(calls, 1);

        // ۳) قطعی کامل بای‌مانی: خریدهای جدید 503 می‌دهند؛ تکرار رزرو و check/commit/release بدون تماس ادامه می‌یابند
        serverMode = 'outage';
        byeMoneyOrigins.clearCache();
        calls = 0;

        const retrySingle = await physicalCartService.prepare(strapi, singleReq);
        assert.deepEqual(retrySingle, singlePrepared);
        await byeMoneyCartService.transition(strapi, { cartId: singleId, buyerExternalUserId: buyer.documentId }, 'check');
        await byeMoneyCartService.transition(strapi, { cartId: singleId, buyerExternalUserId: buyer.documentId, purchaseIds: [randomUUID()] }, 'commit');

        const retryMulti = await reservationService.prepare(strapi, multiReq);
        assert.deepEqual(retryMulti, multiPrepared);
        await reservationService.commit(strapi, {
          reservationSetId: multiId,
          buyerExternalUserId: buyer.documentId,
          quoteVersion: multiPrepared.quoteVersion,
          groups: multiPrepared.details.map((d) => ({
            groupKey: d.groupKey,
            reservationId: d.reservationId,
            cartId: randomUUID(),
            purchaseIds: [randomUUID()],
          })),
        });

        // تکرار آزادسازی مجموعهٔ دیگر هنگام قطعی
        const releasedSetId = randomUUID();
        serverMode = 'active';
        byeMoneyOrigins.clearCache();
        await reservationService.prepare(strapi, {
          ...multiReq,
          reservationSetId: releasedSetId,
          couponCode: null,
        });
        serverMode = 'outage';
        byeMoneyOrigins.clearCache();
        calls = 0;
        await reservationService.release(strapi, { reservationSetId: releasedSetId, buyerExternalUserId: buyer.documentId });
        assert.equal(calls, 0);

        // آزادسازی سبد تک‌مبدأ هنگام قطعی
        const singleReleaseId = randomUUID();
        serverMode = 'active';
        byeMoneyOrigins.clearCache();
        await physicalCartService.prepare(strapi, {
          cartId: singleReleaseId,
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-rasht', quantity: 1 }],
          couponCode: null,
        });
        serverMode = 'outage';
        byeMoneyOrigins.clearCache();
        calls = 0;
        await byeMoneyCartService.transition(strapi, { cartId: singleReleaseId, buyerExternalUserId: buyer.documentId }, 'release');
        assert.equal(calls, 0);

        // خریدهای جدید هنگام قطعی با 503 رد می‌شوند و هیچ اثری نمی‌گذارند
        const beforeCarts = (await table('byemoney_carts')).length;
        const beforeSets = (await table(migration.SETS_TABLE)).length;
        const beforeCoupon = Number((await table('coupons').first()).used_count);
        await assert.rejects(() => physicalCartService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-ramsar', quantity: 1 }],
          couponCode: null,
        }), { status: 503, code: 'CART_UNAVAILABLE' });
        await assert.rejects(() => physicalCartService.prepare(strapi, {
          cartId: randomUUID(),
          buyerExternalUserId: buyer.documentId,
          items: [{ type: 'product', externalId: 'prod-ramsar', quantity: 1 }],
          couponCode: 'ONE',
        }), { status: 503, code: 'CART_UNAVAILABLE' });
        await assert.rejects(() => reservationService.preview(strapi, {
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
            { type: 'product', externalId: 'prod-rasht', quantity: 1 },
          ],
          couponCode: null,
        }), { status: 503, code: 'BATCH_UNAVAILABLE' });
        await assert.rejects(() => reservationService.prepare(strapi, {
          reservationSetId: randomUUID(),
          buyerExternalUserId: buyer.documentId,
          items: [
            { type: 'product', externalId: 'prod-ramsar', quantity: 1 },
            { type: 'product', externalId: 'prod-rasht', quantity: 1 },
          ],
          couponCode: 'ONE',
          expiresAtUtc: future(),
        }), { status: 503, code: 'BATCH_UNAVAILABLE' });
        assert.equal((await table('byemoney_carts')).length, beforeCarts);
        assert.equal((await table(migration.SETS_TABLE)).length, beforeSets);
        assert.equal(Number((await table('coupons').first()).used_count), beforeCoupon);
      } finally {
        byeMoneyOrigins.clearCache();
        if (originalAuthority === undefined) delete process.env.SHIPPING_ORIGIN_AUTHORITY;
        else process.env.SHIPPING_ORIGIN_AUTHORITY = originalAuthority;
        if (originalApiUrl === undefined) delete process.env.BYEMONEY_API_URL;
        else process.env.BYEMONEY_API_URL = originalApiUrl;
        if (originalTimeout === undefined) delete process.env.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS;
        else process.env.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS = originalTimeout;
        await new Promise((resolve) => server.close(resolve));
      }
    });
  } finally {
    await knex.schema.dropSchemaIfExists(schema, true);
    await knex.destroy();
  }
});
