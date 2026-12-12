'use strict';

/**
 * notification service
 */

const { createCoreService } = require('@strapi/strapi').factories;
const { toCode } = require('../../../services/financialEnums');
const smsService = require('../../../services/smsService');

const NOTIFICATION_UID = 'api::notification.notification';
const inFlightNoorSmsKeys = new Set();

const ALLOWED_NOTIFICATION_TYPES = new Set([
  'confirmed',
  'payment_failed',
  'pending_verification',
  'rejected',
  'mentor_reply',
  'support_reply',
  'system_alert',
  'order_status',
  'shipped',
  'delivered',
  'canceled',
  'refunded',
]);

async function resolveUserByExternalId(strapi, externalUserId) {
  const cleanId = typeof externalUserId === 'string' ? externalUserId.trim() : String(externalUserId || '').trim();
  if (!cleanId) return null;

  const userQuery = strapi.db.query('plugin::users-permissions.user');
  const byDoc = await userQuery.findOne({
    where: { documentId: cleanId },
    select: ['id', 'phoneNumber'],
  });
  if (byDoc?.id) return { id: byDoc.id, phoneNumber: byDoc.phoneNumber || null };

  if (/^\d+$/.test(cleanId)) {
    const byId = await userQuery.findOne({
      where: { id: Number(cleanId) },
      select: ['id', 'phoneNumber'],
    });
    if (byId?.id) return { id: byId.id, phoneNumber: byId.phoneNumber || null };
  }

  return null;
}

function isSafeRelativeLink(link) {
  if (link == null || link === '') return true;
  if (typeof link !== 'string') return false;
  const trimmed = link.trim();
  if (!trimmed) return true;
  return trimmed.startsWith('/') && !trimmed.startsWith('//');
}

const SILENT_CANCELLATION_REASONS = [
  'لغو خودکار به دلیل ثبت فرآیند خرید جدید',
  'جایگزین‌شده با سفارش جدید',
  'لغو به دلیل حذف دستی تمام اقلام سفارش از سبد خرید',
];

async function findRecordWithUser(strapi, uid, identifier, extraPopulate = []) {
  if (!identifier) return null;
  const populate = Array.from(new Set(['user', ...extraPopulate]));
  const isNumeric =
    typeof identifier === 'number' ||
    (typeof identifier === 'string' && /^\d+$/.test(identifier));

  let record = null;

  if (typeof strapi.documents === 'function' && typeof identifier === 'string' && !isNumeric) {
    try {
      record = await strapi.documents(uid).findOne({
        documentId: identifier,
        populate,
      });
    } catch {
      record = null;
    }
  }

  if (!record && isNumeric) {
    record = await strapi.db.query(uid).findOne({
      where: { id: Number(identifier) },
      populate,
    });
  }

  if (!record) {
    const records = await strapi.db.query(uid).findMany({
      where: { document_id: String(identifier) },
      populate,
      orderBy: { id: 'desc' },
    });
    record = records?.[0] || null;
  }

  return record;
}

