'use strict';

const smsService = require('../../../services/smsService');
const phoneUtils = require('../../../utils/phoneUtils');
const { toCode } = require('../../../services/financialEnums');
const {
  acquireBuyerLock,
  acquireCourseLock,
  grantFullCourseAccess,
} = require('../../../services/courseAccessService');

const CONFIRMED_ORDER_STATUSES = ['paid', 'confirmed', 'processing', 'shipped', 'delivered'];

function isOrderConfirmedOrPaid(order) {
  const normalizedOrderStatus = toCode('api::order.order', 'orderStatus', order?.orderStatus);
  const normalizedPaymentStatus = toCode('api::order.order', 'paymentStatus', order?.paymentStatus);
  const orderStatusPaid =
    typeof normalizedOrderStatus === 'string' &&
    CONFIRMED_ORDER_STATUSES.includes(normalizedOrderStatus.trim().toLowerCase());
  const paymentStatusPaid =
    typeof normalizedPaymentStatus === 'string' &&
    normalizedPaymentStatus.trim().toLowerCase() === 'paid';
  return orderStatusPaid || paymentStatusPaid;
}

function createDeliveryError(deliveryCode, message, status = 500, details = undefined) {
  const err = new Error(message);
  err.deliveryCode = deliveryCode;
  err.code = deliveryCode;
  err.status = status;
  err.isCourseAccessDeliveryError = true;
  if (details !== undefined) {
    err.details = details;
  }
  return err;
}

function tagDeliveryError(error) {
  const err = error instanceof Error ? error : new Error(String(error || 'Course access delivery failed'));
  if (!err.deliveryCode) {
    err.deliveryCode = 'COURSE_ACCESS_DELIVERY_FAILED';
  }
  if (!err.status) {
    err.status = 500;
  }
  err.isCourseAccessDeliveryError = true;
  return err;
}

async function loadOrderForSync(strapiObj, orderIdentifier) {
  if (!orderIdentifier) return null;

  let order = null;
  const isNumeric =
    typeof orderIdentifier === 'number' ||
    (typeof orderIdentifier === 'string' && /^\d+$/.test(orderIdentifier));

  // 1. Load order (try strapi.documents first if string documentId, then numeric id, then db.query)
  if (typeof strapiObj.documents === 'function' && typeof orderIdentifier === 'string' && !/^\d+$/.test(orderIdentifier)) {
    order = await strapiObj.documents('api::order.order').findOne({
      documentId: orderIdentifier,
      populate: ['user', 'items'],
    });
  }

  if (!order && isNumeric) {
    order = await strapiObj.db.query('api::order.order').findOne({
      where: { id: Number(orderIdentifier) },
      populate: ['user', 'items'],
    });
  }

  if (!order) {
    const orders = await strapiObj.db.query('api::order.order').findMany({
      where: { document_id: String(orderIdentifier) },
      populate: ['user', 'items'],
      orderBy: { id: 'asc' },
    });
    order = orders?.[0] || null;
  }

  return order;
}

