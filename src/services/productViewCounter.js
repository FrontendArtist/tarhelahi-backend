'use strict';

const DOCUMENT_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const BOT_UA_REGEX = /bot|crawler|spider|slurp|bingpreview|lighthouse|headless|facebookexternalhit|whatsapp|telegrambot/i;
const FLUSH_INTERVAL_MS = 60 * 1000;
const MAX_BUFFERED_KEYS = 5000;
const FLUSH_THRESHOLD = 200;

const pendingViews = new Map();
let flushTimer = null;
let isFlushing = false;

function isValidDocumentId(id) {
  return typeof id === 'string' && DOCUMENT_ID_REGEX.test(id);
}

function isBotUserAgent(ua) {
  if (typeof ua !== 'string' || !ua.trim()) return false;
  return BOT_UA_REGEX.test(ua);
}

function requeueViews(entries) {
  for (const [docId, delta] of entries) {
    if (!delta || delta <= 0) continue;
    if (!pendingViews.has(docId) && pendingViews.size >= MAX_BUFFERED_KEYS) {
      continue;
    }
    pendingViews.set(docId, (pendingViews.get(docId) || 0) + delta);
  }
}

/**
 * Buffers a product view in memory without touching the database or invalidating caches.
 */
function recordView(documentId, strapi) {
  const docId = typeof documentId === 'string' ? documentId.trim() : '';
  if (!isValidDocumentId(docId)) {
    return false;
  }

  if (!pendingViews.has(docId) && pendingViews.size >= MAX_BUFFERED_KEYS) {
    // Buffer full; trigger a non-blocking flush and drop only the overflow entry.
    if (strapi) {
      flush(strapi).catch(() => {});
    }
    return false;
  }

  pendingViews.set(docId, (pendingViews.get(docId) || 0) + 1);

  if (strapi && pendingViews.size >= FLUSH_THRESHOLD) {
    flush(strapi).catch(() => {});
  }

  return true;
}

/**
 * Atomically drains the in-memory view buffer and increments both draft & published rows
 * via raw Knex without modifying `updated_at` or triggering Strapi lifecycles.
 */
async function flush(strapi) {
  if (isFlushing || pendingViews.size === 0) {
    return { flushed: 0 };
  }

  const knex = strapi?.db?.connection;
  if (!knex) {
    return { flushed: 0 };
  }

  isFlushing = true;
  const batch = Array.from(pendingViews.entries());
  pendingViews.clear();

  let flushed = 0;
  try {
    const hasTable = await knex.schema.hasTable('products');
    if (!hasTable) {
      return { flushed: 0 };
    }
    const hasColumn = await knex.schema.hasColumn('products', 'view_count');
    if (!hasColumn) {
      return { flushed: 0 };
    }

    const failed = [];
    for (const [docId, delta] of batch) {
      if (!delta || delta <= 0) continue;
      try {
        await knex('products')
          .where({ document_id: docId })
          .update({
            view_count: knex.raw('COALESCE(view_count, 0) + ?', [delta]),
          });
        flushed += delta;
      } catch (err) {
        failed.push([docId, delta]);
        strapi?.log?.warn?.(`[ProductViewCounter] flush failed for ${docId}: ${err.message}`);
      }
    }

    if (failed.length > 0) {
      requeueViews(failed);
    }
  } catch (err) {
    requeueViews(batch);
    strapi?.log?.warn?.(`[ProductViewCounter] flush failed: ${err.message}`);
  } finally {
    isFlushing = false;
  }

  return { flushed };
}

function startFlushTimer(strapi) {
  if (flushTimer) {
    return flushTimer;
  }
  flushTimer = setInterval(() => {
    flush(strapi).catch(() => {});
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
  return flushTimer;
}

async function stopAndFlush(strapi) {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  return flush(strapi);
}

module.exports = {
  isValidDocumentId,
  isBotUserAgent,
  recordView,
  flush,
  startFlushTimer,
  stopAndFlush,
  _internal: {
    pendingViews,
    DOCUMENT_ID_REGEX,
    BOT_UA_REGEX,
    FLUSH_INTERVAL_MS,
    MAX_BUFFERED_KEYS,
    FLUSH_THRESHOLD,
    reset() {
      pendingViews.clear();
      if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      isFlushing = false;
    },
  },
};
