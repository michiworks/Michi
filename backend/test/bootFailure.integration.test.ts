/**
 * A backend whose database cannot be opened records why before it dies, where
 * the app that forked it (electron/main.ts backendStartupError) and a person
 * look: an exit right after a throw loses what the backend.log stream holds.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const backendRoot = path.resolve(__dirname, '..');

test('a backend that refuses its database exits with the reason in startup-error.json and backend.log', { timeout: 60_000 }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-boot-failure-'));
  const dirs = { HOME: root, MICHI_DATA_DIR: path.join(root, 'data'), MICHI_LOG_DIR: path.join(root, 'logs'), MICHI_CONFIG_DIR: path.join(root, 'config') };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  // Below the oldest schema initDb upgrades.
  const raw = new DatabaseSync(path.join(dirs.MICHI_DATA_DIR, 'data.db'));
  raw.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '8');");
  raw.close();

  // Type-checking the whole server graph takes longer than the test budget; the build covers types.
  const env: NodeJS.ProcessEnv = { ...process.env, ...dirs, PORT: '0', MICHI_ENABLED_RUNTIMES: 'pi', TS_NODE_TRANSPILE_ONLY: '1' };
  delete env.MICHI_REMOTE_ACCESS;
  delete env.MICHI_REQUIRE_AUTH;
  delete env.MICHI_CLOUD;
  const result = spawnSync(process.execPath, ['--experimental-sqlite', '--require', 'ts-node/register', 'src/server.ts'], {
    cwd: backendRoot, env, encoding: 'utf8', timeout: 45_000,
  });

  assert.equal(result.status, 1, result.stderr);
  const record = JSON.parse(fs.readFileSync(path.join(dirs.MICHI_DATA_DIR, 'startup-error.json'), 'utf8'));
  assert.equal(record.pid, result.pid);
  assert.equal(record.code, 'unsupported_schema');
  assert.match(record.message, /data\.db predates schema/);
  assert.match(fs.readFileSync(path.join(dirs.MICHI_LOG_DIR, 'backend.log'), 'utf8'), /backend cannot start.*unsupported_schema/);
  fs.rmSync(root, { recursive: true, force: true });
});
