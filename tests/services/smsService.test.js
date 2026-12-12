'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const verifyCalls = [];
const bulkCalls = [];
let nextVerifyResponse = { status: 200, data: { status: 1, message: 'OK' } };

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'smsir-js') {
    return {
      Smsir: class MockSmsir {
        async SendVerifyCode(receptor, templateId, parameters) {
          verifyCalls.push({ receptor, templateId, parameters });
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

function resetCalls() {
  verifyCalls.length = 0;
  bulkCalls.length = 0;
  nextVerifyResponse = { status: 200, data: { status: 1, message: 'OK' } };
}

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
