'use strict';

/**
 * برچسب فارسی فیلدهای ارسال و محل در Content-Manager (فاز اول).
 * بدون نام حامل در برچسب‌ها.
 */

const LABEL_PATCHES = {
  'api::shipping-setting.shipping-setting': {
    costMode: 'حالت هزینه ارسال',
    collectionType: 'روش جمع‌آوری',
    courierCode: 'شرکت پستی',
    serviceType: 'نوع سرویس ارسال',
    fixedAmountInNoor: 'مبلغ ثابت ارسال (نور)',
    packagingMode: 'حالت بسته‌بندی',
    packagingAmountInNoor: 'هزینه بسته‌بندی (نور)',
    freeShippingThresholdInNoor: 'آستانهٔ ارسال رایگان (نور)',
    rialPerNoorForShipping: 'نرخ ریال به نور برای ارسال',
  },
  'api::shipping-origin.shipping-origin': {
    originId: 'شناسه مبدأ',
    displayName: 'نام نمایشی انبار',
    city: 'شهر مبدأ',
  },
  'api::product.product': {
    title: 'عنوان محصول',
<<<<<<< HEAD
    slug: 'نامک (Slug)',
    shortDescription: 'توضیح کوتاه',
    description: 'توضیحات کامل',
    specifications: 'مشخصات فنی',
    price: 'قیمت فروش (نور)',
    purchasePrice: 'قیمت خرید (ریال)',
    purchasePriceCurrency: 'واحد قیمت خرید',
    discountPercent: 'درصد تخفیف (%)',
    discountUntil: 'تخفیف تا تاریخ',
    stock: 'موجودی انبار',
    isAvailable: 'موجود برای فروش',
    weight: 'وزن (گرم)',
    boxTypeId: 'نوع بسته‌بندی',
    isFragile: 'شکستنی',
    images: 'تصاویر و رسانه',
    shippingOrigin: 'مبدأ ارسال',
    categories: 'دسته‌بندی‌ها',
    tags: 'برچسب‌ها',
    comments: 'نظرات',
=======
    slug: 'اسلاگ (نشانی)',
    isAvailable: 'در دسترس برای فروش',
>>>>>>> feat/product-variants
    hasVariants: 'دارای تنوع (وزن / بسته‌بندی)',
    variantOptionLabel: 'عنوان انتخاب‌گر تنوع',
    variants: 'تنوع‌های محصول',
    price: 'قیمت فروش (نور)',
    purchasePrice: 'قیمت خرید / تأمین (ریال)',
    stock: 'موجودی انبار',
    discountPercent: 'درصد تخفیف',
    discountUntil: 'تاریخ انقضای تخفیف',
    shippingOrigin: 'مبدأ ارسال',
    boxTypeId: 'سایز جعبه پستی',
    weight: 'وزن (گرم)',
    isFragile: 'کالای شکستنی',
    images: 'تصاویر محصول',
    shortDescription: 'توضیح کوتاه',
    description: 'توضیحات کامل',
    specifications: 'مشخصات فنی (JSON)',
    categories: 'دسته‌بندی‌ها',
    tags: 'برچسب‌ها',
    comments: 'دیدگاه‌ها',
  },
  'api::address.address': {
    cityLink: 'شهر',
  },
  'api::province.province': {
    externalId: 'شناسه محل',
    name: 'نام استان',
    cities: 'شهرها',
  },
  'api::city.city': {
    externalId: 'شناسه محل',
    name: 'نام شهر',
    province: 'استان',
  },
};

/** فیلدهای فقط خواندنی در پنل ادمین (شناسه‌های محل و نرخ ارسال بای‌مانی). */
const READONLY_FIELDS = {
  'api::shipping-setting.shipping-setting': ['rialPerNoorForShipping'],
  'api::province.province': ['externalId'],
  'api::city.city': ['externalId'],
};

