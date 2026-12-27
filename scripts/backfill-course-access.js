'use strict';

/**
 * Backfill Script: Persist Full-Course Access across Strapi v5 Draft & Published versions
 * and backfill `course_document_id` on historical full-course order items.
 *
 * Sources covered:
 *   1. Existing course <-> user join rows (syncs every user across ALL Draft & Published versions of the same document_id)
 *   2. Paid/confirmed Strapi orders (full-course items -> backfills course_document_id & recovers missing Draft/Published links)
 *   3. Processed ByeMoney purchase logs (item_type = course / دوره -> recovers missing Draft/Published links)
 *
 * Usage:
 *   node scripts/backfill-course-access.js --list-courses
 *   node scripts/backfill-course-access.js --check
 *   node scripts/backfill-course-access.js --dry-run
 *   node scripts/backfill-course-access.js --dry-run --map "کار عاشقانه=<documentId>"
 *   node scripts/backfill-course-access.js --apply --map "کار عاشقانه=<documentId>"
 */

const fs = require('node:fs');
const path = require('node:path');
const knex = require('knex');
const { toCode } = require('../src/services/financialEnums');

const CONFIRMED_ORDER_STATUS_CODES = new Set([
  'paid',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
]);

const CANCELED_ORDER_STATUS_CODES = new Set([
  'canceled',
  'cancelled',
  'rejected',
  'refunded',
]);

function normalizeText(text) {
  if (!text) return '';
  return String(text)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200c\u200f]/g, ' ')
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const modes = ['--check', '--dry-run', '--apply', '--list-courses'];
  const mode = argv.find((arg) => modes.includes(arg)) || null;
  const manualMap = new Map();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let rawPair = null;
    if (arg === '--map' && argv[i + 1]) {
      rawPair = argv[++i];
    } else if (arg.startsWith('--map=')) {
      rawPair = arg.slice('--map='.length);
    }
    if (rawPair) {
      const eqIdx = rawPair.lastIndexOf('=');
      if (eqIdx > 0 && eqIdx < rawPair.length - 1) {
        const key = rawPair.slice(0, eqIdx).trim();
        const docId = rawPair.slice(eqIdx + 1).trim();
        if (key && docId) {
          manualMap.set(normalizeText(key), docId);
          manualMap.set(key.toLowerCase(), docId);
        }
      }
    }
  }

  return { mode, manualMap };
}

function isOrderCanceled(orderRow) {
  const orderCode = toCode('api::order.order', 'orderStatus', orderRow?.order_status);
  const normalized = typeof orderCode === 'string' ? orderCode.trim().toLowerCase() : '';
  return CANCELED_ORDER_STATUS_CODES.has(normalized);
}

function isPaidOrderRow(orderRow) {
  if (!orderRow || isOrderCanceled(orderRow)) {
    return false;
  }
  const orderCode = toCode('api::order.order', 'orderStatus', orderRow.order_status);
  const paymentCode = toCode('api::order.order', 'paymentStatus', orderRow.payment_status);
  const normOrder = typeof orderCode === 'string' ? orderCode.trim().toLowerCase() : '';
  const normPayment = typeof paymentCode === 'string' ? paymentCode.trim().toLowerCase() : '';
  return CONFIRMED_ORDER_STATUS_CODES.has(normOrder) || normPayment === 'paid';
}

function isFullCourseOrderItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.chapter_id != null) return false;
  if (item.chapter_integration_id && String(item.chapter_integration_id).trim() !== '') return false;
  if (item.slug && String(item.slug).includes('-chapter-')) return false;
  if (item.title && /فصل\s*[\d۰-۹]+/i.test(String(item.title))) return false;
  return true;
}

