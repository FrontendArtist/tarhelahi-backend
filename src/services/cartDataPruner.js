'use strict';

const stock = require('./stockReservation');

function normalizeItemType(rawType) {
  if (rawType === 'course_chapter' || rawType === 'chapter') return 'chapter';
  if (rawType === 'course') return 'course';
  return 'product';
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

/**
 * Removes ONLY the items that were committed in the current order from `up_users.cartData`,
 * preserving any remaining items from other shipping origins or digital items.
 */
async function pruneCommittedItemsFromUserCartData(strapi, buyerExternalUserId, committedItems) {
  if (!strapi?.db?.query || !buyerExternalUserId || !Array.isArray(committedItems) || committedItems.length === 0) {
    return { pruned: 0 };
  }

  try {
    const userRepo = strapi.db.query('plugin::users-permissions.user');
    const user = await userRepo.findOne({
      where: { documentId: buyerExternalUserId },
      select: ['id', 'cartData'],
    });

    if (!user?.cartData?.state || !Array.isArray(user.cartData.state.items)) {
      return { pruned: 0 };
    }

    const committedKeys = new Set(
      committedItems.map(getCommittedItemKey).filter(Boolean),
    );
    if (committedKeys.size === 0) {
      return { pruned: 0 };
    }

    const currentItems = user.cartData.state.items;
    const remaining = currentItems.filter((item) => {
      const normType = normalizeItemType(item?.type);
      const extId = getCartDataItemExternalId(item);
      if (!extId) return true;
      return !committedKeys.has(`${normType}:${extId}`);
    });

    const pruned = currentItems.length - remaining.length;
    if (pruned <= 0) {
      return { pruned: 0 };
    }

    const totalPrice = remaining.reduce(
      (sum, item) => sum + Number(item?.price || 0) * Math.max(1, Number(item?.quantity || 1)),
      0,
    );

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
          updatedAt: new Date().toISOString(),
        };

    await userRepo.update({
      where: { id: user.id },
      data: { cartData: nextCartData },
    });

    return { pruned, remainingCount: remaining.length };
  } catch (error) {
    strapi.log?.warn?.(
      `[cartDataPruner] Failed to prune cartData for user ${buyerExternalUserId}: ${error?.message || error}`,
    );
    return { pruned: 0 };
  }
}

module.exports = {
  normalizeItemType,
  getCartDataItemExternalId,
  getCommittedItemKey,
  pruneCommittedItemsFromUserCartData,
};
