'use strict';

/**
 * quran-subject controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

function resolvePagination(query = {}, defaultLimit = 200, maxLimit = 300) {
  const pagination = query.pagination && typeof query.pagination === 'object' ? query.pagination : {};

  if (pagination.page !== undefined || pagination.pageSize !== undefined) {
    const pageSize = Math.min(maxLimit, Math.max(1, parseInt(pagination.pageSize, 10) || defaultLimit));
    const page = Math.max(1, parseInt(pagination.page, 10) || 1);
    return { start: (page - 1) * pageSize, limit: pageSize };
  }

  const rawLimit = pagination.limit ?? query.limit;
  const rawStart = pagination.start ?? query.start;
  const limit = Math.min(maxLimit, Math.max(1, parseInt(rawLimit, 10) || defaultLimit));
  const start = Math.max(0, parseInt(rawStart, 10) || 0);
  return { start, limit };
}

module.exports = createCoreController('api::quran-subject.quran-subject', ({ strapi }) => ({
  async find(ctx) {
    const query = ctx.query || {};
    const {
      pagination: _pagination,
      status: rawStatus,
      start: _start,
      limit: _limit,
      ...restQuery
    } = query;
    const status = rawStatus === 'draft' ? 'draft' : 'published';
    const { start, limit } = resolvePagination(query, 200, 300);

    const results = await strapi.documents('api::quran-subject.quran-subject').findMany({
      ...restQuery,
      status,
      start,
      limit,
    });

    return {
      data: results,
      meta: {
        pagination: { start, limit },
      },
    };
  },

  async findOne(ctx) {
    const { id } = ctx.params;
    const query = ctx.query || {};
    const status = query.status === 'draft' ? 'draft' : 'published';

    const entity = await strapi.documents('api::quran-subject.quran-subject').findOne({
      documentId: id,
      ...query,
      status,
    });

    return { data: entity };
  },
}));
