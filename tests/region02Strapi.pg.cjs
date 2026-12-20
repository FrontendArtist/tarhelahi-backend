'use strict';

/**
 * آزمون پذیرش یکپارچه REGION-02-REVIEW روی Strapi 5 واقعی + PostgreSQL واقعی + HTTP واقعی.
 * - یک دیتابیس موقت و ایزوله می‌سازد و در پایان حذف می‌کند (هیچ تغییری روی دیتابیس اصلی نمی‌دهد).
 * - با `REGION02_STRAPI_PG_TESTS=1 node --test tests/region02Strapi.pg.cjs` اجرا می‌شود.
 */

const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Client } = require('pg');
const dotenv = require('dotenv');
const { createStrapi } = require('@strapi/strapi');

const byeMoneyOrigins = require('../src/services/byeMoneyShippingOrigins');

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

test('REGION-02-REVIEW: Draft & Publish واقعی REST و Content Manager و فیلتر منطقه روی Strapi + PostgreSQL', {
  skip: process.env.REGION02_STRAPI_PG_TESTS !== '1',
}, async (t) => {
  const localEnv = dotenv.config({ quiet: true }).parsed || {};
  const dbHost = process.env.DATABASE_HOST || localEnv.DATABASE_HOST || '127.0.0.1';
  const dbPort = Number(process.env.DATABASE_PORT || localEnv.DATABASE_PORT || 5432);
  const dbUser = process.env.DATABASE_USERNAME || localEnv.DATABASE_USERNAME || 'postgres';
  const dbPassword = process.env.DATABASE_PASSWORD || localEnv.DATABASE_PASSWORD || '123456';
  const tempDbName = `region02_strapi_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

  const adminClient = new Client({
    host: dbHost,
    port: dbPort,
    database: 'postgres',
    user: dbUser,
    password: dbPassword,
  });

  let serverMode = 'active';
  let byeMoneyCalls = 0;
  const activeOrigins = [
    { originId: 'ramsar', displayName: 'رامسر مرجع', region: { id: 'reg-north', code: 'north', displayName: 'شمال' } },
    { originId: 'rasht', displayName: 'رشت مرجع', region: { id: 'reg-north', code: 'north', displayName: 'شمال' } },
  ];

  const mockByeMoney = http.createServer((req, res) => {
    if (req.url === '/api/shipping-origins') {
      byeMoneyCalls += 1;
      if (serverMode === 'outage') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'outage' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(activeOrigins));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const savedEnv = { ...process.env };
  let app = null;
  let baseUrl = '';

  const requestJson = async (urlPath, { method = 'GET', token = null, body = undefined } = {}) => {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json };
  };

  try {
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE ${quoteIdent(tempDbName)}`);

    await new Promise((resolve) => mockByeMoney.listen(0, '127.0.0.1', resolve));
    const mockPort = mockByeMoney.address().port;
    const mockUrl = `http://127.0.0.1:${mockPort}`;

    process.env.NODE_ENV = 'development';
    process.env.HOST = '127.0.0.1';
    process.env.PORT = '0';
    process.env.DATABASE_HOST = dbHost;
    process.env.DATABASE_PORT = String(dbPort);
    process.env.DATABASE_NAME = tempDbName;
    process.env.DATABASE_USERNAME = dbUser;
    process.env.DATABASE_PASSWORD = dbPassword;
    process.env.DATABASE_SSL = 'false';
    process.env.APP_KEYS = `${randomBytes(16).toString('hex')},${randomBytes(16).toString('hex')}`;
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.ADMIN_JWT_SECRET = randomBytes(32).toString('hex');
    process.env.API_TOKEN_SALT = randomBytes(16).toString('hex');
    process.env.TRANSFER_TOKEN_SALT = randomBytes(16).toString('hex');
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('hex');
    process.env.BYEMONEY_API_URL = mockUrl;
    process.env.SHIPPING_ORIGIN_AUTHORITY = 'byemoney';
    process.env.BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS = '3000';
    process.env.SMSIR_API_KEY = '';
    process.env.NEXT_FRONTEND_URL = '';
    byeMoneyOrigins.clearCache();

    const appDir = path.resolve(__dirname, '..');
    app = await createStrapi({ appDir, distDir: appDir }).load();
    app.config.set('server.cron.enabled', false);
    await app.server.mount();
    await new Promise((resolve) => app.server.httpServer.listen(0, '127.0.0.1', resolve));
    const strapiPort = app.server.httpServer.address().port;
    baseUrl = `http://127.0.0.1:${strapiPort}`;

    // داده‌های پایه: شهرها، مبدأها، تصویر نمونه، کاربر ادمین CM و کاربر ادمین REST
    const province = await app.db.query('api::province.province').findOne({ where: { externalId: 2 } })
      || await app.db.query('api::province.province').create({
        data: { name: 'مازندران', externalId: 2 },
      });

    const ensureCity = async (externalId, name) => {
      const existing = await app.db.query('api::city.city').findOne({ where: { externalId } });
      if (existing) return existing;
      return app.db.query('api::city.city').create({
        data: { externalId, name, province: province.id },
      });
    };

    const cityTabriz = await ensureCity(74, 'تبریز');
    const cityRamsar = await ensureCity(573, 'رامسر');
    const cityRasht = await ensureCity(120, 'رشت');

    const ensureOrigin = async (originId, displayName, cityId) => {
      const existing = await app.db.query('api::shipping-origin.shipping-origin').findOne({ where: { originId } });
      if (existing) return existing;
      return app.db.query('api::shipping-origin.shipping-origin').create({
        data: { originId, displayName, city: cityId },
      });
    };

    const originTabriz = await ensureOrigin('tabriz', 'انبار تبریز', cityTabriz.id);
    const originRamsar = await ensureOrigin('ramsar', 'انبار رامسر', cityRamsar.id);
    const originRasht = await ensureOrigin('rasht', 'انبار رشت', cityRasht.id);

    const sampleImage = await app.db.query('plugin::upload.file').create({
      data: {
        name: 'sample.png',
        alternativeText: 'sample',
        caption: 'sample',
        hash: `sample_${randomUUID().replaceAll('-', '').slice(0, 8)}`,
        ext: '.png',
        mime: 'image/png',
        size: 1.2,
        url: '/uploads/sample.png',
        provider: 'local',
      },
    });

    // ساخت Super Admin و دریافت توکن واقعی Content Manager
    const superAdminRole = await app.db.query('admin::role').findOne({ where: { code: 'strapi-super-admin' } });
    assert.ok(superAdminRole, 'strapi-super-admin role must exist');
    const adminPassword = `Aa1!${randomBytes(8).toString('hex')}`;
    const adminEmail = 'region02-cm@test.local';
    await app.service('admin::user').create({
      firstname: 'Region',
      lastname: 'Tester',
      email: adminEmail,
      password: adminPassword,
      isActive: true,
      roles: [superAdminRole.id],
    });
    const adminLogin = await requestJson('/admin/login', {
      method: 'POST',
      body: { email: adminEmail, password: adminPassword },
    });
    assert.equal(adminLogin.status, 200, `admin login failed: ${JSON.stringify(adminLogin.json)}`);
    const cmToken = adminLogin.json.data.token;

    // ساخت نقش ادمین REST (type='admin') با مجوزهای کامل product و اعطای JWT
    let restAdminRole = await app.db.query('plugin::users-permissions.role').findOne({ where: { type: 'admin' } });
    if (!restAdminRole) {
      restAdminRole = await app.db.query('plugin::users-permissions.role').create({
        data: { name: 'Admin', description: 'Test REST admin', type: 'admin' },
      });
    }
    for (const action of [
      'api::product.product.find',
      'api::product.product.findOne',
      'api::product.product.create',
      'api::product.product.update',
      'api::shipping-origin.shipping-origin.find',
      'api::shipping-origin.shipping-origin.findOne',
    ]) {
      const existing = await app.db.query('plugin::users-permissions.permission').findOne({
        where: { role: restAdminRole.id, action },
      });
      if (!existing) {
        await app.db.query('plugin::users-permissions.permission').create({
          data: { action, role: restAdminRole.id },
        });
      }
    }
    const restAdminUser = await app.db.query('plugin::users-permissions.user').create({
      data: {
        username: 'restadmin',
        email: 'restadmin@test.local',
        password: randomBytes(12).toString('hex'),
        confirmed: true,
        blocked: false,
        role: restAdminRole.id,
        provider: 'local',
      },
    });
    const restAdminToken = app.service('plugin::users-permissions.jwt').issue({ id: restAdminUser.id });

    // اطمینان از مجوز خواندن عمومی برای shipping-origin در populate
    const publicRole = await app.db.query('plugin::users-permissions.role').findOne({ where: { type: 'public' } });
    for (const action of [
      'api::product.product.find',
      'api::product.product.findOne',
      'api::shipping-origin.shipping-origin.find',
      'api::shipping-origin.shipping-origin.findOne',
    ]) {
      const existing = await app.db.query('plugin::users-permissions.permission').findOne({
        where: { role: publicRole.id, action },
      });
      if (!existing) {
        await app.db.query('plugin::users-permissions.permission').create({
          data: { action, role: publicRole.id },
        });
      }
    }

    const baseProductFields = (title, slug, price) => ({
      title,
      slug,
      price,
      purchasePrice: 50000,
      purchasePriceCurrency: 'IRR',
      stock: 5,
      isAvailable: true,
      boxTypeId: 'box4: جعبه سایز 1 (10×10×15)',
      weight: 500,
      images: [sampleImage.id],
    });

    await t.test('Content Manager: Draft & Publish واقعی (حفظ رابطه، حذف صریح در پیش‌نویس، انتشار مجدد، خطای ۵۰۳ قطعی)', async () => {
      const cmBase = '/content-manager/collection-types/api::product.product';
      byeMoneyOrigins.clearCache();
      serverMode = 'outage';
      byeMoneyCalls = 0;

      // ۱) ساخت پیش‌نویس بدون مبدأ هنگام قطعی بای‌مانی -> باید موفق شود و هیچ تماسی با بای‌مانی نگیرد
      const created = await requestJson(cmBase, {
        method: 'POST',
        token: cmToken,
        body: baseProductFields('کالای CM آزمایشی', 'cm-test-product', 120),
      });
      assert.equal(created.status, 201, `CM create draft failed: ${JSON.stringify(created.json)}`);
      assert.equal(byeMoneyCalls, 0);
      const docId = created.json.data.documentId;

      // ۲) انتشار بدون مبدأ -> 400
      const pubMissing = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(pubMissing.status, 400, `Expected 400 on publish without origin, got ${pubMissing.status}: ${JSON.stringify(pubMissing.json)}`);

      // ۳) اتصال تبریز (غیرفعال در بای‌مانی) در پیش‌نویس مجاز است، ولی انتشار -> 400
      serverMode = 'active';
      const setTabriz = await requestJson(`${cmBase}/${docId}`, {
        method: 'PUT',
        token: cmToken,
        body: {
          shippingOrigin: { connect: [{ documentId: originTabriz.documentId }], disconnect: [] },
        },
      });
      assert.equal(setTabriz.status, 200, `CM attach tabriz draft failed: ${JSON.stringify(setTabriz.json)}`);
      const pubTabriz = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(pubTabriz.status, 400, `Expected 400 on publish inactive tabriz, got ${pubTabriz.status}: ${JSON.stringify(pubTabriz.json)}`);

      // ۴) اتصال رامسر در پیش‌نویس، سپس انتشار هنگام قطعی بای‌مانی -> HTTP 503
      const setRamsar = await requestJson(`${cmBase}/${docId}`, {
        method: 'PUT',
        token: cmToken,
        body: {
          shippingOrigin: {
            connect: [{ documentId: originRamsar.documentId }],
            disconnect: [{ documentId: originTabriz.documentId }],
          },
        },
      });
      assert.equal(setRamsar.status, 200, `CM attach ramsar draft failed: ${JSON.stringify(setRamsar.json)}`);

      serverMode = 'outage';
      byeMoneyOrigins.clearCache();
      const pubOutage = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(pubOutage.status, 503, `Expected 503 on publish during outage, got ${pubOutage.status}: ${JSON.stringify(pubOutage.json)}`);

      // ۵) برقراری بای‌مانی و انتشار موفق
      serverMode = 'active';
      byeMoneyOrigins.clearCache();
      const pubOk = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(pubOk.status, 200, `CM publish ramsar failed: ${JSON.stringify(pubOk.json)}`);
      assert.ok(pubOk.json.data.publishedAt);

      // ۶) ویرایش فیلد نامرتبط با diff خالی رابطه -> حفظ رابطه روی پیش‌نویس و منتشرشده
      const editUnrelated = await requestJson(`${cmBase}/${docId}`, {
        method: 'PUT',
        token: cmToken,
        body: {
          title: 'کالای CM ویرایش‌شده',
          shippingOrigin: { connect: [], disconnect: [] },
        },
      });
      assert.equal(editUnrelated.status, 200, `CM unrelated edit failed: ${JSON.stringify(editUnrelated.json)}`);
      const readDraft = await app.documents('api::product.product').findOne({
        documentId: docId,
        status: 'draft',
        populate: ['shippingOrigin'],
      });
      assert.equal(readDraft.title, 'کالای CM ویرایش‌شده');
      assert.equal(readDraft.shippingOrigin?.documentId, originRamsar.documentId);
      const cmRelDraft = await requestJson(`/content-manager/relations/api::product.product/${docId}/shippingOrigin?status=draft`, { token: cmToken });
      assert.equal(cmRelDraft.status, 200);
      assert.equal(cmRelDraft.json.results?.[0]?.documentId, originRamsar.documentId);

      // ۷) حذف صریح مبدأ در پیش‌نویس مجاز است، ولی نسخهٔ منتشرشده همچنان مبدأ قبلی را دارد و انتشار مجدد پیش‌نویس بی‌مبدأ -> 400
      const clearDraft = await requestJson(`${cmBase}/${docId}`, {
        method: 'PUT',
        token: cmToken,
        body: {
          shippingOrigin: { connect: [], disconnect: [{ documentId: originRamsar.documentId }] },
        },
      });
      assert.equal(clearDraft.status, 200, `CM explicit clear in draft failed: ${JSON.stringify(clearDraft.json)}`);
      const checkDraftCleared = await app.documents('api::product.product').findOne({
        documentId: docId,
        status: 'draft',
        populate: ['shippingOrigin'],
      });
      assert.equal(checkDraftCleared.shippingOrigin, null);
      const checkPubPreserved = await app.documents('api::product.product').findOne({
        documentId: docId,
        status: 'published',
        populate: ['shippingOrigin'],
      });
      assert.equal(checkPubPreserved.shippingOrigin?.documentId, originRamsar.documentId);

      const repubCleared = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(repubCleared.status, 400, `Expected 400 on republish cleared draft, got ${repubCleared.status}`);

      // ۸) انتخاب دوبارهٔ رامسر و انتشار مجدد موفق
      const reattach = await requestJson(`${cmBase}/${docId}`, {
        method: 'PUT',
        token: cmToken,
        body: {
          shippingOrigin: { connect: [{ documentId: originRamsar.documentId }], disconnect: [] },
        },
      });
      assert.equal(reattach.status, 200);
      const repubOk = await requestJson(`${cmBase}/${docId}/actions/publish`, {
        method: 'POST',
        token: cmToken,
        body: {},
      });
      assert.equal(repubOk.status, 200, `CM republish failed: ${JSON.stringify(repubOk.json)}`);
    });

    await t.test('REST API: Draft & Publish واقعی (حفظ رابطه، حذف صریح، انتشار مجدد، خطای ۵۰۳ قطعی و عدم نشت purchasePrice)', async () => {
      byeMoneyOrigins.clearCache();
      serverMode = 'outage';

      // ۱) ساخت پیش‌نویس بدون مبدأ هنگام قطعی بای‌مانی -> 201
      const draftRes = await requestJson('/api/products?status=draft', {
        method: 'POST',
        token: restAdminToken,
        body: {
          data: {
            ...baseProductFields('کالای REST آزمایشی', 'rest-test-product', 220),
            publishedAt: null,
          },
        },
      });
      assert.equal(draftRes.status, 201, `REST draft create failed: ${JSON.stringify(draftRes.json)}`);
      const docId = draftRes.json.data.documentId;

      // ۲) انتشار بدون مبدأ -> 400
      const pubMissing = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { publishedAt: new Date().toISOString() } },
      });
      assert.equal(pubMissing.status, 400, `Expected 400, got ${pubMissing.status}: ${JSON.stringify(pubMissing.json)}`);

      // ۳) تنظیم رامسر و انتشار هنگام قطعی بای‌مانی -> 503
      serverMode = 'outage';
      byeMoneyOrigins.clearCache();
      const pubOutage = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: {
          data: {
            shippingOrigin: originRamsar.id,
            publishedAt: new Date().toISOString(),
          },
        },
      });
      assert.equal(pubOutage.status, 503, `Expected 503, got ${pubOutage.status}: ${JSON.stringify(pubOutage.json)}`);

      // ۴) انتشار موفق در حالت active با فقط یک فراخوانی به بای‌مانی
      serverMode = 'active';
      byeMoneyOrigins.clearCache();
      byeMoneyCalls = 0;
      const pubOk = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: {
          data: {
            shippingOrigin: originRamsar.id,
            publishedAt: new Date().toISOString(),
          },
        },
      });
      assert.equal(pubOk.status, 200, `REST publish failed: ${JSON.stringify(pubOk.json)}`);
      assert.equal(byeMoneyCalls, 1);

      // ۵) ویرایش نامرتبط بدون shippingOrigin -> حفظ رابطه
      const editTitle = await requestJson(`/api/products/${docId}?populate=shippingOrigin`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { title: 'کالای REST ویرایش‌شده' } },
      });
      assert.equal(editTitle.status, 200);
      assert.equal(editTitle.json.data.shippingOrigin?.originId, 'ramsar');

      // ۶) حذف صریح همراه با انتشار -> 400
      const clearAndPub = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { shippingOrigin: null, publishedAt: new Date().toISOString() } },
      });
      assert.equal(clearAndPub.status, 400, `Expected 400 when clearing and publishing, got ${clearAndPub.status}`);

      // ۷) حذف صریح روی پیش‌نویس (بدون publish) -> 200، ولی انتشار مجدد -> 400، و پس از انتخاب دوباره -> 200
      const clearDraft = await requestJson(`/api/products/${docId}?status=draft`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { shippingOrigin: null } },
      });
      assert.equal(clearDraft.status, 200);
      const pubAfterClear = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { publishedAt: new Date().toISOString() } },
      });
      assert.equal(pubAfterClear.status, 400);
      const reattachAndPub = await requestJson(`/api/products/${docId}`, {
        method: 'PUT',
        token: restAdminToken,
        body: { data: { shippingOrigin: originRasht.id, publishedAt: new Date().toISOString() } },
      });
      assert.equal(reattachAndPub.status, 200);

      // ۸) خواندن عمومی نباید purchasePrice یا purchasePriceCurrency لو دهد و باید region را غنی‌سازی کند
      const publicGet = await requestJson(`/api/products/${docId}?populate=shippingOrigin`);
      assert.equal(publicGet.status, 200);
      assert.equal(publicGet.json.data.purchasePrice, undefined);
      assert.equal(publicGet.json.data.purchasePriceCurrency, undefined);
      assert.equal(publicGet.json.data.shippingOrigin.displayName, 'رشت مرجع');
      assert.deepEqual(publicGet.json.data.shippingOrigin.region, {
        id: 'reg-north',
        code: 'north',
        displayName: 'شمال',
      });
    });

    await t.test('REST Catalog: فیلتر منطقه با sort/page/offset/withCount، منطقهٔ بدون مبدأ، قطعی ۵۰۳ و حالت local', async () => {
      serverMode = 'active';
      byeMoneyOrigins.clearCache();

      // ساخت محصولات اضافی در رامسر/رشت/تبریز برای آزمون صفحه‌بندی و مرتب‌سازی روی PostgreSQL واقعی
      // کالای قدیمی تبریز در حالت local منتشر می‌شود (سناریوی پیش از cutover).
      const seedSpecs = [
        { title: 'شمال ۱۰۰', slug: 'north-100', price: 100, origin: originRamsar.id, authority: 'byemoney' },
        { title: 'شمال ۳۰۰', slug: 'north-300', price: 300, origin: originRasht.id, authority: 'byemoney' },
        { title: 'شمال ۲۰۰', slug: 'north-200', price: 200, origin: originRamsar.id, authority: 'byemoney' },
        { title: 'تبریز ۱۵۰', slug: 'tabriz-150', price: 150, origin: originTabriz.id, authority: 'local' },
      ];
      for (const spec of seedSpecs) {
        process.env.SHIPPING_ORIGIN_AUTHORITY = spec.authority;
        const doc = await app.documents('api::product.product').create({
          data: {
            ...baseProductFields(spec.title, spec.slug, spec.price),
            shippingOrigin: spec.origin,
          },
          status: 'draft',
        });
        await app.documents('api::product.product').publish({ documentId: doc.documentId });
      }
      process.env.SHIPPING_ORIGIN_AUTHORITY = 'byemoney';
      byeMoneyOrigins.clearCache();

      // توجه: دو محصول هم از آزمون‌های قبلی (CM: ramsar @ 120، REST: rasht @ 220) در شمال منتشر شده‌اند -> مجموع شمال = 5 محصول
      const page1 = await requestJson(
        '/api/products?regionCode=north&populate=shippingOrigin&sort=effectivePrice:asc&pagination[page]=1&pagination[pageSize]=2',
      );
      assert.equal(page1.status, 200, `page1 failed: ${JSON.stringify(page1.json)}`);
      assert.equal(page1.json.meta.pagination.total, 5);
      assert.equal(page1.json.meta.pagination.pageCount, 3);
      assert.deepEqual(page1.json.data.map((p) => Number(p.effectivePrice)), [100, 120]);
      assert.equal(page1.json.data[0].shippingOrigin.region.code, 'north');
      assert.equal(page1.json.data[0].purchasePrice, undefined);

      const page3 = await requestJson(
        '/api/products?regionCode=north&sort=effectivePrice:asc&pagination[page]=3&pagination[pageSize]=2',
      );
      assert.equal(page3.status, 200);
      assert.equal(page3.json.meta.pagination.total, 5);
      assert.deepEqual(page3.json.data.map((p) => Number(p.effectivePrice)), [300]);

      const desc = await requestJson(
        '/api/products?regionCode=north&sort=effectivePrice:desc&pagination[start]=1&pagination[limit]=2',
      );
      assert.equal(desc.status, 200);
      assert.equal(desc.json.meta.pagination.start, 1);
      assert.equal(desc.json.meta.pagination.limit, 2);
      assert.equal(desc.json.meta.pagination.total, 5);
      assert.deepEqual(desc.json.data.map((p) => Number(p.effectivePrice)), [220, 200]);

      const noCount = await requestJson(
        '/api/products?regionCode=north&pagination[start]=0&pagination[limit]=2&pagination[withCount]=false',
      );
      assert.equal(noCount.status, 200);
      assert.equal(noCount.json.data.length, 2);
      assert.equal(noCount.json.meta.pagination.total, undefined);

      // منطقهٔ معتبر بدون مبدأ فعال -> خالی با rules استاندارد صفحه‌بندی Strapi
      const emptyPage = await requestJson(
        '/api/products?regionCode=south&pagination[page]=1&pagination[pageSize]=10',
      );
      assert.equal(emptyPage.status, 200);
      assert.deepEqual(emptyPage.json.data, []);
      assert.deepEqual(emptyPage.json.meta.pagination, { page: 1, pageSize: 10, pageCount: 0, total: 0 });

      const emptyOffsetNoCount = await requestJson(
        '/api/products?regionCode=south&pagination[start]=0&pagination[limit]=10&pagination[withCount]=false',
      );
      assert.equal(emptyOffsetNoCount.status, 200);
      assert.deepEqual(emptyOffsetNoCount.json.data, []);
      assert.equal(emptyOffsetNoCount.json.meta.pagination.total, undefined);

      // regionCode نامعتبر -> 400
      const badRegion = await requestJson('/api/products?regionCode=INVALID%20CODE!');
      assert.equal(badRegion.status, 400);

      // قطعی بای‌مانی بدون کش معتبر:
      // - با فیلتر -> 503 (نه کل لیست و نه لیست خالی کاذب)
      // - بدون فیلتر -> 200 با مبدأ محلی و region=null
      serverMode = 'outage';
      byeMoneyOrigins.clearCache();
      const filterOutage = await requestJson('/api/products?regionCode=north');
      assert.equal(filterOutage.status, 503);

      const noFilterOutage = await requestJson('/api/products?populate=shippingOrigin');
      assert.equal(noFilterOutage.status, 200);
      assert.equal(noFilterOutage.json.meta.pagination.total, 6);
      assert.equal(noFilterOutage.json.data[0].shippingOrigin.region, null);

      // حالت local: لیست عادی بدون تماس با بای‌مانی؛ regionCode -> 503 REGION_FILTER_DISABLED
      process.env.SHIPPING_ORIGIN_AUTHORITY = 'local';
      byeMoneyOrigins.clearCache();
      byeMoneyCalls = 0;
      const localList = await requestJson('/api/products?populate=shippingOrigin');
      assert.equal(localList.status, 200);
      assert.equal(localList.json.meta.pagination.total, 6);
      assert.equal(byeMoneyCalls, 0);

      const localFilter = await requestJson('/api/products?regionCode=north');
      assert.equal(localFilter.status, 503);
      assert.equal(localFilter.json.error?.details?.code, 'REGION_FILTER_DISABLED');
      assert.equal(byeMoneyCalls, 0);
    });
  } finally {
    byeMoneyOrigins.clearCache();
    if (app) {
      await app.destroy().catch(() => {});
    }
    await new Promise((resolve) => mockByeMoney.close(resolve)).catch(() => {});
    try {
      await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(tempDbName)} WITH (FORCE)`);
    } finally {
      await adminClient.end().catch(() => {});
    }
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  }
});
