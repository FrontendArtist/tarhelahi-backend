'use strict';

jest.mock('@strapi/strapi', () => ({ factories: { createCoreController: (_uid, factory) => factory } }));
const { randomUUID } = require('node:crypto');
const { Database } = require('@strapi/database');
const knexFactory = require('knex');
const migration = require('../database/migrations/2026.12.30T12.00.00.gateway-payment-amount-capacity');
const controllerFactory = require('../src/api/gateway-payment-attempt/controllers/gateway-payment-attempt');
const { registerDbLifecycles } = require('../src/services/financialEnums');
const names = ['gateway-payment-attempt', 'gateway-payment-event', 'gateway-review-case'];
const models = names.map(name => {
  const schema = require(`../src/api/${name}/content-types/${name}/schema.json`);
  return { uid: `api::${name}.${name}`, tableName: schema.collectionName, singularName: name,
    attributes: { id: { type: 'increments' }, ...schema.attributes } };
});
const [attemptUid, eventUid] = models.map(model => model.uid);
const columns = {
  gateway_payment_attempts: ['amount_rial', 'original_amount_rial', 'affective_amount_rial'],
  gateway_payment_events: ['original_amount_rial', 'affective_amount_rial'],
};
const pgTest = process.env.GATEWAY_TOKEN_PG_TESTS === '1' ? test : test.skip;

