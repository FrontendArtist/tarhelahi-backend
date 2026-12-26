'use strict';

jest.mock('@strapi/strapi', () => ({
  factories: { createCoreController: (_uid, factory) => factory },
}));

const { randomUUID } = require('node:crypto');
const controllerFactory = require('../src/api/gateway-payment-attempt/controllers/gateway-payment-attempt');
const { registerDbLifecycles } = require('../src/services/financialEnums');

const pgTest = process.env.GATEWAY_TOKEN_PG_TESTS === '1' ? test : test.skip;

pgTest('SEP claim, lost response and callback on PostgreSQL', async () => {
  const { Database } = require('@strapi/database');
  const config = { ...require('dotenv').config({ quiet: true }).parsed, ...process.env };
  const database = config.DATABASE_NAME;
  if (!database || !/_test$/i.test(database)) throw new Error('Use a local DATABASE_NAME ending in _test');
  const db = new Database({
    connection: {
      client: 'postgres',
      connection: {
        host: '127.0.0.1', port: Number(config.DATABASE_PORT || 5432), database,
        user: config.DATABASE_USERNAME || 'postgres', password: config.DATABASE_PASSWORD,
      },
      pool: { min: 0, max: 5 },
    },
    settings: { runMigrations: false, migrations: { dir: __dirname } },
  });
  const uid = 'api::gateway-payment-attempt.gateway-payment-attempt';
  const tableName = 'token_test_' + randomUUID().replaceAll('-', '');
  let created = false;
  const previousStrapi = global.strapi;
  try {
    global.strapi = { db };
    await db.init({ models: [{
      uid, tableName, singularName: 'gateway-payment-attempt',
      attributes: {
        id: { type: 'increments' }, resNum: { type: 'string' }, refNum: { type: 'string' },
        status: { type: 'string' }, lastError: { type: 'text' },
        recoveryLeaseUntilUtc: { type: 'datetime' }, lastAttemptAtUtc: { type: 'datetime' },
      },
    }] });
    registerDbLifecycles({ db });
    await db.connection.schema.createTable(tableName, table => {
      table.increments('id');
      table.string('res_num').unique();
      table.string('ref_num').unique();
      table.string('status');
      table.text('last_error');
      table.timestamp('recovery_lease_until_utc', { useTz: true });
      table.timestamp('last_attempt_at_utc', { useTz: true });
    });
    created = true;
    const ctrl = controllerFactory({ strapi: { db } });
    async function call(method, body) {
      const ctx = { request: { body }, status: 200 };
      await ctrl[method](ctx);
      return ctx;
    }
    for (const resNum of ['lost', 'race', 'fresh']) {
      await db.query(uid).create({ data: { resNum, status: 'created' } });
    }
    const winners = await Promise.all([1, 2].map(() => call('claimTokenIssue', { resNum: 'lost' })));
    const claimed = winners.filter(ctx => ctx.body.claimed);
    expect(claimed).toHaveLength(1);
    const leaseUntil = claimed[0].body.leaseUntil;
    await call('completeTokenIssue', { resNum: 'lost', leaseUntil, result: 'release' });
    expect((await call('claimTokenIssue', { resNum: 'lost' })).body.claimed).toBe(false);
    expect((await call('completeTokenIssue', { resNum: 'lost', leaseUntil, result: 'pending_sync' })).status).toBe(409);
    const issue = await call('claimTokenIssue', { resNum: 'race' });
    expect(issue.body.claimed).toBe(true);
    const callback = await call('claim', { resNum: 'race', refNum: 'bank-ref' });
    expect(callback.body.claimed).toBe(true);
    const stale = await call('completeTokenIssue', { resNum: 'race', leaseUntil: issue.body.leaseUntil, result: 'token_issued' });
    expect(stale.status).toBe(409);
    expect(stale.body.status).toBe('verifying');
    expect((await call('claimTokenIssue', { resNum: 'fresh' })).body.claimed).toBe(true);
  } finally {
    try {
      if (created) await db.connection.schema.dropTable(tableName);
    } finally {
      await db.destroy();
      if (previousStrapi === undefined) delete global.strapi;
      else global.strapi = previousStrapi;
    }
  }
}, 30000);
