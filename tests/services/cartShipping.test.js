'use strict';

const cartShipping = require('../../src/services/cartShipping');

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

describe('cartShipping (SHIP-BOX-TYPE, direct Postex retired)', () => {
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

  it('rejects direct Postex quoting without calling fetch', async () => {
    const fetchImpl = jest.fn(() => {
      throw new Error('fetch should not be called');
    });
    const strapi = settingsQuery({ costMode: 'postex', rialPerNoorForShipping: 10000 });
    await expect(
      cartShipping.calculate(strapi, [product(10)], { city: 'تهران' }, { fetchImpl, fromCityId: 573 }),
    ).rejects.toMatchObject({
      code: 'CART_CONFLICT',
      status: 409,
      reason: 'CARRIER_UNAVAILABLE',
      message: GENERIC,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects postex cart when box type is missing', async () => {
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
  });

  it('skips postex call when free-shipping threshold is met but still returns factors', async () => {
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
      expect(() => cartShipping.shippingStamp({
        costMode: 'fixed',
        fixedAmountInNoor: 40,
        rialPerNoorForShipping: 10000,
        freeShippingThresholdInNoor: -5,
      })).toThrow(expect.objectContaining({ message: GENERIC, reason: 'SHIPPING_CONFIG_ERROR' }));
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

    it('adds packagingAmountInNoor after rial-to-noor conversion for precomputed postex outcome', async () => {
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingAmountInNoor: '12',
        rialPerNoorForShipping: 10000,
      });

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        { city: 'مشهد' },
        { postexOutcome: { source: 'postex', totalIrr: 250_000 } },
      );
      expect(result).toMatchObject({ shippingAmountInNoor: 37, shippingRuleLabel: 'برآورد پستکس' });
      expect(result.parcelQuotes[0].declaredValueIrr).toBe(300000);
    });
  });

  describe('packagingMode', () => {
    it('forces manual packaging when cost mode is fixed even if packagingMode is postex', async () => {
      const settings = {
        costMode: 'fixed',
        packagingMode: 'postex',
        fixedAmountInNoor: 40,
        packagingAmountInNoor: '15',
        rialPerNoorForShipping: 10000,
      };
      const strapi = settingsQuery(settings);

      const result = await cartShipping.calculate(strapi, [product(30)], { city: 'تهران' });
      expect(cartShipping.effectivePostexPackaging(settings)).toBe(false);
      expect(result).toMatchObject({
        shippingAmountInNoor: 55,
        packagingAmountInNoor: 15,
        requestPostexPackaging: false,
        shippingRuleLabel: 'ارسال ثابت داخلی',
      });
    });

    it('keeps requestPostexPackaging on a free Postex shipment without quoting', async () => {
      const settings = {
        costMode: 'postex',
        packagingMode: 'postex',
        packagingAmountInNoor: '12',
        freeShippingThresholdInNoor: 100,
        rialPerNoorForShipping: 10000,
      };
      const strapi = settingsQuery(settings);

      const result = await cartShipping.calculate(strapi, [product(120)], { city: 'تهران' });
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

      expect(manualStamp).toEqual(missingStamp);
      expect(postexStamp).not.toEqual(manualStamp);
      expect(postexStamp).toMatchObject({ requestPostexPackaging: true, fallbackPackaging: 12 });
    });

    it('tracks fallbackPackaging changes in postex packaging mode', () => {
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
      expect(withInvalid.fallbackPackagingInvalid).toBe(true);
    });
  });

  describe('precomputed fallback outcome', () => {
    it('applies fallback with manual packaging and validates fallback reason codes', async () => {
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor: '170000',
        packagingAmountInNoor: '20000',
        rialPerNoorForShipping: 10000,
      });

      const result = await cartShipping.calculate(
        strapi,
        [product(30)],
        { city: 'مشهد' },
        {
          postexOutcome: { source: 'fallback', fallbackReason: 'POSTEX_HTTP_5XX', httpStatus: 503 },
          originId: 'ramsar',
        },
      );
      expect(result).toMatchObject({
        shippingAmountInNoor: 190000,
        packagingAmountInNoor: 20000,
        estimatedCarrierCostIrr: null,
        shippingRuleLabel: 'نرخ ثابت جایگزین',
        requestPostexPackaging: false,
      });

      expect(cartShipping.isValidPostexOutcome({ source: 'fallback', fallbackReason: 'UNKNOWN' })).toBe(false);
    });

    it('rejects fallback when overflow occurs or requirePreparedOutcome is true', async () => {
      const strapi = settingsQuery({
        costMode: 'postex',
        packagingMode: 'دستی',
        fixedAmountInNoor: Number.MAX_SAFE_INTEGER,
        packagingAmountInNoor: 1,
        rialPerNoorForShipping: 10000,
      });

      await expect(
        cartShipping.calculate(
          strapi,
          [product(30)],
          { city: 'مشهد' },
          { postexOutcome: { source: 'fallback', fallbackReason: 'POSTEX_HTTP_5XX' } },
        ),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'SHIPPING_CONFIG_ERROR',
      });

      await expect(
        cartShipping.calculate(
          strapi,
          [product(30)],
          { city: 'مشهد' },
          { requirePreparedOutcome: true },
        ),
      ).rejects.toMatchObject({
        code: 'CART_CONFLICT',
        status: 409,
        reason: 'CARRIER_UNAVAILABLE',
      });
    });

    it('keeps fixed mode allowing zero fixedAmountInNoor', async () => {
      const strapi = settingsQuery({
        costMode: 'fixed',
        fixedAmountInNoor: 0,
        packagingAmountInNoor: 0,
        rialPerNoorForShipping: 10000,
      });

      const result = await cartShipping.calculate(strapi, [product(30)], { city: 'تهران' });
      expect(result).toMatchObject({
        shippingAmountInNoor: 0,
        packagingAmountInNoor: 0,
        shippingRuleLabel: 'ارسال ثابت داخلی',
        requestPostexPackaging: false,
      });
    });
  });
});
