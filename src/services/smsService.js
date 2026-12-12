// F:\tarhelahi\backend\src\services\smsService.js
//
// سرویس ارسال پیامک از طریق SMS.ir (نسخه جدید V2)
// استفاده از پکیج رسمی smsir-js با پشتیبانی از ارسال سریع کد تأیید (Verify) بر اساس قالب
//
'use strict';

const { Smsir } = require('smsir-js');
const phoneUtils = require('../utils/phoneUtils');

// ─────────────────────────────────────────────────────────────────────────────
// تنظیمات محیطی SMS.ir
// ─────────────────────────────────────────────────────────────────────────────
let cachedApiKey = null;
let smsirClient = null;
const NOOR_SMS_CONCURRENCY_LIMIT = 4;

function getLogger(level = 'info') {
  const consoleMethod = level === 'info' ? 'log' : level;
  if (typeof strapi !== 'undefined' && strapi.log && typeof strapi.log[level] === 'function') {
    return strapi.log[level].bind(strapi.log);
  }
  return console[consoleMethod].bind(console);
}

function createConcurrencyLimiter(maxConcurrent) {
  let activeCount = 0;
  const queue = [];

  function release() {
    activeCount -= 1;
    if (queue.length > 0 && activeCount < maxConcurrent) {
      const next = queue.shift();
      next();
    }
  }

  return function runWithLimit(task) {
    return new Promise((resolve, reject) => {
      const execute = () => {
        activeCount += 1;
        Promise.resolve()
          .then(task)
          .then(
            (result) => {
              release();
              resolve(result);
            },
            (err) => {
              release();
              reject(err);
            }
          );
      };

      if (activeCount < maxConcurrent) {
        execute();
      } else {
        queue.push(execute);
      }
    });
  };
}

const limitNoorSms = createConcurrencyLimiter(NOOR_SMS_CONCURRENCY_LIMIT);

function getSmsConfig() {
  return {
    apiKey: process.env.SMSIR_API_KEY || '',
    templateId: Number(process.env.SMSIR_TEMPLATE_ID) || 852164,
    lineNumber: process.env.SMSIR_LINE_NUMBER ? Number(process.env.SMSIR_LINE_NUMBER) : 30002108033951,
  };
}

function getSmsirClient() {
  const { apiKey, lineNumber } = getSmsConfig();
  if (!apiKey) {
    smsirClient = null;
    cachedApiKey = null;
    return null;
  }
  if (!smsirClient || cachedApiKey !== apiKey) {
    smsirClient = new Smsir(apiKey, lineNumber);
    cachedApiKey = apiKey;
  }
  return smsirClient;
}

if (process.env.SMSIR_API_KEY) {
  getSmsirClient();
  console.log('[SMS Service] SMS.ir client initialized successfully.');
} else if (process.env.NODE_ENV !== 'production') {
  console.warn('[SMS Service] SMSIR_API_KEY is not set. Running in MOCK mode (non-production only).');
}

// ─────────────────────────────────────────────────────────────────────────────
// تابع کمکی برای حالت Mock (فقط توسعه محلی بدون اتصال واقعی)
// ─────────────────────────────────────────────────────────────────────────────
function mockFallback(label, receptor, extra = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SMS mock fallback is disabled in production; SMSIR_API_KEY is required.');
  }

  getLogger('warn')(`[SMS Mock] ${label} → receptor: ${receptor} | data: ${JSON.stringify(extra)}`);
  return { success: true, mocked: true };
}

async function sendVerifyWithDirectFallback({
  receptor,
  templateId,
  parameters,
  fallbackMessage,
  contextLabel,
  fallbackLogMessage,
  isVerifySuccess = (response) => response?.data?.status === 1,
}) {
  const client = getSmsirClient();
  if (templateId && client && Array.isArray(parameters) && parameters.length > 0) {
    try {
      const response = await client.SendVerifyCode(receptor, templateId, parameters);
      if (isVerifySuccess(response)) {
        return { success: true, result: response.data, viaTemplate: true };
      }
      getLogger('warn')(
        `[SMS Service] SendVerifyCode for ${contextLabel} returned non-success status ${response?.data?.status}: ${response?.data?.message || 'Unknown'}. Falling back to direct SMS.`
      );
    } catch (err) {
      const errDetails = err.response ? JSON.stringify(err.response.data) : err.message;
      getLogger('warn')(`[SMS Service] SendVerifyCode for ${contextLabel} failed: ${errDetails}. Falling back to direct SMS.`);
    }
  }

  getLogger('info')(fallbackLogMessage);
  return await sendDirectSms(receptor, fallbackMessage);
}

