'use strict';

/**
 * Custom routes for Product API (prefixed with 01- so PUT /products/reorder
 * registers before the core PUT /products/:id route).
 */

module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/products/:documentId/view',
      handler: 'product.trackView',
      config: {
        auth: false,
        policies: [],
        middlewares: [
          {
            name: 'global::rate-limit',
            config: {
              keyPrefix: 'product-view',
              windowMs: 60 * 1000,
              max: 60,
            },
          },
        ],
      },
    },
    {
      method: 'PUT',
      path: '/products/reorder',
      handler: 'product.reorder',
      config: {
        auth: { scope: [] },
        policies: ['global::is-admin-or-api-token'],
        middlewares: [],
      },
    },
  ],
};
