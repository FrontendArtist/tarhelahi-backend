'use strict';

const client = require('../../src/services/byeMoneyShippingOrigins');

const SAMPLE_PAYLOAD = [
  {
    originId: 'ramsar',
    displayName: 'انبار رامسر (مرجع)',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
  {
    originId: 'rasht',
    displayName: 'انبار رشت',
    region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
  },
  {
    originId: 'bejestan',
    displayName: 'انبار بجستان',
    region: { id: 'reg-east', code: 'east', displayName: 'شرق' },
  },
];

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

describe('byeMoneyShippingOrigins client (REGION-02-B)', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BYEMONEY_API_URL: 'https://byemoney.test',
      SHIPPING_ORIGIN_AUTHORITY: 'byemoney',
      BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS: '4000',
    };
    client.clearCache();
  });

  afterEach(() => {
    client.clearCache();
    process.env = originalEnv;
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('configuration validation', () => {
    it('defaults authority to local when unset or empty', () => {
      expect(client.getAuthority({})).toBe('local');
      expect(client.getAuthority({ SHIPPING_ORIGIN_AUTHORITY: '' })).toBe('local');
      expect(client.isByeMoneyAuthority({})).toBe(false);
    });

    it('accepts local and byemoney authorities', () => {
      expect(client.getAuthority({ SHIPPING_ORIGIN_AUTHORITY: 'local' })).toBe('local');
      expect(client.getAuthority({ SHIPPING_ORIGIN_AUTHORITY: 'byemoney' })).toBe('byemoney');
      expect(client.getAuthority({ SHIPPING_ORIGIN_AUTHORITY: ' BYEMONEY ' })).toBe('byemoney');
    });

    it('rejects invalid authority without silently falling back to local', () => {
      expect(() => client.getAuthority({ SHIPPING_ORIGIN_AUTHORITY: 'hybrid' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
      expect(() => client.isByeMoneyAuthority({ SHIPPING_ORIGIN_AUTHORITY: 'invalid' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
    });

    it('validates timeout and base URL strictly', () => {
      expect(client.getTimeoutMs(undefined, {})).toBe(4000);
      expect(() => client.getTimeoutMs(undefined, { BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS: '0' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
      expect(() => client.getTimeoutMs(undefined, { BYEMONEY_SHIPPING_ORIGINS_TIMEOUT_MS: 'abc' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
      expect(() => client.getBaseUrl(undefined, { BYEMONEY_API_URL: '' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
      expect(() => client.getBaseUrl(undefined, { BYEMONEY_API_URL: 'ftp://invalid.local' })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_CONFIG_INVALID' }),
      );
    });
  });

  describe('I18 payload validation', () => {
    it('parses valid CatalogShippingOriginResponse[] and groups originIds by region code', () => {
      const parsed = client.parseCatalogPayload(SAMPLE_PAYLOAD);
      expect(parsed.origins).toHaveLength(3);
      expect(parsed.byOriginId.get('ramsar').region).toEqual({
        id: 'reg-north',
        code: 'north',
        displayName: 'شمال',
      });
      expect(parsed.originIdsByRegionCode.get('north')).toEqual(['ramsar', 'rasht']);
      expect(parsed.originIdsByRegionCode.get('east')).toEqual(['bejestan']);
    });

    it('rejects non-array, missing region, invalid slug, or duplicate originId', () => {
      expect(() => client.parseCatalogPayload({ items: [] })).toThrow(
        expect.objectContaining({ status: 503, code: 'ORIGIN_SERVICE_INVALID_RESPONSE' }),
      );
      expect(() => client.parseCatalogPayload([
        { originId: 'ramsar', displayName: 'رامسر' },
      ])).toThrow(expect.objectContaining({ status: 503, code: 'ORIGIN_SERVICE_INVALID_RESPONSE' }));
      expect(() => client.parseCatalogPayload([
        { originId: 'Ramsar', displayName: 'رامسر', region: { id: 'r1', code: 'north', displayName: 'شمال' } },
      ])).toThrow(expect.objectContaining({ status: 503, code: 'ORIGIN_SERVICE_INVALID_RESPONSE' }));
      expect(() => client.parseCatalogPayload([
        { originId: 'ramsar', displayName: 'رامسر', region: { id: 'r1', code: 'north', displayName: 'شمال' } },
        { originId: 'ramsar', displayName: 'رامسر ۲', region: { id: 'r1', code: 'north', displayName: 'شمال' } },
      ])).toThrow(expect.objectContaining({ status: 503, code: 'ORIGIN_SERVICE_INVALID_RESPONSE' }));
    });
  });

  describe('caching, deduplication, timeout and error handling', () => {
    it('caches valid responses and coalesces concurrent catalog requests into one fetch', async () => {
      let resolveFetch;
      const fetchMock = jest.fn(() => new Promise((resolve) => {
        resolveFetch = () => resolve(jsonResponse(SAMPLE_PAYLOAD));
      }));
      global.fetch = fetchMock;

      const p1 = client.getActiveCatalogOrigins();
      const p2 = client.getActiveCatalogOrigins();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      resolveFetch();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toBe(r2);

      const r3 = await client.getActiveCatalogOrigins();
      expect(r3).toBe(r1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('bypasses cache when forceFresh is true and never falls back to stale cache on failure', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(jsonResponse(SAMPLE_PAYLOAD))
        .mockResolvedValueOnce(jsonResponse({ error: 'down' }, { ok: false, status: 502 }));
      global.fetch = fetchMock;

      await client.getActiveCatalogOrigins();
      await expect(client.getActiveCatalogOrigins({ forceFresh: true })).rejects.toMatchObject({
        status: 503,
        code: 'ORIGIN_SERVICE_UNAVAILABLE',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('reuses an in-flight fresh request and prevents an older catalog response from overwriting it', async () => {
      let resolveOld;
      let resolveFresh;
      global.fetch = jest.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
        .mockImplementationOnce(() => new Promise((resolve) => { resolveFresh = resolve; }));
      const old = client.getActiveCatalogOrigins();
      const fresh = client.getActiveCatalogOrigins({ forceFresh: true });
      const catalog = client.getActiveCatalogOrigins();
      expect(global.fetch).toHaveBeenCalledTimes(2);
      resolveFresh(jsonResponse(SAMPLE_PAYLOAD.slice(0, 1)));
      const latest = await fresh;
      expect(await catalog).toBe(latest);
      resolveOld(jsonResponse(SAMPLE_PAYLOAD));
      await old;
      expect(await client.getActiveCatalogOrigins()).toBe(latest);
      expect(latest.origins).toHaveLength(1);
    });

    it('does not cache invalid payload or service error as an empty valid list', async () => {
      const fetchMock = jest.fn()
        .mockResolvedValueOnce(jsonResponse({ bad: true }))
        .mockResolvedValueOnce(jsonResponse(SAMPLE_PAYLOAD));
      global.fetch = fetchMock;

      await expect(client.getActiveCatalogOrigins()).rejects.toMatchObject({
        status: 503,
        code: 'ORIGIN_SERVICE_INVALID_RESPONSE',
      });

      const ok = await client.getActiveCatalogOrigins();
      expect(ok.origins).toHaveLength(3);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('handles AbortError timeout as 503 ORIGIN_SERVICE_TIMEOUT', async () => {
      const abortError = new Error('aborted');
      abortError.name = 'AbortError';
      global.fetch = jest.fn().mockRejectedValue(abortError);

      await expect(client.getActiveCatalogOrigins()).rejects.toMatchObject({
        status: 503,
        code: 'ORIGIN_SERVICE_TIMEOUT',
      });
    });

    it('assertOriginIdsActiveInByeMoney validates all originIds in a single fresh request', async () => {
      const fetchMock = jest.fn().mockResolvedValue(jsonResponse(SAMPLE_PAYLOAD));
      global.fetch = fetchMock;

      const verified = await client.assertOriginIdsActiveInByeMoney(['ramsar', 'rasht', 'ramsar']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect([...verified]).toEqual(['ramsar', 'rasht']);

      await expect(client.assertOriginIdsActiveInByeMoney(['ramsar', 'tabriz'])).rejects.toMatchObject({
        status: 409,
        code: 'ORIGIN_INVALID',
        invalidOriginIds: ['tabriz'],
      });
    });

    it('getCatalogOriginsSafe returns null on outage but still throws on invalid config', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('network down'));
      expect(await client.getCatalogOriginsSafe()).toBeNull();

      process.env.SHIPPING_ORIGIN_AUTHORITY = 'wrong';
      await expect(client.getCatalogOriginsSafe()).rejects.toMatchObject({
        status: 503,
        code: 'ORIGIN_CONFIG_INVALID',
      });
    });

    it('enrichOriginObject sets derived region and authoritative displayName without mutating input', () => {
      const snapshot = client.parseCatalogPayload(SAMPLE_PAYLOAD);
      const localOrigin = { originId: 'ramsar', displayName: 'نام محلی' };
      const enriched = client.enrichOriginObject(localOrigin, snapshot);

      expect(localOrigin.displayName).toBe('نام محلی');
      expect(localOrigin.region).toBeUndefined();
      expect(enriched).toEqual({
        originId: 'ramsar',
        displayName: 'انبار رامسر (مرجع)',
        region: { id: 'reg-north', code: 'north', displayName: 'شمال' },
      });

      const unknown = client.enrichOriginObject({ originId: 'legacy-origin', displayName: 'قدیمی' }, snapshot);
      expect(unknown).toEqual({ originId: 'legacy-origin', displayName: 'قدیمی', region: null });
    });
  });
});
