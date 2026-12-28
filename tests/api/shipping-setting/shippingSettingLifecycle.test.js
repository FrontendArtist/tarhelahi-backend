'use strict';

const lifecycles = require('../../../src/api/shipping-setting/content-types/shipping-setting/lifecycles');

describe('shipping-setting packagingMode lifecycle', () => {
  const previousStrapi = global.strapi;
  const previousKey = process.env.POSTEX_API_KEY;

  afterEach(() => {
    global.strapi = previousStrapi;
    if (previousKey === undefined) {
      delete process.env.POSTEX_API_KEY;
    } else {
      process.env.POSTEX_API_KEY = previousKey;
    }
  });

  function strapiWith(existing) {
    global.strapi = {
      db: {
        query: () => ({
          findOne: async () => existing,
        }),
      },
    };
  }

  it('rejects an unknown packagingMode', async () => {
    const data = {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10,
      packagingMode: 'banana',
    };
    await expect(lifecycles.beforeCreate({ params: { data } })).rejects.toThrow(/دستی یا پستکس/);
  });

  it('treats a blank packagingMode as manual and keeps a valid fee', async () => {
    const data = {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10,
      packagingMode: '  ',
      packagingAmountInNoor: 4,
    };
    await lifecycles.beforeCreate({ params: { data } });
    expect(data.packagingMode).toBe('دستی');
    expect(data.packagingAmountInNoor).toBe(4);
  });

  it('rejects an invalid manual packaging fee in manual mode', async () => {
    const data = {
      costMode: 'fixed',
      fixedAmountInNoor: 40,
      rialPerNoorForShipping: 10,
      packagingMode: 'manual',
      packagingAmountInNoor: -5,
    };
    await expect(lifecycles.beforeCreate({ params: { data } })).rejects.toThrow(/بسته‌بندی/);
  });

  it('allows saving valid packagingAmountInNoor in postex mode and rejects explicit blank or invalid values', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const createdValid = {
      costMode: 'postex',
      packagingMode: 'postex',
      packagingAmountInNoor: '20000',
      rialPerNoorForShipping: 10,
    };
    await lifecycles.beforeCreate({ params: { data: createdValid } });
    expect(createdValid.packagingAmountInNoor).toBe('20000');

    const createdNull = {
      costMode: 'postex',
      packagingMode: 'postex',
      packagingAmountInNoor: null,
      rialPerNoorForShipping: 10,
    };
    await expect(lifecycles.beforeCreate({ params: { data: createdNull } })).rejects.toThrow(/بسته‌بندی/);

    strapiWith({
      id: 1,
      costMode: 'postex',
      packagingMode: 'manual',
      packagingAmountInNoor: '18',
      rialPerNoorForShipping: '10',
    });
    const cleared = { packagingMode: 'postex', packagingAmountInNoor: null };
    await expect(lifecycles.beforeUpdate({ params: { data: cleared, where: { id: 1 } } })).rejects.toThrow(/بسته‌بندی/);

    const empty = { packagingMode: 'postex', packagingAmountInNoor: '' };
    await expect(lifecycles.beforeUpdate({ params: { data: empty, where: { id: 1 } } })).rejects.toThrow(/بسته‌بندی/);

    const invalid = { packagingMode: 'postex', packagingAmountInNoor: -5 };
    await expect(lifecycles.beforeUpdate({ params: { data: invalid, where: { id: 1 } } })).rejects.toThrow(/بسته‌بندی/);

    const decimal = { packagingMode: 'postex', packagingAmountInNoor: 12.5 };
    await expect(lifecycles.beforeUpdate({ params: { data: decimal, where: { id: 1 } } })).rejects.toThrow(/بسته‌بندی/);

    // Partial update omitting packagingAmountInNoor preserves stored value and succeeds.
    const partial = { packagingMode: 'postex' };
    await lifecycles.beforeUpdate({ params: { data: partial, where: { id: 1 } } });
    expect(partial.packagingMode).toBe('پستکس');
    expect(Object.prototype.hasOwnProperty.call(partial, 'packagingAmountInNoor')).toBe(false);
  });

  it('keeps an explicitly submitted manual fee while packagingMode is postex', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    strapiWith({
      id: 1,
      costMode: 'postex',
      packagingMode: 'دستی',
      packagingAmountInNoor: '18',
      rialPerNoorForShipping: '10',
    });
    const data = { packagingMode: 'پستکس', packagingAmountInNoor: '20' };
    await lifecycles.beforeUpdate({ params: { data, where: { id: 1 } } });
    expect(data.packagingMode).toBe('پستکس');
    expect(data.packagingAmountInNoor).toBe('20');
  });

  it('schema does not hide packagingAmountInNoor behind packagingMode condition', () => {
    const schema = require('../../../src/api/shipping-setting/content-types/shipping-setting/schema.json');
    expect(schema.attributes.packagingAmountInNoor.conditions).toBeUndefined();
    expect(schema.attributes.packagingAmountInNoor.type).toBe('biginteger');
  });
});
