'use strict';

const cartShipping = require('../../src/services/cartShipping');
const postexQuote = require('../../src/services/postexShippingQuote');
const postexBoxes = require('../../src/services/postexBoxes');

const GENERIC = cartShipping.GENERIC_SHIPPING_MESSAGE;
const LEAK = /پستکس|پست|کلید|نرخ|ریال به نور|آستانه|بسته‌بندی|جعبه|وزن|Length|minimum value|API/;

function settingsQuery(settings, cities = []) {
  return {
    log: { error: jest.fn(), warn: jest.fn() },
    db: {
      query(uid) {
        if (uid === 'api::city.city') {
          return {
            findOne: async ({ where } = {}) => cities.find((city) => city.documentId === where?.documentId) || null,
          };
        }
        return { findOne: async () => settings };
      },
    },
  };
}

function parseShippingLog(call) {
  const message = call?.[0];
  expect(typeof message).toBe('string');
  expect(message.startsWith('[SHIPPING_CONFLICT] ')).toBe(true);
  return JSON.parse(message.slice('[SHIPPING_CONFLICT] '.length));
}

function expectShippingLog(strapi, level, fields) {
  expect(strapi.log[level]).toHaveBeenCalled();
  const lastCall = strapi.log[level].mock.calls[strapi.log[level].mock.calls.length - 1];
  expect(parseShippingLog(lastCall)).toEqual(expect.objectContaining(fields));
  expect(strapi.log[level === 'error' ? 'warn' : 'error']).not.toHaveBeenCalled();
}

const product = (price, quantity = 1, parcelFactors = {
  weightGrams: 250,
  lengthCm: 15,
  widthCm: 10,
  heightCm: 20,
  boxTypeId: 5,
  isFragile: false,
}) => ({
  type: 'product',
  externalId: `p-${price}-${quantity}`,
  discountedUnitPriceInNoor: price,
  quantity,
  parcelFactors,
});

