const { saveCartData } = require('../../src/services/cartDataSave');

function fixture() {
  let current = null;
  let tail = Promise.resolve();
  const lock = { where: () => lock, forUpdate: () => lock, select: async () => [] };
  const db = {
    metadata: { get: () => ({ tableName: 'users' }) },
    transaction: callback => {
      const run = tail.then(() => callback({ trx: () => lock }));
      tail = run.catch(() => {});
      return run;
    },
    query: () => ({ findOne: async () => ({ id: 7, cartData: current }), update: async ({ data }) => { current = data.cartData; } }),
  };
  return { db };
}
const payload = (revision, items, mutationId) => ({ revision, state: { items }, mutationId });
test('competing stale writes conflict; empty and replay retain monotonic revision', async () => {
  const strapi = fixture();
  const saved = await Promise.all([saveCartData(strapi, 7, payload(null, [{ id: 1 }], 'one')), saveCartData(strapi, 7, payload(null, [{ id: 2 }], 'two'))]);
  expect(saved.map(x => x.status)).toEqual([200, 409]);
  const cleared = await saveCartData(strapi, 7, payload(1, [], 'clear'));
  expect(cleared.cartData).toMatchObject({ revision: 2, state: { items: [] } });
  expect(await saveCartData(strapi, 7, payload(null, [{ id: 1 }], 'one'))).toEqual(cleared);
  expect((await saveCartData(strapi, 7, payload(1, [{ id: 2 }], 'stale'))).status).toBe(409);
  expect((await saveCartData(strapi, 7, null)).status).toBe(400);
});
