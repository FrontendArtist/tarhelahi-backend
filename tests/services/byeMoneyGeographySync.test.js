'use strict';

const geoSync = require('../../src/services/byeMoneyGeographySync');
const postexLocality = require('../../src/services/postexLocalitySync');
const shippingOrigins = require('../../src/services/shippingOrigins');
const localities = require('../../src/services/localities');

const VALID_KEY = 's'.repeat(32);
const BASE_ENV = {
  LOCALITY_AUTHORITY: 'byemoney',
  BYEMONEY_API_URL: 'http://localhost:5000',
  STRAPI_TO_BYEMONEY_SERVICE_KEY: VALID_KEY,
};

function makeI20Dataset(overrides = {}) {
  const provinces = [
    { id: 'prov-uuid-2', postexCode: 2, name: 'تهران' },
    { id: 'prov-uuid-1', postexCode: 1, name: 'آذربایجان شرقی' },
  ];
  const cities = [
    { id: 'city-uuid-20', provinceId: 'prov-uuid-2', provincePostexCode: 2, postexCode: 20, name: 'تهران' },
    { id: 'city-uuid-11', provinceId: 'prov-uuid-1', provincePostexCode: 1, postexCode: 11, name: 'مراغه' },
    { id: 'city-uuid-10', provinceId: 'prov-uuid-1', provincePostexCode: 1, postexCode: 10, name: 'تبریز' },
  ];
  return {
    schemaVersion: '1',
    generatedAtUtc: '2026-12-22T11:00:00Z',
    datasetFingerprint: '8ddb6d82eb427c62d54e2ae315aa56207c26636de99b583b2fb604e389bd9d2b',
    provinceCount: provinces.length,
    cityCount: cities.length,
    provinces,
    cities,
    ...overrides,
  };
}

function createInMemoryStrapi({ initialProvinces = [], initialCities = [] } = {}) {
  const provinces = new Map(initialProvinces.map((row) => [row.id, { ...row }]));
  const cities = new Map(initialCities.map((row) => [row.id, { ...row }]));
  let provSeq = Math.max(0, ...[...provinces.keys()]) + 1;
  let citySeq = Math.max(0, ...[...cities.keys()]) + 1;
  let txCount = 0;

  const writes = {
    provinceCreates: [],
    provinceUpdates: [],
    cityCreates: [],
    cityUpdates: [],
    deletes: [],
  };

  const strapi = {
    log: {
      warn: jest.fn(),
      info: jest.fn(),
      error: jest.fn(),
    },
    db: {
      connection: null,
      transaction: jest.fn(async (fn) => {
        txCount += 1;
        // snapshot for rollback simulation on throw
        const provSnapshot = new Map([...provinces.entries()].map(([k, v]) => [k, { ...v }]));
        const citySnapshot = new Map([...cities.entries()].map(([k, v]) => [k, { ...v }]));
        try {
          return await fn({ trx: {} });
        } catch (error) {
          provinces.clear();
          for (const [k, v] of provSnapshot) provinces.set(k, v);
          cities.clear();
          for (const [k, v] of citySnapshot) cities.set(k, v);
          throw error;
        }
      }),
      query: (uid) => ({
        count: jest.fn(async () => (uid === geoSync.PROVINCE_UID ? provinces.size : cities.size)),
        findMany: jest.fn(async ({ populate } = {}) => {
          if (uid === geoSync.PROVINCE_UID) {
            return [...provinces.values()].map((row) => ({
              ...row,
              ...(populate?.cities
                ? {
                  cities: [...cities.values()]
                    .filter((c) => c.province === row.id)
                    .map((c) => ({ ...c })),
                }
                : {}),
            }));
          }
          return [...cities.values()].map((row) => ({
            ...row,
            ...(populate?.province
              ? { province: provinces.get(row.province) ? { ...provinces.get(row.province) } : null }
              : {}),
          }));
        }),
        findOne: jest.fn(async ({ where, populate } = {}) => {
          if (uid === geoSync.PROVINCE_UID) {
            const found = [...provinces.values()].find((r) => (
              (where.externalId !== undefined && r.externalId === where.externalId)
              || (where.documentId !== undefined && r.documentId === where.documentId)
              || (where.id !== undefined && r.id === where.id)
            ));
            return found ? { ...found } : null;
          }
          const found = [...cities.values()].find((r) => (
            (where.externalId !== undefined && r.externalId === where.externalId)
            || (where.documentId !== undefined && r.documentId === where.documentId)
            || (where.id !== undefined && r.id === where.id)
          ));
          if (!found) return null;
          return {
            ...found,
            ...(populate?.province
              ? { province: provinces.get(found.province) ? { ...provinces.get(found.province) } : null }
              : {}),
          };
        }),
        create: jest.fn(async ({ data }) => {
          if (uid === geoSync.PROVINCE_UID) {
            const id = provSeq++;
            const row = { id, documentId: `prov-doc-${id}`, ...data };
            provinces.set(id, row);
            writes.provinceCreates.push(row);
            return { ...row };
          }
          const id = citySeq++;
          const row = { id, documentId: `city-doc-${id}`, ...data };
          cities.set(id, row);
          writes.cityCreates.push(row);
          return { ...row };
        }),
        update: jest.fn(async ({ where, data }) => {
          if (uid === geoSync.PROVINCE_UID) {
            const existing = provinces.get(where.id);
            const updated = { ...existing, ...data };
            provinces.set(where.id, updated);
            writes.provinceUpdates.push(updated);
            return { ...updated };
          }
          const existing = cities.get(where.id);
          const updated = { ...existing, ...data };
          cities.set(where.id, updated);
          writes.cityUpdates.push(updated);
          return { ...updated };
        }),
        delete: jest.fn(async (args) => {
          writes.deletes.push({ uid, args });
        }),
      }),
    },
  };

  return { strapi, provinces, cities, writes, getTxCount: () => txCount };
}

