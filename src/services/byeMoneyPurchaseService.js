'use strict';

const {
  acquireBuyerLock,
  acquireCourseLock,
  acquirePurchaseLock,
  grantFullCourseAccess,
  mergeUserChapters,
} = require('./courseAccessService');

/**
 * Validates the purchase confirmation payload.
 * Requires non-empty string values for purchaseId, strapiUserId, and courseId.
 *
 * @param {object} payload - The request body.
 * @returns {{ isValid: boolean, message?: string, sanitized?: { purchaseId: string, strapiUserId: string, courseId: string } }}
 */
function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      isValid: false,
      message: 'Missing or invalid request payload: body must be a JSON object',
    };
  }

  const purchaseId =
    typeof payload.purchaseId === 'string' && payload.purchaseId.trim()
      ? payload.purchaseId.trim()
      : typeof payload.dealId === 'string' && payload.dealId.trim()
      ? payload.dealId.trim()
      : '';

  const strapiUserId =
    typeof payload.buyerExternalUserId === 'string' && payload.buyerExternalUserId.trim()
      ? payload.buyerExternalUserId.trim()
      : typeof payload.strapiUserId === 'string' && payload.strapiUserId.trim()
      ? payload.strapiUserId.trim()
      : '';

  const courseId =
    typeof payload.courseId === 'string' && payload.courseId.trim()
      ? payload.courseId.trim()
      : payload.item && typeof payload.item.externalId === 'string' && payload.item.externalId.trim()
      ? payload.item.externalId.trim()
      : '';

  if (!purchaseId) {
    return {
      isValid: false,
      message: 'Field purchaseId is required (or dealId) and must be a non-empty string',
    };
  }

  if (!strapiUserId) {
    return {
      isValid: false,
      message: 'Field strapiUserId is required (or buyerExternalUserId) and must be a non-empty string',
    };
  }

  if (!courseId) {
    return {
      isValid: false,
      message: 'Field courseId is required (or item.externalId) and must be a non-empty string',
    };
  }

  return {
    isValid: true,
    sanitized: {
      purchaseId,
      strapiUserId,
      courseId,
    },
  };
}

/**
 * Detects whether an error represents a database unique-constraint or duplicate-entry violation.
 * Handles Postgres (23505), SQLite (SQLITE_CONSTRAINT), MySQL (ER_DUP_ENTRY / 1062),
 * Strapi / Objection ValidationError, and duplicate key message patterns.
 *
 * @param {any} err - The caught error.
 * @returns {boolean}
 */
function isUniqueConstraintError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const errno = Number(err.errno);
  if (code === '23505' || code === 'SQLITE_CONSTRAINT' || code === 'ER_DUP_ENTRY' || errno === 1062) {
    return true;
  }
  const message = String(err.message || '').toLowerCase();
  const name = String(err.name || '').toLowerCase();
  return (
    name.includes('unique') ||
    (name.includes('validationerror') && message.includes('unique')) ||
    message.includes('unique constraint') ||
    message.includes('duplicate key') ||
    message.includes('duplicate entry') ||
    message.includes('must be unique') ||
    message.includes('already exists')
  );
}

async function resolveLockKey(strapiObj, uid, rawId) {
  if (!/^\d+$/.test(rawId)) {
    return rawId;
  }
  const repo = strapiObj.db.query(uid);
  const byDocId = await repo.findOne({ where: { documentId: rawId }, select: ['documentId'] });
  if (byDocId?.documentId) {
    return byDocId.documentId;
  }
  const byNumericId = await repo.findOne({ where: { id: Number(rawId) }, select: ['documentId'] });
  return byNumericId?.documentId || rawId;
}

class UniquePurchaseLogRaceError extends Error {
  constructor(cause) {
    super(cause?.message || 'Unique constraint violation on purchase log');
    this.name = 'UniquePurchaseLogRaceError';
    this.cause = cause;
  }
}

function classifyExistingLog(existingLog, strapiUserId, courseId, purchaseId) {
  // Idempotent replay check: exact same user and course.
  // Never auto-restore access from the purchase log alone because manual admin revocations cannot be distinguished here.
  if (
    existingLog.strapiUserId === strapiUserId &&
    existingLog.courseId === courseId &&
    (!existingLog.itemType || existingLog.itemType === 'course')
  ) {
    return {
      httpStatus: 200,
      response: {
        success: true,
        purchaseId,
        status: 'already_granted',
        message: 'Purchase was already processed and access granted',
      },
    };
  }

  // Conflict check: same purchaseId with different user or course
  return {
    httpStatus: 409,
    response: {
      success: false,
      purchaseId,
      status: 'conflict',
      message: 'Conflict: purchaseId already exists with different strapiUserId or courseId',
    },
  };
}

/**
 * Confirms course purchase webhook idempotently and grants course access.
 *
 * @param {object} payload - Webhook JSON body.
 * @param {object} [options]
 * @param {object} [options.strapiInstance] - Injected Strapi instance for testing.
 * @returns {Promise<{ httpStatus: number, response: { success: boolean, purchaseId: string, status: string, message?: string } }>}
 */
