'use strict';

const { createHash } = require('node:crypto');
const postexQuote = require('../../src/services/postexShippingQuote');

const parcel = {
  weightGrams: 250,
  lengthCm: 15,
  widthCm: 10,
  heightCm: 20,
  boxTypeId: 5,
  parcelValueIrr: 100_000,
  isFragile: false,
};

describe('postexShippingQuote', () => {
  beforeEach(() => {
    postexQuote.resetCityCacheForTests();
  });

  it('resolves city id with normalized Persian letters', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      json: async () => [{ cities: [{ id: 573, name: 'رامسر' }, { id: 259, name: 'مشهد' }] }],
    }));

    const id = await postexQuote.resolveCityId('رامسر', 'مازندران', {
      apiKey: 'k',
      baseUrl: 'https://api.postex.ir',
      fetchImpl,
    });
    expect(id).toBe(573);
  });

  it('posts quotes body with box_type_id and returns total_cost', async () => {
    const fetchImpl = jest.fn(async (url, init) => {
      if (String(url).includes('cities/all')) {
        return {
          ok: true,
          json: async () => [{ cities: [{ id: 1, name: 'تهران' }] }],
        };
      }
      expect(init.method).toBe('POST');
      expect(init.headers['x-api-key']).toBe('secret');
      const body = JSON.parse(init.body);
      expect(body.collection_type).toBe('courier_drop_off');
      expect(body.value_added_service.request_packaging).toBe(false);
      expect(body.from_city_code).toBe(postexQuote.DEFAULT_FROM_CITY_ID);
      expect(body.courier.courier_code).toBe(postexQuote.DEFAULT_COURIER);
      expect(body.parcels[0].to_city_code).toBe(1);
      expect(body.parcels[0].parcel_properties).toMatchObject({
        box_type_id: 5,
        total_weight: 250,
        length: 15,
        width: 10,
        height: 20,
        total_value: 100_000,
        is_fragile: false,
      });
      return {
        ok: true,
        text: async () => JSON.stringify({ total_cost: 2_000_000 }),
      };
    });

    const total = await postexQuote.quoteTotalCostIrr(
      { cityName: 'تهران', provinceName: 'تهران', ...parcel },
      { apiKey: 'secret', fetchImpl },
    );
    expect(total).toBe(2_000_000);
  });

  it('uses the courier and service passed from shipping settings', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 1 }),
    }));

    await postexQuote.quoteTotalCostIrr(
      { toCityCode: 1, ...parcel },
      { apiKey: 'secret', fetchImpl, courierCode: 'chapar', serviceType: 'bad service' },
    );

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.courier).toEqual({ courier_code: 'CHAPAR', service_type: 'EXPRESS' });
  });

  it('extracts validation field details from postex errors', () => {
    const message = postexQuote.extractErrorMessage({
      title: 'One or more validation errors occurred.',
      errors: { 'Parcels[0].ParcelItems': ['is required'] },
    }, 400);
    expect(message).toContain('ParcelItems');
    expect(message).toContain('One or more validation errors occurred.');
  });

  it('does not send a second quote when postex rejects the declared value', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ message: 'minimum value is 50000000' }),
    }));

    await expect(
      postexQuote.quoteParcelCostIrr(
        { toCityCode: 1, ...parcel, parcelValueIrr: 100_000 },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toThrow('minimum value is 50000000');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not retry a rejection that is not a low declared value', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ message: 'city is closed' }),
    }));

    await expect(
      postexQuote.quoteParcelCostIrr(
        { toCityCode: 1, ...parcel, parcelValueIrr: 100_000 },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      message: 'city is closed',
      code: postexQuote.POSTEX_REQUEST_REJECTED,
      fallbackEligible: false,
      httpStatus: 400,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses 10000ms default timeout for quote and preserves 12000ms for city map', () => {
    expect(postexQuote.DEFAULT_QUOTE_TIMEOUT_MS).toBe(10_000);
    expect(postexQuote.DEFAULT_TIMEOUT_MS).toBe(12_000);
  });

  it.each([
    [401, '<html>Unauthorized</html>', postexQuote.POSTEX_AUTH_ERROR, true],
    [403, JSON.stringify({ message: 'Invalid API key' }), postexQuote.POSTEX_AUTH_ERROR, true],
    [403, JSON.stringify({ message: 'x-api-key expired' }), postexQuote.POSTEX_AUTH_ERROR, true],
    [403, JSON.stringify({ message: 'کلید دسترسی نامعتبر است' }), postexQuote.POSTEX_AUTH_ERROR, true],
    [403, JSON.stringify({ message: 'Forbidden' }), postexQuote.POSTEX_FORBIDDEN, false],
    [403, JSON.stringify({ message: 'destination city is closed' }), postexQuote.POSTEX_FORBIDDEN, false],
    [429, '<html>Too Many Requests</html>', postexQuote.POSTEX_RATE_LIMITED, true],
    [500, '', postexQuote.POSTEX_HTTP_5XX, true],
    [502, '<html>Bad Gateway</html>', postexQuote.POSTEX_HTTP_5XX, true],
    [503, JSON.stringify({ message: 'service unavailable' }), postexQuote.POSTEX_HTTP_5XX, true],
    [504, 'Gateway Timeout', postexQuote.POSTEX_HTTP_5XX, true],
    [400, JSON.stringify({ message: 'invalid parcel' }), postexQuote.POSTEX_REQUEST_REJECTED, false],
    [404, JSON.stringify({ message: 'not found' }), postexQuote.POSTEX_REQUEST_REJECTED, false],
    [422, JSON.stringify({ message: 'weight out of range' }), postexQuote.POSTEX_REQUEST_REJECTED, false],
  ])('classifies HTTP %s before JSON parsing', async (status, body, expectedCode, expectedEligible) => {
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status,
      text: async () => body,
    }));

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: expectedCode,
      fallbackEligible: expectedEligible,
      httpStatus: status,
    });
  });

  it('classifies timeout while reading body after headers arrive', async () => {
    const fetchImpl = jest.fn(async (_url, init) => ({
      ok: true,
      status: 200,
      text: () => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('body aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      }),
    }));

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573, timeoutMs: 25 },
      ),
    ).rejects.toMatchObject({
      code: postexQuote.POSTEX_TIMEOUT,
      fallbackEligible: true,
    });
  });

  it('classifies timeout even when a slow body ignores AbortSignal', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: () => new Promise(() => {}),
    }));

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573, timeoutMs: 25 },
      ),
    ).rejects.toMatchObject({
      code: postexQuote.POSTEX_TIMEOUT,
      fallbackEligible: true,
    });
  });

  it.each([
    ['ECONNREFUSED', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
    ['ENOTFOUND', Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 'ENOTFOUND'],
    ['ECONNRESET', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['fetch failed', new TypeError('fetch failed'), null],
  ])('classifies network error %s as fallback-eligible', async (_label, thrown, expectedNetCode) => {
    const fetchImpl = jest.fn(async () => {
      throw thrown;
    });

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: postexQuote.POSTEX_NETWORK_ERROR,
      fallbackEligible: true,
      networkCode: expectedNetCode,
    });
  });

  it('does not classify generic programming errors as network fallback', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new ReferenceError('unexpected bug');
    });

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toBeInstanceOf(ReferenceError);
  });

  it.each([
    ['empty body', ''],
    ['invalid json', '{broken'],
    ['array json', '[]'],
    ['null json', 'null'],
    ['missing total_cost', JSON.stringify({})],
    ['null total_cost', JSON.stringify({ total_cost: null })],
    ['empty total_cost', JSON.stringify({ total_cost: '' })],
    ['whitespace total_cost', JSON.stringify({ total_cost: '   ' })],
    ['boolean true total_cost', JSON.stringify({ total_cost: true })],
    ['boolean false total_cost', JSON.stringify({ total_cost: false })],
    ['decimal total_cost', JSON.stringify({ total_cost: 123.45 })],
    ['negative total_cost', JSON.stringify({ total_cost: -100 })],
  ])('rejects invalid 2xx response (%s) as POSTEX_INVALID_RESPONSE', async (_label, body) => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => body,
    }));

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: postexQuote.POSTEX_INVALID_RESPONSE,
      fallbackEligible: true,
      httpStatus: 200,
    });
  });

  it.each([
    ['is_success false', { is_success: false, message: 'city not covered' }],
    ['success false', { success: false, message: 'parcel rejected' }],
    ['non-empty errors', { errors: { 'parcels[0]': ['invalid weight'] } }],
    ['non-empty invalid_fields', { invalid_fields: ['to_city_code'] }],
  ])('treats explicit business rejection in 2xx (%s) as non-fallback', async (_label, payload) => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
    }));

    await expect(
      postexQuote.quoteTotalCostIrr(
        { toCityCode: 1, ...parcel },
        { apiKey: 'secret', fetchImpl, fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: postexQuote.POSTEX_REQUEST_REJECTED,
      fallbackEligible: false,
      httpStatus: 200,
    });
  });

  it('accepts numeric string total_cost and ignores empty errors field', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ total_cost: '250000', errors: [] }),
    }));

    const total = await postexQuote.quoteTotalCostIrr(
      { toCityCode: 1, ...parcel },
      { apiKey: 'secret', fetchImpl, fromCityId: 573 },
    );
    expect(total).toBe(250_000);
  });
});