async function resolveTargetCourses(strapiObj, items) {
  const courseIdsToConnect = new Set();
  const chapterIdsToConnect = new Set();
  const chapterIntegrationIdsToConnect = new Set();
  const coursesToCheck = new Map();
  const courseLockKeys = new Set();

  for (const item of items) {
    // اسلاگ یک محصول نباید به‌اشتباه دسترسی دورهٔ هم‌نام را ایجاد کند.
    if (item.__component !== 'order.course-order-item') continue;

    // Chapter purchase
    if (item.chapterId || item.chapterIntegrationId) {
      if (item.chapterId) {
        chapterIdsToConnect.add(Number(item.chapterId));
      }
      if (item.chapterIntegrationId) {
        chapterIntegrationIdsToConnect.add(String(item.chapterIntegrationId).toLowerCase());
      }

      const itemCourseDocId =
        typeof item.courseDocumentId === 'string' && item.courseDocumentId.trim()
          ? item.courseDocumentId.trim()
          : null;

      if (itemCourseDocId) {
        const parents = await strapiObj.db.query('api::course.course').findMany({
          where: { documentId: itemCourseDocId },
        });
        const parentCourse =
          (Array.isArray(parents) &&
            (parents.find((c) => c?.publishedAt != null || c?.published_at != null) || parents[0])) ||
          (await strapiObj.db.query('api::course.course').findOne({
            where: { documentId: itemCourseDocId },
          }));
        if (parentCourse) {
          coursesToCheck.set(parentCourse.id, parentCourse);
          courseLockKeys.add(String(parentCourse.documentId || parentCourse.id));
        }
      } else if (item.courseId) {
        const cId = Number(item.courseId);
        if (cId && !coursesToCheck.has(cId)) {
          const parentCourse = await strapiObj.db.query('api::course.course').findOne({
            where: { id: cId },
          });
          if (parentCourse) {
            coursesToCheck.set(cId, parentCourse);
            courseLockKeys.add(String(parentCourse.documentId || parentCourse.id));
          }
        }
      }
    } else if (
      (typeof item.courseDocumentId === 'string' && item.courseDocumentId.trim()) ||
      item.courseId ||
      item.slug
    ) {
      // Full course purchase
      let targetCourse = null;

      const itemCourseDocId =
        typeof item.courseDocumentId === 'string' && item.courseDocumentId.trim()
          ? item.courseDocumentId.trim()
          : null;

      if (itemCourseDocId) {
        const courses = await strapiObj.db.query('api::course.course').findMany({
          where: { documentId: itemCourseDocId },
        });
        targetCourse =
          (Array.isArray(courses) &&
            (courses.find((c) => c?.publishedAt != null || c?.published_at != null) || courses[0])) ||
          null;

        if (!targetCourse) {
          targetCourse = await strapiObj.db.query('api::course.course').findOne({
            where: { documentId: itemCourseDocId },
          });
        }
      }

      if (!targetCourse && item.courseId && (typeof item.courseId === 'number' || /^\d+$/.test(String(item.courseId)))) {
        const courses = await strapiObj.db.query('api::course.course').findMany({
          where: {
            $or: [{ id: Number(item.courseId) }],
            published_at: { $notNull: true },
          },
        });
        targetCourse = courses?.[0] || null;

        if (!targetCourse) {
          targetCourse = await strapiObj.db.query('api::course.course').findOne({
            where: { id: Number(item.courseId) },
          });
        }
      }

      if (!targetCourse && item.slug) {
        const cleanSlug = item.slug.includes('-chapter-')
          ? item.slug.split('-chapter-')[0]
          : item.slug;
        const courses = await strapiObj.db.query('api::course.course').findMany({
          where: {
            slug: cleanSlug,
            published_at: { $notNull: true },
          },
        });
        targetCourse = courses?.[0] || null;

        if (!targetCourse) {
          targetCourse = await strapiObj.db.query('api::course.course').findOne({
            where: { slug: cleanSlug },
          });
        }
      }

      if (targetCourse && targetCourse.id) {
        courseIdsToConnect.add(targetCourse.id);
        coursesToCheck.set(targetCourse.id, targetCourse);
        courseLockKeys.add(String(targetCourse.documentId || targetCourse.id));
      } else {
        throw createDeliveryError(
          'COURSE_NOT_FOUND',
          'دورهٔ هدف برای تحویل سفارش یافت نشد.',
          404,
          {
            courseDocumentId: itemCourseDocId,
            courseId: item.courseId || null,
            slug: item.slug || null,
          },
        );
      }
    } else {
      throw createDeliveryError(
        'INVALID_COURSE_ITEM',
        'آیتم دوره در سفارش نامعتبر است و شناسهٔ دوره یا فصل ندارد.',
        422,
      );
    }
  }

  return {
    courseIdsToConnect,
    chapterIdsToConnect,
    chapterIntegrationIdsToConnect,
    coursesToCheck,
    courseLockKeys: Array.from(courseLockKeys).sort(),
  };
}

