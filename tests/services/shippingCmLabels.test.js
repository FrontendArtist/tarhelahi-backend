'use strict';

const {
  LABEL_PATCHES,
  FIELD_DESCRIPTIONS,
  applyLabels,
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
  });
});
