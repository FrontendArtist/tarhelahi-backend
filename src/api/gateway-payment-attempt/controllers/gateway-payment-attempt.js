'use strict';

const { createCoreController } = require('@strapi/strapi').factories;
const { createHash } = require('node:crypto');
const EVENT_UID = 'api::gateway-payment-event.gateway-payment-event';
const ATTEMPT_UID = 'api::gateway-payment-attempt.gateway-payment-attempt';
const { toCode } = require('../../../services/financialEnums');
const { getOrCreateCase, appendEvidence, addHistory } = require('../../../services/gatewayReviewCases');
const { sendPendingReviewOpens } = require('../../../services/gatewayReviewRecovery');

const CALLBACK_STATUSES = ['created', 'token_issued', 'failed', 'cancelled'];
const CLAIMABLE_TOKEN_STATUSES = ['created', 'token_issued'];
const TOKEN_UNRESOLVED = 'TOKEN_ISSUE_UNRESOLVED';
const POST_TOKEN_STATUSES = [
  'verifying',
  'verified',
  'confirmed',
  'reverse_required',
  'reversed',
  'review',
  'financial_review',
  'pending_sync',
];
const TOKEN_ISSUE_LEASE_MS = 2 * 60_000;
const ALLOWED_TOKEN_RESULTS = new Set(['token_issued', 'failed', 'pending_sync', 'release']);

function normalizeAttemptStatus(attempt) {
  return toCode(ATTEMPT_UID, 'status', attempt?.status);
}

function sameLease(left, right) {
  if (!left || !right) return false;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) return leftMs === rightMs;
  return String(left) === String(right);
}

function ignoreClientTokenTimes(ctx) {
  const data = ctx.request?.body?.data || ctx.request?.body;
  if (!data || typeof data !== 'object') return;
  delete data.tokenIssuedAtUtc;
  delete data.tokenExpiresAtUtc;
}

function resultBody(event) {
  return {
    clientReferenceCode: event.resNum,
    gateway: 'SEP',
    eventId: event.eventId,
    kind: event.kind,
    bankTransactionId: event.bankTransactionId || null,
    bankReferenceNumber: event.bankReferenceNumber || null,
    bankResultCode: event.bankResultCode || null,
    originalAmountRial: event.originalAmountRial == null ? null : Number(event.originalAmountRial),
    affectiveAmountRial: event.affectiveAmountRial == null ? null : Number(event.affectiveAmountRial),
    occurredAtUtc: new Date(event.occurredAtUtc).toISOString(),
  };
}

async function recordConflictEvidence(strapi, attempt, input) {
  const { reviewCase } = await getOrCreateCase(strapi, attempt, 'BANK_CONFLICT', { eventId: input.eventId, stage: input.stage });
  const eventId = `conflict:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`;
  await appendEvidence(strapi, attempt, { ...input, eventId, occurredAtUtc: new Date().toISOString() }, 'event_conflict', reviewCase);
  try {
    await sendPendingReviewOpens(strapi);
  } catch (err) {
    strapi.log?.error?.(`Failed to send review case to ByeMoney immediately: ${err.message}`);
  }
}