pgTest('gateway monetary columns: fresh schema, overflow, upgrade, restart and repeated outcome', async () => {
  const config = { ...require('dotenv').config({ quiet: true }).parsed, ...process.env };
  const database = config.DATABASE_NAME;
  if (!database || !/_test$/i.test(database)) throw new Error('Use a local DATABASE_NAME ending in _test');
  const connection = { host: '127.0.0.1', port: Number(config.DATABASE_PORT || 5432), database,
    user: config.DATABASE_USERNAME || 'postgres', password: config.DATABASE_PASSWORD };
  const schema = 'gateway_amount_test_' + randomUUID().replaceAll('-', '');
  const admin = knexFactory({ client: 'pg', connection });
  const previous = global.strapi;
  let db;
  let created = false;
  const open = async (activeModels = models) => {
    db = new Database({ connection: { client: 'postgres', connection: { ...connection, password: config.DATABASE_PASSWORD, schema } },
      settings: { runMigrations: false, migrations: { dir: require('node:path').resolve(__dirname, '../database/migrations') } } });
    global.strapi = { db };
    await db.init({ models: activeModels });
    registerDbLifecycles({ db });
  };
  const capacity = async (precision) => {
    for (const [table, names] of Object.entries(columns)) {
      const rows = await db.connection('information_schema.columns').where({ table_schema: schema, table_name: table }).whereIn('column_name', names);
      expect(rows).toHaveLength(names.length);
      for (const row of rows) expect([row.numeric_precision, row.numeric_scale]).toEqual([precision, 2]);
    }
  };
  try {
    await admin.raw('CREATE SCHEMA ??', [schema]);
    created = true;
    await open();
    await migration.up(db.connection); // نصب تازه، پیش از ساخت جدول‌ها
    await db.schema.sync();
    await capacity(20);
    for (const [table, names] of Object.entries(columns)) {
      for (const name of names) await db.connection.raw('ALTER TABLE ?? ALTER COLUMN ?? TYPE numeric(10,2)', [table, name]);
    }
    await capacity(10);
    const seed = { resNum: 'old', topUpRequestId: 'old-topup', gateway: 'SEP', status: 'created', amountRial: 99999999.25 };
    await db.query(attemptUid).create({ data: seed });
    await db.query(eventUid).create({ data: { eventId: 'old-event', resNum: seed.resNum, topUpRequestId: seed.topUpRequestId,
      stage: 'verify', kind: 'Verified', originalAmountRial: 123.45, affectiveAmountRial: 123.45,
      occurredAtUtc: new Date().toISOString(), deliveryStatus: 'pending' } });
    const constraints = () => db.connection('information_schema.table_constraints')
      .select('table_name', 'constraint_name', 'constraint_type').where({ table_schema: schema })
      .whereIn('table_name', Object.keys(columns)).orderBy(['table_name', 'constraint_name']);
    const previousConstraints = await constraints();
    await expect(db.query(attemptUid).create({ data: { ...seed, resNum: 'overflow', amountRial: 119317300 } })).rejects.toMatchObject({ code: '22003' });
    await db.connection.transaction(trx => migration.up(trx));
    await migration.up(db.connection);
    await migration.down(db.connection);
    await capacity(20);
    // راه‌اندازی مجدد و همگام‌سازی اسکیمای Strapi
    await db.destroy(); db = null;
    await open();
    await db.schema.sync();
    await capacity(20);
    expect(Number((await db.query(attemptUid).findOne({ where: { resNum: 'old' } })).amountRial)).toBe(seed.amountRial);
    const oldEvent = await db.query(eventUid).findOne({ where: { eventId: 'old-event' } });
    expect([Number(oldEvent.originalAmountRial), Number(oldEvent.affectiveAmountRial)]).toEqual([123.45, 123.45]);
    expect(await constraints()).toEqual(previousConstraints);
    const controller = controllerFactory({ strapi: global.strapi });
    for (const amount of [99999999, 100000000, 119317300]) {
      const resNum = `amount-${amount}`;
      await db.query(attemptUid).create({ data: { ...seed, resNum, topUpRequestId: resNum, amountRial: amount } });
      const body = { resNum, eventId: resNum, stage: 'verify', kind: 'Verified', originalAmountRial: amount, affectiveAmountRial: amount };
      for (let i = 0; i < 2; i++) {
        const ctx = { request: { body } };
        await controller.recordOutcome(ctx);
        expect(ctx.body.result).toMatchObject({ originalAmountRial: amount, affectiveAmountRial: amount });
      }
      expect(await db.query(eventUid).count({ where: { eventId: resNum } })).toBe(1);
      await db.query(attemptUid).update({ where: { resNum }, data: { originalAmountRial: amount, affectiveAmountRial: amount } });
      const attempt = await db.query(attemptUid).findOne({ where: { resNum } });
      expect([Number(attempt.amountRial), Number(attempt.originalAmountRial), Number(attempt.affectiveAmountRial)]).toEqual([amount, amount, amount]);
    }
    // ظرفیت بزرگ‌تر هرگز کاهش نمی‌یابد.
    await db.connection.raw('ALTER TABLE gateway_payment_events ALTER COLUMN original_amount_rial TYPE numeric(25,4)');
    await migration.up(db.connection);
    const wide = await db.connection('information_schema.columns').where({ table_schema: schema, table_name: 'gateway_payment_events', column_name: 'original_amount_rial' }).first();
    expect([wide.numeric_precision, wide.numeric_scale]).toEqual([25, 4]);
    // اسکیمای رویداد در نسخه قبل از اصلاح، precision سفارشی نداشت.
    const oldModels = structuredClone(models);
    delete oldModels[1].attributes.originalAmountRial.column;
    delete oldModels[1].attributes.affectiveAmountRial.column;
    await db.destroy(); db = null;
    await open(oldModels);
    await db.schema.sync();
    const afterRollback = await db.connection('information_schema.columns').where({ table_schema: schema, table_name: 'gateway_payment_events', column_name: 'original_amount_rial' }).first();
    expect([afterRollback.numeric_precision, afterRollback.numeric_scale]).toEqual([25, 4]);
    expect(await db.query(eventUid).count()).toBe(4);
  } finally {
    if (db) await db.destroy();
    if (created) await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
    await admin.destroy();
    if (previous === undefined) delete global.strapi; else global.strapi = previous;
  }
}, 60000);
