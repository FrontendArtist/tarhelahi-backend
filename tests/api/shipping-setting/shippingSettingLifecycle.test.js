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

  it('does not block a postex save when the incoming manual fee is empty or invalid', async () => {
    process.env.POSTEX_API_KEY = 'test-key';
    const created = {
      costMode: 'postex',
      packagingMode: 'postex',
      packagingAmountInNoor: null,
      rialPerNoorForShipping: 10,
    };
    await lifecycles.beforeCreate({ params: { data: created } });
    expect(created.packagingAmountInNoor).toBe('0');

    strapiWith({
      id: 1,
      costMode: 'postex',
      packagingMode: 'manual',
      packagingAmountInNoor: '18',
      rialPerNoorForShipping: '10',
    });
    const cleared = { packagingMode: 'postex', packagingAmountInNoor: null };
    await lifecycles.beforeUpdate({ params: { data: cleared, where: { id: 1 } } });
    expect(cleared.packagingMode).toBe('پستکس');
    expect(cleared.packagingAmountInNoor).toBe('18');

    const invalid = { packagingMode: 'postex', packagingAmountInNoor: -5 };
    await lifecycles.beforeUpdate({ params: { data: invalid, where: { id: 1 } } });
    expect(invalid.packagingAmountInNoor).toBe('18');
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
});
