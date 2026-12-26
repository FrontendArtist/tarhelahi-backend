'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const knexFactory = require('knex');
const { saveCartData } = require('../src/services/cartDataSave');
const { pruneCommittedItemsFromUserCartData } = require('../src/services/cartDataPruner');

test('cart version CAS, replay and purchase prune on real PostgreSQL', { skip: process.env.CART_RESERVATIONS_PG_TESTS !== '1' }, async () => {
  const c = { ...(require('dotenv').config({ quiet: true }).parsed || {}), ...process.env };
  const host = c.DATABASE_HOST || '127.0.0.1';
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(host), 'Local test DB required');
  const knex = knexFactory({ client: 'pg', connection: { host, port: Number(c.DATABASE_PORT || 5432), database: c.DATABASE_NAME || 'tarhelahi_db', user: c.DATABASE_USERNAME || 'postgres', password: c.DATABASE_PASSWORD || '123456' } });
  const schema = `cart_sync_test_${randomUUID().replaceAll('-', '')}`;
  const table = `${schema}.users`;
  const context = new AsyncLocalStorage();
  const repo = () => (context.getStore() || knex)(table);
  const strapi = { db: {
    metadata: { get: () => ({ tableName: table, attributes: { documentId: { columnName: 'document_id' } } }) },
    transaction: work => knex.transaction(trx => context.run(trx, () => work({ trx }))),
    query: () => ({ findOne: async ({ where }) => {
      const row = await repo().where(where.documentId ? { document_id: where.documentId } : where).first();
      return row && { id: row.id, cartData: row.cart_data };
    }, update: async ({ where, data }) => repo().where(where).update({ cart_data: JSON.stringify(data.cartData) }) }),
  }, log: { warn: message => { throw new Error(message); } } };
  const p = id => ({ id, documentId: id, type: 'product', quantity: 1, price: 10 });
  const payload = (revision, items, mutationId) => ({ revision, state: { items }, mutationId });
  try {
    await knex.schema.createSchema(schema);
    await knex.schema.withSchema(schema).createTable('users', t => { t.integer('id').primary(); t.string('document_id'); t.jsonb('cart_data'); });
    await knex(table).insert({ id: 1, document_id: 'buyer' });
    const outcomes = await Promise.all([saveCartData(strapi, 1, payload(null, [p('a')], 'a')), saveCartData(strapi, 1, payload(null, [p('b')], 'b'))]);
    assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 409]);
    const winner = outcomes.find(x => x.status === 200);
    assert.equal(winner.cartData.revision, 1);
    const winningId = winner.cartData.state.items[0].id;
    const other = winningId === 'a' ? 'b' : 'a';
    const merged = await saveCartData(strapi, 1, payload(1, [p(winningId), p(other)], 'merge'));
    assert.equal(merged.cartData.revision, 2);
    await strapi.db.transaction(({ trx }) => pruneCommittedItemsFromUserCartData(strapi, 'buyer', [{ type: 'product', externalId: winningId }, { type: 'product', externalId: other }], { trx }));
    const stale = await saveCartData(strapi, 1, payload(2, [p(winningId)], 'stale'));
    assert.equal(stale.status, 409);
    assert.equal(stale.cartData.revision, 3);
    assert.deepEqual(stale.cartData.state.items, []);
    const replay = await saveCartData(strapi, 1, payload(1, [p(winningId), p(other)], 'merge'));
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.cartData.state.items, []);

    // A failed prune in an outer transaction must surface the original SQL error,
    // not report success and leave subsequent operations with an aborted transaction.
    const failingStrapi = { ...strapi, log: { warn: () => {} }, db: { ...strapi.db,
      query: () => ({ ...strapi.db.query(), update: async () => repo().update({ missing_column: 1 }) }) } };
    await assert.rejects(strapi.db.transaction(async ({ trx }) => {
      await repo().where({ id: 1 }).update({ cart_data: JSON.stringify({ revision: 4, state: { items: [p('c')] } }) });
      await pruneCommittedItemsFromUserCartData(failingStrapi, 'buyer', [{ type: 'product', externalId: 'c' }], { trx });
    }), error => error.code === '42703');
    assert.equal((await knex(table).where({ id: 1 }).first()).cart_data.revision, 3);
  } finally {
    await knex.schema.dropSchemaIfExists(schema, true);
    await knex.destroy();
  }
});
