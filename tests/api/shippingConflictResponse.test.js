'use strict';

jest.mock('../../src/services/byeMoneyCartService', () => ({
  preview: jest.fn(),
  prepare: jest.fn(),
  transition: jest.fn(),
}));

const service = require('../../src/services/byeMoneyCartService');
const controller = require('../../src/api/integration/controllers/integration');
const { GENERIC_SHIPPING_MESSAGE } = require('../../src/services/cartShipping');

function shippingError(reason, extra = {}) {
  const error = new Error(GENERIC_SHIPPING_MESSAGE);
  error.status = 409;
  error.code = 'CART_CONFLICT';
  error.reason = reason;
  Object.assign(error, extra);
  return error;
}

beforeEach(() => {
  jest.clearAllMocks();
  global.strapi = {
    plugin: () => ({ service: () => ({ getToken: async () => ({ documentId: 'buyer' }) }) }),
  };
});

afterEach(() => {
  delete global.strapi;
});

test('preview serializes the shipping reason and keeps lineError without internal text', async () => {
  service.preview.mockRejectedValue(shippingError('SHIPPING_CONFIG_ERROR', {
    lineError: { externalId: 'gold', type: 'product', quantity: 1, reason: 'MISSING_BOX' },
  }));
  const ctx = {
    state: { user: { documentId: 'buyer' } },
    set: jest.fn(),
    request: { body: { items: [{ externalId: 'gold', type: 'product', quantity: 1 }] } },
  };

  await controller.previewCart(ctx);

  expect(ctx.status).toBe(409);
  expect(ctx.body).toEqual({
    code: 'CART_CONFLICT',
    error: GENERIC_SHIPPING_MESSAGE,
    reason: 'SHIPPING_CONFIG_ERROR',
    lineError: { externalId: 'gold', type: 'product', quantity: 1, reason: 'MISSING_BOX' },
  });
  expect(ctx.body.error).not.toMatch(/پستکس|کلید|جعبه|gold/);
});

test('prepare serializes a buyer-facing shipping reason', async () => {
  service.prepare.mockRejectedValue(Object.assign(new Error('شهر گیرنده برای ارسال پیدا نشد.'), {
    status: 409,
    code: 'CART_CONFLICT',
    reason: 'CITY_NOT_FOUND',
  }));
  const ctx = { request: { body: { items: [] } }, params: {} };

  await controller.prepareCart(ctx);

  expect(ctx.status).toBe(409);
  expect(ctx.body).toEqual({
    code: 'CART_CONFLICT',
    error: 'شهر گیرنده برای ارسال پیدا نشد.',
    reason: 'CITY_NOT_FOUND',
  });
});

test('cart conflicts outside shipping keep the previous body', async () => {
  service.prepare.mockRejectedValue(Object.assign(new Error('خریدار معتبر و فعال نیست.'), {
    status: 409,
    code: 'CART_CONFLICT',
    reason: 'SALE_STOPPED',
  }));
  const ctx = { request: { body: {} }, params: {} };

  await controller.prepareCart(ctx);

  expect(ctx.body).toEqual({ code: 'CART_CONFLICT', error: 'خریدار معتبر و فعال نیست.' });
  expect(ctx.body.reason).toBeUndefined();
});
