'use strict';

jest.mock('@strapi/strapi', () => ({
  factories: {
    createCoreController: (_uid, factory) => factory,
  },
}));

jest.mock('../../src/services/gatewayReviewCases', () => ({
  getOrCreateCase: jest.fn(),
  appendEvidence: jest.fn(),
  addHistory: jest.fn(),
}));

jest.mock('../../src/services/gatewayReviewRecovery', () => ({
  sendPendingReviewOpens: jest.fn(),
}));

const controllerFactory = require('../../src/api/gateway-payment-attempt/controllers/gateway-payment-attempt');

function createCtx(body = {}) {
  return {
    request: { body },
    status: 200,
    body: undefined,
    badRequest(msg) {
      this.status = 400;
      this.body = { error: msg || 'bad_request' };
      return this;
    },
    notFound(msg) {
      this.status = 404;
      this.body = { error: msg || 'not_found' };
      return this;
    },
  };
}

function matchesWhere(row, where) {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === '$and') {
      if (!cond.every((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === '$or') {
      if (!cond.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    const val = row[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('$ne' in cond && val === cond.$ne) return false;
      if ('$in' in cond && !cond.$in.includes(val)) return false;
      if ('$gt' in cond && (val == null || Date.parse(val) <= Date.parse(cond.$gt))) return false;
      if ('$lt' in cond) {
        if (val == null || Date.parse(val) >= Date.parse(cond.$lt)) return false;
      }
      continue;
    }
    if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function createStrapiMock(initialRows = []) {
  const rows = initialRows.map((r) => ({ ...r }));
  const queryApi = {
    async findOne({ where }) {
      const found = rows.find((r) => matchesWhere(r, where));
      return found ? { ...found } : null;
    },
    async update({ where, data }) {
      const idx = rows.findIndex((r) => matchesWhere(r, where));
      if (idx === -1) return null;
      rows[idx] = { ...rows[idx], ...data };
      return { ...rows[idx] };
    },
    async updateMany({ where, data }) {
      let count = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (matchesWhere(rows[i], where)) {
          rows[i] = { ...rows[i], ...data };
          count += 1;
        }
      }
      return { count };
    },
  };

  const strapi = {
    db: {
      query: () => queryApi,
      transaction: (fn) => fn({ trx: null }),
    },
    log: { error: jest.fn() },
  };
  return { strapi, rows };
}

describe('HOTFIX-GATEWAY-FIX-2 (H01): atomic token-claim & token-result', () => {
  test('two concurrent token-claim requests grant the lease to exactly one winner', async () => {
    const { strapi, rows } = createStrapiMock([
      { id: 1, resNum: 'RES-1', status: 'created', recoveryLeaseUntilUtc: null },
    ]);
    const ctrl = controllerFactory({ strapi });

    const ctx1 = createCtx({ resNum: 'RES-1' });
    const ctx2 = createCtx({ resNum: 'RES-1' });
    await Promise.all([ctrl.claimTokenIssue(ctx1), ctrl.claimTokenIssue(ctx2)]);

    const winners = [ctx1, ctx2].filter((c) => c.body?.claimed === true);
    const losers = [ctx1, ctx2].filter((c) => c.body?.claimed === false);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(winners[0].body.hadIssuedToken).toBe(false);
    expect(winners[0].body.leaseUntil).toBeTruthy();
    expect(losers[0].body.reason).toBe('in_flight');
    expect(rows[0].recoveryLeaseUntilUtc).toBe(winners[0].body.leaseUntil);
  });

  test('token-claim rejects attempts already in verifying/confirmed/financial_review/pending_sync', async () => {
    for (const status of ['verifying', 'confirmed', 'financial_review', 'pending_sync', 'review']) {
      const { strapi } = createStrapiMock([
        { id: 1, resNum: `RES-${status}`, status, recoveryLeaseUntilUtc: null },
      ]);
      const ctrl = controllerFactory({ strapi });
      const ctx = createCtx({ resNum: `RES-${status}` });
      await ctrl.claimTokenIssue(ctx);
      expect(ctx.status).toBe(200);
      expect(ctx.body.claimed).toBe(false);
      expect(ctx.body.reason).toBe('already_in_progress');
    }
  });

  test('expired token issue cannot be reclaimed', async () => {
    const { strapi } = createStrapiMock([
      { id: 1, resNum: 'RES-TOK', status: 'token_issued', recoveryLeaseUntilUtc: '2020-01-01T00:00:00.000Z' },
    ]);
    const ctrl = controllerFactory({ strapi });
    const ctx = createCtx({ resNum: 'RES-TOK' });
    await ctrl.claimTokenIssue(ctx);
    expect(ctx.body.claimed).toBe(false);
  });

  test.each(['created', 'token_issued'])('lost SEP response blocks another claim for %s but permits a receipt and a fresh payment', async status => {
    const { strapi, rows } = createStrapiMock([
      { id: 1, resNum: 'OLD', status },
      { id: 2, resNum: 'NEW', status: 'created' },
    ]);
    const ctrl = controllerFactory({ strapi });
    const first = createCtx({ resNum: 'OLD' });
    await ctrl.claimTokenIssue(first);
    expect(first.body.claimed).toBe(true);
    const leaseUntil = first.body.leaseUntil;
    await ctrl.completeTokenIssue(createCtx({ resNum: 'OLD', leaseUntil, result: 'release' }));
    expect(rows[0].recoveryLeaseUntilUtc).toBeNull();
    const retry = createCtx({ resNum: 'OLD' });
    await ctrl.claimTokenIssue(retry);
    expect(retry.body.claimed).toBe(false);
    const stale = createCtx({ resNum: 'OLD', leaseUntil, result: 'pending_sync' });
    await ctrl.completeTokenIssue(stale);
    expect(stale.status).toBe(409);
    const fresh = createCtx({ resNum: 'NEW' });
    await ctrl.claimTokenIssue(fresh);
    expect(fresh.body.claimed).toBe(true);
    const callback = createCtx({ resNum: 'OLD', refNum: 'BANK' });
    await ctrl.claim(callback);
    expect(callback.body.claimed).toBe(true);
    expect(rows[0].status).toBe('verifying');
  });

  test('a crashed issuer cannot retry after lease expiry even when another worker clears the lease', async () => {
    const { strapi, rows } = createStrapiMock([{ id: 1, resNum: 'CRASH', status: 'created' }]);
    const ctrl = controllerFactory({ strapi });
    const first = createCtx({ resNum: 'CRASH' });
    await ctrl.claimTokenIssue(first);
    expect(first.body.claimed).toBe(true);
    for (const lease of ['2020-01-01T00:00:00.000Z', null]) {
      rows[0].recoveryLeaseUntilUtc = lease;
      const retry = createCtx({ resNum: 'CRASH' });
      await ctrl.claimTokenIssue(retry);
      expect(retry.body.claimed).toBe(false);
    }
  });

  test('token-claim returns 404 when attempt does not exist', async () => {
    const { strapi } = createStrapiMock([]);
    const ctrl = controllerFactory({ strapi });
    const ctx = createCtx({ resNum: 'MISSING' });
    await ctrl.claimTokenIssue(ctx);
    expect(ctx.status).toBe(404);
    expect(ctx.body).toEqual({ claimed: false, reason: 'not_found' });
  });

  test('token-result transitions created -> token_issued and clears lease when lease matches', async () => {
    const { strapi, rows } = createStrapiMock([
      { id: 1, resNum: 'RES-OK', status: 'created', recoveryLeaseUntilUtc: null },
    ]);
    const ctrl = controllerFactory({ strapi });
    const claimCtx = createCtx({ resNum: 'RES-OK' });
    await ctrl.claimTokenIssue(claimCtx);

    const resCtx = createCtx({ resNum: 'RES-OK', leaseUntil: claimCtx.body.leaseUntil, result: 'token_issued' });
    await ctrl.completeTokenIssue(resCtx);
    expect(resCtx.status).toBe(200);
    expect(resCtx.body.updated).toBe(true);
    expect(resCtx.body.status).toBe('token_issued');
    expect(rows[0].status).toBe('token_issued');
    expect(rows[0].recoveryLeaseUntilUtc).toBeNull();
  });

  test('token-result does NOT overwrite confirmed/verifying status when callback races ahead', async () => {
    const { strapi, rows } = createStrapiMock([
      { id: 1, resNum: 'RES-RACE', status: 'created', recoveryLeaseUntilUtc: null },
    ]);
    const ctrl = controllerFactory({ strapi });
    const claimCtx = createCtx({ resNum: 'RES-RACE' });
    await ctrl.claimTokenIssue(claimCtx);

    // Simulate concurrent callback advancing attempt to confirmed
    rows[0].status = 'confirmed';
    rows[0].recoveryLeaseUntilUtc = null;

    const resCtx = createCtx({ resNum: 'RES-RACE', leaseUntil: claimCtx.body.leaseUntil, result: 'token_issued' });
    await ctrl.completeTokenIssue(resCtx);
    expect(resCtx.status).toBe(409);
    expect(resCtx.body.updated).toBe(false);
    expect(resCtx.body.reason).toBe('stale_lease_or_status');
    expect(rows[0].status).toBe('confirmed');
  });

  test('token-result failed/pending_sync never overwrites token_issued or confirmed', async () => {
    for (const status of ['token_issued', 'confirmed', 'verifying']) {
      const lease = '2099-01-01T00:00:00.000Z';
      const { strapi, rows } = createStrapiMock([
        { id: 1, resNum: `RES-${status}`, status, recoveryLeaseUntilUtc: lease },
      ]);
      const ctrl = controllerFactory({ strapi });
      const ctx = createCtx({ resNum: `RES-${status}`, leaseUntil: lease, result: 'failed', lastError: 'SEP_ERR' });
      await ctrl.completeTokenIssue(ctx);
      expect(ctx.status).toBe(409);
      expect(rows[0].status).toBe(status);
    }
  });

  test('token-result release clears only matching lease without changing status', async () => {
    const lease = '2099-01-01T00:00:00.000Z';
    const otherLease = '2099-01-01T00:05:00.000Z';
    const { strapi, rows } = createStrapiMock([
      { id: 1, resNum: 'RES-REL', status: 'token_issued', recoveryLeaseUntilUtc: otherLease },
    ]);
    const ctrl = controllerFactory({ strapi });

    const wrongCtx = createCtx({ resNum: 'RES-REL', leaseUntil: lease, result: 'release' });
    await ctrl.completeTokenIssue(wrongCtx);
    expect(wrongCtx.body).toEqual({ updated: true, released: false });
    expect(rows[0].recoveryLeaseUntilUtc).toBe(otherLease);
    expect(rows[0].status).toBe('token_issued');

    const okCtx = createCtx({ resNum: 'RES-REL', leaseUntil: otherLease, result: 'release' });
    await ctrl.completeTokenIssue(okCtx);
    expect(okCtx.body).toEqual({ updated: true, released: true });
    expect(rows[0].recoveryLeaseUntilUtc).toBeNull();
    expect(rows[0].status).toBe('token_issued');
  });

  test('paid callback invalidates an in-flight token reissue lease and prevents replay', async () => {
    const { strapi, rows } = createStrapiMock([{ id: 1, resNum: 'RACE', status: 'token_issued', refNum: null, recoveryLeaseUntilUtc: null }]);
    const ctrl = controllerFactory({ strapi });
    const issue = createCtx({ resNum: 'RACE' });
    await ctrl.claimTokenIssue(issue);
    const callback = createCtx({ resNum: 'RACE', refNum: 'BANK' });
    await ctrl.claim(callback);
    expect(callback.body.claimed).toBe(true);
    const result = createCtx({ resNum: 'RACE', leaseUntil: issue.body.leaseUntil, result: 'token_issued' });
    await ctrl.completeTokenIssue(result);
    expect(result.status).toBe(409);
    expect(rows[0]).toMatchObject({ status: 'verifying', refNum: 'BANK' });
  });

  test('expired matching lease cannot complete a token issue', async () => {
    const lease = '2020-01-01T00:00:00.000Z';
    const { strapi } = createStrapiMock([{ id: 1, resNum: 'OLD', status: 'created', recoveryLeaseUntilUtc: lease }]);
    const ctrl = controllerFactory({ strapi });
    const result = createCtx({ resNum: 'OLD', leaseUntil: lease, result: 'token_issued' });
    await ctrl.completeTokenIssue(result);
    expect(result.status).toBe(409);
  });

});