describe('postex config fingerprint (S5-04)', () => {
  const previousKey = process.env.POSTEX_API_KEY;
  const previousUrl = process.env.POSTEX_BASE_URL;

  afterEach(() => {
    if (previousKey === undefined) {
      delete process.env.POSTEX_API_KEY;
    } else {
      process.env.POSTEX_API_KEY = previousKey;
    }
    if (previousUrl === undefined) {
      delete process.env.POSTEX_BASE_URL;
    } else {
      process.env.POSTEX_BASE_URL = previousUrl;
    }
  });

  it('logs only the sha256 hex of normalized base url and key', () => {
    const info = jest.fn();
    const warn = jest.fn();
    const apiKey = 'super-secret-postex-key';
    const fingerprint = postexQuote.logConfigFingerprint(
      { log: { info, warn } },
      { apiKey, baseUrl: 'https://api.postex.ir///' },
    );
    const expected = createHash('sha256')
      .update(`https://api.postex.ir|${apiKey}`)
      .digest('hex');

    expect(fingerprint).toBe(expected);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(`[Postex] config fingerprint: ${expected}`);
    expect(warn).not.toHaveBeenCalled();
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain(apiKey);
    expect(logged).not.toContain('api.postex.ir');
  });

  it('reads env at startup and still omits the raw key', () => {
    process.env.POSTEX_API_KEY = 'env-only-secret';
    process.env.POSTEX_BASE_URL = 'https://example.test/postex/';
    const info = jest.fn();
    const warn = jest.fn();

    postexQuote.logConfigFingerprint({ log: { info, warn } });

    const expected = createHash('sha256')
      .update('https://example.test/postex|env-only-secret')
      .digest('hex');
    expect(info).toHaveBeenCalledWith(`[Postex] config fingerprint: ${expected}`);
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain('env-only-secret');
    expect(logged).not.toContain('example.test');
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs that the key is not configured when the key is empty', () => {
    const info = jest.fn();
    const warn = jest.fn();

    const fingerprint = postexQuote.logConfigFingerprint(
      { log: { info, warn } },
      { apiKey: '   ', baseUrl: 'https://api.postex.ir/' },
    );

    expect(fingerprint).toBeNull();
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[Postex] API key is not configured.');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('api.postex.ir');
  });
});
