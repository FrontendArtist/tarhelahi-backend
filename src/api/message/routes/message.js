'use strict';

/**
 * message router
 */

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::message.message', {
  config: {
    create: {
      middlewares: [
        {
          name: 'global::rate-limit',
          config: {
            keyPrefix: 'message-create',
            windowMs: 15 * 60 * 1000,
            max: 15,
          },
        },
      ],
    },
  },
});
