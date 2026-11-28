/**
 * Database compaction (services/dbCompaction.ts, wired into initDb): a data.db
 * in auto_vacuum NONE is vacuumed once into INCREMENTAL mode, announced in
 * startup-task.json while it runs; later starts reclaim free pages above
 * 64 MiB, and MICHI_CLOUD=1 leaves the database alone.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { closeDb, getDbPath, initDb } from '../src/services/db';

const ENV = ['MICHI_CLOUD', 'MICHI_REQUIRE_AUTH', 'MICHI_SKIP_MIGRATION_SNAPSHOT'];
const MIB = 1024 * 1024;

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-db-compaction-'));
  process.env.MICHI_DATA_DIR = dataDir;
  for (const name of ENV) delete process.env[name];
  closeDb();
});

afterEach(() => {
  closeDb();
  for (const name of ENV) delete process.env[name];
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function pragma(db: DatabaseSync, name: string): number {
  return Number((db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[name]);
}

function freeBytes(db: DatabaseSync): number {
  return pragma(db, 'freelist_count') * pragma(db, 'page_size');
}

/** Write `mib` MiB into a table and drop it again, leaving that much in free pages. */
function leaveFreePages(db: DatabaseSync, mib: number): void {
  db.exec('CREATE TABLE junk (data BLOB)');
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${mib})
    INSERT INTO junk SELECT zeroblob(${MIB}) FROM n`);
  db.exec('DROP TABLE junk');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

/** A migrated data.db back in auto_vacuum NONE with `mib` MiB of free pages, as databases were before. */
function legacyDatabase(mib: number): void {
  initDb();
  closeDb();
  const raw = new DatabaseSync(getDbPath());
  try {
    raw.exec('PRAGMA auto_vacuum = NONE');
    raw.exec('VACUUM');
    leaveFreePages(raw, mib);
    assert.equal(pragma(raw, 'auto_vacuum'), 0);
    assert.ok(freeBytes(raw) >= mib * MIB * 0.9);
  } finally {
    raw.close();
  }
}

test('a database in auto_vacuum NONE is vacuumed once into incremental mode', () => {
  legacyDatabase(8);
  const sizeBefore = fs.statSync(getDbPath()).size;

  const db = initDb();

  assert.equal(pragma(db, 'auto_vacuum'), 2);
  assert.equal(pragma(db, 'freelist_count'), 0);
  assert.ok(fs.statSync(getDbPath()).size < sizeBefore - 7 * MIB);
  assert.equal((db.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check, 'ok');
});

test('a new database starts in incremental mode', () => {
  const db = initDb();
  assert.equal(pragma(db, 'auto_vacuum'), 2);
});

test('the one-time VACUUM is announced in startup-task.json for the desktop app, and the file goes after', (t) => {
  legacyDatabase(2);
  const file = path.join(dataDir, 'startup-task.json');
  const seen: unknown[] = [];
  const originalExec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql === 'VACUUM') seen.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    return originalExec.call(this, sql);
  });

  initDb();

  assert.equal(seen.length, 1);
  assert.deepEqual({ ...(seen[0] as object), startedAt: 0 }, { task: 'vacuum', pid: process.pid, startedAt: 0 });
  assert.equal(fs.existsSync(file), false);
});

test('later starts reclaim free pages above 64 MiB and leave smaller amounts', () => {
  leaveFreePages(initDb(), 8);
  closeDb();
  const small = initDb();
  assert.ok(freeBytes(small) >= 7 * MIB, 'below the threshold the free pages stay');

  leaveFreePages(small, 70);
  closeDb();
  const reopened = initDb();
  assert.equal(pragma(reopened, 'freelist_count'), 0);
  assert.ok(fs.statSync(getDbPath()).size < 70 * MIB);
});

test('with MICHI_CLOUD=1 the database is left in its mode', () => {
  legacyDatabase(2);
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_SKIP_MIGRATION_SNAPSHOT = '1';

  const db = initDb();

  assert.equal(pragma(db, 'auto_vacuum'), 0);
  assert.ok(freeBytes(db) > 0);
});