function buildCourseIndexes(courseRows) {
  const versionsByDocId = new Map();
  const docIdByNumericId = new Map();
  const docIdsBySlug = new Map();
  const docIdsByTitle = new Map();

  for (const c of courseRows) {
    if (!c?.document_id) continue;
    const docId = String(c.document_id).trim();
    if (!versionsByDocId.has(docId)) {
      versionsByDocId.set(docId, []);
    }
    versionsByDocId.get(docId).push(c);

    if (c.id != null) {
      docIdByNumericId.set(Number(c.id), docId);
    }

    if (c.slug) {
      const slugKey = String(c.slug).trim().toLowerCase();
      if (!docIdsBySlug.has(slugKey)) docIdsBySlug.set(slugKey, new Set());
      docIdsBySlug.get(slugKey).add(docId);
    }

    if (c.title) {
      const titleKey = normalizeText(c.title);
      if (titleKey) {
        if (!docIdsByTitle.has(titleKey)) docIdsByTitle.set(titleKey, new Set());
        docIdsByTitle.get(titleKey).add(docId);
      }
    }
  }

  return { versionsByDocId, docIdByNumericId, docIdsBySlug, docIdsByTitle };
}

function resolveFullCourseItem(item, indexes, manualMap = new Map()) {
  const { versionsByDocId, docIdByNumericId, docIdsBySlug, docIdsByTitle } = indexes;

  // 0. Already has valid course_document_id
  const existingDocId = typeof item.course_document_id === 'string' ? item.course_document_id.trim() : '';
  if (existingDocId && versionsByDocId.has(existingDocId)) {
    return { documentId: existingDocId, method: 'existing' };
  }

  // 1. Explicit manual map (--map "کار عاشقانه=<documentId>" or --map "old-slug=<documentId>")
  if (manualMap && manualMap.size > 0) {
    const slugKey = item.slug ? String(item.slug).trim().toLowerCase() : '';
    const titleKey = item.title ? normalizeText(item.title) : '';
    const mappedDocId =
      (slugKey && manualMap.get(slugKey)) ||
      (titleKey && manualMap.get(titleKey)) ||
      null;
    if (mappedDocId && versionsByDocId.has(mappedDocId)) {
      return { documentId: mappedDocId, method: 'manual-map' };
    }
  }

  // 2. Numeric course_id still exists in courses table
  if (item.course_id != null && Number.isFinite(Number(item.course_id))) {
    const found = docIdByNumericId.get(Number(item.course_id));
    if (found) {
      return { documentId: found, method: 'course_id' };
    }
  }

  // 3. Unique slug match
  if (item.slug) {
    const slugKey = String(item.slug).trim().toLowerCase();
    const matches = docIdsBySlug.get(slugKey);
    if (matches && matches.size === 1) {
      return { documentId: Array.from(matches)[0], method: 'slug' };
    }
  }

  // 4. Unique normalized title match
  if (item.title) {
    const titleKey = normalizeText(item.title);
    const matches = docIdsByTitle.get(titleKey);
    if (matches && matches.size === 1) {
      return { documentId: Array.from(matches)[0], method: 'title' };
    }
  }

  return { documentId: null, method: 'unmapped' };
}

/**
 * Pure planner: computes exact item updates and missing (course_id, user_id) join rows
 * across all Draft & Published versions without mutating anything.
 */