async function upsertNotificationCore(
  strapi,
  {
    userId,
    type,
    title,
    message,
    hint = null,
    link = '',
    rawId = '',
    eventKey = '',
  }
) {
  if (!userId || !message) return { notification: null, created: false };

  const numericUserId = Number(userId);
  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) {
    return { notification: null, created: false };
  }

  let hasExistingEvent = false;

  // ۱. اگر دقیقاً همین رویداد (eventKey) با همین پیام به عنوان آخرین اعلان برای این rawId ثبت شده، دوباره نساز
  if (eventKey) {
    const existingSameEvent = await strapi.db.query(NOTIFICATION_UID).findMany({
      where: {
        users_permissions_user: { id: numericUserId },
        eventKey: String(eventKey),
      },
      orderBy: { id: 'desc' },
      limit: 1,
    });

    if (existingSameEvent && existingSameEvent.length > 0) {
      hasExistingEvent = true;
      const latest = existingSameEvent[0];
      if (latest.notifMessage === message) {
        return { notification: latest, created: false, hasExistingEvent: true };
      }
    }
  }

  // ۲. اعلان‌های خوانده‌نشدهٔ قبلی مربوط به همین سفارش یا پیام (rawId) را خوانده‌شده علامت بزن
  // تا کاربر همزمان دو وضعیت متناقض (مثلاً «در حال بررسی» و «تایید شد») نبیند
  if (rawId) {
    const prevUnread = await strapi.db.query(NOTIFICATION_UID).findMany({
      where: {
        users_permissions_user: { id: numericUserId },
        rawId: String(rawId),
        isRead: false,
      },
      select: ['id'],
    });

    if (prevUnread && prevUnread.length > 0) {
      await strapi.db.query(NOTIFICATION_UID).updateMany({
        where: {
          id: { $in: prevUnread.map((n) => n.id) },
        },
        data: { isRead: true },
      });
    }
  }

  // ۳. ایجاد رکورد اعلان جدید
  const data = {
    title: title || 'اعلان جدید',
    notifMessage: message,
    hint: hint || null,
    type: type || 'system_alert',
    link: link || '',
    isRead: false,
    rawId: rawId ? String(rawId) : null,
    eventKey: eventKey ? String(eventKey) : null,
    users_permissions_user: numericUserId,
  };

  const notification = typeof strapi.documents === 'function'
    ? await strapi.documents(NOTIFICATION_UID).create({ data })
    : await strapi.db.query(NOTIFICATION_UID).create({ data });

  return { notification, created: true, hasExistingEvent };
}