const FIELD_DESCRIPTIONS = {
  'api::product.product': {
    purchasePrice: 'هزینهٔ تأمین/خرید محصول به ریال (IRR) وارد شود.',
    weight: 'وزن واحد محصول به گرم وارد شود (برای محاسبهٔ هزینهٔ ارسال استفاده می‌شود).',
  },
  'api::shipping-setting.shipping-setting': {
    rialPerNoorForShipping: 'تنها به صورت نمایشی از دیتابیس بای‌مانی خوانده می‌شود.',
    packagingMode: 'دستی یعنی هزینهٔ همین فرم. پستکس بسته‌بندی را به پستکس می‌سپارد؛ در آن حالت فیلد هزینهٔ دستی غیرفعال است و مبلغ ذخیره‌شده پاک نمی‌شود.',
    collectionType: 'پیش‌فرض «تحویل توسط خودمان». استعلام و ساخت مرسوله همین مقدار را می‌خوانند. تحویل در دفتر پستی تا ثبت شناسهٔ دفتر قابل استفاده نیست و ساخت مرسوله را رد می‌کند.',
    courierCode: 'پیش‌فرض «شرکت ملی پست». باید با «نوع سرویس ارسال» هماهنگ باشد (مثلاً برای چاپار، نوع سرویس هم باید چاپار باشد).',
    serviceType: 'پیش‌فرض «پست پیشتاز». باید متناسب با «شرکت پستی» انتخاب‌شده باشد (مثلاً برای چاپار: «چاپار»، برای شرکت ملی پست: «پست پیشتاز»).',
  },
  'api::product.product': {
    variantOptionLabel: 'مثلاً: وزن بسته‌بندی، سایز یا رنگ',
    purchasePrice: 'به ریال؛ در کالای چندگزینه‌ای به‌صورت خودکار از تنوع پیش‌فرض پر می‌شود.',
  },
};

const HIDDEN_FIELDS = {
  'api::product.product': ['purchasePriceCurrency'],
};

const LAYOUT_PATCHES = {
  'api::product.product': {
    edit: [
      [{ name: 'title', size: 6 }, { name: 'slug', size: 6 }],
      [{ name: 'isAvailable', size: 4 }, { name: 'hasVariants', size: 4 }, { name: 'variantOptionLabel', size: 4 }],
      [{ name: 'variants', size: 12 }],
      [{ name: 'price', size: 4 }, { name: 'purchasePrice', size: 4 }, { name: 'stock', size: 4 }],
      [{ name: 'discountPercent', size: 6 }, { name: 'discountUntil', size: 6 }],
      [{ name: 'shippingOrigin', size: 4 }, { name: 'boxTypeId', size: 4 }, { name: 'weight', size: 2 }, { name: 'isFragile', size: 2 }],
      [{ name: 'images', size: 12 }],
      [{ name: 'shortDescription', size: 12 }],
      [{ name: 'description', size: 12 }],
      [{ name: 'specifications', size: 12 }],
      [{ name: 'categories', size: 6 }, { name: 'tags', size: 6 }],
      [{ name: 'comments', size: 12 }],
    ],
    list: ['title', 'price', 'stock', 'isAvailable', 'hasVariants'],
  },
};

function applyLabels(metadatas, labels, readonlyFields = [], descriptions = {}) {
  if (!metadatas || typeof metadatas !== 'object') {
    return { changed: false, metadatas };
  }
  let changed = false;
  const next = { ...metadatas };
  for (const [field, label] of Object.entries(labels)) {
    const current = next[field] || {};
    const descPatch = descriptions[field] !== undefined ? { description: descriptions[field] } : {};
    const edit = {
      ...(current.edit || {}),
      label,
      ...descPatch,
      ...(readonlyFields.includes(field) ? { editable: false } : {}),
    };
    const list = { ...(current.list || {}), label };
    if (
      current.edit?.label !== label
      || current.list?.label !== label
      || (descriptions[field] !== undefined && current.edit?.description !== descriptions[field])
      || (readonlyFields.includes(field) && current.edit?.editable !== false)
    ) {
      changed = true;
    }
    next[field] = { ...current, edit, list };
  }
  return { changed, metadatas: next };
}

