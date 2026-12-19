'use strict';

const { computeProductSortFields } = require('../../src/services/productSortFields');

/**
 * Adds sorting columns and indexes to `products`:
 * - display_order (nullable integer, 1..X manual storefront rank)
 * - view_count (integer default 0)
 * - in_stock (boolean default true, kept in sync via lifecycle & stock mirror)
 * - effective_price (decimal default 0, kept in sync via lifecycle & stock mirror)
 */
module.exports = {
  async up(knex) {
    if (!(await knex.schema.hasTable('products'))) {
      return;
    }

    const hasDisplayOrder = await knex.schema.hasColumn('products', 'display_order');
    const hasViewCount = await knex.schema.hasColumn('products', 'view_count');
    const hasInStock = await knex.schema.hasColumn('products', 'in_stock');
    const hasEffectivePrice = await knex.schema.hasColumn('products', 'effective_price');

    if (!hasDisplayOrder || !hasViewCount || !hasInStock || !hasEffectivePrice) {
      await knex.schema.alterTable('products', (table) => {
        if (!hasDisplayOrder) {
          table.integer('display_order').nullable();
        }
        if (!hasViewCount) {
          table.integer('view_count').notNullable().defaultTo(0);
        }
        if (!hasInStock) {
          table.boolean('in_stock').notNullable().defaultTo(true);
        }
        if (!hasEffectivePrice) {
          table.decimal('effective_price', 14, 2).notNullable().defaultTo(0);
        }
      });
    }

    // Backfill in_stock and effective_price for existing products
    const now = Date.now();
    const products = await knex('products').select(
      'id',
      'is_available',
      'stock',
      'price',
      'discount_percent',
      'discount_until',
      'has_variants',
    );

    const hasCmps = await knex.schema.hasTable('products_cmps');
    const hasVariantsTable = await knex.schema.hasTable('components_product_variants');

    const variantsByProductId = new Map();
    if (hasCmps && hasVariantsTable) {
      const variantRows = await knex('products_cmps as pc')
        .join('components_product_variants as v', 'v.id', 'pc.cmp_id')
        .where('pc.field', 'variants')
        .select('pc.entity_id', 'v.is_available', 'v.stock', 'v.price');

      for (const vr of variantRows) {
        if (!variantsByProductId.has(vr.entity_id)) {
          variantsByProductId.set(vr.entity_id, []);
        }
        variantsByProductId.get(vr.entity_id).push({
          isAvailable: vr.is_available,
          stock: vr.stock,
          price: vr.price,
        });
      }
    }

    for (const row of products) {
      const variants = row.has_variants === true ? (variantsByProductId.get(row.id) || []) : [];
      const { inStock, effectivePrice } = computeProductSortFields(
        {
          isAvailable: row.is_available,
          stock: row.stock,
          price: row.price,
          discountPercent: row.discount_percent,
          discountUntil: row.discount_until,
          hasVariants: row.has_variants === true,
          variants,
        },
        now,
      );

      await knex('products').where({ id: row.id }).update({
        in_stock: inStock,
        effective_price: effectivePrice,
      });
    }

    // Create PostgreSQL sorting indexes
    await knex.raw(
      'CREATE INDEX IF NOT EXISTS idx_products_sort_featured ON products (in_stock DESC, display_order ASC NULLS LAST, created_at DESC)',
    );
    await knex.raw(
      'CREATE INDEX IF NOT EXISTS idx_products_sort_views ON products (in_stock DESC, view_count DESC, created_at DESC)',
    );
    await knex.raw(
      'CREATE INDEX IF NOT EXISTS idx_products_sort_price ON products (in_stock DESC, effective_price ASC, created_at DESC)',
    );
  },
};
