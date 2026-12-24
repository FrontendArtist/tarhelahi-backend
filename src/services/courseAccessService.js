'use strict';

const COURSE_UID = 'api::course.course';
const USER_UID = 'plugin::users-permissions.user';

// Shared advisory lock keys across single purchase, cart commit, chapter purchase, and course publish.
const BUYER_LOCK = 1869767796;
const COURSE_LOCK = 1869767799;
const PURCHASE_LOCK = 1869767800;

async function acquireAdvisoryLock(trx, lockKey, identifier) {
  if (!trx || typeof trx.raw !== 'function' || identifier == null || identifier === '') {
    return;
  }
  await trx.raw('SELECT pg_advisory_xact_lock(?, hashtext(?))', [lockKey, String(identifier)]);
}

async function acquireBuyerLock(trx, buyerIdentifier) {
  await acquireAdvisoryLock(trx, BUYER_LOCK, buyerIdentifier);
}

async function acquireCourseLock(trx, courseDocumentId) {
  await acquireAdvisoryLock(trx, COURSE_LOCK, courseDocumentId);
}

async function acquirePurchaseLock(trx, purchaseId) {
  await acquireAdvisoryLock(trx, PURCHASE_LOCK, purchaseId);
}

/**
 * Loads all existing versions (Draft & Published) of a course by documentId.
 * Falls back to numeric id only when courseDocumentId yields no versions and fallbackCourseId is provided.
 */
async function findCourseVersions(strapi, { courseDocumentId = null, fallbackCourseId = null, populate = ['chapters'] } = {}) {
  const courseRepo = strapi.db.query(COURSE_UID);
  let versions = [];

  if (courseDocumentId && typeof courseRepo.findMany === 'function') {
    const found = await courseRepo.findMany({
      where: { documentId: courseDocumentId },
      populate,
    });
    if (Array.isArray(found) && found.length > 0) {
      versions = found;
    }
  }

  // Fallback for legacy numeric courseId lookup: resolve documentId first, then fetch all sibling versions.
  if (versions.length === 0 && fallbackCourseId != null && Number.isSafeInteger(Number(fallbackCourseId))) {
    const single = await courseRepo.findOne({
      where: { id: Number(fallbackCourseId) },
      populate,
    });
    if (single) {
      if (single.documentId && typeof courseRepo.findMany === 'function') {
        const siblings = await courseRepo.findMany({
          where: { documentId: single.documentId },
          populate,
        });
        versions = Array.isArray(siblings) && siblings.length > 0 ? siblings : [single];
      } else {
        versions = [single];
      }
    }
  }

  return versions;
}

/**
 * Grants full-course access to a user by connecting the user on the owning side
 * (`course.users_permissions_users`) for ALL existing Draft and Published versions of the course.
 *
 * Uses Strapi's partial `{ connect: [userId] }` so concurrent purchases never overwrite each other
 * and the shared join table automatically reflects the relation on both `course.users_permissions_users`
 * and `user.courses` without a redundant write from the inverse side.
 *
 * @returns {Promise<{ versions: Array, publishedVersion: object|null, primaryVersion: object|null }>}
 */
async function grantFullCourseAccess(
  strapi,
  { userId, courseDocumentId = null, fallbackCourseId = null, populate = ['chapters'] } = {},
) {
  const courseRepo = strapi.db.query(COURSE_UID);
  const versions = await findCourseVersions(strapi, { courseDocumentId, fallbackCourseId, populate });

  if (versions.length === 0) {
    return { versions: [], publishedVersion: null, primaryVersion: null };
  }

  const seenVersionIds = new Set();
  const orderedVersions = [...versions].sort((a, b) => Number(a.id) - Number(b.id));

  for (const version of orderedVersions) {
    const versionId = Number(version?.id);
    if (!versionId || seenVersionIds.has(versionId)) {
      continue;
    }
    seenVersionIds.add(versionId);
    await courseRepo.update({
      where: { id: versionId },
      data: {
        users_permissions_users: { connect: [userId] },
      },
    });
  }

  const publishedVersion = orderedVersions.find((v) => v.publishedAt != null) || null;
  const primaryVersion = publishedVersion || orderedVersions[0] || null;

  return { versions: orderedVersions, publishedVersion, primaryVersion };
}

/**
 * Merges numeric chapter IDs and lowercased integration UUIDs onto the user row
 * without touching the `courses` relation.
 */
async function mergeUserChapters(strapi, user, chapters) {
  if (!user || !Array.isArray(chapters) || chapters.length === 0) {
    return null;
  }

  const existingChapters = Array.isArray(user.enrolledChapters)
    ? user.enrolledChapters.map(Number).filter(Boolean)
    : [];
  const newChapterIds = chapters
    .map((ch) => (typeof ch === 'object' && ch !== null ? Number(ch.id) : Number(ch)))
    .filter(Boolean);
  const mergedChapters = [...new Set([...existingChapters, ...newChapterIds])];

  const existingUuids = Array.isArray(user.enrolledChapterIntegrationIds)
    ? user.enrolledChapterIntegrationIds.map((id) => String(id).trim().toLowerCase()).filter(Boolean)
    : [];
  const newUuids = chapters
    .map((ch) => (ch && ch.integrationId ? String(ch.integrationId).trim().toLowerCase() : ''))
    .filter(Boolean);
  const mergedUuids = [...new Set([...existingUuids, ...newUuids])];

  const updateData = {};
  const chaptersChanged =
    mergedChapters.length !== existingChapters.length ||
    newChapterIds.some((id) => !existingChapters.includes(id));
  const uuidsChanged =
    (newUuids.length > 0 || existingUuids.length > 0) &&
    (mergedUuids.length !== existingUuids.length ||
      newUuids.some((id) => !existingUuids.includes(id)));

  if (chaptersChanged) {
    updateData.enrolledChapters = mergedChapters;
  }
  if (uuidsChanged) {
    updateData.enrolledChapterIntegrationIds = mergedUuids;
  }

  if (Object.keys(updateData).length === 0) {
    return null;
  }

  await strapi.db.query(USER_UID).update({
    where: { id: user.id },
    data: updateData,
  });

  return updateData;
}

module.exports = {
  COURSE_UID,
  USER_UID,
  BUYER_LOCK,
  COURSE_LOCK,
  PURCHASE_LOCK,
  acquireBuyerLock,
  acquireCourseLock,
  acquirePurchaseLock,
  findCourseVersions,
  grantFullCourseAccess,
  mergeUserChapters,
};
