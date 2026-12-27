'use strict';

/**
 * bank-setting router
 * Strapi v5 — Single Type
 */

const { createCoreRouter } = require('@strapi/strapi').factories;

const ADMIN_OR_TOKEN_POLICY = {
  policies: ['global::is-admin-or-api-token'],
};

module.exports = createCoreRouter('api::bank-setting.bank-setting', {
  config: {
    update: ADMIN_OR_TOKEN_POLICY,
    delete: ADMIN_OR_TOKEN_POLICY,
  },
});
