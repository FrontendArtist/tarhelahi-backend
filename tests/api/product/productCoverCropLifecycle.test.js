'use strict';

const lifecycles = require('../../../src/api/product/content-types/product/lifecycles');
const shippingOrigins = require('../../../src/services/shippingOrigins');

const INVALID_COVER_CROP_MESSAGE = 'مختصات برش تصویر کاور نامعتبر است.';

function createStrapi(origin = { id: 41 }) {
  return {
    db: {
      query(uid) {
        if (uid !== shippingOrigins.UID) {
          throw new Error(`unexpected uid ${uid}`);
        }
        return {
          findOne: async () => origin,
        };
      },
    },
  };
}

describe('product coverCrop lifecycle validation', () => {
  const previous = global.strapi;

  beforeEach(() => {
    global.strapi = createStrapi();
  });

  afterEach(() => {
    global.strapi = previous;
  });

  it('normalizes valid coverCrop metadata on create and update', async () => {
    const createData = {
      title: 'کالا',
      purchasePrice: 1000,
      coverCrop: { x: 10.126, y: 20.441, width: 80.555, height: 45.2, imageId: '15' },
    };
    await lifecycles.beforeCreate({ params: { data: createData } });
    expect(createData.coverCrop).toEqual({
      x: 10.13,
      y: 20.44,
      width: 80.56,
      height: 45.2,
      imageId: 15,
    });

    const updateData = {
      coverCrop: { x: 0, y: 21.875, width: 100, height: 56.25, imageId: 7 },
    };
    await lifecycles.beforeUpdate({ params: { data: updateData } });
    expect(updateData.coverCrop).toEqual({
      x: 0,
      y: 21.88,
      width: 100,
      height: 56.25,
      imageId: 7,
    });
  });

  it('accepts null or empty string coverCrop and normalizes to null', async () => {
    const data = { coverCrop: null };
    await lifecycles.beforeUpdate({ params: { data } });
    expect(data.coverCrop).toBeNull();

    const emptyData = { coverCrop: '' };
    await lifecycles.beforeUpdate({ params: { data: emptyData } });
    expect(emptyData.coverCrop).toBeNull();
  });

  it('rejects malformed or out-of-bounds coverCrop', async () => {
    await expect(
      lifecycles.beforeUpdate({ params: { data: { coverCrop: 'invalid' } } })
    ).rejects.toMatchObject({ message: INVALID_COVER_CROP_MESSAGE });

    await expect(
      lifecycles.beforeUpdate({ params: { data: { coverCrop: { x: 70, y: 0, width: 50, height: 50 } } } })
    ).rejects.toMatchObject({ message: INVALID_COVER_CROP_MESSAGE });

    await expect(
      lifecycles.beforeCreate({
        params: { data: { title: 'کالا', purchasePrice: 1000, coverCrop: { x: 0, y: 0, width: 0, height: 50 } } },
      })
    ).rejects.toMatchObject({ message: INVALID_COVER_CROP_MESSAGE });
  });
});