const COMPONENT_LABEL_PATCHES = {
  'product.variant': {
    title: 'عنوان تنوع (مثلاً ۱ کیلویی)',
    sku: 'کد کالا (SKU)',
    price: 'قیمت فروش (نور)',
    purchasePrice: 'قیمت خرید / تأمین (ریال)',
    weight: 'وزن (گرم)',
    boxTypeId: 'جعبه پستکس (اختیاری)',
    stock: 'موجودی انبار',
    isAvailable: 'موجود / فعال',
    isDefault: 'گزینه پیش‌فرض',
  },
};

const COMPONENT_HIDDEN_FIELDS = {
  'product.variant': ['integrationId', 'purchasePriceCurrency'],
};

const COMPONENT_MAIN_FIELD = {
  'product.variant': 'title',
};

const COMPONENT_LAYOUT_PATCHES = {
  'product.variant': {
    edit: [
      [{ name: 'title', size: 6 }, { name: 'sku', size: 6 }],
      [{ name: 'price', size: 4 }, { name: 'purchasePrice', size: 4 }, { name: 'stock', size: 4 }],
      [{ name: 'weight', size: 6 }, { name: 'boxTypeId', size: 6 }],
      [{ name: 'isAvailable', size: 6 }, { name: 'isDefault', size: 6 }],
    ],
  },
};

function applyLayouts(layouts, layoutPatch, metadatas, hiddenFields = []) {
  if (!layoutPatch || typeof layoutPatch !== 'object') {
    return { changed: false, layouts };
  }
  const current = layouts && typeof layouts === 'object' ? layouts : {};
  const next = { ...current };
  const hasMetadataKeys = metadatas && typeof metadatas === 'object' && Object.keys(metadatas).length > 0;
  const hiddenSet = new Set(hiddenFields);
  const canPlace = (name) => !hiddenSet.has(name) && (!hasMetadataKeys || Object.prototype.hasOwnProperty.call(metadatas, name));

  if (Array.isArray(layoutPatch.edit)) {
    const placed = new Set();
    const nextEdit = [];
    for (const row of layoutPatch.edit) {
      const filteredRow = (row || []).filter((item) => item?.name && canPlace(item.name));
      if (filteredRow.length > 0) {
        filteredRow.forEach((item) => placed.add(item.name));
        nextEdit.push(filteredRow.map((item) => ({ name: item.name, size: item.size })));
      }
    }
    for (const existingRow of Array.isArray(current.edit) ? current.edit : []) {
      const extras = (existingRow || []).filter((item) => item?.name && !placed.has(item.name) && canPlace(item.name));
      if (extras.length > 0) {
        extras.forEach((item) => placed.add(item.name));
        nextEdit.push(extras.map((item) => ({ name: item.name, size: item.size || 6 })));
      }
    }
    next.edit = nextEdit;
  }

  if (Array.isArray(layoutPatch.list)) {
    next.list = layoutPatch.list.filter((name) => canPlace(name));
  }

  const changed = JSON.stringify(current.edit) !== JSON.stringify(next.edit)
    || JSON.stringify(current.list) !== JSON.stringify(next.list);
  return { changed, layouts: next };
}

function applyHiddenFields(conf, hiddenFields = [], mainField = null) {
  if (!conf || typeof conf !== 'object') {
    return { changed: false, conf };
  }
  let changed = false;
  const hiddenSet = new Set(hiddenFields);
  const next = {
    ...conf,
    settings: { ...(conf.settings || {}) },
    metadatas: { ...(conf.metadatas || {}) },
    layouts: { ...(conf.layouts || {}) },
  };

  if (mainField && next.settings.mainField !== mainField) {
    next.settings.mainField = mainField;
    changed = true;
  }
  if (mainField && hiddenSet.has(next.settings.defaultSortBy)) {
    next.settings.defaultSortBy = mainField;
    changed = true;
  }

  for (const field of hiddenFields) {
    const current = next.metadatas[field] || {};
    if (current.edit?.visible !== false || current.edit?.editable !== false) {
      next.metadatas[field] = {
        ...current,
        edit: { ...(current.edit || {}), visible: false, editable: false },
      };
      changed = true;
    }
  }

  if (Array.isArray(next.layouts.edit)) {
    const filteredEdit = next.layouts.edit
      .map((row) => (Array.isArray(row) ? row.filter((cell) => !hiddenSet.has(cell?.name)) : row))
      .filter((row) => !Array.isArray(row) || row.length > 0);
    if (JSON.stringify(filteredEdit) !== JSON.stringify(next.layouts.edit)) {
      next.layouts.edit = filteredEdit;
      changed = true;
    }
  }

  if (Array.isArray(next.layouts.list)) {
    const filteredList = next.layouts.list.filter((name) => !hiddenSet.has(name));
    if (JSON.stringify(filteredList) !== JSON.stringify(next.layouts.list)) {
      next.layouts.list = filteredList;
      changed = true;
    }
  }

  return { changed, conf: next };
}

