'use strict';

const { parsePhoneNumberFromString } = require('libphonenumber-js');

/**
 * تبدیل ارقام فارسی و عربی به انگلیسی و پاکسازی کاراکترهای اضافی
 */
function normalizeDigits(str) {
  if (!str) return '';
  const s = String(str).trim();
  const persianNumbers = [/۰/g, /۱/g, /۲/g, /۳/g, /۴/g, /۵/g, /۶/g, /۷/g, /۸/g, /۹/g];
  const arabicNumbers = [/٠/g, /١/g, /٢/g, /٣/g, /٤/g, /٥/g, /٦/g, /٧/g, /٨/g, /٩/g];
  
  let res = s;
  for (let i = 0; i < 10; i++) {
    res = res.replace(persianNumbers[i], String(i)).replace(arabicNumbers[i], String(i));
  }
  return res;
}

const TEST_PHONE_PREFIX_REGEX = /^@Admin/i;

/**
 * آیا استفاده از شماره‌های تست مجاز است؟
 * در محیط غیرپروداکشن همیشه مجاز است؛ در production فقط در صورت ALLOW_TEST_PHONES=true
 */
function isTestPhoneModeEnabled() {
  return (
    process.env.NODE_ENV !== 'production' ||
    String(process.env.ALLOW_TEST_PHONES || '').trim().toLowerCase() === 'true'
  );
}

/**
 * فهرست شماره‌های تست مجاز از env (جداشده با ویرگول)
 */
function getAllowedTestPhones() {
  const raw = process.env.OTP_TEST_PHONES || '';
  const set = new Set();
  for (const entry of raw.split(',')) {
    const cleaned = normalizeDigits(entry).replace(TEST_PHONE_PREFIX_REGEX, '').replace(/[^\d+]/g, '');
    if (!cleaned) continue;
    let normalized = cleaned.replace(/^(?:\+98|0098|98)/, '');
    if (!normalized.startsWith('0')) {
      normalized = '0' + normalized;
    }
    if (/^09\d{9}$/.test(normalized)) {
      set.add(normalized);
    }
  }
  return set;
}

/**
 * بررسی حالت تست ادمین
 */
function isTestPhoneNumber(rawPhone) {
  if (!isTestPhoneModeEnabled()) return false;
  if (!rawPhone) return false;
  const digits = normalizeDigits(rawPhone);
  if (!TEST_PHONE_PREFIX_REGEX.test(digits)) return false;

  const target = extractTestPhone(digits)
    .replace(/[^\d+]/g, '')
    .replace(/^(?:\+98|0098|98)/, '');
  const normalizedTarget = target.startsWith('0') ? target : '0' + target;
  if (!/^09\d{9}$/.test(normalizedTarget)) return false;

  const allowedPhones = getAllowedTestPhones();
  if (process.env.NODE_ENV === 'production') {
    return allowedPhones.has(normalizedTarget);
  }
  return allowedPhones.size === 0 || allowedPhones.has(normalizedTarget);
}

/**
 * استخراج شماره استاندارد از حالت تست
 */
function extractTestPhone(rawPhone) {
  const digits = normalizeDigits(rawPhone);
  if (TEST_PHONE_PREFIX_REGEX.test(digits)) {
    return digits.replace(/^@Admin0?/i, '0');
  }
  return digits;
}

/**
 * بررسی آیا شماره ایرانی است یا خیر
 */
function isIranianPhoneNumber(rawPhone) {
  if (!rawPhone) return false;
  const cleaned = normalizeDigits(rawPhone);

  // شماره‌های تستی مجاز فقط در غیر پروداکشن (یا با ALLOW_TEST_PHONES=true) ایرانی فرض می‌شوند؛ پیشوند @Admin در غیر این صورت نامعتبر است
  if (TEST_PHONE_PREFIX_REGEX.test(cleaned)) {
    return isTestPhoneNumber(cleaned);
  }

  const digitsOnly = cleaned.replace(/[^\d+]/g, '');

  // الگوهای استاندارد موبایل ایران (09..., +989..., 00989..., 989...)
  const iranRegex = /^(?:\+98|0098|98|0)?9\d{9}$/;
  if (iranRegex.test(digitsOnly)) {
    return true;
  }

  // بررسی با پکیج libphonenumber-js
  try {
    const parsed = parsePhoneNumberFromString(digitsOnly, 'IR');
    if (parsed && parsed.country === 'IR') {
      return true;
    }
  } catch (e) {
    // خطا در پارس
  }

  return false;
}

