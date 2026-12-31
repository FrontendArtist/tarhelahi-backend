'use strict';

const columnsByTable = {
  gateway_payment_attempts: ['amount_rial', 'original_amount_rial', 'affective_amount_rial'],
  gateway_payment_events: ['original_amount_rial', 'affective_amount_rial'],
};

module.exports = {
  async up(knex) {
    for (const [table, columns] of Object.entries(columnsByTable)) {
      const existing = await knex('information_schema.columns')
        .select('column_name', 'data_type', 'numeric_precision', 'numeric_scale')
        .whereRaw('table_schema = current_schema()')
        .where('table_name', table)
        .whereIn('column_name', columns);
      for (const column of existing) {
        if (column.data_type !== 'numeric') {
          throw new Error(`Unexpected type of ${table}.${column.column_name}`);
        }
        // ستون بدون محدودیت یا با ظرفیت بیشتر را کوچک نکنید.
        if (column.numeric_precision == null) continue;
        const scale = Math.max(2, column.numeric_scale);
        const precision = Math.max(18, column.numeric_precision - column.numeric_scale) + scale;
        if (precision === column.numeric_precision && scale === column.numeric_scale) continue;
        await knex.raw(`ALTER TABLE ?? ALTER COLUMN ?? TYPE numeric(${precision}, ${scale})`, [table, column.column_name]);
      }
    }
  },
  async down() {
    // کاهش ظرفیت پس از ثبت مبالغ بزرگ امن نیست.
  },
};