describe('cartShipping (SHIP-BOX-TYPE)', () => {
  beforeEach(() => {
    postexQuote.resetCityCacheForTests();
    delete process.env.POSTEX_API_KEY;
  });

  it('returns zero for carts without physical items', async () => {
    const result = await cartShipping.calculate(settingsQuery({}), [{ type: 'course' }], null);
    expect(result).toEqual({
      shippingAmountInNoor: 0,
      packagingAmountInNoor: 0,
      estimatedCarrierCostIrr: null,
      shippingRuleLabel: 'بدون ارسال',
      parcelQuotes: [],
      requestPostexPackaging: false,
    });
  });

  it('keeps fixed mode and free-shipping threshold', async () => {
    const strapi = settingsQuery({
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      freeShippingThresholdInNoor: 100,
      rialPerNoorForShipping: 10000,
    });
    const free = await cartShipping.calculate(strapi, [product(60), product(50)], { city: 'تهران' });
    expect(free.shippingAmountInNoor).toBe(0);
    expect(free.shippingRuleLabel).toBe('ارسال رایگان');
    expect(free.parcelQuotes).toHaveLength(2);

    const paid = await cartShipping.calculate(strapi, [product(30)], { city: 'تهران' });
    expect(paid).toMatchObject({ shippingAmountInNoor: 40, shippingRuleLabel: 'ارسال ثابت داخلی' });
    expect(paid.parcelQuotes[0].declaredValueIrr).toBe(30 * 10000);
  });

  it('rejects a physical cart when the rial-per-noor rate is missing', async () => {
    const strapi = settingsQuery({ costMode: 'fixed', fixedAmountInNoor: 40 });
    await expect(
      cartShipping.calculate(strapi, [product(30)], { city: 'تهران' }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
    });
    expectShippingLog(strapi, 'error', {
      reason: 'SHIPPING_CONFIG_ERROR',
      productIds: ['p-30-1'],
      itemIds: ['p-30-1'],
      originId: null,
      diagnostic: 'نرخ ریال به نور برای ارسال تنظیم نشده است.',
    });
    expect(parseShippingLog(strapi.log.error.mock.calls[0]).diagnostic).toMatch(/نرخ/);
    const error = await cartShipping.calculate(strapi, [product(30)], { city: 'تهران' }).catch((caught) => caught);
    expect(error.message).not.toMatch(LEAK);
  });

  it('rejects a declared value above the Iran Post maximum', async () => {
    const strapi = settingsQuery({
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10000,
    });
    await expect(
      cartShipping.calculate(strapi, [product(700000)], { city: 'تهران' }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'VALUE_EXCEEDS_CARRIER_CAP',
      message: 'ارزش کالا از سقف مجاز ارسال بیشتر است.',
    });
    expectShippingLog(strapi, 'warn', {
      reason: 'VALUE_EXCEEDS_CARRIER_CAP',
      productIds: ['p-700000-1'],
      diagnostic: expect.stringContaining('5000000000'),
    });
    const error = await cartShipping.calculate(strapi, [product(700000)], { city: 'تهران' }).catch((caught) => caught);
    expect(error.message).not.toMatch(/پست|پستکس|میلیارد/);
  });

  it('defaults missing costMode to postex', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 250_000 }),
    }));
    const strapi = settingsQuery(
      { fixedAmountInNoor: 25, rialPerNoorForShipping: 10000 },
      [{ documentId: 'city-mashhad', externalId: 200 }],
    );
    const result = await cartShipping.calculate(
      strapi,
      [product(10, 1, { weightGrams: 500, lengthCm: 20, widthCm: 15, heightCm: 20, boxTypeId: 6 })],
      { city: 'مشهد', cityDocumentId: 'city-mashhad' },
      { fetchImpl, fromCityId: 573 },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.shippingAmountInNoor).toBe(25);
    expect(result.shippingRuleLabel).toBe('برآورد پستکس');
  });

  it('quotes the whole cart as one aggregated parcel', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 1_049_001 }),
    }));

    const strapi = settingsQuery({
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
      freeShippingThresholdInNoor: 1000,
    }, [{ documentId: 'city-tehran', externalId: 100 }]);

    const items = [
      product(50, 2, {
        weightGrams: 500,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 20,
        boxTypeId: 6,
        isFragile: true,
      }),
      product(30, 1, {
        weightGrams: 100,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 15,
        boxTypeId: 4,
        isFragile: false,
      }),
    ];

    const result = await cartShipping.calculate(
      strapi,
      items,
      { city: 'تهران', province: 'تهران', cityDocumentId: 'city-tehran' },
      { fetchImpl, fromCityId: 573 },
    );

    expect(result).toMatchObject({ shippingAmountInNoor: 105, shippingRuleLabel: 'برآورد پستکس' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.parcels).toHaveLength(1);
    const box = postexBoxes.resolve(7);
    expect(body.parcels[0].parcel_properties).toMatchObject({
      box_type_id: 7,
      total_weight: 600,
      length: box.lengthCm,
      width: box.widthCm,
      height: box.heightCm,
      total_value: 1_300_000,
      is_fragile: true,
    });
    expect(body.collection_type).toBe('courier_drop_off');
    expect(body.from_city_code).toBe(573);
    expect(body.parcels[0].to_city_code).toBe(100);

    expect(result.parcelQuotes).toEqual([
      {
        externalId: 'p-50-2',
        weightGrams: 500,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 20,
        boxTypeId: 6,
        isFragile: true,
        declaredValueIrr: 1_000_000,
      },
      {
        externalId: 'p-30-1',
        weightGrams: 100,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 15,
        boxTypeId: 4,
        isFragile: false,
        declaredValueIrr: 300_000,
      },
    ]);
  });

  it.each(['pick_up', 'postex_drop_off'])(
    'quotes with collection type %s from shipping-setting',
    async (collectionType) => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ total_cost: 1000 }),
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        rialPerNoorForShipping: 10000,
        collectionType,
      }, [{ documentId: 'city-tehran', externalId: 100 }]);

      await cartShipping.calculate(
        strapi,
        [product(10)],
        { city: 'تهران', cityDocumentId: 'city-tehran' },
        { fetchImpl, fromCityId: 573, collectionType: 'courier_drop_off' },
      );

      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.collection_type).toBe(collectionType);
    },
  );

  it('steps the shipment box up from the largest item box and quotes once', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 900_000 }),
    }));

    const strapi = settingsQuery({
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
    }, [{ documentId: 'city-tehran', externalId: 100 }]);

    const items = [
      product(10, 1, {
        weightGrams: 100,
        lengthCm: 15,
        widthCm: 10,
        heightCm: 20,
        boxTypeId: 5,
        isFragile: false,
      }),
      product(20, 1, {
        weightGrams: 200,
        lengthCm: 11,
        widthCm: 12,
        heightCm: 13,
        boxTypeId: 9,
        isFragile: false,
      }),
      product(40, 1, {
        weightGrams: 300,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 15,
        boxTypeId: 4,
        isFragile: false,
      }),
    ];

    const result = await cartShipping.calculate(
      strapi,
      items,
      { city: 'تهران', province: 'تهران', cityDocumentId: 'city-tehran' },
      { fetchImpl, fromCityId: 573, apiKey: 'test-key' },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const box = postexBoxes.resolve(10);
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.parcels).toHaveLength(1);
    expect(body.parcels[0].parcel_properties).toMatchObject({
      box_type_id: 10,
      total_weight: 600,
      length: box.lengthCm,
      width: box.widthCm,
      height: box.heightCm,
      total_value: 700_000,
      is_fragile: false,
    });
    expect(result.shippingAmountInNoor).toBe(90);
    expect(result.parcelQuotes).toHaveLength(3);
    expect(result.parcelQuotes.map((quote) => quote.boxTypeId)).toEqual([5, 9, 4]);
    expect(result.parcelQuotes[1]).toMatchObject({ lengthCm: 11, widthCm: 12, heightCm: 13 });
  });

  it('rejects postex cart when box type is missing', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const strapi = settingsQuery({ costMode: 'postex', rialPerNoorForShipping: 10000 });
    await expect(
      cartShipping.calculate(
        strapi,
        [product(10, 1, null)],
        { city: 'تهران', cityDocumentId: 'city-tehran' },
        { fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
      lineError: {
        externalId: 'p-10-1',
        type: 'product',
        quantity: 1,
        reason: 'MISSING_BOX',
      },
    });
    expectShippingLog(strapi, 'error', {
      reason: 'SHIPPING_CONFIG_ERROR',
      productIds: ['p-10-1'],
      diagnostic: expect.stringContaining('p-10-1'),
    });
    const error = await cartShipping.calculate(
      strapi,
      [product(10, 1, null)],
      { city: 'تهران', cityDocumentId: 'city-tehran' },
      { fromCityId: 573 },
    ).catch((caught) => caught);
    expect(error.message).not.toMatch(LEAK);
    expect(error.message).not.toContain('p-10-1');
  });

  it('rejects a physical line with missing weight as MISSING_WEIGHT', async () => {
    const strapi = settingsQuery({
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10000,
    });
    await expect(
      cartShipping.calculate(
        strapi,
        [product(10, 2, {
          weightGrams: 0,
          lengthCm: 15,
          widthCm: 10,
          heightCm: 20,
          boxTypeId: 5,
          isFragile: false,
        })],
        { city: 'تهران' },
      ),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
      lineError: {
        externalId: 'p-10-2',
        type: 'product',
        quantity: 2,
        reason: 'MISSING_WEIGHT',
      },
    });
    expectShippingLog(strapi, 'error', {
      reason: 'SHIPPING_CONFIG_ERROR',
      productIds: ['p-10-2'],
      itemIds: ['p-10-2'],
      diagnostic: expect.stringContaining('p-10-2'),
    });
    const error = await cartShipping.calculate(
      strapi,
      [product(10, 2, {
        weightGrams: 0,
        lengthCm: 15,
        widthCm: 10,
        heightCm: 20,
        boxTypeId: 5,
        isFragile: false,
      })],
      { city: 'تهران' },
    ).catch((caught) => caught);
    expect(error.message).not.toContain('p-10-2');
    expect(error.message).not.toMatch(/وزن|جعبه/);
  });

  it('quotes with courier and service from shipping-setting and falls back when they are invalid', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ total_cost: 1000 }),
    }));
    const strapi = settingsQuery({
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
      courierCode: 'chapar',
      serviceType: 'not a service',
    }, [{ documentId: 'city-tehran', externalId: 100 }]);

    await cartShipping.calculate(
      strapi,
      [product(10)],
      { city: 'تهران', cityDocumentId: 'city-tehran' },
      { fetchImpl, fromCityId: 573, courierCode: 'IGNORED', serviceType: 'IGNORED' },
    );

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.courier).toEqual({ courier_code: 'CHAPAR', service_type: 'EXPRESS' });
  });

  it('rejects the physical cart after one postex error without a second quote', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ message: 'minimum value is 50000000' }),
    }));

    const strapi = settingsQuery({
      costMode: 'postex',
      rialPerNoorForShipping: 10000,
    }, [{ documentId: 'city-tehran', externalId: 100 }]);

    const leaked = await cartShipping.calculate(
      strapi,
      [product(10, 1)],
      { city: 'تهران', cityDocumentId: 'city-tehran' },
      { fetchImpl, fromCityId: 573 },
    ).catch((caught) => caught);
    expect(leaked).toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'CARRIER_UNAVAILABLE',
      message: GENERIC,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(leaked.message).not.toMatch(/minimum value|پستکس/);
    expectShippingLog(strapi, 'error', {
      reason: 'CARRIER_UNAVAILABLE',
      diagnostic: expect.stringContaining('minimum value is 50000000'),
    });
  });

  it('skips postex call when free-shipping threshold is met but still returns factors', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn();
    const strapi = settingsQuery({
      costMode: 'postex',
      freeShippingThresholdInNoor: 100,
      rialPerNoorForShipping: 10000,
    });

    const result = await cartShipping.calculate(
      strapi,
      [product(120)],
      { city: 'تهران' },
      { fetchImpl, fromCityId: 259 },
    );

    expect(result.shippingAmountInNoor).toBe(0);
    expect(result.shippingRuleLabel).toBe('ارسال رایگان');
    expect(result.parcelQuotes[0].declaredValueIrr).toBe(1_200_000);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('conflicts when postex mode has no API key', async () => {
    const strapi = settingsQuery({ costMode: 'postex', rialPerNoorForShipping: 10000 });
    await expect(
      cartShipping.calculate(strapi, [product(10)], { city: 'تهران' }, { fromCityId: 573, userId: 'buyer-1', originId: 'ramsar' }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
    });
    expectShippingLog(strapi, 'error', {
      reason: 'SHIPPING_CONFIG_ERROR',
      userId: 'buyer-1',
      productIds: ['p-10-1'],
      itemIds: ['p-10-1'],
      originId: 'ramsar',
      diagnostic: expect.stringContaining('کلید دسترسی'),
    });
    const error = await cartShipping.calculate(
      strapi, [product(10)], { city: 'تهران' }, { fromCityId: 573 },
    ).catch((caught) => caught);
    expect(error.message).not.toMatch(/کلید|پستکس/);
  });

  it('conflicts when postex mode has no fromCityId', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const strapi = settingsQuery({ costMode: 'postex', rialPerNoorForShipping: 10000 });
    await expect(
      cartShipping.calculate(strapi, [product(10)], { city: 'تهران' }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
    });
    expectShippingLog(strapi, 'error', {
      reason: 'SHIPPING_CONFIG_ERROR',
      diagnostic: 'مبدأ ارسال برای برآورد پستکس معتبر نیست.',
    });
  });

  it('conflicts when the snapshot has no city in our table', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const strapi = settingsQuery({ costMode: 'postex', rialPerNoorForShipping: 10000 });
    await expect(
      cartShipping.calculate(
        strapi,
        [product(10)],
        { city: 'تهران', province: 'تهران', cityDocumentId: 'missing' },
        { fromCityId: 573 },
      ),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'CITY_NOT_FOUND',
      message: 'شهر گیرنده برای ارسال پیدا نشد.',
    });
    expectShippingLog(strapi, 'warn', {
      reason: 'CITY_NOT_FOUND',
      diagnostic: 'شهر گیرنده در جدول محل یافت نشد.',
    });
  });

  it('surfaces postex field validation details', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const fetchImpl = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({
        title: 'One or more validation errors occurred.',
        errors: { 'Parcels[0].ParcelProperties.Length': ['The Length field is required.'] },
      }),
    }));
    const strapi = settingsQuery(
      { costMode: 'postex', rialPerNoorForShipping: 10000 },
      [{ documentId: 'city-mashhad', externalId: 259 }],
    );

    const error = await cartShipping.calculate(
      strapi,
      [product(10)],
      { city: 'مشهد', province: 'خراسان رضوی', cityDocumentId: 'city-mashhad' },
      { fetchImpl, fromCityId: 573 },
    ).catch((caught) => caught);
    expect(error).toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'CARRIER_UNAVAILABLE',
      message: GENERIC,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(error.message).not.toMatch(/Length|پستکس/);
    expectShippingLog(strapi, 'error', {
      reason: 'CARRIER_UNAVAILABLE',
      diagnostic: expect.stringContaining('Length'),
    });
  });

  it('reads product weight times quantity and box dimensions', () => {
    const factors = cartShipping.readParcelFactors(
      { weight: 125.4, boxTypeId: 'box5: جعبه سایز 2 (15×10×20)', isFragile: true },
      2,
    );
    expect(factors).toEqual({
      weightGrams: 251,
      lengthCm: 15,
      widthCm: 10,
      heightCm: 20,
      boxTypeId: 5,
      isFragile: true,
    });
    expect(cartShipping.readParcelFactors({ weight: 10 }, 1)).toBeNull();
    expect(() => cartShipping.requireProductParcelOrConflict(
      { externalId: 'gold', type: 'product', quantity: 1, title: 'شمش' },
      { weight: 10 },
    )).toThrow(expect.objectContaining({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'SHIPPING_CONFIG_ERROR',
      message: GENERIC,
      lineError: {
        externalId: 'gold',
        type: 'product',
        quantity: 1,
        reason: 'MISSING_BOX',
      },
    }));
  });

  it('rejects an invalid address with a buyer-facing reason and a warning log', async () => {
    const strapi = settingsQuery({ costMode: 'fixed', fixedAmountInNoor: 40, rialPerNoorForShipping: 10000 });
    const items = [{ type: 'course', externalId: 'course-1', quantity: 1 }, product(30)];
    await expect(
      cartShipping.calculate(strapi, items, null, { userId: 'user-9', originId: 'mashhad' }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'INVALID_ADDRESS',
      message: 'آدرس ارسال معتبر نیست.',
    });
    expectShippingLog(strapi, 'warn', {
      reason: 'INVALID_ADDRESS',
      userId: 'user-9',
      productIds: ['p-30-1'],
      itemIds: ['course-1', 'p-30-1'],
      originId: 'mashhad',
      diagnostic: 'آدرس ارسال معتبر نیست.',
    });
  });

  it('keeps packaging and threshold failures internal', () => {
    const strapi = { log: { error: jest.fn(), warn: jest.fn() } };
    global.strapi = strapi;
    try {
      expect(() => cartShipping.shippingStamp({
        costMode: 'fixed',
        fixedAmountInNoor: 40,
        rialPerNoorForShipping: 10000,
        packagingAmountInNoor: -1,
      })).toThrow(expect.objectContaining({
        reason: 'SHIPPING_CONFIG_ERROR',
        message: GENERIC,
      }));
      expectShippingLog(strapi, 'error', {
        reason: 'SHIPPING_CONFIG_ERROR',
        diagnostic: 'هزینهٔ بسته‌بندی معتبر نیست.',
      });
      expect(() => cartShipping.shippingStamp({
        costMode: 'fixed',
        fixedAmountInNoor: 40,
        rialPerNoorForShipping: 10000,
        freeShippingThresholdInNoor: -5,
      })).toThrow(expect.objectContaining({ message: GENERIC, reason: 'SHIPPING_CONFIG_ERROR' }));
      const leaked = strapi.log.error.mock.calls.map((call) => parseShippingLog(call).diagnostic).join(' ');
      expect(leaked).toMatch(/بسته‌بندی/);
      expect(leaked).toMatch(/آستانه/);
    } finally {
      delete global.strapi;
    }
  });

  describe('packagingAmountInNoor', () => {
    it('treats empty and zero packagingAmountInNoor as zero and keeps shippingStamp identical', () => {
      const base = {
        costMode: 'fixed',
        fixedAmountInNoor: '40',
        freeShippingThresholdInNoor: '100',
        rialPerNoorForShipping: '10000',
      };
      const expectedStamp = { costMode: 'fixed', rate: 10000, threshold: 100, fixedAmount: 40 };
      expect(cartShipping.shippingStamp(base)).toEqual(expectedStamp);
      expect(cartShipping.shippingStamp({ ...base, packagingAmountInNoor: null })).toEqual(expectedStamp);
      expect(cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '' })).toEqual(expectedStamp);
      expect(cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '0' })).toEqual(expectedStamp);
      expect(cartShipping.shippingStamp({ ...base, packagingAmountInNoor: 0 })).toEqual(expectedStamp);
      expect(cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '15' })).toEqual({
        ...expectedStamp,
        packagingAmount: 15,
      });
    });

    it('adds string packagingAmountInNoor in fixed mode and keeps free shipping at zero', async () => {
      const strapi = settingsQuery({
        costMode: 'fixed',
        fixedAmountInNoor: '40',
        packagingAmountInNoor: '15',
        freeShippingThresholdInNoor: '100',
        rialPerNoorForShipping: '10000',
      });

      const paid = await cartShipping.calculate(strapi, [product(30)], { city: 'تهران' });
      expect(paid).toMatchObject({ shippingAmountInNoor: 55, shippingRuleLabel: 'ارسال ثابت داخلی' });
      expect(paid.parcelQuotes[0].declaredValueIrr).toBe(300000);

      const free = await cartShipping.calculate(strapi, [product(100)], { city: 'تهران' });
      expect(free).toMatchObject({ shippingAmountInNoor: 0, shippingRuleLabel: 'ارسال رایگان' });
    });

    it('adds packagingAmountInNoor after rial-to-noor conversion in postex mode', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ total_cost: 250_000 }),
      }));
      const strapi = settingsQuery(
        {
          costMode: 'postex',
          packagingAmountInNoor: '12',
          rialPerNoorForShipping: 10000,
        },
        [{ documentId: 'city-mashhad', externalId: 200 }],
      );

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        { city: 'مشهد', province: 'خراسان رضوی', cityDocumentId: 'city-mashhad' },
        { fetchImpl, fromCityId: 573 },
      );
      expect(result).toMatchObject({ shippingAmountInNoor: 37, shippingRuleLabel: 'برآورد پستکس' });
      expect(result.parcelQuotes[0].declaredValueIrr).toBe(300000);
    });
  });

  describe('packagingMode', () => {
    const address = { city: 'مشهد', province: 'خراسان رضوی', cityDocumentId: 'city-mashhad' };
    const cities = [{ documentId: 'city-mashhad', externalId: 200 }];

    function quoteFetch() {
      return jest.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ total_cost: 250_000 }),
      }));
    }

    function postexSettings(extra = {}) {
      return {
        costMode: 'postex',
        packagingAmountInNoor: '12',
        rialPerNoorForShipping: 10000,
        ...extra,
      };
    }

    it('asks Postex to package and ignores the stored manual fee', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = quoteFetch();
      const strapi = settingsQuery(postexSettings({ packagingMode: 'پستکس' }), cities);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        address,
        { fetchImpl, fromCityId: 573 },
      );

      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.value_added_service.request_packaging).toBe(true);
      expect(result).toMatchObject({
        shippingAmountInNoor: 25,
        packagingAmountInNoor: 0,
        requestPostexPackaging: true,
        shippingRuleLabel: 'برآورد پستکس',
      });
      expect(cartShipping.effectivePostexPackaging(postexSettings({ packagingMode: 'postex' }))).toBe(true);
      expect(cartShipping.effectivePostexPackaging(postexSettings({ packagingMode: 'پستکس' }))).toBe(true);
    });

    it.each([
      ['manual', 'manual'],
      ['persian manual', 'دستی'],
      ['missing', undefined],
      ['invalid', 'warehouse'],
    ])('keeps the manual fee when packagingMode is %s', async (_label, packagingMode) => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = quoteFetch();
      const settings = postexSettings();
      if (packagingMode !== undefined) {
        settings.packagingMode = packagingMode;
      }
      const strapi = settingsQuery(settings, cities);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        address,
        { fetchImpl, fromCityId: 573 },
      );

      const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
      expect(body.value_added_service.request_packaging).toBe(false);
      expect(result).toMatchObject({
        shippingAmountInNoor: 37,
        packagingAmountInNoor: 12,
        requestPostexPackaging: false,
      });
      expect(cartShipping.effectivePostexPackaging(settings)).toBe(false);
    });

    it('forces manual packaging when cost mode is fixed even if packagingMode is postex', async () => {
      const fetchImpl = jest.fn(() => {
        throw new Error('postex should not be called');
      });
      const settings = {
        costMode: 'fixed',
        packagingMode: 'postex',
        fixedAmountInNoor: 40,
        packagingAmountInNoor: '15',
        rialPerNoorForShipping: 10000,
      };
      const strapi = settingsQuery(settings);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        { city: 'تهران' },
        { fetchImpl },
      );

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(cartShipping.effectivePostexPackaging(settings)).toBe(false);
      expect(result).toMatchObject({
        shippingAmountInNoor: 55,
        packagingAmountInNoor: 15,
        requestPostexPackaging: false,
        shippingRuleLabel: 'ارسال ثابت داخلی',
      });
    });

    it('keeps requestPostexPackaging on a free Postex shipment without quoting', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = quoteFetch();
      const settings = postexSettings({
        packagingMode: 'postex',
        freeShippingThresholdInNoor: 100,
      });
      const strapi = settingsQuery(settings);

      const result = await cartShipping.calculate(
        strapi,
        [product(120)],
        { city: 'تهران' },
        { fetchImpl, fromCityId: 573 },
      );

      expect(fetchImpl).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        shippingAmountInNoor: 0,
        packagingAmountInNoor: 0,
        requestPostexPackaging: true,
        shippingRuleLabel: 'ارسال رایگان',
      });
    });

    it('changes the shipping-settings fingerprint only when effective Postex packaging flips', () => {
      const shared = {
        costMode: 'postex',
        packagingAmountInNoor: 12,
        rialPerNoorForShipping: 10000,
        freeShippingThresholdInNoor: 100,
      };
      const manualStamp = cartShipping.shippingStamp({ ...shared, packagingMode: 'manual' });
      const postexStamp = cartShipping.shippingStamp({ ...shared, packagingMode: 'postex' });
      const missingStamp = cartShipping.shippingStamp(shared);
      const fixedPostexStamp = cartShipping.shippingStamp({
        ...shared,
        costMode: 'fixed',
        packagingMode: 'postex',
        fixedAmountInNoor: 40,
      });
      const fixedManualStamp = cartShipping.shippingStamp({
        ...shared,
        costMode: 'fixed',
        packagingMode: 'manual',
        fixedAmountInNoor: 40,
      });

      expect(manualStamp).toEqual(missingStamp);
      expect(manualStamp.packagingAmount).toBe(12);
      expect(manualStamp.requestPostexPackaging).toBeUndefined();
      expect(postexStamp).not.toEqual(manualStamp);
      expect(postexStamp).toMatchObject({ requestPostexPackaging: true, fallbackPackaging: 12 });
      expect(postexStamp.packagingAmount).toBeUndefined();
      expect(fixedPostexStamp).toEqual(fixedManualStamp);
      expect(fixedPostexStamp.requestPostexPackaging).toBeUndefined();
      expect(fixedPostexStamp.packagingAmount).toBe(12);
    });

    it('tracks fallbackPackaging changes in postex packaging mode without blocking healthy quotes on blank/invalid values', () => {
      const base = {
        costMode: 'postex',
        packagingMode: 'postex',
        rialPerNoorForShipping: 10000,
      };
      const with12 = cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '12' });
      const with20 = cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '20' });
      const withZero = cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '0' });
      const withNull = cartShipping.shippingStamp({ ...base, packagingAmountInNoor: null });
      const withInvalid = cartShipping.shippingStamp({ ...base, packagingAmountInNoor: '-5' });

      expect(with12).not.toEqual(with20);
      expect(with12).not.toEqual(withZero);
      expect(withZero).not.toEqual(withNull);
      expect(withNull).not.toEqual(withInvalid);
      expect(withInvalid).not.toEqual(with12);
      expect(withInvalid.fallbackPackagingInvalid).toBe(true);
    });
  });

  describe('postex fallback (HOTFIX-POSTEX-FALLBACK)', () => {
    const address = { city: 'مشهد', province: 'خراسان رضوی', cityDocumentId: 'city-mashhad' };
    const cities = [{ documentId: 'city-mashhad', externalId: 200 }];

    function parseFallbackLog(strapi) {
      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      const line = strapi.log.warn.mock.calls[0][0];
      expect(typeof line).toBe('string');
      expect(line.startsWith('[SHIPPING_FALLBACK] ')).toBe(true);
      return JSON.parse(line.slice('[SHIPPING_FALLBACK] '.length));
    }

    it('applies fallback with manual packaging: 170000 + 20000 = 190000, requestPostexPackaging=false, no fake carrier cost', async () => {
      process.env.POSTEX_API_KEY = 'super-secret-api-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 503,
        text: async () => '<html>RAW_BODY_SECRET buyer phone 09123456789</html>',
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor: '170000',
        packagingAmountInNoor: '20000',
        rialPerNoorForShipping: 10000,
      }, cities);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        address,
        { fetchImpl, fromCityId: 573, originId: 'ramsar', userId: 'pii-user-1' },
      );

      expect(result).toMatchObject({
        shippingAmountInNoor: 190000,
        packagingAmountInNoor: 20000,
        estimatedCarrierCostIrr: null,
        shippingRuleLabel: 'نرخ ثابت جایگزین',
        requestPostexPackaging: false,
      });
      expect(result.parcelQuotes[0].declaredValueIrr).toBe(300000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      const logged = parseFallbackLog(strapi);
      expect(logged).toMatchObject({
        reason: 'POSTEX_HTTP_5XX',
        httpStatus: 503,
        networkCode: null,
        originId: 'ramsar',
        productIds: ['p-30-1'],
        fallbackAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        requestPostexPackaging: false,
      });
      expect(typeof logged.durationMs).toBe('number');
      const rawLogText = JSON.stringify(strapi.log.warn.mock.calls);
      expect(rawLogText).not.toContain('super-secret-api-key');
      expect(rawLogText).not.toContain('RAW_BODY_SECRET');
      expect(rawLogText).not.toContain('09123456789');
      expect(rawLogText).not.toContain('pii-user-1');
      expect(rawLogText).not.toContain('مشهد');
      expect(rawLogText).not.toContain('x-api-key');
    });

    it('applies fallback with postex packaging: 170000 + 20000 = 190000 AND requestPostexPackaging=true', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ message: 'Unauthorized' }),
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'پستکس',
        fixedAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        rialPerNoorForShipping: 10000,
      }, cities);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        address,
        { fetchImpl, fromCityId: 573, originId: 'ramsar' },
      );

      expect(result).toMatchObject({
        shippingAmountInNoor: 190000,
        packagingAmountInNoor: 20000,
        estimatedCarrierCostIrr: null,
        shippingRuleLabel: 'نرخ ثابت جایگزین',
        requestPostexPackaging: true,
      });
      const logged = parseFallbackLog(strapi);
      expect(logged).toMatchObject({
        reason: 'POSTEX_AUTH_ERROR',
        httpStatus: 401,
        fallbackAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        requestPostexPackaging: true,
      });
    });

    it('allows explicit zero packagingAmountInNoor in fallback', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 429,
        text: async () => '',
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'پستکس',
        fixedAmountInNoor: '170000',
        packagingAmountInNoor: '0',
        rialPerNoorForShipping: 10000,
      }, cities);

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        address,
        { fetchImpl, fromCityId: 573 },
      );
      expect(result).toMatchObject({
        shippingAmountInNoor: 170000,
        packagingAmountInNoor: 0,
        estimatedCarrierCostIrr: null,
        shippingRuleLabel: 'نرخ ثابت جایگزین',
        requestPostexPackaging: true,
      });
    });

    it.each([
      ['zero', 0],
      ['string zero', '0'],
      ['null', null],
      ['undefined', undefined],
      ['empty', ''],
      ['whitespace', '   '],
      ['negative', -100],
      ['decimal', 10.5],
      ['boolean', true],
      ['non-numeric', 'abc'],
      ['infinity', Infinity],
    ])('rejects fallback when fixedAmountInNoor is %s (no accidental free shipping)', async (_label, fixedAmountInNoor) => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 503,
        text: async () => '',
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor,
        packagingAmountInNoor: '0',
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(strapi, [product(30)], address, { fetchImpl, fromCityId: 573 }),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'CARRIER_UNAVAILABLE',
      });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['empty', ''],
      ['whitespace', '   '],
      ['negative', -1],
      ['decimal', 5.5],
      ['boolean', false],
      ['non-numeric', 'oops'],
    ])('rejects fallback when packagingAmountInNoor is %s instead of defaulting to zero', async (_label, packagingAmountInNoor) => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 502,
        text: async () => '',
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'پستکس',
        fixedAmountInNoor: '170000',
        packagingAmountInNoor,
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(strapi, [product(30)], address, { fetchImpl, fromCityId: 573 }),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'SHIPPING_CONFIG_ERROR',
      });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    it('rejects overflow when fixedAmountInNoor + packagingAmountInNoor exceeds MAX_SAFE_INTEGER', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: false,
        status: 503,
        text: async () => '',
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor: Number.MAX_SAFE_INTEGER,
        packagingAmountInNoor: 1,
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(strapi, [product(30)], address, { fetchImpl, fromCityId: 573 }),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'SHIPPING_CONFIG_ERROR',
      });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    it('keeps fixed mode allowing zero fixedAmountInNoor', async () => {
      const strapi = settingsQuery({
        costMode: 'fixed',
        fixedAmountInNoor: 0,
        packagingAmountInNoor: 0,
        rialPerNoorForShipping: 10000,
      });

      const result = await cartShipping.calculate(strapi, [product(30)], address);
      expect(result).toMatchObject({
        shippingAmountInNoor: 0,
        packagingAmountInNoor: 0,
        shippingRuleLabel: 'ارسال ثابت داخلی',
        requestPostexPackaging: false,
      });
    });

    it('recovers automatically to online Postex quote once service returns', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const settings = {
        costMode: 'postex',
        packagingMode: 'پستکس',
        fixedAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        rialPerNoorForShipping: 10000,
      };
      const strapi = settingsQuery(settings, cities);
      const failingFetch = jest.fn(async () => ({ ok: false, status: 500, text: async () => '' }));
      const healthyFetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ total_cost: 300_000 }),
      }));

      const fallback = await cartShipping.calculate(strapi, [product(30)], address, { fetchImpl: failingFetch, fromCityId: 573 });
      expect(fallback).toMatchObject({
        shippingAmountInNoor: 190000,
        packagingAmountInNoor: 20000,
        estimatedCarrierCostIrr: null,
        shippingRuleLabel: 'نرخ ثابت جایگزین',
        requestPostexPackaging: true,
      });
      expect(settings.costMode).toBe('postex');

      const recovered = await cartShipping.calculate(strapi, [product(30)], address, { fetchImpl: healthyFetch, fromCityId: 573 });
      expect(recovered).toMatchObject({
        shippingAmountInNoor: 30,
        packagingAmountInNoor: 0,
        estimatedCarrierCostIrr: 300_000,
        shippingRuleLabel: 'برآورد پستکس',
        requestPostexPackaging: true,
      });
    });

    it('refuses network call inside transaction when requirePreparedOutcome is true', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ total_cost: 250_000 }),
      }));
      const strapi = settingsQuery({
        costMode: 'postex',
        fixedAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(
          strapi,
          [product(30)],
          address,
          { fetchImpl, fromCityId: 573, requirePreparedOutcome: true },
        ),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'CARRIER_UNAVAILABLE',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('does not fall back on value exceeding Iran Post cap even when Postex is down', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn();
      const strapi = settingsQuery({
        costMode: 'postex',
        fixedAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(strapi, [product(700000)], address, { fetchImpl, fromCityId: 573 }),
      ).rejects.toMatchObject({
        reason: 'VALUE_EXCEEDS_CARRIER_CAP',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('does not fall back on unexpected programming errors', async () => {
      process.env.POSTEX_API_KEY = 'test-key';
      const fetchImpl = jest.fn(async () => {
        throw new ReferenceError('bug inside caller');
      });
      const strapi = settingsQuery({
        costMode: 'postex',
        fixedAmountInNoor: 170000,
        packagingAmountInNoor: 20000,
        rialPerNoorForShipping: 10000,
      }, cities);

      await expect(
        cartShipping.calculate(strapi, [product(30)], address, { fetchImpl, fromCityId: 573 }),
      ).rejects.toBeInstanceOf(ReferenceError);
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });
  });
});
