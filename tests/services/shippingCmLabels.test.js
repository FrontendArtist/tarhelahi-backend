'use strict';

const {
<<<<<<< HEAD
  LABEL_PATCHES,
  FIELD_DESCRIPTIONS,
  applyLabels,
=======
  applyLabels,
  applyLayouts,
  applyHiddenFields,
  LAYOUT_PATCHES,
  HIDDEN_FIELDS,
  COMPONENT_LAYOUT_PATCHES,
  COMPONENT_HIDDEN_FIELDS,
>>>>>>> feat/product-variants
} = require('../../src/services/shippingCmLabels');

describe('shippingCmLabels', () => {
  it('sets persian edit/list labels without dropping other metadata', () => {
    const { changed, metadatas } = applyLabels(
      {
        costMode: { edit: { editable: true, label: 'costMode' }, list: { label: 'costMode' } },
      },
      { costMode: 'حالت هزینه ارسال' },
    );

    expect(changed).toBe(true);
    expect(metadatas.costMode.edit).toEqual({
      editable: true,
      label: 'حالت هزینه ارسال',
    });
    expect(metadatas.costMode.list.label).toBe('حالت هزینه ارسال');
  });

  it('reports unchanged when labels already match', () => {
    const { changed } = applyLabels(
      {
        shippingOrigin: {
          edit: { label: 'مبدأ ارسال' },
          list: { label: 'مبدأ ارسال' },
        },
      },
      { shippingOrigin: 'مبدأ ارسال' },
    );
    expect(changed).toBe(false);
  });

  it('sets editable false and description for readonly fields such as rialPerNoorForShipping', () => {
    const { changed, metadatas } = applyLabels(
      {
        rialPerNoorForShipping: {
          edit: { editable: true, label: 'rialPerNoorForShipping' },
          list: { label: 'rialPerNoorForShipping' },
        },
      },
      { rialPerNoorForShipping: 'نرخ ریال به نور برای ارسال' },
      ['rialPerNoorForShipping'],
      { rialPerNoorForShipping: 'تنها به صورت نمایشی از دیتابیس بای‌مانی خوانده می‌شود.' },
    );

    expect(changed).toBe(true);
    expect(metadatas.rialPerNoorForShipping.edit).toEqual({
      editable: false,
      label: 'نرخ ریال به نور برای ارسال',
      description: 'تنها به صورت نمایشی از دیتابیس بای‌مانی خوانده می‌شود.',
    });
  });

<<<<<<< HEAD
  it('sets persian labels and unit descriptions for product fields', () => {
    const { changed, metadatas } = applyLabels(
      {
        title: { edit: { label: 'title' }, list: { label: 'title' } },
        purchasePrice: { edit: { label: 'purchasePrice' }, list: { label: 'purchasePrice' } },
        weight: { edit: { label: 'weight' }, list: { label: 'weight' } },
      },
      LABEL_PATCHES['api::product.product'],
      [],
      FIELD_DESCRIPTIONS['api::product.product'],
    );

    expect(changed).toBe(true);
    expect(metadatas.title.edit.label).toBe('عنوان محصول');
    expect(metadatas.purchasePrice.edit).toEqual({
      label: 'قیمت خرید (ریال)',
      description: 'هزینهٔ تأمین/خرید محصول به ریال (IRR) وارد شود.',
    });
    expect(metadatas.weight.edit).toEqual({
      label: 'وزن (گرم)',
      description: 'وزن واحد محصول به گرم وارد شود (برای محاسبهٔ هزینهٔ ارسال استفاده می‌شود).',
    });
=======
  it('organizes api::product.product edit/list layouts, hides purchasePriceCurrency, and preserves unknown fields', () => {
    const metadatas = {
      title: {},
      slug: {},
      isAvailable: {},
      hasVariants: {},
      variantOptionLabel: {},
      variants: {},
      price: {},
      purchasePrice: {},
      purchasePriceCurrency: {},
      stock: {},
      discountPercent: {},
      discountUntil: {},
      shippingOrigin: {},
      boxTypeId: {},
      weight: {},
      isFragile: {},
      images: {},
      shortDescription: {},
      description: {},
      specifications: {},
      categories: {},
      tags: {},
      comments: {},
      customFutureField: {},
    };

    const hiddenRes = applyHiddenFields(
      { metadatas, layouts: { edit: [[{ name: 'customFutureField', size: 6 }, { name: 'purchasePriceCurrency', size: 6 }]], list: [] } },
      HIDDEN_FIELDS['api::product.product'],
      null,
    );
    expect(hiddenRes.conf.metadatas.purchasePriceCurrency.edit.visible).toBe(false);

    const layoutRes = applyLayouts(
      hiddenRes.conf.layouts,
      LAYOUT_PATCHES['api::product.product'],
      hiddenRes.conf.metadatas,
      HIDDEN_FIELDS['api::product.product'],
    );
    expect(layoutRes.changed).toBe(true);
    expect(layoutRes.layouts.edit[0]).toEqual([{ name: 'title', size: 6 }, { name: 'slug', size: 6 }]);
    expect(layoutRes.layouts.edit[1]).toEqual([
      { name: 'isAvailable', size: 4 },
      { name: 'hasVariants', size: 4 },
      { name: 'variantOptionLabel', size: 4 },
    ]);
    expect(layoutRes.layouts.edit[2]).toEqual([{ name: 'variants', size: 12 }]);
    expect(layoutRes.layouts.edit[layoutRes.layouts.edit.length - 1]).toEqual([{ name: 'customFutureField', size: 6 }]);
    expect(layoutRes.layouts.list).toEqual(['title', 'price', 'stock', 'isAvailable', 'hasVariants']);

    // Idempotent second run
    const second = applyLayouts(
      layoutRes.layouts,
      LAYOUT_PATCHES['api::product.product'],
      hiddenRes.conf.metadatas,
      HIDDEN_FIELDS['api::product.product'],
    );
    expect(second.changed).toBe(false);
  });

  it('organizes product.variant component layout and excludes hidden integrationId', () => {
    const metadatas = {
      integrationId: {},
      title: {},
      sku: {},
      price: {},
      purchasePrice: {},
      purchasePriceCurrency: {},
      stock: {},
      weight: {},
      boxTypeId: {},
      isAvailable: {},
      isDefault: {},
    };
    const res = applyLayouts(
      { edit: [] },
      COMPONENT_LAYOUT_PATCHES['product.variant'],
      metadatas,
      COMPONENT_HIDDEN_FIELDS['product.variant'],
    );
    expect(res.changed).toBe(true);
    expect(res.layouts.edit).toEqual([
      [{ name: 'title', size: 6 }, { name: 'sku', size: 6 }],
      [{ name: 'price', size: 4 }, { name: 'purchasePrice', size: 4 }, { name: 'stock', size: 4 }],
      [{ name: 'weight', size: 6 }, { name: 'boxTypeId', size: 6 }],
      [{ name: 'isAvailable', size: 6 }, { name: 'isDefault', size: 6 }],
    ]);
>>>>>>> feat/product-variants
  });
});
