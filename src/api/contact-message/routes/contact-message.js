'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::contact-message.contact-message', {
  config: {
    create: {
      middlewares: [
        {
          name: 'global::rate-limit',
          config: {
            keyPrefix: 'contact-message-create',
            windowMs: 15 * 60 * 1000,
            max: 15,
          },
        },
      ],
    },
  },
});
