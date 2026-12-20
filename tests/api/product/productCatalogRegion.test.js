'use strict';

const byeMoneyOrigins = require('../../../src/services/byeMoneyShippingOrigins');
const originMw = require('../../../src/services/productShippingOriginMiddleware');

const SAMPLE_ORIGINS = [
  {
    originId: 'ramsar',
    displayName: 'رامسر (بای‌مانی)',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
  {
    originId: 'rasht',
    displayName: 'رشت (بای‌مانی)',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
  {
    originId: 'bejestan',
    displayName: 'بجستان (بای‌مانی)',
    region: { id: 'reg-east', code: 'east', displayName: 'شرق' },
  },
];

const LOCAL_RAMSAR = {
  id: 12,
  documentId: 'origin-ramsar',
  originId: 'ramsar',
  displayName: 'انبار رامسر',
  city: { id: 2, externalId: 573, name: 'رامسر' },
};

const LOCAL_TABRIZ = {
  id: 41,
  documentId: 'origin-tabriz',
  originId: 'tabriz',
  displayName: 'تبریز',
  city: { id: 1, externalId: 74, name: 'تبریز' },
};

const mockSuperFind = jest.fn();
const mockSuperFindOne = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();

jest.mock('@strapi/strapi', () => ({
  factories: {
    createCoreController: (_uid, factory) => ({ strapi }) => {
      const proto = {
        validateQuery: jest.fn(async () => {}),
        sanitizeQuery: jest.fn(async (ctx) => ctx.query || {}),
        validateInput: jest.fn(async () => {}),
        sanitizeInput: jest.fn(async (data) => data),
        sanitizeOutput: jest.fn(async (entity) => entity),
        transformResponse: jest.fn((data) => ({ data })),
        find: mockSuperFind,
        findOne: mockSuperFindOne,
        create: mockSuperCreate,
        update: mockSuperUpdate,
      };
      const overrides = factory({ strapi });
      Object.setPrototypeOf(overrides, proto);
      return overrides;
    },
  },
}));

const createProductController = require('../../../src/api/product/controllers/product');

function makeCtx(query = {}, extra = {}) {
  return {
    query: { ...query },
    params: {},
    request: { body: {} },
    state: {},
    status: 200,
    body: null,
    badRequest: jest.fn(function (message) {
      this.status = 400;
      this.body = { error: { status: 400, message } };
      return this.body;
    }),
    ...extra,
  };
}

function makeStrapi({ origins = [LOCAL_RAMSAR, LOCAL_TABRIZ], products = [], documents = null } = {}) {
  return {
    db: {
      query(uid) {
        if (uid === originMw.ORIGIN_UID) {
          return {
            findOne: async ({ where } = {}) => origins.find((o) => (
              (where.id != null && Number(o.id) === Number(where.id))
              || (where.documentId != null && o.documentId === where.documentId)
              || (where.originId != null && o.originId === where.originId)
            )) || null,
          };
        }
        if (uid === originMw.PRODUCT_UID) {
          return {
            findOne: async ({ where } = {}) => products.find((p) => {
              if (where.documentId && p.documentId !== where.documentId) return false;
              if (where.publishedAt === null && p.publishedAt !== null) return false;
              if (where.publishedAt?.$notNull && p.publishedAt == null) return false;
              return true;
            }) || null,
          };
        }
        throw new Error(`unexpected uid ${uid}`);
      },
    },
    documents: documents || jest.fn(() => ({
      create: jest.fn(async ({ data }) => ({ documentId: 'doc-new', ...data })),
      update: jest.fn(async ({ documentId, data }) => ({ documentId, ...data })),
      publish: jest.fn(async ({ documentId }) => ({ entries: [{ documentId, publishedAt: '2026-12-20T00:00:00Z' }] })),
      unpublish: jest.fn(async ({ documentId }) => ({ entries: [{ documentId, publishedAt: null }] })),
      findOne: jest.fn(async ({ documentId }) => ({ documentId })),
    })),
    log: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  };
}

describe('product catalog region filter, enrichment & publish authority (REGION-02-B)', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BYEMONEY_API_URL: 'https://byemoney.test',
      SHIPPING_ORIGIN_AUTHORITY: 'byemoney',
      BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS: '4000',
    };
    byeMoneyOrigins.clearCache();
    jest.clearAllMocks();
  });

  afterEach(() => {
    byeMoneyOrigins.clearCache();
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  describe('catalog find / findOne', () => {
    it('does not call ByeMoney in local mode and returns 503 for explicit regionCode', async () => {
      process.env.SHIPPING_ORIGIN_AUTHORITY = 'local';
      const fetchMock = jest.fn();
      global.fetch = fetchMock;
      const controller = createProductController({ strapi: makeStrapi() });

      mockSuperFind.mockResolvedValue({
        data: [{ id: 1, title: 'کالا', shippingOrigin: { originId: 'ramsar', displayName: 'انبار رامسر' } }],
        meta: { pagination: { page: 1, pageSize: 10, pageCount: 1, total: 1 } },
      });

      const normalCtx = makeCtx();
      const normalRes = await controller.find(normalCtx);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(normalRes.data[0].shippingOrigin).toEqual({ originId: 'ramsar', displayName: 'انبار رامسر' });

      const filterCtx = makeCtx({ regionCode: 'north' });
      await controller.find(filterCtx);
      expect(filterCtx.status).toBe(503);
      expect(filterCtx.body.error.details.code).toBe('REGION_FILTER_DISABLED');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('injects DB-level originId $in filter while preserving filters, sort and pagination', async () => {
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => SAMPLE_ORIGINS });
      global.fetch = fetchMock;

      let receivedQuery = null;
      mockSuperFind.mockImplementation(async (ctx) => {
        receivedQuery = ctx.query;
        return {
          data: [
            { id: 1, title: 'روغن زرد ۱', shippingOrigin: { originId: 'ramsar', displayName: 'نام محلی' } },
            { id: 2, title: 'روغن زرد ۲', shippingOrigin: { originId: 'rasht', displayName: 'نام محلی ۲' } },
          ],
          meta: { pagination: { page: 2, pageSize: 2, pageCount: 3, total: 6 } },
        };
      });

      const controller = createProductController({ strapi: makeStrapi() });
      const ctx = makeCtx({
        regionCode: 'north',
        sort: ['effectivePrice:asc'],
        pagination: { page: 2, pageSize: 2 },
        filters: { isAvailable: { $eq: true } },
      });

      const res = await controller.find(ctx);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(receivedQuery.regionCode).toBeUndefined();
      expect(receivedQuery.sort).toEqual(['effectivePrice:asc']);
      expect(receivedQuery.pagination).toEqual({ page: 2, pageSize: 2 });
      expect(receivedQuery.filters).toEqual({
        $and: [
          { isAvailable: { $eq: true } },
          { shippingOrigin: { originId: { $in: ['ramsar', 'rasht'] } } },
        ],
      });
      expect(res.meta.pagination).toEqual({ page: 2, pageSize: 2, pageCount: 3, total: 6 });
      expect(res.data[0].shippingOrigin).toEqual({
        originId: 'ramsar',
        displayName: 'رامسر (بای‌مانی)',
        region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
      });
      expect(res.data[1].shippingOrigin.region.code).toBe('north');
    });

    it('returns empty paginated result when valid region has no active origins', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => SAMPLE_ORIGINS });
      const controller = createProductController({ strapi: makeStrapi() });
      const ctx = makeCtx({ regionCode: 'south', pagination: { page: 1, pageSize: 12 } });
      mockSuperFind.mockResolvedValue({
        data: [],
        meta: { pagination: { page: 1, pageSize: 12, pageCount: 0, total: 0 } },
      });

      const res = await controller.find(ctx);
      expect(mockSuperFind).toHaveBeenCalledWith(expect.objectContaining({
        query: { pagination: { page: 1, pageSize: 12 }, filters: { id: { $null: true } } },
      }));
      expect(res).toEqual({
        data: [],
        meta: { pagination: { page: 1, pageSize: 12, pageCount: 0, total: 0 } },
      });
    });

    it('delegates offset, limit and withCount for regions without origins to Strapi', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => SAMPLE_ORIGINS });
      const controller = createProductController({ strapi: makeStrapi() });
      const pagination = { start: 5, limit: 500, withCount: false };
      const result = { data: [], meta: { pagination: { start: 5, limit: 100 } } };
      mockSuperFind.mockResolvedValue(result);
      const ctx = makeCtx({ regionCode: 'south', pagination, filters: { isAvailable: true } });
      expect(await controller.find(ctx)).toEqual(result);
      expect(mockSuperFind).toHaveBeenCalledWith(expect.objectContaining({
        query: { pagination, filters: { $and: [{ isAvailable: true }, { id: { $null: true } }] } },
      }));
    });

    it('translates the outage to HTTP 503 using the actual Strapi error middleware', async () => {
      const { errors: strapiErrorMiddleware } = require('../../../node_modules/@strapi/core/dist/middlewares/errors.js');
      const ctx = {};
      await strapiErrorMiddleware()(ctx, async () => {
        throw originMw.createServiceUnavailableError('upstream unavailable', 'ORIGIN_SERVICE_TIMEOUT');
      });
      expect(ctx.status).toBe(503);
      expect(ctx.body.error).toMatchObject({
        status: 503,
        message: 'upstream unavailable',
        details: { code: 'ORIGIN_SERVICE_TIMEOUT' },
      });
    });

    it('rejects invalid regionCode with 400', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock;
      const controller = createProductController({ strapi: makeStrapi() });
      const ctx = makeCtx({ regionCode: 'INVALID CODE!' });

      await controller.find(ctx);
      expect(ctx.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockSuperFind).not.toHaveBeenCalled();
    });

    it('returns 503 on ByeMoney outage when regionCode filter is active (never returns all products)', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
      const controller = createProductController({ strapi: makeStrapi() });
      const ctx = makeCtx({ regionCode: 'north' });

      await controller.find(ctx);
      expect(ctx.status).toBe(503);
      expect(mockSuperFind).not.toHaveBeenCalled();
    });

    it('still displays products with stored origin and region=null during ByeMoney outage without filter', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
      mockSuperFind.mockResolvedValue({
        data: [{ id: 1, title: 'کالا', shippingOrigin: { originId: 'ramsar', displayName: 'انبار رامسر' } }],
        meta: { pagination: { page: 1, pageSize: 10, pageCount: 1, total: 1 } },
      });

      const controller = createProductController({ strapi: makeStrapi() });
      const res = await controller.find(makeCtx());
      expect(res.data[0].shippingOrigin).toEqual({
        originId: 'ramsar',
        displayName: 'انبار رامسر',
        region: null,
      });
    });

    it('preserves purchasePrice privacy for non-admin findOne and enriches shippingOrigin.region', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => SAMPLE_ORIGINS });
      mockSuperFindOne.mockResolvedValue({
        data: {
          id: 1,
          documentId: 'prod-1',
          title: 'عسل',
          shippingOrigin: { originId: 'ramsar', displayName: 'انبار رامسر' },
        },
      });

      const controller = createProductController({ strapi: makeStrapi() });
      const res = await controller.findOne(makeCtx({}, { params: { id: 'prod-1' }, state: { user: { role: { type: 'authenticated' } } } }));
      expect(res.data.purchasePrice).toBeUndefined();
      expect(res.data.shippingOrigin.region).toEqual({ id: 'reg-north', code: 'north', displayName: 'شمال' });
    });
  });

  describe('publish validation deduplication & outage behavior', () => {
    it('allows draft save with no origin or during ByeMoney outage without clearing relation', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
      const strapi = makeStrapi();
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn(async () => ({ documentId: 'draft-1' }));

      await expect(mw({ uid: originMw.PRODUCT_UID, action: 'create', params: { data: { title: 'پیش‌نویس' } } }, next)).resolves.toEqual({ documentId: 'draft-1' });
      await expect(mw({ uid: originMw.PRODUCT_UID, action: 'update', params: { documentId: 'draft-1', data: { title: 'ویرایش' } } }, next)).resolves.toEqual({ documentId: 'draft-1' });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('rejects publishing inactive/unknown origin (tabriz not in ByeMoney active list) without fallback', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => SAMPLE_ORIGINS });
      const strapi = makeStrapi({
        products: [{ id: 1, documentId: 'p-tabriz', publishedAt: null, shippingOrigin: LOCAL_TABRIZ }],
      });
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn();

      await expect(mw({ uid: originMw.PRODUCT_UID, action: 'publish', params: { documentId: 'p-tabriz' } }, next))
        .rejects.toThrow(byeMoneyOrigins.ORIGIN_NOT_ACTIVE_MESSAGE);
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects publish with 503 when ByeMoney is unreachable', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('down'));
      const strapi = makeStrapi({
        products: [{ id: 1, documentId: 'p-ramsar', publishedAt: null, shippingOrigin: LOCAL_RAMSAR }],
      });
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn();

      await expect(mw({ uid: originMw.PRODUCT_UID, action: 'publish', params: { documentId: 'p-ramsar' } }, next))
        .rejects.toMatchObject({ status: 503 });
      expect(next).not.toHaveBeenCalled();
    });

    it('calls ByeMoney only ONCE when admin create+publish goes through controller and documentMiddleware', async () => {
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => SAMPLE_ORIGINS });
      global.fetch = fetchMock;

      let mw;
      const docService = {
        create: jest.fn(async ({ data }) => ({ documentId: 'doc-1', ...data })),
        publish: jest.fn(async ({ documentId }) => {
          await mw({ uid: originMw.PRODUCT_UID, action: 'publish', params: { documentId } }, async () => ({ entries: [{ documentId }] }));
          return { entries: [{ documentId, publishedAt: '2026-12-20T00:00:00Z' }] };
        }),
      };

      const strapi = makeStrapi({
        products: [{ id: 1, documentId: 'doc-1', publishedAt: null, shippingOrigin: LOCAL_RAMSAR }],
        documents: jest.fn(() => docService),
      });
      mw = originMw.documentMiddleware(strapi);
      const controller = createProductController({ strapi });

      const ctx = makeCtx({}, {
        state: { user: { role: { type: 'admin' } } },
        request: { body: { data: { title: 'کالا', shippingOrigin: LOCAL_RAMSAR.id, publishedAt: '2026-12-20T00:00:00Z' } } },
      });

      await controller.create(ctx);
      expect(ctx.status).toBe(201);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
