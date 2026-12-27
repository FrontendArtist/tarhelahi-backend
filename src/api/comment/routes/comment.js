'use strict';

/**
 * comment router
 */

const { createCoreRouter } = require('@strapi/strapi').factories;

const ADMIN_OR_TOKEN_POLICY = {
  policies: ['global::is-admin-or-api-token'],
};

module.exports = createCoreRouter('api::comment.comment', {
  config: {
    create: ADMIN_OR_TOKEN_POLICY,
    update: ADMIN_OR_TOKEN_POLICY,
    delete: ADMIN_OR_TOKEN_POLICY,
  },
});
