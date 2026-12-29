/**
 * Setup for the selective backup tests (backupSelectiveExport.test.ts,
 * backupSelectiveRestore.test.ts): each test gets a data.db of its own and the
 * backup routes on a loopback server. Every picker read and export starts
 * backupArchiveWorker.ts, which compiles its whole import graph (about 150
 * files, over 2 s), so the tests are two files: one took a file's 30 s.
 */
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach } from 'node:test';
import { DEFAULT_BACKUP_INCLUDE, type BackupContents, type BackupInclude } from 'michi-shared';
import { setupBackupRoutes } from '../../src/routes/backup';
import { closeDb, getDb, initDb } from '../../src/services/db';
import { saveContext, saveMessage, saveNode, saveTree, saveWorkspace, type ContextRow } from '../../src/services/dbRepository';

let baseUrl = '';
/** The backup routes' address in the running test. */
export const backupUrl = (): string => baseUrl;

/** Gives each test of the calling file its own data.db and server. */
export function useBackupServer(): void {
  let dataDir: string;
  let server: Server | undefined;
  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-selective-backup-'));
    process.env.MICHI_DATA_DIR = dataDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use('/api', setupBackupRoutes());
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api`;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
    closeDb();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
}

const toolCalls = JSON.stringify([{ id: 'call-1', title: 'Read', status: 'completed', kind: 'read',
  inputJson: '{"path":"notes.md"}', output: 'x'.repeat(5_000) }]);

/** A Workspace with one live and one archived conversation, an Artifact, and tool output on the live one. */
export function seedWorkspace(id: string, name: string): void {
  saveWorkspace({ id, name, created_at: 1, updated_at: 1 });
  for (const [tree, archived] of [['live', false], ['old', true]] as const) {
    const nodeId = `${id}-${tree}`;
    saveNode({ id: nodeId, workspace_id: id, kind: 'chat', title: tree, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    saveTree({ id: `${id}-tree-${tree}`, workspace_id: id, root_node_id: nodeId, name: tree, last_active_at: 1, created_at: 1,
      archived_at: archived ? 5 : null });
    getDb().prepare('UPDATE nodes SET tree_id = ? WHERE id = ?').run(`${id}-tree-${tree}`, nodeId);
    saveMessage({ id: `${nodeId}-m1`, node_id: nodeId, role: 'user', content: `question in ${tree}`, seq: 0, created_at: 1 });
    saveMessage({ id: `${nodeId}-m2`, node_id: nodeId, role: 'assistant', content: `answer in ${tree}`, seq: 1, created_at: 2,
      tool_calls: toolCalls });
  }
  saveContext({ id: `${id}-ctx`, workspace_id: id, name: 'Notes', file_path: `.contexts/${id}.md`, size: 1,
    source: 'user', type: 'doc', kind: 'embedded', created_at: 1, updated_at: 1 } as ContextRow);
}

export async function contents(): Promise<BackupContents> {
  const response = await fetch(`${baseUrl}/backup/contents`);
  assert.equal(response.status, 200);
  return await response.json() as BackupContents;
}

export async function exportArchive(workspaceIds: string[], include: BackupInclude = DEFAULT_BACKUP_INCLUDE): Promise<Buffer> {
  const response = await fetch(`${baseUrl}/backup/export`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceIds, include }) });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'application/gzip');
  assert.match(response.headers.get('content-disposition') ?? '', /michi-backup-.*\.jsonl\.gz/);
  return Buffer.from(await response.arrayBuffer());
}

export function records(archive: Buffer): Array<Record<string, any>> {
  return gunzipSync(archive).toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
}

export async function importArchive(archive: Buffer, workspaces?: string[]): Promise<{ status: number; body: any }> {
  const query = workspaces ? `&workspaces=${workspaces.map(encodeURIComponent).join(',')}` : '';
  const response = await fetch(`${baseUrl}/backup/import?mode=merge${query}`, { method: 'POST',
    headers: { 'content-type': 'application/gzip' }, body: archive });
  return { status: response.status, body: await response.json() };
}

export const count = (sql: string, ...args: string[]) => (getDb().prepare(sql).get(...args) as { n: number }).n;