module.exports = createCoreController('api::gateway-payment-attempt.gateway-payment-attempt', ({ strapi }) => ({
  async create(ctx) {
    ignoreClientTokenTimes(ctx);
    return super.create(ctx);
  },
  async update(ctx) {
    ignoreClientTokenTimes(ctx);
    return super.update(ctx);
  },
  async claim(ctx) {
    const resNum = String(ctx.request.body?.resNum || '');
    if (!resNum) return ctx.badRequest();
    const refNum = String(ctx.request.body?.refNum || '').trim();
    if (refNum) {
      const result = await strapi.db.query(ATTEMPT_UID).updateMany({
        where: { resNum, status: { $in: CALLBACK_STATUSES },
          $or: [{ refNum: null }, { refNum }] },
        data: { status: 'verifying', refNum, recoveryLeaseUntilUtc: new Date(Date.now() + 5 * 60_000).toISOString() },
      });
      ctx.body = { claimed: result.count === 1 };
      return;
    }
    const result = await strapi.db.query('api::gateway-payment-attempt.gateway-payment-attempt').updateMany({
      where: { resNum, status: 'token_issued',
        $or: [{ recoveryLeaseUntilUtc: null }, { recoveryLeaseUntilUtc: { $lt: new Date().toISOString() } }] },
      data: { status: 'verifying', recoveryLeaseUntilUtc: new Date(Date.now() + 5 * 60_000).toISOString() },
    });
    ctx.body = { claimed: result.count === 1 };
  },
  async claimTokenIssue(ctx) {
    const resNum = String(ctx.request.body?.resNum || '').trim();
    if (!resNum) return ctx.badRequest();
    const nowMs = Date.now();
    const leaseUntil = new Date(nowMs + TOKEN_ISSUE_LEASE_MS).toISOString();
    const attempts = strapi.db.query(ATTEMPT_UID);
    // نشان پیش از تماس با بانک ثبت می‌شود تا قطع فرایند یا انقضای قفل مجوز صدور دوباره نشود.
    const claim = await attempts.updateMany({
      where: {
        resNum,
        status: { $in: CLAIMABLE_TOKEN_STATUSES },
        refNum: null,
        recoveryLeaseUntilUtc: null,
        $or: [{ lastError: null }, { lastError: { $ne: TOKEN_UNRESOLVED } }],
      },
      data: { recoveryLeaseUntilUtc: leaseUntil, lastError: TOKEN_UNRESOLVED },
    });
    const attempt = await attempts.findOne({ where: { resNum } });
    if (!attempt) {
      ctx.status = 404;
      ctx.body = { claimed: false, reason: 'not_found' };
      return;
    }
    const status = normalizeAttemptStatus(attempt);
    if (claim.count === 1 && CLAIMABLE_TOKEN_STATUSES.includes(status) && !attempt.refNum &&
        sameLease(attempt.recoveryLeaseUntilUtc, leaseUntil) && Date.parse(leaseUntil) > Date.now()) {
      ctx.body = {
        claimed: true,
        leaseUntil,
        status,
        hadIssuedToken: status === 'token_issued',
        attempt,
      };
      return;
    }
    const inFlight = !POST_TOKEN_STATUSES.includes(status) && Date.parse(attempt.recoveryLeaseUntilUtc) > nowMs;
    const reason = inFlight ? 'in_flight' : 'already_in_progress';
    ctx.body = { claimed: false, reason, status, attempt };
  },
  async completeTokenIssue(ctx) {
    const input = ctx.request.body || {};
    const resNum = String(input.resNum || '').trim();
    const leaseUntil = String(input.leaseUntil || '').trim();
    const result = String(input.result || '').trim();
    if (!resNum || !leaseUntil || !ALLOWED_TOKEN_RESULTS.has(result)) return ctx.badRequest();
    const nowIso = new Date().toISOString();
    const attempts = strapi.db.query(ATTEMPT_UID);

    if (result === 'release') {
      const released = await attempts.updateMany({
        where: { resNum, recoveryLeaseUntilUtc: leaseUntil },
        data: { recoveryLeaseUntilUtc: null },
      });
      ctx.body = { updated: true, released: released.count === 1 };
      return;
    }

    if (result === 'token_issued') {
      const applyTokenIssued = async (trx = null) => {
        if (trx && strapi.db?.connection) {
          const meta = strapi.db?.metadata?.get?.(ATTEMPT_UID);
          const resNumColumn = meta?.attributes?.resNum?.columnName || 'res_num';
          if (meta?.tableName) {
            await trx(meta.tableName).where(resNumColumn, resNum).forUpdate().first();
          }
        }
        const locked = await attempts.findOne({ where: { resNum } });
        if (!locked) return { notFound: true };
        const lockedStatus = normalizeAttemptStatus(locked);
        if (!CLAIMABLE_TOKEN_STATUSES.includes(lockedStatus) || locked.refNum || Date.parse(leaseUntil) <= Date.now() || !sameLease(locked.recoveryLeaseUntilUtc, leaseUntil)) {
          return { conflict: true, status: lockedStatus, attempt: locked };
        }
        const updated = await attempts.update({
          where: { id: locked.id },
          data: { status: 'token_issued', recoveryLeaseUntilUtc: null, lastAttemptAtUtc: nowIso, lastError: null },
        });
        return { updated: true, status: normalizeAttemptStatus(updated) || 'token_issued', attempt: updated };
      };

      const outcome = typeof strapi.db?.transaction === 'function'
        ? await strapi.db.transaction(({ trx }) => applyTokenIssued(trx))
        : await applyTokenIssued(null);

      if (outcome.notFound) {
        ctx.status = 404;
        ctx.body = { updated: false, reason: 'not_found' };
        return;
      }
      if (outcome.conflict) {
        ctx.status = 409;
        ctx.body = {
          updated: false,
          reason: 'stale_lease_or_status',
          status: outcome.status,
          attempt: outcome.attempt,
        };
        return;
      }
      ctx.body = { updated: true, status: outcome.status, attempt: outcome.attempt };
      return;
    }

    const updateData = {
      status: result,
      recoveryLeaseUntilUtc: null,
      lastAttemptAtUtc: nowIso,
      ...(typeof input.lastError === 'string' ? { lastError: input.lastError.slice(0, 500) } : {}),
    };
    const updatedMany = await attempts.updateMany({
      where: {
        resNum,
        status: 'created',
        refNum: null,
        $and: [{ recoveryLeaseUntilUtc: leaseUntil }, { recoveryLeaseUntilUtc: { $gt: nowIso } }],
      },
      data: updateData,
    });
    const current = await attempts.findOne({ where: { resNum } });
    if (!current) {
      ctx.status = 404;
      ctx.body = { updated: false, reason: 'not_found' };
      return;
    }
    const status = normalizeAttemptStatus(current);
    if (updatedMany.count !== 1) {
      ctx.status = 409;
      ctx.body = { updated: false, reason: 'stale_lease_or_status', status, attempt: current };
      return;
    }
    ctx.body = { updated: true, status, attempt: current };
  },
  async recordOutcome(ctx) {
    const input = ctx.request.body || {};
    const resNum = String(input.resNum || '').trim();
    const eventId = String(input.eventId || '').trim();
    const stage = String(input.stage || '');
    const kind = String(input.kind || '');
    if (!resNum || !eventId || eventId.length > 100 ||
      !['callback', 'verify', 'reverse', 'reverse_intent'].includes(stage) ||
      !['Unpaid', 'Verified', 'ReverseSucceeded', 'ReverseFailed', 'Unknown'].includes(kind) ||
      JSON.stringify(input.rawPayload || {}).length > 20000) return ctx.badRequest();

    const attempt = await strapi.db.query(ATTEMPT_UID).findOne({ where: { resNum } });
    if (!attempt) return ctx.notFound();
    const events = strapi.db.query(EVENT_UID);
    let event = await events.findOne({ where: { eventId } });
    const conflicts = existing => existing.resNum !== resNum || existing.stage !== stage ||
      existing.kind !== kind || existing.bankTransactionId !== (input.bankTransactionId || null) ||
      existing.bankReferenceNumber !== (input.bankReferenceNumber || null) ||
      existing.bankResultCode !== (input.bankResultCode == null ? null : String(input.bankResultCode)) ||
      (existing.originalAmountRial == null ? null : Number(existing.originalAmountRial)) !==
        (input.originalAmountRial == null ? null : Number(input.originalAmountRial)) ||
      (existing.affectiveAmountRial == null ? null : Number(existing.affectiveAmountRial)) !==
        (input.affectiveAmountRial == null ? null : Number(input.affectiveAmountRial));
    if (event && conflicts(event)) {
      await recordConflictEvidence(strapi, attempt, input);
      ctx.status = 409;
      ctx.body = { code: 'GATEWAY_EVENT_CONFLICT' };
      return;
    }
    if (!event) {
      const data = {
        eventId, resNum, topUpRequestId: attempt.topUpRequestId, stage, kind,
        bankTransactionId: input.bankTransactionId || null,
        bankReferenceNumber: input.bankReferenceNumber || null,
        bankResultCode: input.bankResultCode == null ? null : String(input.bankResultCode),
        originalAmountRial: input.originalAmountRial == null ? null : Number(input.originalAmountRial),
        affectiveAmountRial: input.affectiveAmountRial == null ? null : Number(input.affectiveAmountRial),
        bankDateRaw: input.bankDateRaw || null,
        rawPayload: input.rawPayload || {},
        occurredAtUtc: new Date().toISOString(),
        deliveryStatus: stage === 'reverse_intent' ? 'delivered' : 'pending',
      };
      try {
        event = await events.create({ data });
      } catch (error) {
        event = await events.findOne({ where: { eventId } });
        if (!event) throw error;
        if (conflicts(event)) {
          await recordConflictEvidence(strapi, attempt, input);
          ctx.status = 409;
          ctx.body = { code: 'GATEWAY_EVENT_CONFLICT' };
          return;
        }
      }
    }
    const isAmbiguousVerify = stage === 'verify' && (kind === 'Unknown' || String(input.bankResultCode) === '-2' || Number(input.bankResultCode) === -2);
    const isAmbiguousReverse = stage === 'reverse' && ['Unknown', 'ReverseFailed'].includes(kind);
    const reasonCode = isAmbiguousVerify ? 'VERIFY_UNKNOWN' :
      isAmbiguousReverse ? 'REVERSE_UNKNOWN' : null;
    if (reasonCode) await getOrCreateCase(strapi, attempt, reasonCode, { eventId, stage, kind });
    await appendEvidence(strapi, attempt, event);
    if (reasonCode) {
      try {
        await sendPendingReviewOpens(strapi);
      } catch (err) {
        strapi.log?.error?.(`Failed to send review case to ByeMoney immediately: ${err.message}`);
      }
    }
    ctx.body = { eventId, deliveryStatus: event.deliveryStatus, result: resultBody(event),
      expectedAmountRial: Number(attempt.amountRial) };
  },
  async markOutcomeDelivered(ctx) {
    const eventId = String(ctx.request.body?.eventId || '').trim();
    if (!eventId) return ctx.badRequest();
    const events = strapi.db.query(EVENT_UID);
    const event = await events.findOne({ where: { eventId } });
    if (!event) return ctx.notFound();
    if (event.deliveryStatus !== 'delivered')
      await events.update({ where: { eventId }, data: { deliveryStatus: 'delivered', deliveryError: null } });
    if (event.kind === 'Unpaid' && event.rawPayload?.tokenRequest?.success === false) {
      await strapi.db.query(ATTEMPT_UID).updateMany({
        where: { resNum: event.resNum, status: 'pending_sync', refNum: null },
        data: { status: 'failed' },
      });
    }
    ctx.body = { delivered: true };
  },
}));
