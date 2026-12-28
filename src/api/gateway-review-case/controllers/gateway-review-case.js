'use strict';

const { CASE, HISTORY, OPERATION, money, failure, syncReview, resolveReview } = require('../../../services/gatewayReviewWorkflow');
const { getThresholdMinutes, setThresholdMinutes } = require('../../../services/gatewayReviewRecovery');
const { getBankResults } = require('../../../services/gatewayReviewBankResults');
const { ALLOWED_REASONS } = require('../../../services/gatewayReviewCases');

const OUTCOME_DESCRIPTIONS = new Map([
  ['PAID_AND_CONFIRMED', 'پرداخت شده و نور شارژ شده'],
  ['CONFIRMED_EXCEPTIONAL', 'تأیید استثنایی و شارژ نور'],
  ['NO_MATCHING_DEPOSIT', 'واریز منطبق پیدا نشد'],
  ['REVERSED_REJECTED', 'برگشت‌خورده'],
  ['MANUAL_REFUND', 'وجه خارج از سامانه به کاربر برگشت داده شد'],
  ['UNPAID_REJECTED', 'پرداخت‌نشده و رد شارژ'],
]);

function outcomeDescription(outcomeCode) {
  return outcomeCode ? OUTCOME_DESCRIPTIONS.get(outcomeCode) || null : null;
}

function reviewAudit(financial) {
  return Array.isArray(financial?.review?.audit) ? financial.review.audit : [];
}

// سابقهٔ بازپرداخت دستی امکان تأیید استثنایی را برای همیشه می‌بندد.
function hasManualRefundHistory(financial) {
  return Boolean(financial?.review?.manualRefundReference) ||
    reviewAudit(financial).some(entry => entry.outcomeCode === 'MANUAL_REFUND');
}

// برگشت موفق بانکی هم در نتیجهٔ جاری درگاه و هم در ممیزی قابل تشخیص است.
function hasReverseSucceededHistory(financial) {
  if (financial?.gatewayResultKind === 'ReverseSucceeded') return true;
  return reviewAudit(financial).some(entry =>
    entry.eventType === 'ReverseSucceeded' ||
    (typeof entry.note === 'string' && entry.note.toLowerCase().includes('reversesucceeded')));
}

// نشانگر پیشنهاد پنل است؛ داوری نهایی پیش‌شرط‌ها با پاسخ ۴۰۹ بای‌مانی است.
function isExceptionalCloseable(financial) {
  return financial.topUpStatus === 'Rejected' &&
    financial.gatewayResultKind === 'Verified' &&
    Boolean(financial.refNum) && Boolean(financial.rrn) &&
    !hasManualRefundHistory(financial) &&
    !hasReverseSucceededHistory(financial);
}

function publicCase(row) {
  return {
    id: row.id || row.caseId, caseId: row.caseId, clientReferenceCode: row.clientReferenceCode, topUpRequestId: row.topUpRequestId,
    reasonCode: row.reasonCode, status: row.status, revision: row.revision || 1,
    openedAtUtc: row.openedAtUtc, resolvedAtUtc: row.resolvedAtUtc || null,
    outcomeCode: row.outcomeCode || null, outcomeDescription: outcomeDescription(row.outcomeCode),
    resolutionFinancialReferenceId: row.resolutionFinancialReferenceId || null,
    topUpStatus: row.resolutionTopUpStatus || row.topUpStatusAtOpen || null,
    deliveryStatus: row.notificationStatus, deliveryError: row.notificationError || null,
    audit: row.resolutionAudit || [], manualRefundReference: row.manualRefundReference || null,
    syncPending: Boolean(row.syncPending),
  };
}

