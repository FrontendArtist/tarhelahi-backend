'use strict';

const stock = require('./stockReservation');

const USER_UID = 'plugin::users-permissions.user';

function normalizeItemType(rawType) {
  if (rawType === 'course_chapter' || rawType === 'chapter') return 'chapter';
  if (rawType === 'course') return 'course';
  return 'product';
}

function normalizeRevision(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) return null;
  return num;
}

function normalizePositiveQuantity(value) {
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 1) return 1;
  return num;
}

function getCartDataItemExternalId(item) {
  if (!item || typeof item !== 'object') return null;
  const normType = normalizeItemType(item.type);
  if (normType === 'chapter') {
    const val = item.integrationId || item.externalCourseId || item.externalId;
    return val != null ? stock.normalizeExternalId(String(val)) : null;
  }
  if (normType === 'product') {
    const val = item.variantId || item.externalId || item.documentId || item.externalCourseId || item.id;
    return val != null ? stock.normalizeExternalId(String(val)) : null;
  }
  const val = item.documentId || item.externalCourseId || item.externalId || item.id;
  return val != null ? stock.normalizeExternalId(String(val)) : null;
}

function getCommittedItemKey(committedItem) {
  if (!committedItem || typeof committedItem !== 'object') return null;
  const normType = normalizeItemType(committedItem.type);
  const rawId = committedItem.externalId || committedItem.externalCourseId || committedItem.documentId || committedItem.id;
  if (rawId == null || rawId === '') return null;
  const normId = stock.normalizeExternalId(String(rawId));
  return normId ? `${normType}:${normId}` : null;
}

async function lockUserRowIfPossible(strapi, trx, buyerExternalUserId) {
  if (!trx || typeof trx !== 'function' || typeof strapi?.db?.metadata?.get !== 'function') {
    return;
  }
  const metadata = strapi.db.metadata.get(USER_UID);
  const tableName = metadata?.tableName;
  const docIdColumn = metadata?.attributes?.documentId?.columnName;
  if (!tableName || !docIdColumn) {
    return;
  }
  await trx(tableName)
    .where({ [docIdColumn]: buyerExternalUserId })
    .forUpdate()
    .select('id');
}

function pruneItemsByKey(currentItems, committedItems) {
  const committedKeys = new Set(
    committedItems.map(getCommittedItemKey).filter(Boolean),
  );
  if (committedKeys.size === 0) {
    return { remaining: currentItems, pruned: 0 };
  }
  const remaining = currentItems.filter((item) => {
    const normType = normalizeItemType(item?.type);
    const extId = getCartDataItemExternalId(item);
    if (!extId) return true;
    return !committedKeys.has(`${normType}:${extId}`);
  });
  return { remaining, pruned: currentItems.length - remaining.length };
}

function pruneItemsByQuantity(currentItems, committedItems) {
  const remainingByKey = new Map();
  for (const committed of committedItems) {
    const key = getCommittedItemKey(committed);
    if (!key) continue;
    const qty = normalizePositiveQuantity(committed?.quantity);
    remainingByKey.set(key, (remainingByKey.get(key) || 0) + qty);
  }
  if (remainingByKey.size === 0) {
    return { remaining: currentItems, pruned: 0 };
  }

  let pruned = 0;
  const remaining = [];
  for (const item of currentItems) {
    const normType = normalizeItemType(item?.type);
    const extId = getCartDataItemExternalId(item);
    if (!extId) {
      remaining.push(item);
      continue;
    }
    const key = `${normType}:${extId}`;
    const boughtQty = remainingByKey.get(key) || 0;
    if (boughtQty <= 0) {
      remaining.push(item);
      continue;
    }

    if (normType === 'product') {
      const currentQty = normalizePositiveQuantity(item?.quantity);
      if (currentQty > boughtQty) {
        remainingByKey.set(key, 0);
        remaining.push({ ...item, quantity: currentQty - boughtQty });
        pruned += 1;
      } else {
        remainingByKey.set(key, boughtQty - currentQty);
        pruned += 1;
      }
      continue;
    }

    // Digital items (course / chapter) have quantity 1.
    remainingByKey.set(key, Math.max(0, boughtQty - 1));
    pruned += 1;
  }

  return { remaining, pruned };
}

/**
 * Removes or decrements ONLY the items that were committed in the current order from `up_users.cartData`,
 * preserving any remaining items from other shipping origins, newly added items, and surplus quantities.
 *
 * Options:
 * - `trx`: active Knex transaction for row-level `FOR UPDATE` locking.
 * - `subtractQuantity`: when true, decrements product quantities instead of removing the whole line.
 * - `expectedRevision`: optional monotonic cart revision; skips pruning if current revision mismatches.
 */
async function pruneCommittedItemsFromUserCartData(strapi, buyerExternalUserId, committedItems, options = {}) {
  if (!strapi?.db?.query || !buyerExternalUserId || !Array.isArray(committedItems) || committedItems.length === 0) {
    return { pruned: 0 };
  }

  const { trx = null, subtractQuantity = false, expectedRevision = null } = options;

  try {
    await lockUserRowIfPossible(strapi, trx, buyerExternalUserId);

    const userRepo = strapi.db.query(USER_UID);
    const user = await userRepo.findOne({
      where: { documentId: buyerExternalUserId },
      select: ['id', 'cartData'],
    });

    if (!user?.cartData?.state || !Array.isArray(user.cartData.state.items)) {
      return { pruned: 0 };
    }

    const currentRevision = normalizeRevision(user.cartData.revision);
    if (expectedRevision !== null && expectedRevision !== undefined) {
      const targetRevision = normalizeRevision(expectedRevision);
      if (targetRevision === null || currentRevision === null || currentRevision !== targetRevision) {
        return { pruned: 0, skipped: 'revision_mismatch' };
      }
    }

    const currentItems = user.cartData.state.items;
    const { remaining, pruned } = subtractQuantity
      ? pruneItemsByQuantity(currentItems, committedItems)
      : pruneItemsByKey(currentItems, committedItems);

    if (pruned <= 0) {
      return { pruned: 0 };
    }

    const totalPrice = remaining.reduce(
      (sum, item) => sum + Number(item?.price || 0) * Math.max(1, Number(item?.quantity || 1)),
      0,
    );

    const nextRevision = (currentRevision ?? 0) + 1;
    const nextCartData = remaining.length === 0
      ? null
      : {
          ...user.cartData,
          state: {
            ...user.cartData.state,
            items: remaining,
            itemsCount: remaining.length,
            totalPrice,
          },
          revision: nextRevision,
          updatedAt: new Date().toISOString(),
        };

    await userRepo.update({
      where: { id: user.id },
      data: { cartData: nextCartData },
    });

    return {
      pruned,
      remainingCount: remaining.length,
      revision: nextCartData === null ? nextRevision : nextCartData.revision,
    };
  } catch (error) {
    strapi.log?.warn?.(
      `[cartDataPruner] Failed to prune cartData for user ${buyerExternalUserId}: ${error?.message || error}`,
    );
    return { pruned: 0 };
  }
}

module.exports = {
  normalizeItemType,
  normalizeRevision,
  getCartDataItemExternalId,
  getCommittedItemKey,
  pruneCommittedItemsFromUserCartData,
};
