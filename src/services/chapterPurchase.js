'use strict';

const { COURSE_UID, CHAPTER_TYPE } = require('./chapterCatalog');
const {
  USER_UID,
  acquireBuyerLock,
  acquireCourseLock,
  acquirePurchaseLock,
  mergeUserChapters,
} = require('./courseAccessService');
const LOG_UID = 'api::byemoney-purchase-log.byemoney-purchase-log';

function result(purchaseId, httpStatus, status, message) {
  return { httpStatus, response: { success: httpStatus === 200, purchaseId, status, message } };
}

async function confirmChapter(strapi, payload) {
  const rawPurchaseId = payload.purchaseId || payload.dealId;
  const rawBuyerId = payload.buyerExternalUserId || payload.strapiUserId;
  const rawChapterId = payload.item?.externalId;
  const rawParentId = payload.item?.parentExternalId;
  if (
    [rawPurchaseId, rawBuyerId, rawChapterId, rawParentId].some(
      (value) => typeof value !== 'string' || !value.trim(),
    )
  ) {
    return result(typeof rawPurchaseId === 'string' ? rawPurchaseId.trim() : '', 400, 'error', 'شناسهٔ خرید، خریدار، فصل و والد الزامی است.');
  }
  const purchaseId = rawPurchaseId.trim();
  const buyerId = rawBuyerId.trim();
  const chapterId = rawChapterId.trim();
  const parentId = rawParentId.trim();

  return strapi.db.transaction(async ({ trx }) => {
    // ترتیب قفل‌ها با commit سبد یکسان است تا وبهوک و سبد یکدیگر را متوقف نکنند.
    await acquireBuyerLock(trx, buyerId);
    await acquireCourseLock(trx, parentId);
    await acquirePurchaseLock(trx, purchaseId);
    const logs = strapi.db.query(LOG_UID);
    const existing = await logs.findOne({ where: { purchaseId } });
    if (existing) {
      const matches =
        existing.strapiUserId === buyerId &&
        existing.itemType === CHAPTER_TYPE &&
        existing.chapterExternalId === chapterId &&
        existing.parentExternalId === parentId;
      return matches
        ? result(purchaseId, 200, 'already_granted', 'دسترسی این فصل قبلاً ثبت شده است.')
        : result(purchaseId, 409, 'conflict', 'شناسهٔ خرید با قلم یا خریدار قبلی سازگار نیست.');
    }
    const users = strapi.db.query(USER_UID);
    const user = await users.findOne({ where: { documentId: buyerId } });
    if (!user) {
      return result(purchaseId, 404, 'error', 'خریدار یافت نشد.');
    }
    const query = strapi.db.query(COURSE_UID);
    // Unpublished draft chapters must never be used as the basis for granting access.
    const course = await query.findOne({
      where: {
        documentId: parentId,
        publishedAt: { $notNull: true },
        chapters: { integrationId: chapterId },
      },
      populate: ['chapters'],
    });
    const chapter = course?.chapters?.find((item) => item.integrationId === chapterId);
    if (!chapter) {
      return result(purchaseId, 404, 'error', 'فصل متعلق به والد اعلام‌شده یافت نشد.');
    }
    await mergeUserChapters(strapi, user, [chapter]);
    await logs.create({
      data: {
        purchaseId,
        strapiUserId: buyerId,
        courseId: parentId,
        itemType: CHAPTER_TYPE,
        chapterExternalId: chapterId,
        parentExternalId: parentId,
        status: 'processed',
      },
    });
    return result(purchaseId, 200, 'granted', 'دسترسی فصل ثبت شد.');
  });
}

module.exports = { confirmChapter };
