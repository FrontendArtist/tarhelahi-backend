'use strict';

/**
 * ByeMoney <-> TarhElahi Integration Routes (v1)
 * Protected only by the X-Service-Key policy (no end-user Bearer JWT auth required)
 */
module.exports = {
  routes: [
    {
      method: 'POST', path: '/course-carts/preview',
      // تابع مانع افزودن خودکار scope نقش توسط Strapi می‌شود؛ کنترلر JWT کاربر را الزام می‌کند.
      handler: ctx => strapi.controller('api::integration.integration').previewCart(ctx),
      config: {
        auth: { scope: [] },
        middlewares: [
          {
            name: 'global::rate-limit',
            config: {
              keyPrefix: 'cart-preview',
              windowMs: 60 * 1000,
              max: 60,
            },
          },
        ],
      },
    },
    {
      method: 'POST', path: '/course-carts/batch-preview',
      handler: ctx => strapi.controller('api::integration.integration').previewBatchCart(ctx),
      config: {
        auth: { scope: [] },
        middlewares: [
          {
            name: 'global::rate-limit',
            config: {
              keyPrefix: 'cart-batch-preview',
              windowMs: 60 * 1000,
              max: 60,
            },
          },
        ],
      },
    },
    {
      method: 'POST', path: '/course-carts/batch',
      handler: ctx => strapi.controller('api::integration.integration').createBatchCart(ctx),
      config: { auth: { scope: [] } },
    },
    {
      method: 'GET', path: '/course-carts/batch-active',
      handler: ctx => strapi.controller('api::integration.integration').getActiveBatchCart(ctx),
      config: { auth: { scope: [] } },
    },
    {
      method: 'GET', path: '/course-carts/batch/:id',
      handler: ctx => strapi.controller('api::integration.integration').getBatchCart(ctx),
      config: { auth: { scope: [] } },
    },
    {
      method: 'PATCH', path: '/course-carts/batch/:batchId',
      handler: ctx => strapi.controller('api::integration.integration').patchBatchCart(ctx),
      config: { auth: { scope: [] } },
    },
    {
      method: 'POST', path: '/course-carts/admin-preview',
      handler: ctx => strapi.controller('api::integration.integration').previewAdminCart(ctx),
      config: { auth: { scope: [] } },
    },
    ...[
      ['/carts/prepare', 'prepareCart'],
      ['/carts/:cartId/check', 'checkCart'],
      ['/carts/:cartId/commit', 'commitCart'],
      ['/carts/:cartId/release', 'releaseCart'],
      ['/carts/:cartId/restock', 'restockPhysical'],
    ].map(([path, action]) => ({ method: 'POST', path: `/integrations/byemoney/v1${path}`,
      handler: `integration.${action}`, config: { auth: false, policies: ['global::is-service-authenticated'] } })),
    {
      method: 'GET',
      path: '/integrations/byemoney/v1/users/:externalUserId',
      handler: 'integration.getUser',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'GET',
      path: '/integrations/byemoney/v1/courses/:documentId',
      handler: 'integration.getCourse',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'GET',
      path: '/integrations/byemoney/v1/chapters/:externalId',
      handler: 'integration.getChapter',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'GET',
      path: '/integrations/byemoney/v1/products/:externalId',
      handler: 'integration.getProduct',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'GET',
      path: '/integrations/byemoney/v1/shipping/collection-type',
      handler: 'integration.shippingCollectionType',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'POST',
      path: '/integrations/byemoney/v1/localities/carrier-code',
      handler: 'integration.carrierCityCode',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'POST',
      path: '/integrations/byemoney/v1/purchases/confirm',
      handler: 'integration.confirmPurchase',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
    {
      method: 'POST',
      path: '/integrations/byemoney/v1/notifications',
      handler: 'integration.createNotification',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
  ],
};