/**
 * تبدیل و یکسان‌سازی شماره تلفن:
 * - شماره‌های ایران: 09123456789
 * - شماره‌های بین‌المللی: +14155552671 (فرمت E.164)
 */
function standardizePhoneNumber(rawPhone) {
  if (!rawPhone) return '';
  const cleaned = normalizeDigits(rawPhone);

  if (isTestPhoneNumber(cleaned)) {
    const target = extractTestPhone(cleaned);
    const iranTarget = target.replace(/^(?:\+98|0098|98)/, '0');
    return TEST_PHONE_PREFIX_REGEX.test(cleaned)
      ? `@Admin${iranTarget.startsWith('0') ? iranTarget : '0' + iranTarget}`
      : iranTarget;
  }

  const digitsOnly = cleaned.replace(/[^\d+]/g, '');

  if (isIranianPhoneNumber(digitsOnly)) {
    // تبدیل به فرمت 09xxxxxxxxx
    let num = digitsOnly.replace(/^(?:\+98|0098|98)/, '');
    if (!num.startsWith('0')) {
      num = '0' + num;
    }
    return num;
  }

  // شماره بین‌المللی
  try {
    let formattedInput = digitsOnly;
    if (formattedInput.startsWith('00')) {
      formattedInput = '+' + formattedInput.slice(2);
    } else if (!formattedInput.startsWith('+')) {
      formattedInput = '+' + formattedInput;
    }
    const parsed = parsePhoneNumberFromString(formattedInput);
    if (parsed && parsed.isValid()) {
      return parsed.number; // E.164 e.g. +14155552671
    }
    return formattedInput;
  } catch (e) {
    return digitsOnly;
  }
}

/**
 * اعتبارسنجی کلی شماره تلفن
 */
function validatePhoneNumber(rawPhone) {
  if (!rawPhone) return { valid: false, message: 'شماره تلفن الزامی است.' };
  
  const cleaned = normalizeDigits(rawPhone);
  if (TEST_PHONE_PREFIX_REGEX.test(cleaned)) {
    if (!isTestPhoneNumber(cleaned)) {
      return { valid: false, message: 'فرمت شماره تلفن صحیح نیست.' };
    }
    return { valid: true, isIranian: true, isTest: true, formatted: standardizePhoneNumber(cleaned) };
  }

  const isIran = isIranianPhoneNumber(cleaned);
  const formatted = standardizePhoneNumber(cleaned);

  if (isIran) {
    const iranRegex = /^09\d{9}$/;
    if (!iranRegex.test(formatted)) {
      return { valid: false, message: 'شماره موبایل ایران باید ۱۱ رقم و با ۰۹ شروع شود.' };
    }
    return { valid: true, isIranian: true, isTest: false, formatted };
  }

  // شماره خارجی
  try {
    const parsed = parsePhoneNumberFromString(formatted);
    if (!parsed || !parsed.isValid()) {
      return { valid: false, message: 'شماره تلفن بین‌المللی نامعتبر است. لطفاً پیش‌شماره کشور (مثلاً +1) را وارد کنید.' };
    }
    return { valid: true, isIranian: false, isTest: false, formatted: parsed.number };
  } catch (e) {
    return { valid: false, message: 'فرمت شماره تلفن صحیح نیست.' };
  }
}

module.exports = {
  normalizeDigits,
  isTestPhoneNumber,
  extractTestPhone,
  isIranianPhoneNumber,
  standardizePhoneNumber,
  validatePhoneNumber,
};
