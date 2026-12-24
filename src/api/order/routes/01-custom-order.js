'use strict';

/**
 * Custom routes for Order API (Revenue Analytics & Bulk Settlement)
 */

module.exports = {
  routes: [
    {
      method: 'POST', path: '/orders/cancel-abandoned', handler: 'order.cancelAbandoned',
      config: { auth: { strategies: ['api-token'], scope: ['api::order.order.update'] } },
    },
    {
      method: 'POST', path: '/orders/checkout', handler: 'order.checkout',
      config: { auth: { strategies: ['api-token'], scope: ['api::order.order.create'] } },
    },
    {
      method: 'GET',
      path: '/orders/revenue-stats',
      handler: 'order.revenueStats',
      config: {
        auth: { scope: [] },
        policies: ['global::is-admin-or-api-token'],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/orders/:id/recover-delivery',
      handler: 'order.recoverDelivery',
      config: {
        auth: { scope: ['api::order.order.update'] },
        policies: ['global::is-admin-or-api-token'],
        middlewares: [],
      },
    },
    {
      method: 'POST',
      path: '/orders/bulk-settle',
      handler: 'order.bulkSettle',
      config: {
        auth: { scope: [] },
        policies: ['global::is-admin-or-api-token'],
        middlewares: [],
      },
    },
  ],
};