function planCourseAccessBackfill({
  courses,
  existingLinks,
  orderItemRows,
  byeMoneyLogs = [],
  users = [],
  chapterDocIdByUuid = new Map(),
  manualMap = new Map(),
}) {
  const indexes = buildCourseIndexes(courses);
  const { versionsByDocId, docIdByNumericId } = indexes;

  const validUserIds = new Set(users.map((u) => Number(u.id)).filter(Boolean));
  const userIdByDocId = new Map();
  for (const u of users) {
    if (u?.document_id && u?.id != null) {
      userIdByDocId.set(String(u.document_id).trim(), Number(u.id));
    }
  }

  // Map existing links: versionId -> Set<userId>
  const existingLinkSet = new Set();
  const usersPerDocFromLinks = new Map(); // docId -> Set<userId>

  for (const link of existingLinks) {
    const cId = Number(link.courseId);
    const uId = Number(link.userId);
    if (!cId || !uId) continue;
    existingLinkSet.add(`${cId}:${uId}`);

    const docId = docIdByNumericId.get(cId);
    if (!docId) continue;
    if (!usersPerDocFromLinks.has(docId)) {
      usersPerDocFromLinks.set(docId, new Set());
    }
    usersPerDocFromLinks.get(docId).add(uId);
  }

  // Target pairs to ensure across ALL versions: docId -> Map<userId, Set<source>>
  const desiredDocUsers = new Map();
  const addDesired = (docId, userId, source) => {
    if (!docId || !userId || !versionsByDocId.has(docId)) return;
    if (validUserIds.size > 0 && !validUserIds.has(Number(userId))) return;
    if (!desiredDocUsers.has(docId)) desiredDocUsers.set(docId, new Map());
    const userMap = desiredDocUsers.get(docId);
    if (!userMap.has(Number(userId))) userMap.set(Number(userId), new Set());
    userMap.get(Number(userId)).add(source);
  };

  // Source 1: Existing join links (mirror Published <-> Draft)
  let unbalancedExistingPairs = 0;
  for (const [docId, userSet] of usersPerDocFromLinks.entries()) {
    const versionIds = versionsByDocId.get(docId).map((v) => Number(v.id));
    for (const userId of userSet) {
      addDesired(docId, userId, 'existing_link_sync');
      const missingAnyVersion = versionIds.some((vid) => !existingLinkSet.has(`${vid}:${userId}`));
      if (missingAnyVersion) {
        unbalancedExistingPairs++;
      }
    }
  }

  // Deduplicate Strapi v5 order rows per order document_id (prefer published row if present)
  // so a stale draft row of a canceled order never triggers access recovery.
  const orderStatusByDocId = new Map();
  for (const row of orderItemRows) {
    if (!row.order_document_id) continue;
    const key = String(row.order_document_id);
    const prev = orderStatusByDocId.get(key);
    if (!prev || (!prev.order_published_at && row.order_published_at)) {
      orderStatusByDocId.set(key, {
        order_status: row.order_status,
        payment_status: row.payment_status,
        order_published_at: row.order_published_at,
      });
    }
  }

  // Source 2: Historical full-course order items (+ course_document_id backfill on chapter items)
  const itemDocUpdates = [];
  const chapterItemDocUpdates = [];
  const seenItemIds = new Set();
  const seenChapterItemIds = new Set();
  const unmappedItems = [];
  const matchCounts = { existing: 0, 'manual-map': 0, course_id: 0, slug: 0, title: 0, unmapped: 0 };

  for (const row of orderItemRows) {
    if (!isFullCourseOrderItem(row)) {
      // Chapter item: NEVER grant full-course access, only backfill missing course_document_id
      const existingChDoc =
        typeof row.course_document_id === 'string' ? row.course_document_id.trim() : '';
      if (!existingChDoc && !seenChapterItemIds.has(row.item_id)) {
        seenChapterItemIds.add(row.item_id);
        const chUuid =
          typeof row.chapter_integration_id === 'string'
            ? row.chapter_integration_id.trim().toLowerCase()
            : '';
        let parentDocId = (chUuid && chapterDocIdByUuid.get(chUuid)) || null;
        if (!parentDocId && row.course_id != null && Number.isFinite(Number(row.course_id))) {
          parentDocId = docIdByNumericId.get(Number(row.course_id)) || null;
        }
        if (!parentDocId && row.slug && String(row.slug).includes('-chapter-')) {
          const parentSlug = String(row.slug).split('-chapter-')[0].trim().toLowerCase();
          const slugMatches = indexes.docIdsBySlug.get(parentSlug);
          if (slugMatches && slugMatches.size === 1) {
            parentDocId = Array.from(slugMatches)[0];
          }
        }
        if (parentDocId && versionsByDocId.has(parentDocId)) {
          chapterItemDocUpdates.push({
            itemId: row.item_id,
            courseDocumentId: parentDocId,
          });
        }
      }
      continue;
    }

    const resolved = resolveFullCourseItem(row, indexes, manualMap);

    if (!seenItemIds.has(row.item_id)) {
      seenItemIds.add(row.item_id);
      matchCounts[resolved.method] = (matchCounts[resolved.method] || 0) + 1;

      if (resolved.documentId && resolved.method !== 'existing') {
        itemDocUpdates.push({
          itemId: row.item_id,
          courseDocumentId: resolved.documentId,
          method: resolved.method,
        });
      } else if (!resolved.documentId) {
        const canonicalOrder = row.order_document_id
          ? orderStatusByDocId.get(String(row.order_document_id))
          : row;
        unmappedItems.push({
          itemId: row.item_id,
          orderId: row.order_id,
          orderDocumentId: row.order_document_id || '',
          userId: row.user_id || '',
          isPaid: isPaidOrderRow(canonicalOrder),
          title: row.title || '',
          slug: row.slug || '',
          courseId: row.course_id ?? '',
        });
      }
    }

    // Recover missing links ONLY for paid/confirmed (non-canceled) orders
    const canonicalOrder = row.order_document_id
      ? orderStatusByDocId.get(String(row.order_document_id))
      : row;
    if (resolved.documentId && row.user_id && isPaidOrderRow(canonicalOrder)) {
      addDesired(resolved.documentId, Number(row.user_id), 'paid_order');
    }
  }

  // Source 3: Processed ByeMoney purchase logs for full courses
  let byeMoneyCourseLogsProcessed = 0;
  let byeMoneyCourseLogsUnresolved = 0;
  for (const log of byeMoneyLogs) {
    const itemTypeCode = toCode('api::byemoney-purchase-log.byemoney-purchase-log', 'itemType', log.item_type);
    const normItemType = typeof itemTypeCode === 'string' ? itemTypeCode.trim().toLowerCase() : '';
    if (normItemType !== 'course') continue;

    const statusStr = String(log.status || '').trim().toLowerCase();
    if (statusStr !== 'processed' && statusStr !== 'پردازش شده') continue;

    const rawUserId = String(log.strapi_user_id || '').trim();
    const resolvedUserId = /^\d+$/.test(rawUserId)
      ? Number(rawUserId)
      : userIdByDocId.get(rawUserId) || null;

    const rawCourseId = String(log.course_id || '').trim();
    let resolvedDocId = null;
    if (versionsByDocId.has(rawCourseId)) {
      resolvedDocId = rawCourseId;
    } else if (/^\d+$/.test(rawCourseId)) {
      resolvedDocId = docIdByNumericId.get(Number(rawCourseId)) || null;
    } else if (manualMap.has(rawCourseId.toLowerCase())) {
      const mapped = manualMap.get(rawCourseId.toLowerCase());
      if (versionsByDocId.has(mapped)) resolvedDocId = mapped;
    }

    if (resolvedUserId && resolvedDocId) {
      addDesired(resolvedDocId, resolvedUserId, 'byemoney_log');
      byeMoneyCourseLogsProcessed++;
    } else {
      byeMoneyCourseLogsUnresolved++;
    }
  }

  // Compute exact missing (course_id, user_id) join rows to insert
  const linksToInsert = [];
  const recoveredUserCourses = []; // users who had NO link on ANY version of that course before

  for (const [docId, userMap] of desiredDocUsers.entries()) {
    const versions = versionsByDocId.get(docId) || [];
    for (const [userId, sources] of userMap.entries()) {
      const hadAnyExistingLink = versions.some((v) => existingLinkSet.has(`${Number(v.id)}:${userId}`));
      let addedForThisPair = 0;

      for (const v of versions) {
        const vid = Number(v.id);
        const pairKey = `${vid}:${userId}`;
        if (!existingLinkSet.has(pairKey)) {
          linksToInsert.push({
            courseId: vid,
            courseDocumentId: docId,
            versionType: v.published_at ? 'published' : 'draft',
            userId,
            sources: Array.from(sources),
          });
          addedForThisPair++;
        }
      }

      if (!hadAnyExistingLink && addedForThisPair > 0) {
        const rep = versions.find((v) => v.published_at) || versions[0];
        recoveredUserCourses.push({
          userId,
          courseDocumentId: docId,
          courseTitle: rep?.title || '',
          sources: Array.from(sources),
        });
      }
    }
  }

  return {
    unbalancedExistingPairs,
    itemDocUpdates,
    chapterItemDocUpdates,
    unmappedItems,
    matchCounts,
    byeMoneyCourseLogsProcessed,
    byeMoneyCourseLogsUnresolved,
    linksToInsert,
    recoveredUserCourses,
  };
}

