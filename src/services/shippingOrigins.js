'use strict';

/**
 * مبدأ ارسال مشترک استرپی/بای‌مانی (SHIP-MULTI-ORIGIN).
 * شناسهٔ پایدار (مثلاً ramsar) روی کالا و پاسخ prepare می‌آید؛
 * شناسهٔ محل برای quote از city.externalId خوانده می‌شود (نه اسنپ‌شات روی مبدأ).
 * کالای بدون مبدأ، مبدأ ناقص، یا چند مبدأ متفاوت → CART_CONFLICT.
 * رامسر فقط مبدأ قابل‌انتخاب است و دیگر جایگزین خاموش کالای بی‌مبدأ نیست.
 */

const postexLocality = require('./postexLocalitySync');
const { isByeMoneyLocalityAuthority } = require('./byeMoneyGeographySync');
const {
  throwShippingConflict,
  MULTIPLE_ORIGINS,
  SHIPPING_CONFIG_ERROR,
} = require('./cartShipping');

const UID = 'api::shipping-origin.shipping-origin';
const DEFAULT_ORIGIN_ID = 'tabriz';
const FALLBACK_TABRIZ = Object.freeze({
  originId: DEFAULT_ORIGIN_ID,
  displayName: 'تبریز',
  cityId: postexLocality.TABRIZ_CITY_ID,
  cityName: postexLocality.TABRIZ_CITY_NAME,
});

function normalizeOrigin(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const originId = typeof raw.originId === 'string' ? raw.originId.trim() : '';
  if (!originId) {
    return null;
  }

  const city = raw.city;
  let cityId = null;
  let cityName = '';
  if (city && typeof city === 'object') {
    const fromCity = Number(city.externalId);
    if (Number.isSafeInteger(fromCity) && fromCity >= 1) {
      cityId = fromCity;
    }
    if (typeof city.name === 'string' && city.name.trim()) {
      cityName = city.name.trim();
    }
  }

  // سازگاری موقت با شکل درحافظه/آزمون که city را مستقیم می‌دهد
  if (cityId == null && Number.isSafeInteger(Number(raw.cityId)) && Number(raw.cityId) >= 1) {
    cityId = Number(raw.cityId);
    if (typeof raw.cityName === 'string') {
      cityName = raw.cityName.trim();
    }
  }

  if (!Number.isSafeInteger(cityId) || cityId < 1) {
    return null;
  }

  const displayName = typeof raw.displayName === 'string' && raw.displayName.trim()
    ? raw.displayName.trim()
    : originId;
  return { originId, displayName, cityId, cityName };
}

const MISSING_ORIGIN_MESSAGE = 'مبدأ ارسال کالای فیزیکی تعیین نشده است.';

/**
 * مبدأ واحد سبد فیزیکی را از رکوردهای محصول resolve می‌کند.
 * نبود مبدأ، مبدأ ناقص، یا چند مبدأ متفاوت → CART_CONFLICT.
 */
function recordIds(records) {
  return (Array.isArray(records) ? records : [])
    .map((record) => record?.documentId || record?.externalId)
    .filter((id) => typeof id === 'string' && id);
}

function resolveCartOrigin(productRecords) {
  if (!Array.isArray(productRecords) || productRecords.length === 0) {
    return null;
  }

  const productIds = recordIds(productRecords);
  const origins = [];
  for (const record of productRecords) {
    const raw = record?.shippingOrigin;
    const recordId = record?.documentId || record?.externalId;
    const ids = typeof recordId === 'string' && recordId ? [recordId] : productIds;
    if (raw == null) {
      throwShippingConflict({
        reason: SHIPPING_CONFIG_ERROR,
        diagnostic: MISSING_ORIGIN_MESSAGE,
        productIds: ids,
        itemIds: ids,
        originId: null,
      });
    }
    const origin = normalizeOrigin(raw);
    if (!origin) {
      const rawId = typeof raw?.originId === 'string' ? raw.originId.trim() : '';
      throwShippingConflict({
        reason: SHIPPING_CONFIG_ERROR,
        diagnostic: 'مبدأ ارسال کالای فیزیکی ناقص است.',
        productIds: ids,
        itemIds: ids,
        originId: rawId || null,
      });
    }
    origins.push(origin);
  }

  const ids = new Set(origins.map((item) => item.originId));
  if (ids.size > 1) {
    throwShippingConflict({
      reason: MULTIPLE_ORIGINS,
      diagnostic: `اقلام فیزیکی سبد باید از یک مبدأ ارسال باشند: ${[...ids].join(', ')}`,
      productIds,
      itemIds: productIds,
      originId: null,
    });
  }

  return origins[0];
}

/** ایجاد مبدأ پیش‌فرض تبریز در صورت نبود (فقط bootstrap). */
async function ensureDefaultOrigin(strapi, options = {}) {
  let city;
  if (isByeMoneyLocalityAuthority(options.env)) {
    city = await strapi.db.query(postexLocality.CITY_UID).findOne({
      where: { externalId: postexLocality.TABRIZ_CITY_ID },
    });
    if (!city) {
      strapi?.log?.warn?.(
        `[ShippingOrigin] Tabriz city (${postexLocality.TABRIZ_CITY_ID}) not found under byemoney locality authority; skipping hardcoded creation.`,
      );
      return null;
    }
  } else {
    city = await postexLocality.ensureTabrizCity(strapi);
  }
  const existing = await strapi.db.query(UID).findOne({
    where: { originId: DEFAULT_ORIGIN_ID },
    populate: { city: true },
  });

  if (existing) {
    const linkedId = existing.city?.id ?? existing.city;
    if (linkedId !== city.id) {
      return strapi.db.query(UID).update({
        where: { id: existing.id },
        data: {
          city: city.id,
          displayName: existing.displayName || FALLBACK_TABRIZ.displayName,
        },
      });
    }
    return existing;
  }

  return strapi.db.query(UID).create({
    data: {
      originId: DEFAULT_ORIGIN_ID,
      displayName: FALLBACK_TABRIZ.displayName,
      city: city.id,
    },
  });
}

module.exports = {
  UID,
  DEFAULT_ORIGIN_ID,
  FALLBACK_TABRIZ,
  MISSING_ORIGIN_MESSAGE,
  normalizeOrigin,
  resolveCartOrigin,
  ensureDefaultOrigin,
};