async function ensureShippingCmLabels(strapi) {
  const ctService = strapi.plugin?.('content-manager')?.service?.('content-types');
  for (const [uid, labels] of Object.entries(LABEL_PATCHES)) {
    const key = `configuration_content_types::${uid}`;
    const store = strapi.store({ type: 'plugin', name: 'content_manager', key });
    let conf = await store.get();
    if ((!conf || typeof conf !== 'object') && ctService) {
      const contentType = strapi.contentType?.(uid);
      if (contentType) {
        await ctService.findConfiguration(contentType);
        conf = await store.get();
      }
    }
    if (!conf || typeof conf !== 'object') {
      continue;
    }
    const labelRes = applyLabels(
      conf.metadatas,
      labels,
      READONLY_FIELDS[uid] || [],
      FIELD_DESCRIPTIONS[uid] || {},
    );
    const hiddenRes = applyHiddenFields(
      { ...conf, metadatas: labelRes.metadatas },
      HIDDEN_FIELDS[uid] || [],
      null,
    );
    const layoutRes = applyLayouts(
      hiddenRes.conf.layouts,
      LAYOUT_PATCHES[uid],
      hiddenRes.conf.metadatas,
      HIDDEN_FIELDS[uid] || [],
    );
    if (!labelRes.changed && !hiddenRes.changed && !layoutRes.changed) {
      continue;
    }
    await store.set({ value: { ...hiddenRes.conf, layouts: layoutRes.layouts } });
  }

  const compService = strapi.plugin?.('content-manager')?.service?.('components');
  for (const [uid, labels] of Object.entries(COMPONENT_LABEL_PATCHES)) {
    const key = `configuration_components::${uid}`;
    const store = strapi.store({ type: 'plugin', name: 'content_manager', key });
    let conf = await store.get();
    if ((!conf || typeof conf !== 'object') && compService) {
      const comp = strapi.components?.[uid];
      if (comp) {
        await compService.findConfiguration(comp);
        conf = await store.get();
      }
    }
    if (!conf || typeof conf !== 'object') {
      continue;
    }
    const labelRes = applyLabels(conf.metadatas, labels);
    const hiddenRes = applyHiddenFields(
      { ...conf, metadatas: labelRes.metadatas },
      COMPONENT_HIDDEN_FIELDS[uid] || [],
      COMPONENT_MAIN_FIELD[uid] || null,
    );
    const layoutRes = applyLayouts(
      hiddenRes.conf.layouts,
      COMPONENT_LAYOUT_PATCHES[uid],
      hiddenRes.conf.metadatas,
      COMPONENT_HIDDEN_FIELDS[uid] || [],
    );
    if (!labelRes.changed && !hiddenRes.changed && !layoutRes.changed) {
      continue;
    }
    await store.set({ value: { ...hiddenRes.conf, layouts: layoutRes.layouts } });
  }
}

module.exports = {
  LABEL_PATCHES,
  READONLY_FIELDS,
  FIELD_DESCRIPTIONS,
  HIDDEN_FIELDS,
  LAYOUT_PATCHES,
  COMPONENT_LABEL_PATCHES,
  COMPONENT_HIDDEN_FIELDS,
  COMPONENT_MAIN_FIELD,
  COMPONENT_LAYOUT_PATCHES,
  applyLabels,
  applyHiddenFields,
  applyLayouts,
  ensureShippingCmLabels,
};