async function detectCourseUserJoinTable(db) {
  const rows = await db('information_schema.columns')
    .whereRaw('table_schema = current_schema()')
    .where(function whereCourseUserTable() {
      this.where('table_name', 'like', '%course%user%').orWhere('table_name', 'like', '%user%course%');
    })
    .select('table_name', 'column_name');

  const byTable = new Map();
  for (const r of rows) {
    if (!byTable.has(r.table_name)) byTable.set(r.table_name, new Set());
    byTable.get(r.table_name).add(r.column_name);
  }

  for (const [tableName, cols] of byTable.entries()) {
    if (cols.has('course_id') && cols.has('user_id')) {
      return {
        tableName,
        courseCol: 'course_id',
        userCol: 'user_id',
        courseOrdCol: cols.has('course_ord') ? 'course_ord' : (cols.has('course_order') ? 'course_order' : null),
        userOrdCol: cols.has('user_ord') ? 'user_ord' : (cols.has('user_order') ? 'user_order' : null),
      };
    }
  }

  throw new Error('جدول رابط دوره و کاربر (courses_*_users*_lnk) در دیتابیس یافت نشد.');
}

async function detectTableName(db, candidates) {
  for (const name of candidates) {
    if (await db.schema.hasTable(name)) return name;
  }
  return null;
}

