/**
 * Selective backups (services/backupArchive.ts, routes/backup.ts): the picker's
 * sizes, and an export of the chosen Workspaces and parts as a streamed
 * archive written by a worker. Restores: backupSelectiveRestore.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AgentRunCompletionMode, AgentRunEventType, AgentRunStatus, DEFAULT_BACKUP_INCLUDE, type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { saveWorkspace } from '../src/services/dbRepository';
import { backupUrl, contents, exportArchive, records, seedWorkspace, useBackupServer } from './helpers/selectiveBackup';

useBackupServer();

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

test('a malformed selection or a Workspace the caller cannot export is refused before any byte', async () => {
  seedWorkspace('ws-a', 'Alpha');
  const post = (body: unknown) => fetch(`${backupUrl()}/backup/export`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ workspaceIds: [], include: DEFAULT_BACKUP_INCLUDE })).status, 400);
  assert.equal((await post({ workspaceIds: ['ws-a'], include: { artifacts: true } })).status, 400);
  const missing = await post({ workspaceIds: ['ws-a', 'ws-nope'], include: DEFAULT_BACKUP_INCLUDE });
  assert.equal(missing.status, 404);
  assert.match((await missing.json() as { error: string }).error, /ws-nope/);
});