async function detail(strapi, row, ctx) {
  row = await syncReview(strapi, row);
  const financial = await money('/api/admin/topups/gateway-reviews/' + encodeURIComponent(row.clientReferenceCode),
    { jwt: ctx.request.headers.authorization.slice(7) });
  const page = Math.max(1, Math.floor(Number(ctx.query?.historyPage) || 1));
  const pageSize = 50;
  const [history, total] = await Promise.all([
    strapi.db.query(HISTORY).findMany({ where: { caseId: row.caseId }, orderBy: [{ occurredAtUtc: 'desc' }, { id: 'desc' }],
      offset: (page - 1) * pageSize, limit: pageSize }),
    strapi.db.query(HISTORY).count({ where: { caseId: row.caseId } }),
  ]);
  const operation = row.resolutionOperationId && await strapi.db.query(OPERATION).findOne({ where: { operationId: row.resolutionOperationId } });
  return {
    ...publicCase(row), topUpStatus: financial.topUpStatus, requestedAtUtc: financial.requestedAtUtc,
    amountRial: financial.amountRial, userName: financial.userName, userPhone: financial.userPhone,
    refNum: financial.refNum, rrn: financial.rrn, gatewayResultKind: financial.gatewayResultKind,
    canClosePaid: financial.topUpStatus === 'Confirmed' && financial.gatewayResultKind === 'Verified',
    canCloseReversed: financial.topUpStatus === 'Rejected' && financial.gatewayResultKind === 'ReverseSucceeded',
    canCloseExceptional: isExceptionalCloseable(financial),
    pendingOperation: operation?.status === 'pending' ? {
      operationId: operation.operationId, canRetry: operation.actorDocumentId === ctx.state.user.documentId,
      payload: operation.actorDocumentId === ctx.state.user.documentId ? operation.payload : null,
    } : null,
    history: history.map(x => ({ eventType: x.eventType, eventId: x.eventId, evidenceStage: x.evidenceStage,
      evidenceKind: x.evidenceKind, details: x.details || {}, occurredAtUtc: x.occurredAtUtc })),
    historyPagination: { page, pageSize, total },
  };
}

const action = (handler) => async function (ctx) {
  try { await handler(ctx); }
  catch (error) { ctx.status = error.status || 503; ctx.body = { code: error.code || 'REVIEW_RESOLUTION_DELIVERY_UNKNOWN' }; }
};