/**
 * بررسی و ارسال پیامک اطلاع‌رسانی لینک تلگرام به کاربر
 */
async function sendTelegramSmsForEnrolledCourses(strapiObj, order, user, coursesMap) {
  try {
    const rawPhone = order.phone || user?.phoneNumber || (order.user && order.user.phoneNumber);
    const cleanPhone = phoneUtils.standardizePhoneNumber(rawPhone);

    if (!cleanPhone) {
      console.warn(`[Order Lifecycle] ⚠️ Cannot send Telegram SMS for order ${order.id}: no valid phone number found.`);
      return;
    }

    if (phoneUtils.isTestPhoneNumber(rawPhone)) {
      console.log(`[Order Lifecycle] ℹ️ Test phone number detected (${rawPhone}), skipping real SMS.`);
      return;
    }

    let notesUpdated = false;
    let currentNotes = order.notes || '';
    if (order.id && typeof strapiObj?.db?.query === 'function') {
      const freshOrder = await strapiObj.db.query('api::order.order').findOne({
        where: { id: order.id },
        select: ['id', 'notes'],
      });
      if (freshOrder && typeof freshOrder.notes === 'string') {
        currentNotes = freshOrder.notes;
      }
    }

    const newlySentTags = [];
    for (const [courseId, course] of coursesMap.entries()) {
      const telegramLink = (course.telegramLink || course.telegram_link || '').trim();
      if (!telegramLink) {
        continue;
      }

      const sentTag = `[TELEGRAM_SMS_SENT:${courseId}]`;
      if (currentNotes.includes(sentTag)) {
        console.log(`[Order Lifecycle] Telegram SMS already sent for course ${courseId} on order ${order.id}. Skipping.`);
        continue;
      }

      try {
        console.log(`[Order Lifecycle] 🚀 Sending Telegram group SMS to ${cleanPhone} for course "${course.title}" (${course.slug})...`);
        await smsService.sendCourseTelegramLinkSms(cleanPhone, {
          courseTitle: course.title,
          courseSlug: course.slug,
          telegramLink: telegramLink,
        });

        currentNotes = currentNotes ? `${currentNotes}\n${sentTag}` : sentTag;
        newlySentTags.push(sentTag);
        notesUpdated = true;
        console.log(`[Order Lifecycle] ✅ Telegram group SMS sent successfully to ${cleanPhone} for course ${courseId}`);
      } catch (smsError) {
        console.error(`[Order Lifecycle] ❌ Failed to send Telegram SMS for course ${courseId}:`, smsError.message);
      }
    }

    if (notesUpdated) {
      const { managedOrder } = require('../../../services/physicalStockMiddleware');
      const persistNotes = async () => {
        const latestOrder = await strapiObj.db.query('api::order.order').findOne({
          where: { id: order.id },
          select: ['id', 'notes'],
        });
        let mergedNotes = typeof latestOrder?.notes === 'string' ? latestOrder.notes : currentNotes;
        for (const tag of newlySentTags) {
          if (!mergedNotes.includes(tag)) {
            mergedNotes = mergedNotes ? `${mergedNotes}\n${tag}` : tag;
          }
        }
        order.notes = mergedNotes;
        await strapiObj.db.query('api::order.order').update({
          where: { id: order.id },
          data: { notes: mergedNotes },
        });
      };

      if (managedOrder && typeof managedOrder.run === 'function') {
        await managedOrder.run(true, persistNotes);
      } else {
        await persistNotes();
      }
    }
  } catch (error) {
    console.error('[Order Lifecycle sendTelegramSmsForEnrolledCourses Error]:', error.message || error);
  }
}

