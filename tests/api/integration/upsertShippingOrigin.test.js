'use strict';

const integration = require('../../../src/api/integration/controllers/integration');
const integrationRoutes = require('../../../src/api/integration/routes/integration');

describe('POST shipping-origins/upsert', () => {
  const previous = global.strapi;
  const payload = { originId: 'ramsar', displayName: 'رامسر', cityExternalId: 573 };

  afterEach(() => {
    global.strapi = previous;
  });

  it('requires service authentication', () => {
    const route = integrationRoutes.routes.find((item) => item.path === '/integrations/byemoney/v1/shipping-origins/upsert');
    expect(route.config.policies).toEqual(['global::is-service-authenticated']);
  });

  it('creates a local relation once and updates the same row on retry', async () => {
    let persisted = null;
    const originQuery = {
      findOne: jest.fn(async () => persisted),
      create: jest.fn(async ({ data }) => (persisted = { ...data, id: 8, documentId: 'origin-doc' })),
      update: jest.fn(async ({ data }) => (persisted = { ...persisted, ...data })),
    };
    global.strapi = { db: { query: (uid) => uid === 'api::city.city'
      ? { findOne: async () => ({ id: 12 }) }
      : originQuery } };

    const first = { request: { body: payload } };
    await integration.upsertShippingOrigin(first);
    expect(first.status).toBe(201);
    expect(first.body.documentId).toBe('origin-doc');
    const retry = { request: { body: { ...payload, displayName: 'رامسر جدید' } } };
    await integration.upsertShippingOrigin(retry);
    expect(retry.status).toBe(200);
    expect(originQuery.create).toHaveBeenCalledTimes(1);
    expect(originQuery.update).toHaveBeenCalledWith({ where: { id: 8 }, data: { originId: 'ramsar', displayName: 'رامسر جدید', city: 12 } });
    expect(retry.body.documentId).toBe('origin-doc');
  });

  it('rejects a city not synchronized to Strapi rather than selecting a fallback', async () => {
    const query = jest.fn(() => ({ findOne: async () => null }));
    global.strapi = { db: { query } };
    const ctx = { request: { body: payload } };
    await integration.upsertShippingOrigin(ctx);
    expect(ctx.status).toBe(404);
    expect(ctx.body.code).toBe('CITY_NOT_FOUND');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