module.exports = createCoreService(NOTIFICATION_UID, ({ strapi }) => ({
  /**
   * ثبت اعلان جدید برای کاربر (با جلوگیری از تکرار eventKey و خوانده کردن اعلان‌های قدیمی‌تر همان موجودیت)
   */
  async upsertNotificationForUser(params) {
    const { notification } = await upsertNotificationCore(strapi, params || {});
    return notification;
  },

  /**
   * بررسی وضعیت سفارش و ثبت خودکار اعلان برای کاربر
   */
  async syncOrderNotification(orderIdentifier) {
    try {
      const order = await findRecordWithUser(strapi, 'api::order.order', orderIdentifier, ['items']);
      if (!order || !order.user?.id) return null;

      const userId = order.user.id;
      const docId = order.documentId;
      const numId = order.id;
      const rawId = String(docId || numId);

      const oStatus = String(toCode('api::order.order', 'orderStatus', order.orderStatus) || '').trim().toLowerCase();
      const pStatus = String(toCode('api::order.order', 'paymentStatus', order.paymentStatus) || '').trim().toLowerCase();
      const paymentMethod = String(toCode('api::order.order', 'paymentMethod', order.paymentMethod) || '').trim().toLowerCase();
      const rejectionReason = String(order.rejectionReason || '').trim();

      // نادیده گرفتن لغوهای سیستمی سبد خرید
      if (SILENT_CANCELLATION_REASONS.some((reason) => rejectionReason.includes(reason))) {
        return null;
      }

      const isOnlinePayment = paymentMethod === 'online';
      const isPaid =
        oStatus === 'paid' ||
        pStatus === 'paid' ||
        ['confirmed', 'shipped', 'delivered'].includes(oStatus);

      const isPendingVerification =
        !isPaid &&
        (pStatus === 'pending_verification' || (isOnlinePayment && pStatus === 'processing'));

      const isOnlineFailedOrCanceled =
        !isPaid &&
        isOnlinePayment &&
        (oStatus === 'canceled' ||
          oStatus === 'cancelled' ||
          pStatus === 'failed' ||
          (rejectionReason && !isPendingVerification));

      const isCardRejected =
        !isPaid &&
        !isOnlinePayment &&
        (oStatus === 'canceled' ||
          oStatus === 'cancelled' ||
          oStatus === 'rejected' ||
          oStatus === 'رد شده' ||
          pStatus === 'failed' ||
          pStatus === 'rejected' ||
          Boolean(rejectionReason));

      if (!isPaid && !isOnlineFailedOrCanceled && !isPendingVerification && !isCardRejected) {
        return null;
      }

      let type = 'confirmed';
      if (isPaid) {
        type = 'confirmed';
      } else if (isPendingVerification) {
        type = 'pending_verification';
      } else if (isOnlineFailedOrCanceled) {
        type = 'payment_failed';
      } else if (isCardRejected) {
        type = 'rejected';
      }

      const items = Array.isArray(order.items) ? order.items : [];
      const firstItemTitle = items[0]?.title || items[0]?.name || null;
      const itemsCount = items.length;

      let title = '';
      let message = '';
      let link = '';
      let hint = null;

      if (type === 'confirmed') {
        title = isOnlinePayment ? 'پرداخت با موفقیت انجام شد 🎉' : 'سفارش شما تایید شد 🎉';
        link = '/profile/purchases';
        if (firstItemTitle) {
          if (itemsCount > 1) {
            message = `دسترسی به «${firstItemTitle}» و ${itemsCount - 1} مورد دیگر فعال شد.`;
          } else {
            message = `دسترسی شما به «${firstItemTitle}» فعال شد.`;
          }
        } else {
          message = `سفارش شماره #${numId} با موفقیت تایید شد و دسترسی شما فعال گردید.`;
        }
      } else if (type === 'payment_failed') {
        const isCanceledByUser =
          rejectionReason.includes('کاربر لغو') || rejectionReason.toLowerCase().includes('cancel');
        const isVpnIssue =
          rejectionReason.includes('فیلترشکن') || rejectionReason.toLowerCase().includes('vpn');

        if (isCanceledByUser) {
          title = 'پرداخت آنلاین لغو شد ⚠️';
        } else if (isVpnIssue) {
          title = 'خطای اتصال به درگاه (VPN) ⚠️';
        } else {
          title = 'پرداخت آنلاین ناموفق بود ⚠️';
        }

        link = '/cart';

        if (firstItemTitle) {
          if (itemsCount > 1) {
            message = `پرداخت آنلاین «${firstItemTitle}» و ${itemsCount - 1} مورد دیگر تکمیل نشد. اقلام در سبد خرید شما محفوظ است.`;
          } else {
            message = `پرداخت آنلاین «${firstItemTitle}» تکمیل نشد. اقلام در سبد خرید شما محفوظ است.`;
          }
        } else if (rejectionReason) {
          message = `پرداخت سفارش شماره #${numId} انجام نشد (${rejectionReason}). اقلام در سبد خرید محفوظ است.`;
        } else {
          message = `پرداخت سفارش شماره #${numId} در درگاه انجام نشد. در سبد خرید می‌توانید خرید را تکمیل کنید.`;
        }

        hint =
          'اگر مبلغ از حسابتان کسر شده ولی دسترسی فعال نشده، ظرف حداکثر ۷۲ ساعت توسط بانک عودت می‌گردد، یا با پشتیبانی تماس بگیرید.';
      } else if (type === 'pending_verification') {
        title = 'پرداخت در حال بررسی است ⏳';
        link = `/profile/orders/${docId || numId}`;
        message = `تراکنش سفارش شماره #${numId} در حال استعلام بانکی است. به محض تایید نهایی، دسترسی شما فعال می‌شود.`;
      } else if (type === 'rejected') {
        title = 'سفارش شما تایید نشد ❌';
        link = `/profile/orders/${docId || numId}`;
        const reasonText = rejectionReason ? ` (علت: ${rejectionReason})` : '';

        if (firstItemTitle) {
          if (itemsCount > 1) {
            message = `سفارش مربوط به «${firstItemTitle}» و ${itemsCount - 1} مورد دیگر تایید نشد.${reasonText}`;
          } else {
            message = `سفارش مربوط به «${firstItemTitle}» تایید نشد.${reasonText}`;
          }
        } else if (rejectionReason) {
          message = `سفارش شماره #${numId} تایید نشد. علت: ${rejectionReason}`;
        } else {
          message = `فیش واریزی سفارش شماره #${numId} توسط مدیریت تایید نشد.`;
        }
      }

      const eventKey = `${rawId}_${type}`;

      return await this.upsertNotificationForUser({
        userId,
        type,
        title,
        message,
        hint,
        link,
        rawId,
        eventKey,
      });
    } catch (error) {
      console.error('[Notification Service syncOrderNotification Error]:', error?.message || error);
      return null;
    }
  },

  /**
   * بررسی پاسخ استاد یا پشتیبانی به پیام و ثبت خودکار اعلان برای کاربر
   */
  async syncMessageNotification(messageIdentifier, collectionUid = 'api::message.message') {
    try {
      const msg = await findRecordWithUser(strapi, collectionUid, messageIdentifier);
      if (!msg) return null;

      let userId = msg.user?.id || null;

      // اگر در contact-message فیلد user خالی بود ولی شماره موبایل یا ایمیل با کاربری تطابق داشت
      if (!userId && msg.contactInfo) {
        const cleanContact = String(msg.contactInfo).trim();
        if (cleanContact) {
          const matchedUser = await strapi.db.query('plugin::users-permissions.user').findOne({
            where: {
              $or: [{ phoneNumber: cleanContact }, { email: cleanContact }],
            },
            select: ['id'],
          });
          if (matchedUser?.id) {
            userId = matchedUser.id;
          }
        }
      }

      if (!userId) return null;

      const docId = msg.documentId;
      const numId = msg.id;
      const rawId = String(docId || numId);

      const replies = Array.isArray(msg.replies) ? msg.replies : [];
      const isStaffReply = (r) =>
        Boolean(
          r &&
            (r.isAdmin ||
              r.sender === 'instructor' ||
              r.sender === 'admin' ||
              r.sender === 'support')
        );

      const staffReplies = replies.filter(isStaffReply);
      const latestReply = replies.length > 0 ? replies[replies.length - 1] : null;
      const isStatusAnswered = msg.status === 'answered';

      // اگر آخرین پیام در رشته گفتگو از طرف خود کاربر است، اعلان پاسخ جدید برای کاربر نساز
      if (latestReply && !isStaffReply(latestReply)) {
        return null;
      }

      if (staffReplies.length === 0 && !isStatusAnswered) {
        return null;
      }

      const latestStaffReply = staffReplies[staffReplies.length - 1];
      const isMentor =
        collectionUid === 'api::message.message' &&
        (latestStaffReply?.sender === 'instructor' ||
          msg.messageType === 'instructor' ||
          msg.type === 'instructor' ||
          Boolean(msg.metaData));

      const type = isMentor ? 'mentor_reply' : 'support_reply';
      const replyTimestamp =
        latestStaffReply?.createdAt || msg.updatedAt || msg.createdAt || new Date().toISOString();
      const eventKey = `msg_${rawId}_${type}_${replyTimestamp}`;

      const subject = String(msg.subject || '').trim();
      let title = '';
      let message = '';

      if (isMentor) {
        title = 'پاسخ از طرف استاد 🎓';
        message = subject
          ? `پیام شما با موضوع «${subject}» توسط استاد پاسخ داده شد.`
          : 'پیام شما توسط استاد پاسخ داده شد.';
      } else {
        title = 'پاسخ از طرف پشتیبانی 💬';
        message = subject
          ? `پیام شما با موضوع «${subject}» توسط پشتیبانی پاسخ داده شد.`
          : 'پیام شما توسط پشتیبانی پاسخ داده شد.';
      }

      const link = isMentor
        ? `/profile/messages?open=${rawId}&mentor=true`
        : `/profile/messages?open=${rawId}`;

      return await this.upsertNotificationForUser({
        userId,
        type,
        title,
        message,
        hint: null,
        link,
        rawId,
        eventKey,
      });
    } catch (error) {
      console.error('[Notification Service syncMessageNotification Error]:', error?.message || error);
      return null;
    }
  },

  /**
   * ثبت یا به‌روزرسانی اعلان از سرویس‌های بیرونی (مانند ByeMoney) با اعتبارسنجی ورودی و لینک
   */
  async upsertExternalNotification({
    externalUserId,
    type,
    title,
    message,
    hint = null,
    link = '',
    rawId = '',
    eventKey = '',
    sms = null,
  } = {}) {
    if (typeof externalUserId !== 'string' && typeof externalUserId !== 'number') {
      return { status: 'invalid', message: 'شناسهٔ کاربر الزامی است.' };
    }
    const cleanExternalUserId = String(externalUserId).trim();
    if (!cleanExternalUserId) {
      return { status: 'invalid', message: 'شناسهٔ کاربر الزامی است.' };
    }
    if (!ALLOWED_NOTIFICATION_TYPES.has(type)) {
      return { status: 'invalid', message: 'نوع اعلان معتبر نیست.' };
    }
    if (typeof title !== 'string' || !title.trim()) {
      return { status: 'invalid', message: 'عنوان اعلان الزامی است.' };
    }
    if (typeof message !== 'string' || !message.trim()) {
      return { status: 'invalid', message: 'متن اعلان الزامی است.' };
    }
    if (typeof eventKey !== 'string' || !eventKey.trim()) {
      return { status: 'invalid', message: 'کلید یکتای رویداد (eventKey) الزامی است.' };
    }
    if (!isSafeRelativeLink(link)) {
      return { status: 'invalid', message: 'لینک اعلان باید مسیر نسبی معتبر باشد.' };
    }

    const user = await resolveUserByExternalId(strapi, cleanExternalUserId);
    if (!user?.id) {
      return { status: 'user_not_found' };
    }

    const cleanEventKey = eventKey.trim();
    const smsKind = sms && typeof sms === 'object' ? sms.kind : null;
    const isNoorSms = smsKind === 'gift' || smsKind === 'refund';
    const smsGuardKey = isNoorSms ? `${user.id}:${cleanEventKey}` : null;

    let ownsSmsGuard = false;
    let smsDispatched = false;
    if (smsGuardKey && !inFlightNoorSmsKeys.has(smsGuardKey)) {
      inFlightNoorSmsKeys.add(smsGuardKey);
      ownsSmsGuard = true;
    }

    try {
      const { notification, created, hasExistingEvent } = await upsertNotificationCore(strapi, {
        userId: user.id,
        type,
        title: title.trim(),
        message: message.trim(),
        hint: hint ? String(hint).trim() : null,
        link: link ? String(link).trim() : '',
        rawId: rawId ? String(rawId).trim() : '',
        eventKey: cleanEventKey,
      });

      if (isNoorSms && ownsSmsGuard && created && !hasExistingEvent) {
        const logWarn = strapi.log?.warn?.bind(strapi.log) || console.warn;
        if (!user.phoneNumber) {
          logWarn(`[Notification Service] Noor SMS skipped for event ${cleanEventKey}: user ${cleanExternalUserId} has no phoneNumber.`);
        } else {
          smsDispatched = true;
          // ارسال غیرمسدودکننده پس از ثبت اعلان تا پاسخ HTTP به ByeMoney معطل SMS.ir نشود
          void Promise.resolve()
            .then(() =>
              smsService.sendNoorWalletCreditedSms(user.phoneNumber, {
                kind: smsKind,
                amountNoor: sms.amountNoor ?? null,
              })
            )
            .catch((smsErr) => {
              logWarn(`[Notification Service] Noor SMS failed for event ${cleanEventKey}: ${smsErr?.message || smsErr}`);
            })
            .finally(() => {
              inFlightNoorSmsKeys.delete(smsGuardKey);
            });
        }
      }

      return { status: 'ok', notification };
    } finally {
      if (ownsSmsGuard && !smsDispatched) {
        inFlightNoorSmsKeys.delete(smsGuardKey);
      }
    }
  },

  /**
   * ثبت اعلان تایید خرید سبد ByeMoney (فقط پس از commit تراکنش فراخوانی شود)
   */
  async notifyByeMoneyCartCommitted({ cartId, buyerExternalUserId, items = [] } = {}) {
    try {
      if (!cartId || !buyerExternalUserId) return null;
      const rawId = `cart:${String(cartId).trim().toLowerCase()}`;
      const eventKey = `${rawId}_confirmed`;
      const list = Array.isArray(items) ? items : [];
      const physicalItems = list.filter((item) => item?.type === 'product');
      const digitalItems = list.filter((item) => item?.type !== 'product');
      const firstTitle = list[0]?.title || list[0]?.name || null;

      let title = '';
      let message = '';
      let link = '';

      if (physicalItems.length === 0) {
        title = 'خرید شما با موفقیت ثبت شد 🎉';
        link = '/profile/purchases';
        if (firstTitle && list.length > 1) {
          message = `دسترسی به «${firstTitle}» و ${list.length - 1} مورد دیگر فعال شد.`;
        } else if (firstTitle) {
          message = `دسترسی شما به «${firstTitle}» فعال شد.`;
        } else {
          message = 'خرید شما تایید شد و دسترسی دوره‌هایتان فعال گردید.';
        }
      } else if (digitalItems.length === 0) {
        title = 'سفارش شما با موفقیت ثبت شد 🎉';
        link = `/profile/orders/${rawId}`;
        if (firstTitle && list.length > 1) {
          message = `سفارش «${firstTitle}» و ${list.length - 1} مورد دیگر تایید شد و در حال آماده‌سازی برای ارسال است.`;
        } else if (firstTitle) {
          message = `سفارش «${firstTitle}» تایید شد و در حال آماده‌سازی برای ارسال است.`;
        } else {
          message = 'سفارش شما تایید شد و در حال آماده‌سازی برای ارسال است.';
        }
      } else {
        title = 'سفارش شما با موفقیت ثبت شد 🎉';
        link = `/profile/orders/${rawId}`;
        message = 'دسترسی دوره‌های سفارش شما فعال شد و اقلام فیزیکی در حال آماده‌سازی برای ارسال هستند.';
      }

      return await this.upsertExternalNotification({
        externalUserId: buyerExternalUserId,
        type: 'confirmed',
        title,
        message,
        link,
        rawId,
        eventKey,
      });
    } catch (error) {
      console.error('[Notification Service notifyByeMoneyCartCommitted Error]:', error?.message || error);
      return null;
    }
  },

  /**
   * ثبت اعلان تایید خرید تکی دوره از وب‌هوک ByeMoney
   */
  async notifyByeMoneySinglePurchase({ purchaseId, buyerExternalUserId, title = null } = {}) {
    try {
      if (!purchaseId || !buyerExternalUserId) return null;
      const rawId = `purchase:${String(purchaseId).trim().toLowerCase()}`;
      const eventKey = `${rawId}_confirmed`;
      const notifTitle = 'خرید شما با موفقیت ثبت شد 🎉';
      const message = title
        ? `دسترسی شما به «${title}» فعال شد.`
        : 'خرید شما تایید شد و دسترسی به دوره فعال گردید.';

      return await this.upsertExternalNotification({
        externalUserId: buyerExternalUserId,
        type: 'confirmed',
        title: notifTitle,
        message,
        link: '/profile/purchases',
        rawId,
        eventKey,
      });
    } catch (error) {
      console.error('[Notification Service notifyByeMoneySinglePurchase Error]:', error?.message || error);
      return null;
    }
  },
}));