async function main() {
  const { mode, manualMap } = parseCliArgs(process.argv.slice(2));
  if (!mode) {
    console.error(
      'لطفاً یکی از حالت‌های --list-courses یا --check یا --dry-run یا --apply را مشخص کنید.\n' +
        'مثال: node scripts/backfill-course-access.js --dry-run --map "کار عاشقانه=<documentId>"',
    );
    process.exit(1);
  }

  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

  const client = process.env.DATABASE_CLIENT || 'postgres';
  const connection = process.env.DATABASE_URL || {
    host: process.env.DATABASE_HOST || '127.0.0.1',
    port: Number(process.env.DATABASE_PORT || 5432),
    database: process.env.DATABASE_NAME || 'strapi',
    user: process.env.DATABASE_USERNAME || 'postgres',
    password: process.env.DATABASE_PASSWORD || 'postgres',
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  };

  const db = knex({ client, connection });

  try {
    console.log(`[CourseBackfill] شروع عملیات در حالت ${mode}...`);

    const courses = await db('courses').select('id', 'document_id', 'title', 'slug', 'published_at');

    if (mode === '--list-courses') {
      const grouped = new Map();
      for (const c of courses) {
        if (!c.document_id) continue;
        if (!grouped.has(c.document_id)) grouped.set(c.document_id, { draft: null, published: null });
        if (c.published_at) grouped.get(c.document_id).published = c;
        else grouped.get(c.document_id).draft = c;
      }
      console.log(`\nتعداد کل دوره‌های یکتا: ${grouped.size}\n`);
      for (const [docId, pair] of grouped.entries()) {
        const rep = pair.published || pair.draft;
        console.log(
          `- documentId: ${docId} | slug: ${rep.slug} | title: ${rep.title} | draftId: ${pair.draft?.id ?? '-'} | pubId: ${pair.published?.id ?? '-'}`,
        );
      }
      process.exit(0);
    }

    const joinMeta = await detectCourseUserJoinTable(db);
    console.log(`[CourseBackfill] جدول رابط شناسایی شد: ${joinMeta.tableName}`);

    const orderUserLinkTable = await detectTableName(db, ['orders_user_lnk', 'orders_user_links']);
    const orderCmpTable = await detectTableName(db, ['orders_cmps', 'orders_components']);
    const hasOrderItemsTable = await db.schema.hasTable('components_order_course_order_items');
    const hasByeMoneyLogsTable = await db.schema.hasTable('byemoney_purchase_logs');

    const hasCourseDocCol =
      hasOrderItemsTable &&
      (await db.schema.hasColumn('components_order_course_order_items', 'course_document_id'));

    if (hasOrderItemsTable && !hasCourseDocCol) {
      console.log('[CourseBackfill] ستون course_document_id در components_order_course_order_items وجود ندارد.');
      if (mode === '--apply') {
        await db.schema.alterTable('components_order_course_order_items', (t) => {
          t.string('course_document_id').nullable().index();
        });
        console.log('[CourseBackfill] ستون course_document_id ایجاد شد.');
      }
    }

    const existingLinksRaw = await db(joinMeta.tableName).select(
      `${joinMeta.courseCol} as courseId`,
      `${joinMeta.userCol} as userId`,
    );

    const users = await db('up_users').select('id', 'document_id');

    let orderItemRows = [];
    if (hasOrderItemsTable && orderUserLinkTable && orderCmpTable) {
      const selectCols = [
        'item.id as item_id',
        'item.title as title',
        'item.slug as slug',
        'item.course_id as course_id',
        'item.chapter_id as chapter_id',
        'orders.id as order_id',
        'orders.document_id as order_document_id',
        'orders.order_status as order_status',
        'orders.payment_status as payment_status',
        'orders.published_at as order_published_at',
        'user_link.user_id as user_id',
      ];
      if (hasCourseDocCol) {
        selectCols.push('item.course_document_id as course_document_id');
      }
      if (await db.schema.hasColumn('components_order_course_order_items', 'chapter_integration_id')) {
        selectCols.push('item.chapter_integration_id as chapter_integration_id');
      }

      orderItemRows = await db('components_order_course_order_items as item')
        .join(`${orderCmpTable} as cmp`, function joinCmp() {
          this.on('cmp.cmp_id', '=', 'item.id').andOnVal('cmp.component_type', '=', 'order.course-order-item');
        })
        .join('orders', 'orders.id', 'cmp.entity_id')
        .leftJoin(`${orderUserLinkTable} as user_link`, 'user_link.order_id', 'orders.id')
        .select(selectCols);
    }

    let byeMoneyLogs = [];
    if (hasByeMoneyLogsTable) {
      byeMoneyLogs = await db('byemoney_purchase_logs').select(
        'purchase_id',
        'strapi_user_id',
        'course_id',
        'item_type',
        'status',
      );
    }

    const chapterDocIdByUuid = new Map();
    const courseCmpTable = await detectTableName(db, ['courses_cmps', 'courses_components']);
    const hasChaptersTable = await db.schema.hasTable('components_course_parts_chapters');
    if (courseCmpTable && hasChaptersTable) {
      const chRows = await db(`${courseCmpTable} as link`)
        .join('components_course_parts_chapters as ch', 'ch.id', 'link.cmp_id')
        .join('courses as c', 'c.id', 'link.entity_id')
        .where({ 'link.field': 'chapters', 'link.component_type': 'course-parts.chapter' })
        .whereNotNull('ch.integration_id')
        .select('ch.integration_id as integrationId', 'c.document_id as documentId');
      for (const r of chRows) {
        if (r.integrationId && r.documentId) {
          chapterDocIdByUuid.set(String(r.integrationId).trim().toLowerCase(), String(r.documentId).trim());
        }
      }
    }

    const plan = planCourseAccessBackfill({
      courses,
      existingLinks: existingLinksRaw,
      orderItemRows,
      byeMoneyLogs,
      users,
      chapterDocIdByUuid,
      manualMap,
    });

    const draftInserts = plan.linksToInsert.filter((l) => l.versionType === 'draft').length;
    const pubInserts = plan.linksToInsert.filter((l) => l.versionType === 'published').length;

    console.log(`\n[CourseBackfill] گزارش وضعیت:
  - زوج‌های (کاربر، دوره) ناهمگام بین Draft و Published: ${plan.unbalancedExistingPairs}
  - ردیف‌های رابط جدید برای درج در ${joinMeta.tableName}: ${plan.linksToInsert.length} (Draft: ${draftInserts} | Published: ${pubInserts})
  - دسترسی‌های کاملاً ازدست‌رفته که از روی سفارش/بای‌مانی بازیابی می‌شوند: ${plan.recoveredUserCourses.length}
  - اقلام سفارش دوره کامل (تطبیق course_document_id):
      * از قبل دارای documentId: ${plan.matchCounts.existing}
      * نگاشت دستی (--map): ${plan.matchCounts['manual-map']}
      * تطبیق با course_id: ${plan.matchCounts.course_id}
      * تطبیق با slug: ${plan.matchCounts.slug}
      * تطبیق با عنوان دقیق: ${plan.matchCounts.title}
      * بدون تطابق (unmapped): ${plan.matchCounts.unmapped}
  - اقلام سفارش فصل که course_document_id آن‌ها پر می‌شود: ${plan.chapterItemDocUpdates.length}
  - لاگ‌های دوره کامل بای‌مانی: پردازش‌شده=${plan.byeMoneyCourseLogsProcessed} | نامشخص=${plan.byeMoneyCourseLogsUnresolved}`);

    if (plan.recoveredUserCourses.length > 0) {
      console.log('\n[CourseBackfill] نمونه دسترسی‌های بازیابی‌شده (حداکثر ۳۰ مورد):');
      for (const r of plan.recoveredUserCourses.slice(0, 30)) {
        console.log(
          `  - userId=${r.userId} -> دوره «${r.courseTitle}» (${r.courseDocumentId}) [منبع: ${r.sources.join(', ')}]`,
        );
      }
    }

    if (plan.unmappedItems.length > 0) {
      const csvLines = [
        'itemId,orderId,orderDocumentId,userId,isPaid,title,slug,courseId',
        ...plan.unmappedItems.map(
          (r) =>
            `${r.itemId},${r.orderId},"${r.orderDocumentId}",${r.userId},${r.isPaid},"${String(r.title).replace(/"/g, '""')}","${r.slug}",${r.courseId}`,
        ),
      ];
      const csvPath = path.resolve(__dirname, '../backfill-course-access-review.csv');
      fs.writeFileSync(csvPath, csvLines.join('\n'), 'utf8');
      console.log(
        `\n[CourseBackfill] موارد بدون تطابق (مثلاً دوره‌هایی که هم نام و هم slug آن‌ها عوض شده) در فایل زیر ذخیره شد:\n  ${csvPath}\n` +
          '  برای نگاشت دستی آن‌ها از پرچم --map "عنوان_قدیمی=<documentId>" استفاده کنید.',
      );
    }

    if (mode === '--check' || mode === '--dry-run') {
      console.log(`\n[CourseBackfill] حالت ${mode} پایان یافت؛ هیچ تغییری در دیتابیس اعمال نشد.`);
      process.exit(0);
    }

    // --apply
    console.log('\n[CourseBackfill] در حال اعمال تغییرات درون تراکنش دیتابیس...');
    await db.transaction(async (trx) => {
      // 1. Update course_document_id on full-course & chapter order items
      const allItemDocUpdates = [...plan.itemDocUpdates, ...plan.chapterItemDocUpdates];
      if (hasOrderItemsTable && allItemDocUpdates.length > 0) {
        for (const u of allItemDocUpdates) {
          await trx('components_order_course_order_items')
            .where({ id: u.itemId })
            .where(function whereNullOrEmpty() {
              this.whereNull('course_document_id').orWhere('course_document_id', '');
            })
            .update({ course_document_id: u.courseDocumentId });
        }
      }

      // 2. Insert missing (course_id, user_id) join rows idempotently
      if (plan.linksToInsert.length > 0) {
        // Compute current max order per course / user if order columns exist
        const maxUserOrdByCourse = new Map();
        const maxCourseOrdByUser = new Map();

        if (joinMeta.userOrdCol || joinMeta.courseOrdCol) {
          const existingOrds = await trx(joinMeta.tableName).select(
            `${joinMeta.courseCol} as courseId`,
            `${joinMeta.userCol} as userId`,
            ...(joinMeta.userOrdCol ? [`${joinMeta.userOrdCol} as userOrd`] : []),
            ...(joinMeta.courseOrdCol ? [`${joinMeta.courseOrdCol} as courseOrd`] : []),
          );
          for (const row of existingOrds) {
            const cId = Number(row.courseId);
            const uId = Number(row.userId);
            if (joinMeta.userOrdCol) {
              const prev = maxUserOrdByCourse.get(cId) || 0;
              maxUserOrdByCourse.set(cId, Math.max(prev, Number(row.userOrd) || 0));
            }
            if (joinMeta.courseOrdCol) {
              const prev = maxCourseOrdByUser.get(uId) || 0;
              maxCourseOrdByUser.set(uId, Math.max(prev, Number(row.courseOrd) || 0));
            }
          }
        }

        let insertedCount = 0;
        for (const link of plan.linksToInsert) {
          const alreadyExists = await trx(joinMeta.tableName)
            .where({
              [joinMeta.courseCol]: link.courseId,
              [joinMeta.userCol]: link.userId,
            })
            .first();
          if (alreadyExists) continue;

          const rowPayload = {
            [joinMeta.courseCol]: link.courseId,
            [joinMeta.userCol]: link.userId,
          };
          if (joinMeta.userOrdCol) {
            const nextOrd = (maxUserOrdByCourse.get(link.courseId) || 0) + 1;
            maxUserOrdByCourse.set(link.courseId, nextOrd);
            rowPayload[joinMeta.userOrdCol] = nextOrd;
          }
          if (joinMeta.courseOrdCol) {
            const nextOrd = (maxCourseOrdByUser.get(link.userId) || 0) + 1;
            maxCourseOrdByUser.set(link.userId, nextOrd);
            rowPayload[joinMeta.courseOrdCol] = nextOrd;
          }

          await trx(joinMeta.tableName).insert(rowPayload);
          insertedCount++;
        }

        console.log(`[CourseBackfill] تعداد ${insertedCount} ردیف رابط جدید در ${joinMeta.tableName} ثبت شد.`);
      }
    });

    console.log('[CourseBackfill] عملیات Backfill با موفقیت و به‌صورت کامل اعمال شد.');
  } catch (err) {
    console.error('[CourseBackfill] خطا در اجرای اسکریپت:', err);
    process.exit(1);
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  normalizeText,
  parseCliArgs,
  isOrderCanceled,
  isPaidOrderRow,
  isFullCourseOrderItem,
  buildCourseIndexes,
  resolveFullCourseItem,
  planCourseAccessBackfill,
};