describe('byeMoneyGeographySync (SHIP-GEO-02 / I20)', () => {
  it('computes the exact I20 datasetFingerprint test vector independent of ordering', () => {
    const dataset = makeI20Dataset();
    expect(geoSync.computeDatasetFingerprint(dataset.provinces, dataset.cities))
      .toBe('8ddb6d82eb427c62d54e2ae315aa56207c26636de99b583b2fb604e389bd9d2b');
  });

  it('parses LOCALITY_AUTHORITY and rejects invalid values without silent fallback', () => {
    expect(geoSync.getLocalityAuthority({})).toBe('postex');
    expect(geoSync.getLocalityAuthority({ LOCALITY_AUTHORITY: 'byemoney' })).toBe('byemoney');
    expect(geoSync.getLocalityAuthority({ LOCALITY_AUTHORITY: 'postex' })).toBe('postex');
    expect(() => geoSync.getLocalityAuthority({ LOCALITY_AUTHORITY: 'unknown' }))
      .toThrow(expect.objectContaining({ code: 'LOCALITY_CONFIG_INVALID', status: 503 }));
  });

  it('rejects incomplete, inconsistent, or tampered datasets before any write', () => {
    expect(() => geoSync.validateDatasetPayload(makeI20Dataset({ schemaVersion: '2' })))
      .toThrow(expect.objectContaining({ code: 'GEOGRAPHY_DATASET_INVALID' }));

    expect(() => geoSync.validateDatasetPayload(makeI20Dataset({ provinceCount: 99 })))
      .toThrow(expect.objectContaining({ code: 'GEOGRAPHY_DATASET_INVALID' }));

    expect(() => geoSync.validateDatasetPayload(makeI20Dataset({
      datasetFingerprint: '0'.repeat(64),
    }))).toThrow(expect.objectContaining({ code: 'GEOGRAPHY_FINGERPRINT_MISMATCH' }));

    const orphan = makeI20Dataset();
    orphan.cities.push({
      id: 'city-orphan',
      provinceId: 'missing-prov',
      provincePostexCode: 999,
      postexCode: 999,
      name: 'یتیم',
    });
    orphan.cityCount = orphan.cities.length;
    expect(() => geoSync.validateDatasetPayload(orphan))
      .toThrow(expect.objectContaining({ code: 'GEOGRAPHY_DATASET_INVALID' }));
  });

  it('handles 409 GEOGRAPHY_DATASET_EMPTY and 401 without leaking the service key', async () => {
    const emptyFetch = jest.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ errorCode: 'GEOGRAPHY_DATASET_EMPTY', message: 'empty' }),
    }));
    await expect(geoSync.fetchGeographyDataset({ env: BASE_ENV, fetchImpl: emptyFetch }))
      .rejects.toMatchObject({ code: 'GEOGRAPHY_DATASET_EMPTY', status: 409 });

    const unauthFetch = jest.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ errorCode: 'SERVICE_UNAUTHORIZED', message: 'denied' }),
    }));
    await expect(geoSync.fetchGeographyDataset({ env: BASE_ENV, fetchImpl: unauthFetch }))
      .rejects.toMatchObject({ code: 'SERVICE_UNAUTHORIZED', status: 401 });
    try {
      await geoSync.fetchGeographyDataset({ env: BASE_ENV, fetchImpl: unauthFetch });
    } catch (err) {
      expect(err.message).not.toContain(VALID_KEY);
    }
  });

  it('dry-run returns reconciliation report with zero DB writes', async () => {
    const { strapi, writes } = createInMemoryStrapi({
      initialProvinces: [
        { id: 10, documentId: 'doc-p-1', externalId: 1, name: 'آذربایجان' },
        { id: 99, documentId: 'doc-p-99', externalId: 99, name: 'قدیمی' },
      ],
      initialCities: [
        { id: 100, documentId: 'doc-c-10', externalId: 10, name: 'تبریز قدیمی', province: 99 },
        { id: 999, documentId: 'doc-c-999', externalId: 999, name: 'شهر قدیمی', province: 99 },
      ],
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => makeI20Dataset(),
    }));

    const res = await geoSync.syncFromByeMoney(strapi, {
      env: BASE_ENV,
      fetchImpl,
      dryRun: true,
    });

    expect(res.mode).toBe('dry-run');
    expect(res.applied).toBe(false);
    expect(res.report.provinces.nameChanges).toEqual([
      { id: 10, documentId: 'doc-p-1', externalId: 1, from: 'آذربایجان', to: 'آذربایجان شرقی' },
    ]);
    expect(res.report.provinces.toCreate).toEqual([{ externalId: 2, name: 'تهران' }]);
    expect(res.report.provinces.onlyInStrapi).toEqual([
      { id: 99, documentId: 'doc-p-99', externalId: 99, name: 'قدیمی' },
    ]);
    expect(res.report.cities.provinceMismatches).toEqual([
      {
        id: 100,
        documentId: 'doc-c-10',
        externalId: 10,
        name: 'تبریز',
        fromProvinceExternalId: 99,
        toProvinceExternalId: 1,
      },
    ]);
    expect(writes.provinceCreates).toHaveLength(0);
    expect(writes.provinceUpdates).toHaveLength(0);
    expect(writes.cityCreates).toHaveLength(0);
    expect(writes.cityUpdates).toHaveLength(0);
    expect(writes.deletes).toHaveLength(0);
  });

  it('applies atomically, preserves id/documentId/cityLink, never deletes, and is idempotent', async () => {
    const { strapi, provinces, cities, writes, getTxCount } = createInMemoryStrapi({
      initialProvinces: [
        { id: 10, documentId: 'doc-p-1', externalId: 1, name: 'آذربایجان' },
        { id: 99, documentId: 'doc-p-99', externalId: 99, name: 'قدیمی' },
      ],
      initialCities: [
        { id: 100, documentId: 'doc-c-10', externalId: 10, name: 'تبریز قدیمی', province: 99 },
        { id: 999, documentId: 'doc-c-999', externalId: 999, name: 'شهر قدیمی', province: 99 },
      ],
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => makeI20Dataset(),
    }));

    const first = await geoSync.syncFromByeMoney(strapi, { env: BASE_ENV, fetchImpl, dryRun: false });
    expect(first.applied).toBe(true);
    expect(first.stats).toEqual({
      provincesCreated: 1,
      provincesUpdated: 1,
      citiesCreated: 2,
      citiesUpdated: 1,
    });
    expect(getTxCount()).toBe(1);
    expect(writes.deletes).toHaveLength(0);

    // Preserved id, documentId, and updated name/province
    expect(provinces.get(10)).toMatchObject({ id: 10, documentId: 'doc-p-1', externalId: 1, name: 'آذربایجان شرقی' });
    expect(provinces.get(99)).toMatchObject({ id: 99, documentId: 'doc-p-99', externalId: 99, name: 'قدیمی' });
    expect(cities.get(100)).toMatchObject({
      id: 100,
      documentId: 'doc-c-10',
      externalId: 10,
      name: 'تبریز',
      province: 10,
    });
    expect(cities.get(999)).toMatchObject({ id: 999, documentId: 'doc-c-999', externalId: 999, name: 'شهر قدیمی' });

    // /api/localities public catalog & carrierCityCode work with preserved documentId
    const code = await localities.carrierCityCode(strapi, { cityDocumentId: 'doc-c-10' });
    expect(code).toBe(10);
    const catalog = await localities.listPublic(strapi);
    expect(catalog.length).toBeGreaterThanOrEqual(2);

    // Second run is idempotent (0 creates, 0 updates)
    const second = await geoSync.syncFromByeMoney(strapi, { env: BASE_ENV, fetchImpl, dryRun: false });
    expect(second.stats).toEqual({
      provincesCreated: 0,
      provincesUpdated: 0,
      citiesCreated: 0,
      citiesUpdated: 0,
    });
  });

  it('blocks apply on duplicate local externalId without writing', async () => {
    const { strapi, writes } = createInMemoryStrapi({
      initialProvinces: [
        { id: 1, documentId: 'd1', externalId: 1, name: 'الف' },
        { id: 2, documentId: 'd2', externalId: 1, name: 'ب' },
      ],
    });
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => makeI20Dataset(),
    }));

    await expect(geoSync.syncFromByeMoney(strapi, { env: BASE_ENV, fetchImpl, dryRun: false }))
      .rejects.toMatchObject({ code: 'GEOGRAPHY_LOCAL_CONFLICT', status: 409 });
    expect(writes.provinceCreates).toHaveLength(0);
    expect(writes.provinceUpdates).toHaveLength(0);
  });

  it('disables Postex sync and hardcoded Tabriz creation when LOCALITY_AUTHORITY=byemoney', async () => {
    const { strapi, cities } = createInMemoryStrapi();

    const postexFetch = jest.fn();
    await expect(postexLocality.syncFromPostex(strapi, { env: BASE_ENV, apiKey: 'postex-key', fetchImpl: postexFetch }))
      .rejects.toMatchObject({ code: 'LOCALITY_POSTEX_DISABLED', status: 409 });
    expect(postexFetch).not.toHaveBeenCalled();

    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ errorCode: 'GEOGRAPHY_DATASET_EMPTY', message: 'empty' }),
    }));
    await expect(postexLocality.ensureLocalityBootstrap(strapi, { env: BASE_ENV, fetchImpl }))
      .rejects.toMatchObject({ code: 'GEOGRAPHY_DATASET_EMPTY', status: 409 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE_ENV.BYEMONEY_API_URL}/api/integrations/geography/v1/dataset`);
    expect(cities.size).toBe(0);

    const origin = await shippingOrigins.ensureDefaultOrigin(strapi, { env: BASE_ENV });
    expect(origin).toBeNull();
    expect(cities.size).toBe(0);
    expect(strapi.log.warn).toHaveBeenCalled();
  });

  it('bootstraps exclusively from ByeMoney and does not fetch again once seeded', async () => {
    const { strapi, provinces, cities } = createInMemoryStrapi();
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => makeI20Dataset(),
    }));
    const overrides = { env: BASE_ENV, apiKey: 'postex-key', fetchImpl };

    await expect(postexLocality.ensureLocalityBootstrap(strapi, overrides))
      .resolves.toMatchObject({ applied: true });
    expect(provinces.size).toBe(2);
    expect(cities.size).toBe(3);
    await expect(postexLocality.ensureLocalityBootstrap(strapi, overrides))
      .resolves.toMatchObject({ skipped: true, reason: 'ALREADY_SEEDED' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE_ENV.BYEMONEY_API_URL}/api/integrations/geography/v1/dataset`);
  });
});
