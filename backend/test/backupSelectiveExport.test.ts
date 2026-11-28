/**
 * Selective backups (services/backupArchive.ts, routes/backup.ts): the picker's
 * sizes, an export of the chosen Workspaces and parts as a streamed archive
 * written by a worker, and an import that restores only the chosen Workspaces
 * and refuses a file cut short.
 */
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import {
  AgentRunCompletionMode, AgentRunEventType, AgentRunStatus, DEFAULT_BACKUP_INCLUDE,
  type BackupContents, type BackupInclude, type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import { setupBackupRoutes } from '../src/routes/backup';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveContext, saveMessage, saveNode, saveTree, saveWorkspace, type ContextRow } from '../src/services/dbRepository';

let dataDir: string;
let server: Server | undefined;
let baseUrl = '';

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

const toolCalls = JSON.stringify([{ id: 'call-1', title: 'Read', status: 'completed', kind: 'read',
  inputJson: '{"path":"notes.md"}', output: 'x'.repeat(5_000) }]);

/** A Workspace with one live and one archived conversation, an Artifact, and tool output on the live one. */
function seedWorkspace(id: string, name: string): void {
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
  saveContext({ id: `${id}-ctx`, workspace_id: id, name: 'Notes', file_path: `.contexts/${id}.md`, size: 1, auto_inject: 0,
    source: 'user', type: 'doc', kind: 'embedded', created_at: 1, updated_at: 1 } as ContextRow);
}

function seedRun(workspaceId: string, title: string): void {
  const hash = 'a'.repeat(64);
  const effective: EffectiveAgentDefinitionV1 = {
    version: 1, name: 'Worker', description: 'fixture', instructions: 'Work.',
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'provider', modelId: 'model' }, fallbackChain: [],
    capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 0,
      maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  };
  new AgentRunsRepository().createRun({
    operationId: `run-${workspaceId}`, ownerUserId: LOCAL_AGENT_OWNER_ID, workspaceId, definitionId: null,
    definitionRevision: null, effectiveDefinition: effective, invocationMode: 'manual',
    completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
    parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null, title,
    task: 'Summarise', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
    expectedResult: null, executionEnvironment: { version: 1, kind: 'git_worktree', cwd: '/private/worktree',
      sourceWorkspaceId: workspaceId, base: 'head', baseCommit: 'abc123', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
    initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
  });
}

async function contents(): Promise<BackupContents> {
  const response = await fetch(`${baseUrl}/backup/contents`);
  assert.equal(response.status, 200);
  return await response.json() as BackupContents;
}

async function exportArchive(workspaceIds: string[], include: BackupInclude = DEFAULT_BACKUP_INCLUDE): Promise<Buffer> {
  const response = await fetch(`${baseUrl}/backup/export`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceIds, include }) });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'application/gzip');
  assert.match(response.headers.get('content-disposition') ?? '', /michi-backup-.*\.jsonl\.gz/);
  return Buffer.from(await response.arrayBuffer());
}

function records(archive: Buffer): Array<Record<string, any>> {
  return gunzipSync(archive).toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
}

async function importArchive(archive: Buffer, workspaces?: string[]): Promise<{ status: number; body: any }> {
  const query = workspaces ? `&workspaces=${workspaces.map(encodeURIComponent).join(',')}` : '';
  const response = await fetch(`${baseUrl}/backup/import?mode=merge${query}`, { method: 'POST',
    headers: { 'content-type': 'application/gzip' }, body: archive });
  return { status: response.status, body: await response.json() };
}

const count = (sql: string, ...args: string[]) => (getDb().prepare(sql).get(...args) as { n: number }).n;

test('the picker measures each Workspace\'s parts without the assistant\'s Workspace', async () => {
  seedWorkspace('ws-a', 'Alpha');
  saveWorkspace({ id: 'ws-system', name: 'Michi assistant', created_at: 1, updated_at: 1,
    settings: JSON.stringify({ system: 'michi-assistant' }) });
  const result = await contents();
  const alpha = result.workspaces.find((workspace) => workspace.id === 'ws-a')!;
  assert.deepEqual([alpha.conversations, alpha.archivedConversations, alpha.artifacts], [1, 1, 1]);
  assert.ok(alpha.bytes.toolOutput >= 4_000, 'the tool result counts as tool output');
  assert.ok(alpha.bytes.conversations > 0 && alpha.bytes.archived > 0);
  assert.ok(result.gzipRatio > 0 && result.gzipRatio <= 1);
});

