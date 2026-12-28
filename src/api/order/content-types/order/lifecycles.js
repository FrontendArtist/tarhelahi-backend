'use strict';

/**
 * Order Lifecycle Hooks for Strapi v5
 * Automatically connects courses & enrolledChapters to the User when order status becomes paid.
 * Updates relations from the Course (Owner) side to ensure they display in the Strapi Admin UI.
 * Sends SMS via SMS.ir if any purchased course has a telegramLink.
 */

const { syncUserPurchases } = require('../../services/order-delivery');

module.exports = {
  async afterCreate(event) {
    if (require('../../../../services/physicalStockMiddleware').managedOrder.getStore()) {
      return;
    }
    try {
      const { result } = event;
      const targetId = result?.id || result?.documentId;
      if (targetId) {
        // مطابق D08 (LOG-007): سفارش جدید خارج از سبد بای‌مانی نباید دسترسی دوره یا فصل به کاربر بدهد.
        await strapi.service('api::notification.notification')?.syncOrderNotification(targetId);
      }
    } catch (err) {
      console.error('[afterCreate Error]:', err.message || err);
    }
  },

  async afterUpdate(event) {
    if (require('../../../../services/physicalStockMiddleware').managedOrder.getStore()) {
      return;
    }
    const { result } = event;
    const targetId = result?.id || result?.documentId;
    if (!targetId) {
      return;
    }
    // موجودی فقط در سرویس رزرو و middleware تراکنشی سفارش مدیریت می‌شود.
    // شکست تحویل دوره نباید پنهان شود تا تراکنش سفارش به‌صورت اتمیک rollback شود.
    await syncUserPurchases(targetId);

    try {
      await strapi.service('api::notification.notification')?.syncOrderNotification(targetId);
    } catch (err) {
      console.error('[afterUpdate Notification Error]:', err.message || err);
    }
  },
};
