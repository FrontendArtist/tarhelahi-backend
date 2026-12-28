'use strict';

/**
 * اجرای دستی همگام‌سازی یک‌طرفهٔ استان و شهر از بای‌مانی به Strapi (SHIP-GEO-02 / I20).
 *
 * استفاده:
 *   node scripts/sync-geography-from-byemoney.js --dry-run   (پیش‌فرض؛ فقط گزارش تطبیق بدون نوشتن)
 *   node scripts/sync-geography-from-byemoney.js --apply     (اعمال اتمی در تراکنش دیتابیس)
 */

const { createStrapi, compileStrapi } = require('@strapi/strapi');
const {
  getLocalityAuthority,
  syncFromByeMoney,
} = require('../src/services/byeMoneyGeographySync');

function parseArgs(argv) {
  const args = new Set(argv.slice(2));
  const apply = args.has('--apply');
  const dryRun = args.has('--dry-run') || !apply;
  if (apply && args.has('--dry-run')) {
    throw new Error('Choose either --dry-run or --apply, not both.');
  }
  return { dryRun };
}

async function main() {
  const { dryRun } = parseArgs(process.argv);
  const authority = getLocalityAuthority(process.env);
  if (authority !== 'byemoney') {
    throw new Error(
      `LOCALITY_AUTHORITY is "${authority}". Set LOCALITY_AUTHORITY=byemoney before syncing from ByeMoney.`,
    );
  }

  const appContext = await compileStrapi();
  const strapi = await createStrapi(appContext).load();
  try {
    const result = await syncFromByeMoney(strapi, { dryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await strapi.destroy();
  }
}

main().catch((error) => {
  const payload = {
    error: error?.code || 'GEOGRAPHY_SYNC_FAILED',
    status: error?.status ?? null,
    message: error?.message || String(error),
    ...(error?.report ? { report: error.report } : {}),
  };
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
});
