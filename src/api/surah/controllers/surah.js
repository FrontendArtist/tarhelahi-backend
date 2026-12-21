'use strict';

/**
 * surah controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

const DEFAULT_AYEHA_POPULATE = {
  ayeAudio: true,
  translationAudio: true,
  tafsirAudio: true,
  subjects: true,
};

function resolveSurahPopulate(rawPopulate) {
  if (!rawPopulate || rawPopulate === '*' || rawPopulate === true || rawPopulate === 'true') {
    return { ayeha: { populate: DEFAULT_AYEHA_POPULATE } };
  }

  if (typeof rawPopulate === 'object' && !Array.isArray(rawPopulate)) {
    const ayeha = rawPopulate.ayeha;
    if (ayeha === '*' || ayeha === true || ayeha === 'true') {
      return {
        ...rawPopulate,
        ayeha: { populate: DEFAULT_AYEHA_POPULATE },
      };
    }
    if (
      ayeha &&
      typeof ayeha === 'object' &&
      (ayeha.populate === '*' || ayeha.populate === true || ayeha.populate === 'true')
    ) {
      return {
        ...rawPopulate,
        ayeha: {
          ...ayeha,
          populate: DEFAULT_AYEHA_POPULATE,
        },
      };
    }
    return rawPopulate;
  }

  return rawPopulate;
}

function resolvePagination(query = {}, defaultLimit = 120, maxLimit = 120) {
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

module.exports = createCoreController('api::surah.surah', ({ strapi }) => ({
  async find(ctx) {
    const query = ctx.query || {};
    const {
      pagination: _pagination,
      status: rawStatus,
      populate: rawPopulate,
      start: _start,
      limit: _limit,
      ...restQuery
    } = query;
    const status = rawStatus === 'draft' ? 'draft' : 'published';
    const { start, limit } = resolvePagination(query, 120, 120);
    const populate = resolveSurahPopulate(rawPopulate);

    const results = await strapi.documents('api::surah.surah').findMany({
      ...restQuery,
      status,
      start,
      limit,
      populate,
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
    const { status: rawStatus, populate: rawPopulate, ...restQuery } = query;
    const status = rawStatus === 'draft' ? 'draft' : 'published';
    const populate = resolveSurahPopulate(rawPopulate);

    const entity = await strapi.documents('api::surah.surah').findOne({
      documentId: id,
      ...restQuery,
      status,
      populate,
    });

    return { data: entity };
  },
}));
