'use strict';
const factory = require('../../src/api/coupon/services/coupon');
const { allocateDiscount } = require('../../src/services/coupon-allocation');
function service(overrides = {}) {
  const coupon = { documentId: 'coupon', code: 'CART', isActive: true, discountType: 'percentage',
    discountValue: 10, appliesToAllCourses: true, ...overrides };
  return factory({ strapi: { contentType: () => ({}), documents: () => ({ findMany: async () => [coupon] }) } });
}
const items = [
  { id: 1, documentId: 'course-a', type: 'course', price: 105, quantity: 1 },
  { id: 2, documentId: 'course-b', type: 'course', price: 105, quantity: 1 },
];
test('کوپن عمومی روی جمع سبد ۲۱ نور کم می‌کند، نه ۲۰ نور', async () => {
  const result = await service().validateAndCalculate('CART', items, 0);
  expect(result.discountAmount).toBe(21);
  expect(result.finalTotalPrice).toBe(189);
  expect(result.itemDiscounts.reduce((s, row) => s + row.discountAmount, 0)).toBe(21);
});
test('کوپن اختصاصی فقط دورهٔ انتخاب‌شده را کاهش می‌دهد', async () => {
  const result = await service({ appliesToAllCourses: false, courses: [{ documentId: 'course-a' }] }).validateAndCalculate('CART', items);
  expect(result.discountAmount).toBe(10);
  expect(result.finalTotalPrice).toBe(200);
  expect(result.itemDiscounts).toEqual([{ id: 1, index: 0, discountAmount: 10 }]);
});
test('کوپن اختصاصی چند دوره همچنان ردیفی گرد می‌شود', async () => {
  const result = await service({ appliesToAllCourses: false, courses: [{ documentId: 'course-a' }, { documentId: 'course-b' }] }).validateAndCalculate('CART', items);
  expect(result.discountAmount).toBe(20);
});
test.each([
  [{ maxDiscountAmount: 15 }, 15, 195],
  [{ discountType: 'fixed', discountValue: 21 }, 21, 189],
  [{ discountValue: 100 }, 210, 0],
  [{ discountType: 'fixed', discountValue: 999 }, 210, 0],
])('سقف و کوپن ثابت و رایگان جمع را حفظ می‌کنند: %j', async (coupon, discount, total) => {
  const result = await service(coupon).validateAndCalculate('CART', items);
  expect(result.discountAmount).toBe(discount);
  expect(result.finalTotalPrice).toBe(total);
  expect(result.itemDiscounts.reduce((s, row) => s + row.discountAmount, 0)).toBe(discount);
});
test('اقلام غیرمشمول و شارژ نور تخفیف نمی‌گیرند', async () => {
  const result = await service({ appliesToAllProducts: true }).validateAndCalculate('CART', [
    ...items, { id: 3, type: 'light_topup', price: 1000 },
  ]);
  expect(result.discountAmount).toBe(21);
  expect(result.eligibleItemIds).not.toContain(3);
});
test('تخصیص تخفیف از قیمت ردیف تجاوز نمی‌کند و نور گم نمی‌شود', () => {
  for (let first = 0; first < 30; first++) for (let second = 0; second < 30; second++) {
    const amount = Math.floor((first + second) * .37);
    const shares = allocateDiscount([{ id: 1, total: first }, { id: 2, total: second }], amount);
    expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(amount);
    expect(shares.get(1)).toBeLessThanOrEqual(first);
    expect(shares.get(2)).toBeLessThanOrEqual(second);
  }
});


test('سبد مختلط با شناسه یکسان ۱ برای دوره و محصول: تخفیف فقط روی قلم واجد شرایط اعمال و مانع رونویسی می‌شود', async () => {
  const mixedItems = [
    { id: 1, documentId: 'course-1', type: 'course', price: 100, quantity: 1 },
    { id: 1, documentId: 'product-1', type: 'product', price: 200, quantity: 1 },
  ];

  // کوپن اختصاصی دوره ۱
  const courseCouponResult = await service({
    appliesToAllCourses: false,
    appliesToAllProducts: false,
    courses: [{ documentId: 'course-1' }],
    discountType: 'percentage',
    discountValue: 20,
  }).validateAndCalculate('CART', mixedItems);

  expect(courseCouponResult.valid).toBe(true);
  expect(courseCouponResult.discountAmount).toBe(20);
  expect(courseCouponResult.finalTotalPrice).toBe(280);
  expect(courseCouponResult.itemDiscounts).toEqual([{ id: 1, index: 0, discountAmount: 20 }]);

  // کوپن اختصاصی محصول ۱
  const productCouponResult = await service({
    appliesToAllCourses: false,
    appliesToAllProducts: false,
    products: [{ documentId: 'product-1' }],
    discountType: 'percentage',
    discountValue: 15,
  }).validateAndCalculate('CART', mixedItems);

  expect(productCouponResult.valid).toBe(true);
  expect(productCouponResult.discountAmount).toBe(30);
  expect(productCouponResult.finalTotalPrice).toBe(270);
  expect(productCouponResult.itemDiscounts).toEqual([{ id: 1, index: 1, discountAmount: 30 }]);

  // کوپن عمومی برای هر دو: عدم رونویسی و تخصیص دقیق به هر دو ردیف
  const generalResult = await service({
    appliesToAllCourses: true,
    appliesToAllProducts: true,
    discountType: 'percentage',
    discountValue: 10,
  }).validateAndCalculate('CART', mixedItems);

  expect(generalResult.valid).toBe(true);
  expect(generalResult.discountAmount).toBe(30);
  expect(generalResult.finalTotalPrice).toBe(270);
  expect(generalResult.itemDiscounts).toEqual([
    { id: 1, index: 0, discountAmount: 10 },
    { id: 1, index: 1, discountAmount: 20 },
  ]);
  expect(generalResult.itemDiscounts.reduce((s, row) => s + row.discountAmount, 0)).toBe(30);
});

test('کد تخفیف با ظرفیت تمام‌شده COUPON_EXHAUSTED و کد غیرفعال COUPON_INVALID برمی‌گرداند (H05)', async () => {
  const exhausted = await service({ maxUsage: 1, usedCount: 1 }).validateAndCalculate('CART', items);
  expect(exhausted.valid).toBe(false);
  expect(exhausted.reason).toBe('COUPON_EXHAUSTED');

  const inactive = await service({ isActive: false }).validateAndCalculate('CART', items);
  expect(inactive.valid).toBe(false);
  expect(inactive.reason).toBe('COUPON_INVALID');
});
