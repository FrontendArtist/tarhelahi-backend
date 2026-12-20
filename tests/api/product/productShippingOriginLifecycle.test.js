'use strict';

const fs = require('node:fs');
const path = require('node:path');
const lifecycles = require('../../../src/api/product/content-types/product/lifecycles');
const originMw = require('../../../src/services/productShippingOriginMiddleware');

const TABRIZ = {
  id: 41,
  documentId: 'origin-tabriz',
  originId: 'tabriz',
  displayName: 'تبریز',
  city: { id: 1, externalId: 74, name: 'تبریز' },
};

const RAMSAR = {
  id: 12,
  documentId: 'origin-ramsar',
  originId: 'ramsar',
  displayName: 'انبار رامسر',
  city: { id: 2, externalId: 573, name: 'رامسر' },
};

function createStrapi({ origins = [], products = [] } = {}) {
  const findOrigin = (where = {}) => {
    if (where.id != null) {
      return origins.find((o) => Number(o.id) === Number(where.id)) || null;
    }
    if (where.documentId != null) {
      return origins.find((o) => o.documentId === where.documentId) || null;
    }
    if (where.originId != null) {
      return origins.find((o) => o.originId === where.originId) || null;
    }
    return null;
  };

  const findProduct = (where = {}) => {
    return products.find((p) => {
      if (where.id != null && Number(p.id) !== Number(where.id)) return false;
      if (where.documentId != null && p.documentId !== where.documentId) return false;
      if (Object.prototype.hasOwnProperty.call(where, 'publishedAt')) {
        if (where.publishedAt === null && p.publishedAt !== null) return false;
        if (where.publishedAt && where.publishedAt.$notNull && p.publishedAt == null) return false;
      }
      return true;
    }) || null;
  };

  return {
    db: {
      query(uid) {
        if (uid === originMw.ORIGIN_UID) {
          return { findOne: async ({ where } = {}) => findOrigin(where) };
        }
        if (uid === originMw.PRODUCT_UID) {
          return { findOne: async ({ where } = {}) => findProduct(where) };
        }
        throw new Error(`unexpected uid ${uid}`);
      },
    },
  };
}