async function syncUserPurchases(orderIdentifier, { strapiInstance } = {}) {
  const strapiObj = strapiInstance || global.strapi;
  if (!orderIdentifier) {
    return { found: false, isPaid: false, coursesConnected: 0, chaptersMerged: false };
  }

  const order = await loadOrderForSync(strapiObj, orderIdentifier);
  if (!order) {
    return { found: false, isPaid: false, coursesConnected: 0, chaptersMerged: false };
  }

  if (!isOrderConfirmedOrPaid(order)) {
    return {
      found: true,
      isPaid: false,
      orderId: order.id,
      documentId: order.documentId || null,
      coursesConnected: 0,
      chaptersMerged: false,
    };
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const hasCourseOrChapterItems = items.some(
    (item) => item && item.__component === 'order.course-order-item',
  );
  if (!hasCourseOrChapterItems) {
    return {
      found: true,
      isPaid: true,
      orderId: order.id,
      documentId: order.documentId || null,
      userId: order.user?.id || null,
      coursesConnected: 0,
      chaptersMerged: false,
    };
  }

  const userId = order.user?.id;
  if (!userId) {
    throw createDeliveryError(
      'ORDER_USER_NOT_FOUND',
      'کاربر مرتبط با این سفارش یافت نشد.',
      422,
      { orderId: order.id, documentId: order.documentId || null },
    );
  }

  const wasInTransaction =
    typeof strapiObj.db.inTransaction === 'function' ? Boolean(strapiObj.db.inTransaction()) : false;
  const runInTransaction =
    typeof strapiObj.db.transaction === 'function'
      ? (callback) => strapiObj.db.transaction(callback)
      : (callback) => callback({ trx: null });

  let user = null;
  let coursesToCheck = new Map();
  let coursesConnected = 0;
  let chaptersMerged = false;
  let smsScheduled = false;
  let smsPromise = null;

  const scheduleTelegramSms = () => {
    if (smsScheduled || !user || coursesToCheck.size === 0) {
      return;
    }
    smsScheduled = true;
    smsPromise = sendTelegramSmsForEnrolledCourses(strapiObj, order, user, coursesToCheck).catch((err) => {
      console.error('[Order Lifecycle SMS Error]:', err?.message || err);
    });
  };

  try {
    await runInTransaction(async (txCtx = {}) => {
      const { trx, onCommit } = txCtx;

      // Resolve buyer and target courses first so locks use canonical documentId keys.
      const resolved = await resolveTargetCourses(strapiObj, items);
      coursesToCheck = resolved.coursesToCheck;

      const userForLock = await strapiObj.db.query('plugin::users-permissions.user').findOne({
        where: { id: userId },
      });
      if (!userForLock) {
        throw createDeliveryError(
          'ORDER_USER_NOT_FOUND',
          'کاربر مرتبط با این سفارش یافت نشد.',
          422,
          { orderId: order.id, userId },
        );
      }

      const buyerLockKey = userForLock.documentId || String(userId);

      // Lock order: (outer ORDER_LOCK if in middleware) -> BUYER_LOCK -> sorted COURSE_LOCK(s).
      // Matches confirmPurchase, confirmChapter, and cart commit lock hierarchy (deadlock-free).
      await acquireBuyerLock(trx, buyerLockKey);
      for (const courseLockKey of resolved.courseLockKeys) {
        await acquireCourseLock(trx, courseLockKey);
      }

      if (trx && typeof trx === 'function') {
        const userMeta = strapiObj.db.metadata?.get?.('plugin::users-permissions.user');
        const tableName = userMeta?.tableName || 'up_users';
        await trx(tableName).where({ id: userId }).forUpdate().select('id');
      }

      user = await strapiObj.db.query('plugin::users-permissions.user').findOne({
        where: { id: userId },
      });
      if (!user) {
        throw createDeliveryError(
          'ORDER_USER_NOT_FOUND',
          'کاربر مرتبط با این سفارش در حین تحویل یافت نشد یا حذف شده است.',
          422,
          { orderId: order.id, userId },
        );
      }

      // Sync courses relation atomically via connect on ALL Draft & Published versions.
      const courseChapterIds = new Set(resolved.chapterIdsToConnect);
      const courseChapterUuids = new Set(resolved.chapterIntegrationIdsToConnect);

      if (resolved.courseIdsToConnect.size > 0) {
        for (const courseId of resolved.courseIdsToConnect) {
          const target = coursesToCheck.get(courseId);
          const grantResult = await grantFullCourseAccess(strapiObj, {
            userId,
            courseDocumentId: target?.documentId || null,
            fallbackCourseId: courseId,
            populate: ['chapters'],
          });
          if (!grantResult || !Array.isArray(grantResult.versions) || grantResult.versions.length === 0) {
            throw createDeliveryError(
              'COURSE_NOT_FOUND',
              'دورهٔ هدف در حین تحویل سفارش یافت نشد یا حذف شده است.',
              404,
              { courseId, documentId: target?.documentId || null },
            );
          }
          coursesConnected += 1;

          // Only merge chapters from the Published version (fallback to single unversioned mock row without publishedAt field).
          const chapterSource =
            grantResult?.publishedVersion ||
            (grantResult?.versions?.length === 1 && !('publishedAt' in grantResult.versions[0])
              ? grantResult.versions[0]
              : null);
          if (Array.isArray(chapterSource?.chapters)) {
            for (const ch of chapterSource.chapters) {
              if (ch?.id) courseChapterIds.add(Number(ch.id));
              if (ch?.integrationId) courseChapterUuids.add(String(ch.integrationId).toLowerCase());
            }
          }
        }
        console.log(
          `[Order Lifecycle] ✅ Connected courses [${Array.from(resolved.courseIdsToConnect)}] to user ${userId} from Course (Owner) side`,
        );
      }

      // Sync enrolledChapters and enrolledChapterIntegrationIds JSON fields inside the same transaction.
      if (courseChapterIds.size > 0 || courseChapterUuids.size > 0) {
        const existingChapters = Array.isArray(user.enrolledChapters)
          ? user.enrolledChapters.map(Number).filter(Boolean)
          : [];
        const newChapterIds = Array.from(courseChapterIds);
        const mergedChapters = [...new Set([...existingChapters, ...newChapterIds])];

        const existingUuids = Array.isArray(user.enrolledChapterIntegrationIds)
          ? user.enrolledChapterIntegrationIds.map((id) => String(id).toLowerCase())
          : [];
        const newUuids = Array.from(courseChapterUuids);
        const mergedUuids = [...new Set([...existingUuids, ...newUuids])];

        await strapiObj.db.query('plugin::users-permissions.user').update({
          where: { id: userId },
          data: {
            enrolledChapters: mergedChapters,
            enrolledChapterIntegrationIds: mergedUuids,
          },
        });

        chaptersMerged = true;
        console.log(
          `[Order Lifecycle] ✅ Connected chapters [${mergedChapters}] and UUIDs [${mergedUuids}] to user ${userId}`,
        );
      }

      // Register Telegram SMS strictly after the outermost transaction commits.
      // When nested inside physicalStockMiddleware's outer transaction, Strapi propagates
      // onCommit callbacks to the outer transaction so rollbacks never send SMS.
      if (typeof onCommit === 'function') {
        onCommit(scheduleTelegramSms);
      }
    });
  } catch (error) {
    console.error('[Order Lifecycle Error]:', error?.message || error);
    throw tagDeliveryError(error);
  }

  console.log(`[Order Lifecycle] ✅ Synced user ${userId} purchases successfully`);

  if (smsPromise) {
    await smsPromise;
  } else if (!smsScheduled && !wasInTransaction && user && coursesToCheck.size > 0) {
    // Fallback for lightweight mocks whose db.transaction does not provide onCommit.
    scheduleTelegramSms();
    if (smsPromise) {
      await smsPromise;
    }
  }

  return {
    found: true,
    isPaid: true,
    orderId: order.id,
    documentId: order.documentId || null,
    userId,
    coursesConnected,
    chaptersMerged,
  };
}

module.exports = {
  syncUserPurchases,
  isOrderConfirmedOrPaid,
  sendTelegramSmsForEnrolledCourses,
};
