#!/usr/bin/env node
/**
 * SQLite DB maintenance for r2-minio-sync.
 * - VACUUM: reclaim space after deletes
 * - Optional: purge SyncJob records older than N days (default: 30)
 *
 * Usage:
 *   node scripts/db-maintenance.js              # VACUUM only
 *   node scripts/db-maintenance.js --purge 30   # VACUUM + purge jobs older than 30 days
 *
 * Run periodically via cron, e.g. weekly:
 *   0 3 * * 0 cd /path/to/app && node scripts/db-maintenance.js --purge 30
 */

const fs = require('fs');
const path = require('path');

const dbPath = path.resolve(__dirname, '../prisma/dev.db');
const defaultPurgeDays = 30;

function getDb() {
  if (!fs.existsSync(dbPath)) {
    console.error('Database not found:', dbPath);
    process.exit(1);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require('better-sqlite3');
  return new Database(dbPath);
}

function vacuum(db) {
  db.exec('VACUUM');
  console.log('VACUUM completed.');
}

function purgeOldJobs(db, olderThanDays) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - olderThanDays);
  const cutoffIso = cutoff.toISOString();
  const result = db.prepare('DELETE FROM SyncJob WHERE createdAt < ?').run(cutoffIso);
  console.log(`Purged ${result.changes} SyncJob record(s) older than ${olderThanDays} days (before ${cutoffIso}).`);
}

function main() {
  const purgeDays = (() => {
    const i = process.argv.indexOf('--purge');
    if (i === -1 || !process.argv[i + 1]) return null;
    const n = parseInt(process.argv[i + 1], 10);
    return Number.isFinite(n) && n > 0 ? n : defaultPurgeDays;
  })();

  const db = getDb();
  try {
    if (purgeDays !== null) {
      purgeOldJobs(db, purgeDays);
    }
    vacuum(db);
  } finally {
    db.close();
  }
}

main();