module.exports = require('@strapi/strapi').factories.createCoreController(CASE, ({ strapi }) => {
  const findCase = async (ctx) => {
    const row = await strapi.db.query(CASE).findOne({ where: { clientReferenceCode: String(ctx.params.clientReferenceCode || '') } });
    if (!row) throw failure(404, 'REVIEW_NOT_FOUND');
    return row;
  };
  return {
    // نسخهٔ کاربر عادی: عمداً فقط یک عدد؛ هیچ فیلد دیگری به این پاسخ اضافه نشود.
    getThreshold: action(async (ctx) => { ctx.body = { noCallbackMinutes: await getThresholdMinutes(strapi) }; }),
    getSettings: action(async (ctx) => { ctx.body = { noCallbackMinutes: await getThresholdMinutes(strapi) }; }),
    updateSettings: action(async (ctx) => {
      try { ctx.body = { noCallbackMinutes: await setThresholdMinutes(strapi, ctx.request.body?.noCallbackMinutes) }; }
      catch (_) { throw failure(400, 'REVIEW_INVALID_THRESHOLD'); }
    }),
    find: action(async (ctx) => {
      const page = Math.max(1, Math.floor(Number(ctx.query?.page) || 1));
      const pageSize = Math.min(100, Math.max(1, Math.floor(Number(ctx.query?.pageSize) || 25)));
      const where = {};
      if (['open', 'resolved'].includes(ctx.query?.status)) where.status = ctx.query.status;
      if (ctx.query?.reasonCode) {
        where.reasonCode = ctx.query.reasonCode;
      } else if (ALLOWED_REASONS.includes(ctx.query?.excludeReasonCode)) {
        where.reasonCode = { $ne: ctx.query.excludeReasonCode };
      }
      const search = String(ctx.query?.search || '').trim().replace(/[۰-۹٠-٩]/g, digit =>
        String('۰۱۲۳۴۵۶۷۸۹'.includes(digit) ? '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit) : '٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
      if (search.length > 50) throw failure(400, 'REVIEW_INVALID_SEARCH');
      if (search) {
        const attempts = await strapi.db.query('api::gateway-payment-attempt.gateway-payment-attempt').findMany({
          where: { $or: [{ refNum: search }, { rrn: search }] },
          select: ['resNum', 'topUpRequestId'],
        });
        where.$or = [
          { clientReferenceCode: search.toUpperCase() },
          ...attempts.filter(a => a.resNum && a.topUpRequestId).map(a => ({
            clientReferenceCode: a.resNum, topUpRequestId: a.topUpRequestId,
          })),
        ];
      }
      const countBaseWhere = {
        ...(ctx.query?.reasonCode ? { reasonCode: ctx.query.reasonCode } : {}),
        ...(where.$or ? { $or: where.$or } : {}),
      };
      const actionWhere = {
        status: 'open',
        ...(ctx.query?.reasonCode ? { reasonCode: ctx.query.reasonCode } : { reasonCode: { $ne: 'NO_CALLBACK' } }),
        ...(where.$or ? { $or: where.$or } : {}),
      };
      const resolvedWhere = { status: 'resolved', ...countBaseWhere };
      const allWhere = { ...countBaseWhere };
      const [rows, total, actionCount, resolvedCount, allCount] = await Promise.all([
        strapi.db.query(CASE).findMany({ where, orderBy: { openedAtUtc: 'desc' }, offset: (page - 1) * pageSize, limit: pageSize }),
        strapi.db.query(CASE).count({ where }),
        strapi.db.query(CASE).count({ where: actionWhere }),
        strapi.db.query(CASE).count({ where: resolvedWhere }),
        strapi.db.query(CASE).count({ where: allWhere }),
      ]);
      // نسخه نمایشی پرونده‌های قدیمی پس از مهاجرت از مرجع مالی تازه می‌شود.
      const currentRows = await Promise.all(rows.map(row =>
        row.status === 'resolved' && ['Pending', 'Rejected'].includes(row.resolutionTopUpStatus) &&
        (row.manualRefundReference || ['MANUAL_REFUND', 'NO_MATCHING_DEPOSIT'].includes(row.outcomeCode))
          ? syncReview(strapi, row) : row));
      const bankResults = await getBankResults(strapi, currentRows.map(row => row.clientReferenceCode));
      ctx.body = {
        data: currentRows.map(row => ({
          ...publicCase(row),
          ...(bankResults.get(row.clientReferenceCode) || { bankResultCode: null, bankResultDescription: null, bankResultStage: null }),
        })),
        pagination: { page, pageSize, total },
        counts: { action: actionCount, resolved: resolvedCount, all: allCount },
      };
    }),
    findOne: action(async (ctx) => { ctx.body = { data: await detail(strapi, await findCase(ctx), ctx) }; }),
    resolve: action(async (ctx) => {
      const row = await resolveReview(strapi, await findCase(ctx), ctx.request.body || {},
        ctx.request.headers.authorization.slice(7), ctx.state.user.documentId);
      ctx.body = await detail(strapi, row, ctx);
    }),
    reopen: action(async (ctx) => {
      const row = await findCase(ctx);
      const note = ctx.request.body?.note;
      if (typeof note !== 'string' || !note.trim() || note.length > 2000) throw failure(400, 'REVIEW_INVALID_RESOLUTION');
      const evidenceId = ctx.request.body?.evidenceId;
      if (typeof evidenceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(evidenceId)) throw failure(400, 'REVIEW_INVALID_RESOLUTION');
      const { appendEvidence } = require('../../../services/gatewayReviewCases');
      await appendEvidence(strapi, { resNum: row.clientReferenceCode }, {
        eventId: evidenceId, stage: 'manual', kind: 'Unknown', occurredAtUtc: new Date().toISOString(),
        rawPayload: { note: note.trim(), actorDocumentId: ctx.state.user.documentId },
      }, 'manual_evidence', row);
      ctx.body = await detail(strapi, row, ctx);
    }),
  };
});