test('an export holds only the chosen Workspaces, without archived conversations or tool results by default', async () => {
  seedWorkspace('ws-a', 'Alpha');
  seedWorkspace('ws-b', 'Beta');
  const lines = records(await exportArchive(['ws-a']));
  assert.equal(lines[0].version, 4);
  assert.deepEqual(lines[0].workspaces, [{ id: 'ws-a', name: 'Alpha', conversations: 1, messages: 2 }]);
  const workspace = lines.find((line) => line.type === 'workspace')!;
  assert.deepEqual(workspace.trees.map((tree: { id: string }) => tree.id), ['ws-a-tree-live']);
  assert.deepEqual(workspace.contexts.map((context: { id: string }) => context.id), ['ws-a-ctx']);
  const rows = lines.filter((line) => line.type === 'messages').flatMap((line) => line.rows);
  assert.deepEqual(rows.map((row: { id: string }) => row.id), ['ws-a-live-m1', 'ws-a-live-m2']);
  assert.deepEqual(JSON.parse(rows[1].tool_calls), [{ id: 'call-1', title: 'Read', status: 'completed', kind: 'read',
    inputJson: '{"path":"notes.md"}' }]);
  assert.equal(lines.at(-1)!.type, 'end');
  assert.equal(lines.some((line) => JSON.stringify(line).includes('ws-b')), false);
});

test('each part can be included or left out', async () => {
  seedWorkspace('ws-a', 'Alpha');
  seedRun('ws-a', '/compact the menu');
  const all = records(await exportArchive(['ws-a'], { artifacts: true, archived: true, toolOutput: true, agentRuns: true }));
  const rows = all.filter((line) => line.type === 'messages').flatMap((line) => line.rows);
  assert.equal(rows.length, 4);
  assert.equal(JSON.parse(rows.find((row: { id: string }) => row.id === 'ws-a-live-m2').tool_calls)[0].output.length, 5_000);
  const agents = all.find((line) => line.type === 'agents')!.agents;
  assert.equal(agents.runs.length, 1, 'a Run titled like a path still exports');
  assert.equal(agents.runs[0].title, 'not-exported');

  const none = records(await exportArchive(['ws-a'], { artifacts: false, archived: true, toolOutput: false, agentRuns: false }));
  assert.deepEqual(none.find((line) => line.type === 'workspace')!.contexts, []);
  assert.equal(none.find((line) => line.type === 'agents')!.agents.runs.length, 0);
  assert.equal(none.find((line) => line.type === 'agents')!.agents.events.length, 0);
});

test('a restore takes only the Workspaces chosen from the file', async () => {
  seedWorkspace('ws-a', 'Alpha');
  seedWorkspace('ws-b', 'Beta');
  const archive = await exportArchive(['ws-a', 'ws-b']);
  const result = await importArchive(archive, ['ws-b']);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.workspaceCount, 1);
  const restored = result.body.workspaceIds['ws-b'] as string;
  assert.equal(count("SELECT COUNT(*) AS n FROM workspaces WHERE name = 'Beta'"), 2);
  assert.equal(count("SELECT COUNT(*) AS n FROM workspaces WHERE name = 'Alpha'"), 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM messages m JOIN nodes n ON n.id = m.node_id WHERE n.workspace_id = ?', restored), 2);
});

test('a file cut short, damaged or naming no chosen Workspace is refused whole', async () => {
  seedWorkspace('ws-a', 'Alpha');
  const archive = await exportArchive(['ws-a']);
  const text = gunzipSync(archive).toString('utf8').trim().split('\n');
  const before = count('SELECT COUNT(*) AS n FROM workspaces');

  const cut = await importArchive(gzipSync(Buffer.from(`${text.slice(0, -1).join('\n')}\n`)));
  assert.equal(cut.status, 400);
  assert.match(cut.body.error, /incomplete/);
  const damaged = await importArchive(Buffer.concat([archive.subarray(0, 20), Buffer.from('not gzip at all')]));
  assert.equal(damaged.status, 400);
  const elsewhere = await importArchive(archive, ['ws-missing']);
  assert.equal(elsewhere.status, 400);
  assert.equal(count('SELECT COUNT(*) AS n FROM workspaces'), before);
});

test('a malformed selection or a Workspace the caller cannot export is refused before any byte', async () => {
  seedWorkspace('ws-a', 'Alpha');
  const post = (body: unknown) => fetch(`${baseUrl}/backup/export`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ workspaceIds: [], include: DEFAULT_BACKUP_INCLUDE })).status, 400);
  assert.equal((await post({ workspaceIds: ['ws-a'], include: { artifacts: true } })).status, 400);
  const missing = await post({ workspaceIds: ['ws-a', 'ws-nope'], include: DEFAULT_BACKUP_INCLUDE });
  assert.equal(missing.status, 404);
  assert.match((await missing.json() as { error: string }).error, /ws-nope/);
});