// ─────────────────────────────────────────────────────────────────────────────
// sendOtp
// ─────────────────────────────────────────────────────────────────────────────
/**
 * ارسال کد یکبار مصرف (OTP) با قالب تایید هویت SMS.ir (ارسال سریع - بدون فیلتر بلک‌لیست)
 *
 * @param {string} receptor  - شماره موبایل گیرنده (مثال: 09019028765)
 * @param {string} token     - کد یکبار مصرف
 * @param {string} paramName - نام متغیر در قالب (پیش‌فرض: CODE)
 * @returns {Promise<{success: boolean, mocked?: boolean, result?: any}>}
 */
async function sendOtp(receptor, token, paramName = 'CODE') {
  // حالت تست و دیباگ: در غیر production یا با ALLOW_TEST_PHONES=true و فقط برای شماره‌های تست مجاز
  if (phoneUtils.isTestPhoneNumber(receptor)) {
    const realReceptor = phoneUtils.extractTestPhone(receptor);
    getLogger('warn')(`[SMS Service - TEST BYPASS] No SMS sent for test number: ${receptor} (Target: ${realReceptor})`);
    return { success: true, mocked: true, testMode: true };
  }

  const { templateId } = getSmsConfig();
  const client = getSmsirClient();

  // حالت Mock (فقط غیر production)
  if (!client) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SMSIR_API_KEY is not configured in production.');
    }
    return mockFallback('sendOtp', receptor, { token, templateId, paramName });
  }

  try {
    // پارامترهای قالب تایید هویت sms.ir
    const parameters = [
      {
        name: paramName,
        value: String(token),
      },
    ];

    const response = await client.SendVerifyCode(receptor, templateId, parameters);

    if (response && response.data && (response.data.status === 1 || response.status === 200)) {
      return { success: true, result: response.data };
    } else {
      const errMsg = `[SMS Service] SendVerifyCode returned status ${response?.data?.status}: ${response?.data?.message || 'Unknown error'}`;
      throw new Error(errMsg);
    }
  } catch (error) {
    const errorDetails = error.response ? JSON.stringify(error.response.data) : error.message;
    getLogger('error')(`[SMS Service] Failed to send OTP via SMS.ir to ${receptor}: ${errorDetails}`);
    throw new Error(`SMS.ir verify error: ${errorDetails}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// sendDirectSms (ارسال پیام متنی عادی با خط اختصاصی)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * ارسال پیامک متنی آزاد
 *
 * @param {string} receptor  - شماره موبایل گیرنده
 * @param {string} message   - متن پیام
 * @returns {Promise<{success: boolean, mocked?: boolean, result?: any}>}
 */
async function sendDirectSms(receptor, message) {
  const { lineNumber } = getSmsConfig();
  const client = getSmsirClient();

  if (!client) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SMSIR_API_KEY is not configured in production.');
    }
    return mockFallback('sendDirectSms', receptor, { message, lineNumber });
  }

  try {
    const response = await client.SendBulk(message, [receptor], null, lineNumber);
    if (response && response.data && (response.data.status === 1 || response.status === 200)) {
      return { success: true, result: response.data };
    } else {
      throw new Error(`[SMS Service] SendBulk error: ${response?.data?.message}`);
    }
  } catch (error) {
    const errorDetails = error.response ? JSON.stringify(error.response.data) : error.message;
    throw new Error(`SMS.ir direct send error: ${errorDetails}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// sendCourseTelegramLinkSms (ارسال پیامک لینک تلگرام پس از ثبت نام در دوره)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * ارسال پیامک به کاربر پس از ثبت نام در دوره دارای لینک تلگرام
 *
 * در صورت تعریف SMSIR_COURSE_TEMPLATE_ID در env، پیامک با قالب Verify از خط خدماتی ۵۰۰۰۳۳۰۰۳ ارسال می‌شود.
 * در غیر این صورت، پیامک مستقیم متنی از خط اختصاصی ۳۰۰۰۲۱۰۸۰۳۳۹۵۱ ارسال می‌گردد.
 *
 * @param {string} receptor - شماره موبایل گیرنده
 * @param {object} courseInfo
 * @param {string} courseInfo.courseTitle - عنوان دوره
 * @param {string} courseInfo.courseSlug - اسلاگ دوره
 * @param {string} [courseInfo.telegramLink] - لینک مستقیم گروه تلگرام دوره
 * @returns {Promise<{success: boolean, mocked?: boolean, result?: any}>}
 */
async function sendCourseTelegramLinkSms(receptor, { courseTitle, courseSlug, telegramLink } = {}) {
  if (!receptor) {
    throw new Error('شماره گیرنده جهت ارسال پیامک تلگرام دوره الزامی است.');
  }

  const rawLink = String(telegramLink || '').trim();
  const cleanTelegramLink = rawLink.startsWith('http://') || rawLink.startsWith('https://')
    ? rawLink
    : (rawLink.startsWith('@') ? `https://t.me/${rawLink.slice(1)}` : `https://t.me/${rawLink}`);

  const title = (courseTitle || 'مورد نظر').trim();

  // ۱. بررسی امکان ارسال از طریق قالب Verify (خط ۵۰۰۰۳۳۰۰۳ مشابه پیامک رمز)
  const courseTemplateId = process.env.SMSIR_COURSE_TEMPLATE_ID
    ? Number(process.env.SMSIR_COURSE_TEMPLATE_ID)
    : null;
  const paramName = process.env.SMSIR_COURSE_PARAM_NAME || 'LINK';

  // ۲. ارسال پیام مستقیم (با ذکر نام دوره و لینک مستقیم گروه تلگرام) در صورت عدم امکان ارسال با قالب
  const message = `ثبت نام شما در دوره ${title} موفقیت آمیز بود.\nلینک گروه تلگرام:\n${cleanTelegramLink}`;

  return await sendVerifyWithDirectFallback({
    receptor,
    templateId: courseTemplateId,
    parameters: [{ name: paramName, value: cleanTelegramLink }],
    fallbackMessage: message,
    contextLabel: 'course',
    fallbackLogMessage: `[SMS Service] Sending Telegram group link SMS to ${receptor} for course "${title}"...`,
    isVerifySuccess: (response) => Boolean(response && response.data && (response.data.status === 1 || response.status === 200)),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// sendNoorWalletCreditedSms (ارسال پیامک شارژ کیف نور از طریق هدیه یا بازگشت نور)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * ارسال پیامک اطلاع‌رسانی شارژ کیف نور کاربر (نور هدیه یا بازگشت نور).
 *
 * در صورت تعریف قالب Verify متناظر در env:
 * - برای نور هدیه: SMSIR_GIFT_NOOR_TEMPLATE_ID (متغیر پیش‌فرض: AMOUNT)
 * - برای بازگشت نور: SMSIR_REFUND_NOOR_TEMPLATE_ID (متغیر پیش‌فرض: AMOUNT)
 * از خط خدماتی Verify ارسال می‌شود و در غیر این صورت یا در صورت خطا، به ارسال مستقیم متنی fallback می‌کند.
 *
 * @param {string} receptor - شماره موبایل گیرنده
 * @param {object} options
 * @param {'gift'|'refund'} options.kind - نوع شارژ کیف نور
 * @param {number|string|null} [options.amountNoor] - مقدار نور شارژشده
 * @returns {Promise<{success: boolean, mocked?: boolean, viaTemplate?: boolean, result?: any}>}
 */
async function sendNoorWalletCreditedSmsInternal(receptor, { kind, amountNoor = null } = {}) {
  if (!receptor) {
    throw new Error('شماره گیرنده جهت ارسال پیامک شارژ کیف نور الزامی است.');
  }
  if (kind !== 'gift' && kind !== 'refund') {
    throw new Error('نوع رویداد پیامک کیف نور معتبر نیست.');
  }

  if (phoneUtils.isTestPhoneNumber(receptor)) {
    const realReceptor = phoneUtils.extractTestPhone(receptor);
    getLogger('warn')(`[SMS Service - TEST BYPASS] No Noor SMS sent for test number: ${receptor} (Target: ${realReceptor}, kind: ${kind})`);
    return { success: true, mocked: true, testMode: true };
  }

  const normalizedReceptor = phoneUtils.standardizePhoneNumber(receptor);
  if (!normalizedReceptor || !phoneUtils.isIranianPhoneNumber(normalizedReceptor)) {
    getLogger('warn')(`[SMS Service] Skipping Noor (${kind}) SMS for non-Iranian or invalid phone: ${receptor}`);
    return { success: false, skipped: true, reason: 'non_iranian_or_invalid_phone' };
  }

  const numericAmount = Number(amountNoor);
  const hasValidAmount = Number.isFinite(numericAmount) && numericAmount > 0;
  const formattedAmount = hasValidAmount
    ? (Number.isInteger(numericAmount) ? String(numericAmount) : String(Number(numericAmount.toFixed(2))))
    : '';

  const isGift = kind === 'gift';
  const templateEnvName = isGift ? 'SMSIR_GIFT_NOOR_TEMPLATE_ID' : 'SMSIR_REFUND_NOOR_TEMPLATE_ID';
  const rawTemplateId = process.env[templateEnvName];
  const parsedTemplateId = Number(rawTemplateId);
  const templateId =
    rawTemplateId !== undefined &&
    String(rawTemplateId).trim() !== '' &&
    Number.isInteger(parsedTemplateId) &&
    parsedTemplateId > 0
      ? parsedTemplateId
      : null;

  if (!templateId) {
    getLogger('warn')(
      `[SMS Service] ${templateEnvName} is missing or invalid (${rawTemplateId ?? 'unset'}); falling back to direct SMS for Noor (${kind}).`
    );
  }

  const rawParamName = isGift
    ? process.env.SMSIR_GIFT_NOOR_PARAM_NAME
    : process.env.SMSIR_REFUND_NOOR_PARAM_NAME;
  const paramName = (typeof rawParamName === 'string' && rawParamName.trim()) ? rawParamName.trim() : 'AMOUNT';

  const amountLabel = hasValidAmount ? numericAmount.toLocaleString('fa-IR') : '';
  const message = isGift
    ? (amountLabel
      ? `کاربر گرامی، مقدار ${amountLabel} نور هدیه از طرف طرح الهی به شما تعلق گرفت.`
      : 'کاربر گرامی، کیف نور شما در طرح الهی با نور هدیه شارژ شد.')
    : (amountLabel
      ? `کاربر گرامی، مقدار ${amountLabel} نور به کیف نور شما در طرح الهی بازگشت داده شد.`
      : 'کاربر گرامی، مبلغ سفارش لغو یا برگشتی به کیف نور شما در طرح الهی بازگشت داده شد.');

  const parameters = formattedAmount ? [{ name: paramName, value: formattedAmount }] : [];

  return await sendVerifyWithDirectFallback({
    receptor: normalizedReceptor,
    templateId,
    parameters,
    fallbackMessage: message,
    contextLabel: `Noor (${kind})`,
    fallbackLogMessage: `[SMS Service] Sending Noor (${kind}) SMS to ${normalizedReceptor}...`,
  });
}

async function sendNoorWalletCreditedSms(receptor, options = {}) {
  return await limitNoorSms(() => sendNoorWalletCreditedSmsInternal(receptor, options));
}

module.exports = {
  sendOtp,
  sendDirectSms,
  sendCourseTelegramLinkSms,
  sendNoorWalletCreditedSms,
};
