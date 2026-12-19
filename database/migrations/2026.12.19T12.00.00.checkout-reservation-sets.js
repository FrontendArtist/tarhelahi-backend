'use strict';

const SETS_TABLE = 'checkout_reservation_sets';
const MEMBERS_TABLE = 'checkout_reservation_set_members';
const ALLOWED_STATES = ['reserved', 'committed', 'released'];

module.exports = {
  SETS_TABLE,
  MEMBERS_TABLE,
  async up(knex) {
    if (!(await knex.schema.hasTable(SETS_TABLE))) {
      await knex.schema.createTable(SETS_TABLE, (table) => {
        table.string('reservation_set_id', 36).primary();
        table.string('buyer_external_user_id', 100).notNullable();
        table.text('fingerprint').nullable();
        table.string('state', 20).notNullable();
        table.string('quote_version', 36).nullable();
        table.string('coupon_code', 100).nullable();
        table.boolean('coupon_consumed').notNullable().defaultTo(false);
        table.timestamp('expires_at', { useTz: true }).nullable();
        table.jsonb('snapshot').nullable();
        table.text('commit_fingerprint').nullable();
        table.timestamp('created_at', { useTz: true }).notNullable();
        table.timestamp('updated_at', { useTz: true }).notNullable();
        table.index(['buyer_external_user_id'], 'idx_checkout_res_sets_buyer');
        table.index(['state'], 'idx_checkout_res_sets_state');
        table.check(
          `state IN ('${ALLOWED_STATES.join("','")}')`,
          [],
          'chk_checkout_res_sets_state',
        );
      });
    }

    if (!(await knex.schema.hasTable(MEMBERS_TABLE))) {
      await knex.schema.createTable(MEMBERS_TABLE, (table) => {
        table.string('reservation_id', 36).primary();
        table.string('reservation_set_id', 36).notNullable()
          .references('reservation_set_id')
          .inTable(SETS_TABLE)
          .onDelete('CASCADE');
        table.string('group_key', 120).notNullable();
        table.boolean('is_digital').notNullable().defaultTo(false);
        table.unique(['reservation_set_id', 'group_key'], {
          indexName: 'uq_checkout_res_members_set_group',
        });
        table.index(['reservation_set_id'], 'idx_checkout_res_members_set');
      });
    }
  },
  async down(knex) {
    await knex.schema.dropTableIfExists(MEMBERS_TABLE);
    await knex.schema.dropTableIfExists(SETS_TABLE);
  },
};