async function confirmPurchase(payload, { strapiInstance } = {}) {
  const strapiObj = strapiInstance || global.strapi;

  if (['course_chapter', 'CourseChapter'].includes(payload?.item?.type)) {
    return require('./chapterPurchase').confirmChapter(strapiObj, payload);
  }
  if (payload?.item?.type != null && !['course', 'Course'].includes(payload.item.type)) {
    return {
      httpStatus: 400,
      response: {
        success: false,
        purchaseId: payload.purchaseId || payload.dealId || '',
        status: 'error',
        message: 'نوع قلم خرید معتبر نیست.',
      },
    };
  }

  // 1. Validate payload
  const validation = validatePayload(payload);
  if (!validation.isValid) {
    const rawPurchaseId =
      payload && typeof payload.purchaseId === 'string'
        ? payload.purchaseId.trim()
        : payload && typeof payload.dealId === 'string'
        ? payload.dealId.trim()
        : '';
    return {
      httpStatus: 400,
      response: {
        success: false,
        purchaseId: rawPurchaseId,
        status: 'error',
        message: validation.message,
      },
    };
  }

  const { purchaseId, strapiUserId, courseId } = validation.sanitized;

  const runInTransaction =
    typeof strapiObj.db?.transaction === 'function'
      ? (callback) => strapiObj.db.transaction(callback)
      : (callback) => callback({ trx: null });

  try {
    return await runInTransaction(async ({ trx }) => {
      // Resolve numeric IDs to canonical documentId lock keys only when a real advisory-lock trx is active.
      // Preserves exact original payload identifiers for log matching/storage and contract compatibility.
      const hasAdvisoryLocks = Boolean(trx && typeof trx.raw === 'function');
      const buyerLockKey = hasAdvisoryLocks
        ? await resolveLockKey(strapiObj, 'plugin::users-permissions.user', strapiUserId)
        : strapiUserId;
      const courseLockKey = hasAdvisoryLocks
        ? await resolveLockKey(strapiObj, 'api::course.course', courseId)
        : courseId;

      // Same advisory lock order as cart commit, chapterPurchase, and course publish (deadlock-free).
      await acquireBuyerLock(trx, buyerLockKey);
      await acquireCourseLock(trx, courseLockKey);
      await acquirePurchaseLock(trx, purchaseId);

      // 2. Look up an existing log entry by purchaseId for idempotency and conflict detection
      const existingLog = await strapiObj.db.query('api::byemoney-purchase-log.byemoney-purchase-log').findOne({
        where: { purchaseId },
      });

      if (existingLog) {
        return classifyExistingLog(existingLog, strapiUserId, courseId, purchaseId);
      }

      // 3. Look up user freshly inside locks (by documentId or numeric id)
      const user =
        (await strapiObj.db.query('plugin::users-permissions.user').findOne({
          where: { documentId: strapiUserId },
        })) ||
        (/^\d+$/.test(strapiUserId)
          ? await strapiObj.db.query('plugin::users-permissions.user').findOne({
              where: { id: Number(strapiUserId) },
            })
          : null);

      if (!user) {
        return {
          httpStatus: 404,
          response: {
            success: false,
            purchaseId,
            status: 'error',
            message: `User not found with strapiUserId: ${strapiUserId}`,
          },
        };
      }

      // 4. Grant access on ALL existing Draft and Published versions from the owning side
      // using partial `{ connect: [user.id] }` (no stale full-list overwrite, no redundant inverse write).
      const isNumericCourseId = /^\d+$/.test(courseId);
      const { versions, publishedVersion } = await grantFullCourseAccess(strapiObj, {
        userId: user.id,
        courseDocumentId: courseId,
        fallbackCourseId: isNumericCourseId ? Number(courseId) : null,
        populate: ['chapters'],
      });

      if (versions.length === 0) {
        return {
          httpStatus: 404,
          response: {
            success: false,
            purchaseId,
            status: 'error',
            message: `Course not found with courseId: ${courseId}`,
          },
        };
      }

      // 5. Merge enrolledChapters and enrolledChapterIntegrationIds ONLY from the Published version
      // so unpublished draft chapters are never used as the basis for granting access.
      if (publishedVersion && Array.isArray(publishedVersion.chapters) && publishedVersion.chapters.length > 0) {
        await mergeUserChapters(strapiObj, user, publishedVersion.chapters);
      }

      // 6. Record idempotency log entry in the same transaction
      try {
        await strapiObj.db.query('api::byemoney-purchase-log.byemoney-purchase-log').create({
          data: {
            purchaseId,
            strapiUserId,
            courseId,
            itemType: 'course',
            chapterExternalId: null,
            parentExternalId: null,
            status: 'processed',
          },
        });
      } catch (err) {
        // Narrow catch: only treat genuine DB unique-constraint violations as race conditions.
        // Always throw out of the transaction so PostgreSQL cleanly rolls back failed delivery artifacts
        // and no query ever executes on an aborted transaction (25P02).
        if (!isUniqueConstraintError(err)) {
          throw err;
        }
        throw new UniquePurchaseLogRaceError(err);
      }

      return {
        httpStatus: 200,
        response: {
          success: true,
          purchaseId,
          status: 'granted',
          message: 'Course access granted successfully',
        },
      };
    });
  } catch (err) {
    if (!(err instanceof UniquePurchaseLogRaceError)) {
      throw err;
    }

    // Executed AFTER the failed transaction has rolled back cleanly.
    const raceCheck = await strapiObj.db.query('api::byemoney-purchase-log.byemoney-purchase-log').findOne({
      where: { purchaseId },
    });

    if (raceCheck) {
      return classifyExistingLog(raceCheck, strapiUserId, courseId, purchaseId);
    }

    throw err.cause;
  }
}

module.exports = {
  validatePayload,
  confirmPurchase,
  isUniqueConstraintError,
};
