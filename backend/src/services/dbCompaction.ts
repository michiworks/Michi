import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isOwnerScopedAccess } from './accessPolicy';
import { withDatabaseStartupTask } from './databaseStartupTask';
import { log } from './logger';

/**
 * Returns the space deleted rows leave in data.db to the file system.
 *
 * With auto_vacuum NONE, SQLite keeps freed pages inside the file for reuse,
 * so after large deletions the file, and every pre-migration snapshot copied
 * from it, stays at its peak size (one data.db was 70% free pages). A database
 * still in that mode is switched once to auto_vacuum INCREMENTAL by a VACUUM,
 * which also rewrites it without the free pages (about 17 s for 0.8 GB of
 * data, a one-time slow start, which the desktop app shows while it waits).
 * After that, each start hands the free pages
 * back with PRAGMA incremental_vacuum once they exceed RECLAIM_MIN_BYTES.
 *
 * initDb calls this after migrations, while its connection is the only one.
 * Nothing here stops startup: a failure, or too little free disk space for the
 * VACUUM, is logged and the database is used as it is. With MICHI_CLOUD=1 one
 * database holds every account, and rewriting it would hold startup for long,
 * so it is skipped there.
 */

const AUTO_VACUUM_INCREMENTAL = 2;
const RECLAIM_MIN_BYTES = 64 * 1024 * 1024;
/** VACUUM writes a temporary copy of the data, then the data again into the database. */
const VACUUM_SPACE_FACTOR = 2.2;

export function compactDatabase(db: DatabaseSync): void {
  if (isOwnerScopedAccess()) return;
  const dbPath = databaseFile(db);
  if (!dbPath) return;
  try {
    if (pragma(db, 'auto_vacuum') === AUTO_VACUUM_INCREMENTAL) reclaimFreePages(db, dbPath);
    else switchToIncremental(db, dbPath);
  } catch (err) {
    log.warn('boot', 'database compaction failed; using the database as it is', { db: dbPath, error: (err as Error).message });
  }
}

function switchToIncremental(db: DatabaseSync, dbPath: string): void {
  const before = pageBytes(db);
  const needed = Math.ceil((before.total - before.free) * VACUUM_SPACE_FACTOR);
  const available = freeDiskBytes(path.dirname(dbPath));
  if (available !== null && available < needed) {
    log.warn('boot', 'too little free disk space to vacuum the database; using it as it is', { db: dbPath, freeDiskBytes: available, neededBytes: needed });
    return;
  }
  // A large database takes a while; a log that ends here explains a slow start.
  log.info('boot', 'vacuuming the database once to switch it to incremental auto_vacuum', { db: dbPath, bytes: before.total, freeBytes: before.free });
  const startedAt = performance.now();
  withDatabaseStartupTask(path.dirname(dbPath), 'vacuum', () => {
    db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    db.exec('VACUUM');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  });
  log.info('boot', 'database vacuumed', {
    db: dbPath,
    beforeBytes: before.total,
    afterBytes: pageBytes(db).total,
    autoVacuum: pragma(db, 'auto_vacuum'),
    durationMs: Math.round(performance.now() - startedAt),
  });
}

function reclaimFreePages(db: DatabaseSync, dbPath: string): void {
  const before = pageBytes(db);
  if (before.free < RECLAIM_MIN_BYTES) return;
  const startedAt = performance.now();
  withDatabaseStartupTask(path.dirname(dbPath), 'vacuum', () => {
    db.exec('PRAGMA incremental_vacuum');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  });
  log.info('boot', 'database free pages reclaimed', {
    db: dbPath,
    beforeBytes: before.total,
    afterBytes: pageBytes(db).total,
    durationMs: Math.round(performance.now() - startedAt),
  });
}

/** The main database's file; empty (null) for an in-memory or temporary database. */
function databaseFile(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get() as { file: string } | undefined;
  return row?.file || null;
}

function pragma(db: DatabaseSync, name: 'auto_vacuum' | 'page_count' | 'freelist_count' | 'page_size'): number {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, number>;
  return Number(row[name]);
}

function pageBytes(db: DatabaseSync): { total: number; free: number } {
  const size = pragma(db, 'page_size');
  return { total: pragma(db, 'page_count') * size, free: pragma(db, 'freelist_count') * size };
}

function freeDiskBytes(dir: string): number | null {
  try {
    const stats = fs.statfsSync(dir);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}
