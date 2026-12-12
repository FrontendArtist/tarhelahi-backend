'use strict';

const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalEnv = { ...process.env };
const verifyCalls = [];
const bulkCalls = [];
let nextVerifyResponse = { status: 200, data: { status: 1, message: 'OK' } };
let verifyHook = null;

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'smsir-js') {
    return {
      Smsir: class MockSmsir {
        async SendVerifyCode(receptor, templateId, parameters) {
          verifyCalls.push({ receptor, templateId, parameters });
          if (typeof verifyHook === 'function') {
            return await verifyHook({ receptor, templateId, parameters });
          }
          return nextVerifyResponse;
        }
        async SendBulk(message, receptors, sendDateTime, lineNumber) {
          bulkCalls.push({ message, receptors, lineNumber });
          return { status: 200, data: { status: 1, message: 'OK' } };
        }
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const smsService = require('../../src/services/smsService');

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(originalEnv)) {
    process.env[key] = value;
  }
}

function resetCalls() {
  verifyCalls.length = 0;
  bulkCalls.length = 0;
  nextVerifyResponse = { status: 200, data: { status: 1, message: 'OK' } };
  verifyHook = null;
}

afterEach(() => {
  restoreEnv();
  resetCalls();
});

after(() => {
  restoreEnv();
  Module._load = origLoad;
});

test('sendNoorWalletCreditedSms شماره را نرمال می‌کند و از قالب Verify هدیه نور استفاده می‌کند', async () => {
  resetCalls();
  process.env.SMSIR_API_KEY = 'test-key';
  process.env.SMSIR_GIFT_NOOR_TEMPLATE_ID = '112233';
  process.env.SMSIR_GIFT_NOOR_PARAM_NAME = ' AMOUNT ';

  const res = await smsService.sendNoorWalletCreditedSms('+989123456789', {
    kind: 'gift',
    amountNoor: 150,
  });

  assert.equal(res.success, true);
  assert.equal(res.viaTemplate, true);
  assert.equal(verifyCalls.length, 1);
  assert.deepEqual(verifyCalls[0], {
    receptor: '09123456789',
    templateId: 112233,
    parameters: [{ name: 'AMOUNT', value: '150' }],
  });
  assert.equal(bulkCalls.length, 0);
});

test('sendNoorWalletCreditedSms وقتی SendVerifyCode وضعیت غیر ۱ برگرداند به ارسال مستقیم fallback می‌کند', async () => {
  resetCalls();
  process.env.SMSIR_API_KEY = 'test-key';
  process.env.SMSIR_REFUND_NOOR_TEMPLATE_ID = '445566';
  nextVerifyResponse = { status: 200, data: { status: 0, message: 'Template error' } };

  const res = await smsService.sendNoorWalletCreditedSms('09120001122', {
    kind: 'refund',
    amountNoor: 200,
  });

  assert.equal(res.success, true);
  assert.equal(verifyCalls.length, 1);
  assert.equal(bulkCalls.length, 1);
  assert.equal(bulkCalls[0].receptors[0], '09120001122');
  assert.match(bulkCalls[0].message, /بازگشت داده شد/);
});

test('sendNoorWalletCreditedSms شماره تست و شماره غیرایرانی را رد می‌کند', async () => {
  resetCalls();
  process.env.SMSIR_API_KEY = 'test-key';

  const testRes = await smsService.sendNoorWalletCreditedSms('@Admin09123456789', {
    kind: 'gift',
    amountNoor: 50,
  });
  assert.equal(testRes.testMode, true);
  assert.equal(verifyCalls.length, 0);
  assert.equal(bulkCalls.length, 0);

  const foreignRes = await smsService.sendNoorWalletCreditedSms('+14155552671', {
    kind: 'gift',
    amountNoor: 50,
  });
  assert.equal(foreignRes.skipped, true);
  assert.equal(verifyCalls.length, 0);
  assert.equal(bulkCalls.length, 0);
});

test('sendNoorWalletCreditedSms در صورت نبود یا نامعتبر بودن شناسه قالب هشدار warn ثبت و به ارسال مستقیم fallback می‌کند', async () => {
  process.env.SMSIR_API_KEY = 'test-key';
  delete process.env.SMSIR_GIFT_NOOR_TEMPLATE_ID;
  process.env.SMSIR_REFUND_NOOR_TEMPLATE_ID = 'invalid-id';

  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    warns.push(args.join(' '));
  };

  try {
    const giftRes = await smsService.sendNoorWalletCreditedSms('09121112233', {
      kind: 'gift',
      amountNoor: 75,
    });
    assert.equal(giftRes.success, true);
    assert.equal(verifyCalls.length, 0);
    assert.equal(bulkCalls.length, 1);
    assert.ok(warns.some((w) => w.includes('SMSIR_GIFT_NOOR_TEMPLATE_ID') && w.includes('falling back')));

    const refundRes = await smsService.sendNoorWalletCreditedSms('09121112244', {
      kind: 'refund',
      amountNoor: 90,
    });
    assert.equal(refundRes.success, true);
    assert.equal(verifyCalls.length, 0);
    assert.equal(bulkCalls.length, 2);
    assert.ok(warns.some((w) => w.includes('SMSIR_REFUND_NOOR_TEMPLATE_ID') && w.includes('falling back')));
  } finally {
    console.warn = origWarn;
  }
});

test('sendNoorWalletCreditedSms همزمانی ارسال به SMS.ir را محدود می‌کند و صف را با خطا قفل نمی‌کند', async () => {
  process.env.SMSIR_API_KEY = 'test-key';
  process.env.SMSIR_GIFT_NOOR_TEMPLATE_ID = '112233';

  let active = 0;
  let maxActive = 0;
  let callIndex = 0;

  verifyHook = async () => {
    const idx = ++callIndex;
    active += 1;
    if (active > maxActive) maxActive = active;
    await new Promise((resolve) => setTimeout(resolve, 15));
    active -= 1;
    if (idx === 2) {
      throw new Error('Transient verify failure');
    }
    return { status: 200, data: { status: 1, message: 'OK' } };
  };

  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      smsService.sendNoorWalletCreditedSms(`091200000${String(i).padStart(2, '0')}`, {
        kind: 'gift',
        amountNoor: 10 + i,
      })
    )
  );

  assert.equal(results.length, 12);
  assert.ok(results.every((r) => r.success === true));
  assert.ok(maxActive >= 2 && maxActive <= 4, `Expected maxActive in [2..4], got ${maxActive}`);
  assert.equal(verifyCalls.length, 12);
  assert.equal(bulkCalls.length, 1);
});