describe('product shipping origin lifecycle & middleware (REGION-02-A)', () => {
  const previous = global.strapi;

  afterEach(() => {
    global.strapi = previous;
  });

  describe('schema compatibility', () => {
    it('makes product.shippingOrigin optional and aligns shipping-origin length limits with ByeMoney', () => {
      const productSchema = JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../../src/api/product/content-types/product/schema.json'), 'utf8'),
      );
      const originSchema = JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../../src/api/shipping-origin/content-types/shipping-origin/schema.json'), 'utf8'),
      );
      const citySchema = JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../../src/api/city/content-types/city/schema.json'), 'utf8'),
      );

      expect(productSchema.attributes.shippingOrigin.required).toBe(false);
      expect(originSchema.attributes.originId.regex).toBe('^[a-z0-9]+(?:-[a-z0-9]+)*$');
      expect(originSchema.attributes.originId.maxLength).toBe(50);
      expect(originSchema.attributes.displayName.maxLength).toBe(200);
      expect(citySchema.attributes.name.maxLength).toBeUndefined();
    });
  });

  describe('draft creation without default tabriz', () => {
    it('allows creating a draft without shippingOrigin even when tabriz exists', async () => {
      global.strapi = createStrapi({ origins: [TABRIZ] });
      const data = { title: 'کالای جدید', purchasePrice: 1000 };

      await lifecycles.beforeCreate({ params: { data } });

      expect(data.shippingOrigin).toBeUndefined();
    });

    it('allows creating a draft when no shipping origin records exist at all', async () => {
      global.strapi = createStrapi({ origins: [] });
      const data = { title: 'کالای جدید', purchasePrice: 1000, shippingOrigin: { connect: [], disconnect: [] } };

      await lifecycles.beforeCreate({ params: { data } });

      expect(data.shippingOrigin).toEqual({ connect: [], disconnect: [] });
    });

    it('keeps a valid explicit origin selected on create', async () => {
      global.strapi = createStrapi({ origins: [RAMSAR] });
      const data = { title: 'کالا', purchasePrice: 1000, shippingOrigin: { connect: [{ id: RAMSAR.id }] } };

      await lifecycles.beforeCreate({ params: { data } });

      expect(data.shippingOrigin).toEqual({ connect: [{ id: RAMSAR.id }] });
    });

    it('rejects an explicit non-existent origin on draft create', async () => {
      global.strapi = createStrapi({ origins: [TABRIZ] });
      const data = { title: 'کالا', purchasePrice: 1000, shippingOrigin: { set: [{ id: 999 }] } };

      await expect(lifecycles.beforeCreate({ params: { data } })).rejects.toMatchObject({
        message: originMw.INVALID_ORIGIN_MESSAGE,
      });
    });
  });

  describe('draft update, clear, untouched diff, and replacement', () => {
    it('preserves existing origin when field is omitted on update', async () => {
      global.strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 1, documentId: 'prod-1', publishedAt: '2026-01-01T00:00:00Z', shippingOrigin: RAMSAR }],
      });
      const data = { title: 'نام تازه' };

      await lifecycles.beforeUpdate({ params: { where: { id: 1 }, data } });

      expect(data).toEqual({ title: 'نام تازه' });
    });

    it('preserves existing origin when admin form sends empty relation diff', async () => {
      global.strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 1, documentId: 'prod-1', publishedAt: '2026-01-01T00:00:00Z', shippingOrigin: RAMSAR }],
      });
      const data = { title: 'نام تازه', shippingOrigin: { connect: [], disconnect: [] } };

      await lifecycles.beforeUpdate({ params: { where: { id: 1 }, data } });

      expect(data).toEqual({ title: 'نام تازه', shippingOrigin: { connect: [], disconnect: [] } });
    });

    it('allows explicitly clearing shippingOrigin on a draft (null, set:[], disconnect)', async () => {
      global.strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 10, documentId: 'prod-1', publishedAt: null, shippingOrigin: RAMSAR }],
      });

      await expect(lifecycles.beforeUpdate({
        params: { where: { id: 10 }, data: { shippingOrigin: null } },
      })).resolves.toBeUndefined();

      await expect(lifecycles.beforeUpdate({
        params: { where: { id: 10 }, data: { shippingOrigin: { set: [] } } },
      })).resolves.toBeUndefined();

      await expect(lifecycles.beforeUpdate({
        params: { where: { id: 10 }, data: { shippingOrigin: { connect: [], disconnect: [{ id: RAMSAR.id }] } } },
      })).resolves.toBeUndefined();
    });

    it('allows replacing origin with another valid warehouse via set or connect+disconnect', async () => {
      global.strapi = createStrapi({
        origins: [TABRIZ, RAMSAR],
        products: [{ id: 10, documentId: 'prod-1', publishedAt: null, shippingOrigin: TABRIZ }],
      });

      await expect(lifecycles.beforeUpdate({
        params: { where: { id: 10 }, data: { shippingOrigin: { set: [{ id: RAMSAR.id }] } } },
      })).resolves.toBeUndefined();

      await expect(lifecycles.beforeUpdate({
        params: {
          where: { id: 10 },
          data: { shippingOrigin: { connect: [{ id: RAMSAR.id }], disconnect: [{ id: TABRIZ.id }] } },
        },
      })).resolves.toBeUndefined();
    });

    it('keeps published row untouched when clearing origin on its draft and blocks republish', async () => {
      const publishedRow = { id: 2, documentId: 'prod-1', publishedAt: '2026-01-01T00:00:00Z', shippingOrigin: RAMSAR };
      const draftRow = { id: 1, documentId: 'prod-1', publishedAt: null, shippingOrigin: RAMSAR };
      global.strapi = createStrapi({ origins: [RAMSAR], products: [draftRow, publishedRow] });

      await lifecycles.beforeUpdate({
        params: { where: { id: 1 }, data: { shippingOrigin: null } },
      });
      // Simulate draft cleared while published row still has RAMSAR
      draftRow.shippingOrigin = null;

      expect(publishedRow.shippingOrigin).toEqual(RAMSAR);

      const mw = originMw.documentMiddleware(global.strapi);
      const next = jest.fn(async () => 'ok');
      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'publish',
        params: { documentId: 'prod-1' },
      }, next)).rejects.toMatchObject({
        message: originMw.MISSING_ORIGIN_MESSAGE,
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects clearing shippingOrigin directly on a published row', async () => {
      global.strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 2, documentId: 'prod-1', publishedAt: '2026-01-01T00:00:00Z', shippingOrigin: RAMSAR }],
      });

      await expect(lifecycles.beforeUpdate({
        params: { where: { id: 2 }, data: { shippingOrigin: null } },
      })).rejects.toMatchObject({
        message: originMw.PUBLISHED_CLEAR_ORIGIN_MESSAGE,
      });
    });
  });

  describe('publish validation & ByeMoney compatibility', () => {
    it('rejects publishing without origin or with non-existent origin id', async () => {
      const strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 1, documentId: 'prod-no-origin', publishedAt: null, shippingOrigin: null }],
      });
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn(async () => 'ok');

      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'publish',
        params: { documentId: 'prod-no-origin' },
      }, next)).rejects.toMatchObject({
        message: originMw.MISSING_ORIGIN_MESSAGE,
      });

      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'create',
        params: { status: 'published', data: { shippingOrigin: { id: 999 } } },
      }, next)).rejects.toMatchObject({
        message: originMw.INVALID_ORIGIN_MESSAGE,
      });

      expect(next).not.toHaveBeenCalled();
    });

    it('validates originId pattern/length, displayName length, and city fields without truncating', () => {
      expect(originMw.isValidOriginRecord(RAMSAR)).toBe(true);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, originId: 'a'.repeat(50) })).toBe(true);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, originId: 'a'.repeat(51) })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, originId: 'Invalid_Slug' })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, displayName: '   ' })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, displayName: 'ش'.repeat(200) })).toBe(true);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, displayName: 'ش'.repeat(201) })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, city: null })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, city: { externalId: 0, name: 'رامسر' } })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, city: { externalId: 573, name: '   ' } })).toBe(false);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, city: { externalId: 573, name: 'ت'.repeat(100) } })).toBe(true);
      expect(originMw.isValidOriginRecord({ ...RAMSAR, city: { externalId: 573, name: 'ت'.repeat(101) } })).toBe(false);
    });

    it('allows publish with valid origin and allows clone/unpublish without assigning tabriz', async () => {
      const strapi = createStrapi({
        origins: [RAMSAR],
        products: [{ id: 1, documentId: 'prod-ok', publishedAt: null, shippingOrigin: RAMSAR }],
      });
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn(async () => 'ok');

      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'publish',
        params: { documentId: 'prod-ok' },
      }, next)).resolves.toBe('ok');

      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'clone',
        params: { documentId: 'prod-ok' },
      }, next)).resolves.toBe('ok');

      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'unpublish',
        params: { documentId: 'prod-ok' },
      }, next)).resolves.toBe('ok');

      expect(next).toHaveBeenCalledTimes(3);
    });

    it('rejects create+publishedAt and update+status:published without mutating prior data', async () => {
      jest.resetModules();
      jest.doMock('@strapi/strapi', () => ({
        factories: {
          createCoreController: (_uid, cfg) => cfg,
        },
      }));
      const factory = require('../../../src/api/product/controllers/product');

      const calls = [];
      const strapi = {
        ...createStrapi({
          origins: [RAMSAR],
          products: [{ id: 1, documentId: 'prod-1', publishedAt: null, shippingOrigin: RAMSAR }],
        }),
        documents: () => ({
          create: async (args) => {
            calls.push(['create', args]);
            return { documentId: 'doc-new', ...args.data };
          },
          update: async (args) => {
            calls.push(['update', args]);
            return { documentId: args.documentId, ...args.data };
          },
          publish: async (args) => {
            calls.push(['publish', args]);
            return { entries: [{ documentId: args.documentId, publishedAt: '2026-01-01T00:00:00Z' }] };
          },
          unpublish: async (args) => {
            calls.push(['unpublish', args]);
            return { entries: [{ documentId: args.documentId, publishedAt: null }] };
          },
          findOne: async (args) => ({ documentId: args.documentId }),
        }),
      };

      const controller = {
        ...factory({ strapi }),
        validateQuery: jest.fn(async () => {}),
        sanitizeQuery: jest.fn(async () => ({})),
        validateInput: jest.fn(async () => {}),
        sanitizeInput: jest.fn(async (d) => {
          const { publishedAt: _p, ...rest } = d;
          return rest;
        }),
        sanitizeOutput: jest.fn(async (e) => e),
        transformResponse: jest.fn((e) => ({ data: e })),
      };

      const adminCtx = {
        state: { user: { role: { type: 'administrator' } } },
        query: {},
      };

      // Admin create + publishedAt without origin must fail BEFORE creating draft
      await expect(controller.create({
        ...adminCtx,
        request: {
          body: { data: { title: 'بدون مبدأ', purchasePrice: 1000, publishedAt: '2026-01-01T00:00:00Z' } },
        },
      })).rejects.toMatchObject({ message: originMw.MISSING_ORIGIN_MESSAGE });
      expect(calls).toHaveLength(0);

      // Admin update clearing origin + publishedAt must fail BEFORE updating draft
      await expect(controller.update({
        ...adminCtx,
        params: { id: 'prod-1' },
        request: {
          body: { data: { shippingOrigin: null, publishedAt: '2026-01-01T00:00:00Z' } },
        },
      })).rejects.toMatchObject({ message: originMw.PUBLISHED_CLEAR_ORIGIN_MESSAGE });
      expect(calls).toHaveLength(0);

      // Non-admin update clearing origin + publishedAt must also fail BEFORE updating draft
      await expect(controller.update({
        state: { user: { role: { type: 'authenticated' } } },
        params: { id: 'prod-1' },
        request: {
          body: { data: { shippingOrigin: null, publishedAt: '2026-01-01T00:00:00Z' } },
        },
      })).rejects.toMatchObject({ message: originMw.PUBLISHED_CLEAR_ORIGIN_MESSAGE });
      expect(calls).toHaveLength(0);

      // Admin update with status: published via document middleware
      const mw = originMw.documentMiddleware(strapi);
      const next = jest.fn(async () => 'ok');
      await expect(mw({
        uid: originMw.PRODUCT_UID,
        action: 'update',
        params: {
          documentId: 'prod-1',
          status: 'published',
          data: { shippingOrigin: { connect: [], disconnect: [{ id: RAMSAR.id }] } },
        },
      }, next)).rejects.toMatchObject({ message: originMw.PUBLISHED_CLEAR_ORIGIN_MESSAGE });
      expect(next).not.toHaveBeenCalled();
    });
  });
});
