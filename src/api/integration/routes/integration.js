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
      method: 'POST', path: '/course-carts/admin-preview',
      handler: ctx => strapi.controller('api::integration.integration').previewAdminCart(ctx),
      config: { auth: { scope: [] } },
    },
    ...[
      ['/carts/prepare', 'prepareCart'],
      ['/carts/facts/prepare', 'prepareFactsCart'],
      ['/carts/:cartId/check', 'checkCart'],
      ['/carts/:cartId/commit', 'commitCart'],
      ['/carts/:cartId/release', 'releaseCart'],
      ['/carts/:cartId/restock', 'restockPhysical'],
      ['/cart-facts/preview', 'previewCheckoutFacts'],
      ['/cart-reservations/preview', 'previewReservationSet'],
      ['/cart-reservations/prepare', 'prepareReservationSet'],
      ['/cart-reservations/facts/prepare', 'prepareFactsReservationSet'],
      ['/cart-reservations/:reservationSetId/check', 'checkReservationSet'],
      ['/cart-reservations/:reservationSetId/commit', 'commitReservationSet'],
      ['/cart-reservations/:reservationSetId/release', 'releaseReservationSet'],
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
    {
      method: 'POST',
      path: '/integrations/byemoney/v1/shipping-origins/upsert',
      handler: 'integration.upsertShippingOrigin',
      config: {
        auth: false,
        policies: ['global::is-service-authenticated'],
      },
    },
  ],
};
