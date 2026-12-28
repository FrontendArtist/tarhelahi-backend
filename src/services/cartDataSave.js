'use strict';

const { normalizeRevision } = require('./cartDataPruner');
const USER_UID = 'plugin::users-permissions.user';

// The caller supplies the revision it actually read, not the next revision.
async function saveCartData(strapi, id, cartData) {
  const expected = cartData?.revision;
  if (!cartData || !Array.isArray(cartData.state?.items) ||
      !(expected === null || (Number.isSafeInteger(expected) && expected >= 0))) {
    return { status: 400 };
  }
  return strapi.db.transaction(async ({ trx }) => {
    const table = strapi.db.metadata.get(USER_UID).tableName;
    await trx(table).where({ id }).forUpdate().select('id');
    const repo = strapi.db.query(USER_UID);
    const user = await repo.findOne({ where: { id }, select: ['id', 'cartData'] });
    if (!user) return { status: 404 };
    const revision = normalizeRevision(user.cartData?.revision);
    const mutationId = typeof cartData.mutationId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(cartData.mutationId) ? cartData.mutationId : null;
    const receipts = Array.isArray(user.cartData?.mutationReceipts) ? user.cartData.mutationReceipts : [];
    if (mutationId && receipts.includes(mutationId)) return { status: 200, cartData: user.cartData };
    if (revision !== expected) return { status: 409, cartData: user.cartData ?? null };
    const next = { state: cartData.state, version: cartData.version, revision: (revision ?? 0) + 1,
      mutationReceipts: mutationId ? [...receipts, mutationId].slice(-64) : receipts, updatedAt: new Date().toISOString() };
    await repo.update({ where: { id }, data: { cartData: next } });
    return { status: 200, cartData: next };
  });
}
module.exports = { saveCartData };
