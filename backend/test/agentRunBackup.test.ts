import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunStatus,
  parseAgentRunBackupFragmentV2,
  type CreateAgentDefinitionRequestV1,
  type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { AgentDefinitionsRepository } from '../src/services/agentDefinitionsRepository';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { exportAgentRunBackup, importAgentRunBackup, sanitizePortableBackupJson } from '../src/services/agentRunBackup';

const hash = 'a'.repeat(64);
let dataDir: string;

function definition(scope: 'global' | 'workspace', workspaceId: string | null): CreateAgentDefinitionRequestV1 {
  return {
    version: 1, scope, workspaceId, name: `${scope} worker`, description: 'backup fixture', instructions: 'Work safely.',
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'provider', modelId: 'model' }, fallbackChain: [],
    toolRefs: [], skillRefs: [], mcpServerRefs: [], permissionPolicy: null,
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
    defaultRunTtlMs: null,
  };
}

function effective(): EffectiveAgentDefinitionV1 {
  return {
    version: 1, name: 'Ephemeral worker', description: 'fixture', instructions: 'Work.',
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'provider', modelId: 'model' }, fallbackChain: [],
    capabilitySnapshot: { version: 1, entries: [{ id: 'read', kind: 'tool', revision: '1', schemaHash: hash,
      contentHash: null, configHash: hash, publicConfig: {}, credentialBindingIds: ['binding-private'] }] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 0,
      maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  };
}

describe('Agent Run backup v2', () => {
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-run-backup-'));
    process.env.MICHI_DATA_DIR = dataDir;
    process.env.MICHI_CLOUD = '1';
    closeDb(); initDb();
    const db = getDb();
    db.prepare("INSERT INTO workspaces (id,name,cwd,owner_user_id,created_at,updated_at) VALUES ('ws-source','Source','/private/source','owner-a',1,1)").run();
    db.prepare("INSERT INTO workspaces (id,name,cwd,owner_user_id,created_at,updated_at) VALUES ('ws-dest','Dest','/destination/workspace','owner-b',1,1)").run();
  });

  afterEach(() => {
    closeDb();
    delete process.env.MICHI_DATA_DIR;
    delete process.env.MICHI_CLOUD;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('sanitizes owner/workspace exports and imports active Runs as archived failed history', () => {
    const definitions = new AgentDefinitionsRepository({ createId: (() => { let n = 0; return () => `definition-${++n}`; })() });
    definitions.create('owner-a', definition('global', null), 'global-op');
    definitions.create('owner-a', definition('workspace', 'ws-source'), 'workspace-op');
    const runs = new AgentRunsRepository({ now: () => 10, createId: (kind) => `${kind}-fixture` });
    const run = runs.createRun({
      operationId: 'run-op', ownerUserId: 'owner-a', workspaceId: 'ws-source', definitionId: null,
      definitionRevision: null, effectiveDefinition: effective(), invocationMode: 'manual',
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: 'Back up this Run', contextManifest: { version: 1, entries: [{ kind: 'file', workspacePath: 'notes.md',
        snapshotPath: '/private/run/snapshot/notes.md', size: 4, sha256: hash }], assembledAt: 1, estimatedChars: 4 },
      expectedResult: null, executionEnvironment: { version: 1, kind: 'git_worktree', cwd: '/private/worktree',
        sourceWorkspaceId: 'ws-source', base: 'head', baseRef: 'feat/review', baseCommit: 'abc123', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    const attempt = runs.createAttempt({ operationId: 'attempt-op', ownerUserId: 'owner-a', runId: run.id,
      profileIndex: 0, runtimeProfile: effective().runtimeProfile, recoveryEnvelope: null });
    getDb().prepare('UPDATE agent_run_attempts SET native_resume_token = ? WHERE id = ?')
      .run(JSON.stringify('private-native-token'), attempt.id);
    runs.createWatch('owner-a', 'ws-source', [run.id], { version: 1, kind: 'all' }, 'notify',
      { parentRunId: null, parentNodeId: null, parentTurnId: null }, 'watch-op');

    const workspace = exportAgentRunBackup('owner-a', 'ws-source');
    const ownerFull = exportAgentRunBackup('owner-a', null);
    assert.equal(workspace.definitions.length, 1);
    assert.equal(ownerFull.definitions.length, 2);
    assert.equal(workspace.runs[0].executionEnvironment.cwd, null);
    assert.equal('snapshotPath' in workspace.runs[0].contextManifest.entries[0], false);
    assert.deepEqual(workspace.runs[0].effectiveDefinition.capabilitySnapshot.entries[0].credentialBindingIds, []);
    assert.equal(JSON.stringify(workspace).includes('private-native-token'), false);
    assert.equal(JSON.stringify(workspace).includes('/private/'), false);

    const imported = importAgentRunBackup({ ownerUserId: 'owner-b', fragment: workspace,
      workspaceIdMap: new Map([['ws-source', 'ws-dest']]), now: 100,
      createId: (kind) => `imported-${kind}-${Math.random().toString(36).slice(2)}` });
    assert.equal(imported.importedDefinitions, 1);
    assert.equal(imported.importedRuns, 1);
    const importedRunId = imported.runIds.get(run.id)!;
    const importedRun = new AgentRunsRepository().getRun('owner-b', importedRunId)!;
    assert.equal(importedRun.status, AgentRunStatus.Failed);
    assert.equal(importedRun.archivedAt, 100);
    assert.equal(importedRun.executionEnvironment.cwd, '.');
    assert.equal(importedRun.executionEnvironment.base, 'head');
    assert.equal(importedRun.executionEnvironment.baseRef, 'feat/review');
    assert.equal(importedRun.definitionId, null);
    const importedAttempts = new AgentRunsRepository().listAttempts('owner-b', importedRunId);
    assert.equal(importedAttempts[0].status, 'failed');
    assert.equal(importedAttempts[0].publicSessionId, importedAttempts[0].id);
    assert.equal(importedAttempts[0].error?.category, 'import_interrupted');
    const stored = getDb().prepare('SELECT public_session_id, native_resume_token, lease_token FROM agent_run_attempts a JOIN agent_runs r ON r.id = a.run_id WHERE r.id = ?')
      .get(importedRunId) as { public_session_id: string; native_resume_token: string | null; lease_token: string | null };
    assert.equal(stored.public_session_id, importedAttempts[0].id);
    assert.equal(stored.native_resume_token, null);
    assert.equal(stored.lease_token, null);
    const importedDefinition = new AgentDefinitionsRepository().get(
      'owner-b', imported.definitionIds.get('definition-2')!,
    )!;
    assert.equal(importedDefinition.status, 'draft');
    assert.notEqual(importedDefinition.id, 'definition-2');
  });

  test('a chat\'s owed Run wake is exported for the record, a backup without wakes still parses, and import writes none', () => {
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('chat', 'ws-source', 'chat', 'idle', 1);
      INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES ('parent-turn', 'chat', 'parent-answer', 'completed', 1, 1);`);
    const runs = new AgentRunsRepository({ now: () => 10, createId: (kind) => `${kind}-wake` });
    const run = runs.createRun({
      operationId: 'run-op', ownerUserId: 'owner-a', workspaceId: 'ws-source', definitionId: null,
      definitionRevision: null, effectiveDefinition: effective(), invocationMode: 'manual',
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: 'Wake the chat', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
      expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/private/source',
        sourceWorkspaceId: 'ws-source', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    const watch = runs.createWatch('owner-a', 'ws-source', [run.id], { version: 1, kind: 'manual' }, 'wake',
      { parentRunId: null, parentNodeId: 'chat', parentTurnId: 'parent-turn' }, 'watch-op');
    assert.equal(runs.fireWatch('owner-a', watch.id).wakeId, watch.requestedTurnId);

    const exported = exportAgentRunBackup('owner-a', 'ws-source');
    assert.deepEqual(exported.wakes, [{ version: 1, id: watch.requestedTurnId, sourceKind: 'run_end', sourceRef: watch.id,
      targetNodeId: 'chat', callerTurnId: 'parent-turn', state: 'pending', detail: null, attempts: 0, createdAt: 10 }]);
    assert.deepEqual(exportAgentRunBackup('owner-b', null).wakes, [], 'another owner\'s backup lists none');
    const { wakes: _wakes, ...older } = exported;
    assert.deepEqual(parseAgentRunBackupFragmentV2(older), older, 'a backup from before wakes parses');
    assert.throws(() => parseAgentRunBackupFragmentV2({ ...exported, wakes: [{ ...exported.wakes![0], sourceKind: 'thread_reply' }] }),
      /wakes\[0\]\.sourceKind/);

    const wakeCount = () => (getDb().prepare('SELECT COUNT(*) AS n FROM wakes').get() as { n: number }).n;
    for (const fragment of [exported, older]) {
      importAgentRunBackup({ ownerUserId: 'owner-b', fragment, workspaceIdMap: new Map([['ws-source', 'ws-dest']]), now: 100,
        createId: (kind) => `imported-${kind}-${Math.random().toString(36).slice(2)}` });
    }
    assert.equal(wakeCount(), 1, 'import writes no wakes rows: every imported Watch is cancelled and undeliverable');
  });

  test('workspace export omits owner-global Definitions while preserving effective snapshots', () => {
    const definitions = new AgentDefinitionsRepository({ createId: (() => { let n = 0; return () => `definition-${++n}`; })() });
    const global = definitions.create('owner-a', definition('global', null), 'global-op');
    getDb().prepare("UPDATE agent_definitions SET status = 'enabled' WHERE id = ?").run(global.id);
    const enabledGlobal = definitions.get('owner-a', global.id)!;
    definitions.create('owner-a', definition('workspace', 'ws-source'), 'workspace-op');
    const runs = new AgentRunsRepository({ now: () => 10, createId: (kind) => `${kind}-global-fixture` });
    const run = runs.createRun({
      operationId: 'run-global-op', ownerUserId: 'owner-a', workspaceId: 'ws-source', definitionId: enabledGlobal.id,
      definitionRevision: enabledGlobal.revision, effectiveDefinition: effective(), invocationMode: 'manual',
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: 'Use a global definition', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
      expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/private/source',
        sourceWorkspaceId: 'ws-source', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });

    const workspace = exportAgentRunBackup('owner-a', 'ws-source');
    assert.deepEqual(workspace.definitions.map((item) => item.scope), ['workspace']);
    assert.equal(workspace.runs[0].definitionId, enabledGlobal.id);
    assert.equal(workspace.runs[0].effectiveDefinition.name, 'Ephemeral worker');

    const imported = importAgentRunBackup({ ownerUserId: 'owner-b', fragment: workspace,
      workspaceIdMap: new Map([['ws-source', 'ws-dest']]), now: 100,
      createId: (kind) => `remapped-${kind}-${Math.random().toString(36).slice(2)}` });
    const restored = new AgentRunsRepository().getRun('owner-b', imported.runIds.get(run.id)!)!;
    assert.equal(restored.definitionId, null);
    assert.equal(restored.effectiveDefinition.name, 'Ephemeral worker');
    const [syntheticAttempt] = new AgentRunsRepository().listAttempts('owner-b', restored.id);
    assert.equal(syntheticAttempt.publicSessionId, syntheticAttempt.id);
    assert.equal((getDb().prepare('SELECT public_session_id FROM agent_run_attempts WHERE id = ?')
      .get(syntheticAttempt.id) as { public_session_id: string }).public_session_id, syntheticAttempt.id);
  });

  test('a restored Run is found by the same searches as the Run it was exported from', () => {
    const runs = new AgentRunsRepository({ now: () => 10, createId: (kind) => `${kind}-search-fixture` });
    const run = runs.createRun({
      operationId: 'run-search-op', ownerUserId: 'owner-a', workspaceId: 'ws-source', definitionId: null,
      definitionRevision: null, effectiveDefinition: { ...effective(), name: '  Ärger   Worker ' }, invocationMode: 'manual',
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: '  Fix the\n  login bug ', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
      expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/private/source',
        sourceWorkspaceId: 'ws-source', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    runs.claimRun('owner-a', run.id, 'worker', 'lease', 1_000, 0);
    const attempt = runs.createAttempt({ operationId: 'attempt-search-op', ownerUserId: 'owner-a', runId: run.id,
      profileIndex: 0, runtimeProfile: effective().runtimeProfile, recoveryEnvelope: null });
    runs.appendEventAndProject('owner-a', run.id, 1, { type: AgentRunEventType.RunStatusChanged,
      payload: { version: 1, from: AgentRunStatus.Preparing, to: AgentRunStatus.Running } }, { status: AgentRunStatus.Running });
    runs.finalizeAttempt('owner-a', run.id, attempt.id, 'lease', 'completed', AgentRunStatus.Completed, {
      version: 1, status: 'completed', source: 'submitted',
      handoff: { conclusion: 'Über die Anmeldung', artifactsOrChanges: 'auth-migration.sql', unresolvedIssues: 'Flaky\tretry' },
      artifacts: [], resourceMutations: [], externalActions: [],
    }, null, 2, { type: AgentRunEventType.RunStatusChanged,
      payload: { version: 1, from: AgentRunStatus.Running, to: AgentRunStatus.Completed } });

    const imported = importAgentRunBackup({ ownerUserId: 'owner-b', fragment: exportAgentRunBackup('owner-a', 'ws-source'),
      workspaceIdMap: new Map([['ws-source', 'ws-dest']]), now: 100,
      createId: (kind) => `search-${kind}-${Math.random().toString(36).slice(2)}` });
    const restoredId = imported.runIds.get(run.id)!;
    const searchColumns = (id: string) => ({ ...getDb().prepare(`SELECT task_search_text, agent_name_snapshot, handoff_search_text
      FROM agent_runs WHERE id = ?`).get(id) as Record<string, string> });
    assert.deepEqual(searchColumns(restoredId), searchColumns(run.id));
    for (const q of ['the login bug', 'ärger worker', 'auth-migration', 'über', 'flaky retry']) {
      assert.deepEqual(runs.listRuns('owner-a', { version: 1, workspaceId: 'ws-source', q }).map((item) => item.id), [run.id], q);
      assert.deepEqual(runs.listRuns('owner-b', { version: 1, workspaceId: 'ws-dest', q, includeArchived: true }).map((item) => item.id), [restoredId], q);
    }
  });

  test('sanitizing drops secret fields however their names are written', () => {
    const secrets = ['API_KEY', 'PASSWORD', 'SECRET', 'apikey', 'APIKey', 'GITHUB_TOKEN', 'OPENAI_API_KEY',
      'AWS_SECRET_ACCESS_KEY', 'X-Api-Key', 'githubToken', 'clientSecret', 'client_secret', 'privateKey', 'credentials', 'token'];
    const kept = { inputTokens: 1, maxTokens: 2, author: 'a', oauth: 'o', changedFiles: ['notes.md'] };
    assert.deepEqual(sanitizePortableBackupJson({ ...Object.fromEntries(secrets.map((key) => [key, 'secret-value'])), ...kept }), kept);
  });

  test('export drops ALL-CAPS secrets from runtime options and keeps emptied credential bindings', () => {
    const runtimeProfile = { version: 1 as const, runtimeId: 'pi', options: { GITHUB_TOKEN: 'ghp_private', region: 'us' } };
    new AgentDefinitionsRepository({ createId: () => 'definition-options' })
      .create('owner-a', { ...definition('workspace', 'ws-source'), runtimeProfile }, 'options-op');
    const runs = new AgentRunsRepository({ now: () => 10, createId: (kind) => `${kind}-options` });
    const run = runs.createRun({
      operationId: 'run-options-op', ownerUserId: 'owner-a', workspaceId: 'ws-source', definitionId: null,
      definitionRevision: null, effectiveDefinition: { ...effective(), runtimeProfile }, invocationMode: 'manual',
      completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
      parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
      task: 'Use options', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
      expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/private/source',
        sourceWorkspaceId: 'ws-source', snapshotHash: hash, createdAt: 1 }, expiresAt: null,
      initialEvent: { type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: null, to: AgentRunStatus.Queued } },
    });
    runs.createAttempt({ operationId: 'attempt-options-op', ownerUserId: 'owner-a', runId: run.id,
      profileIndex: 0, runtimeProfile, recoveryEnvelope: null });

    const exported = exportAgentRunBackup('owner-a', 'ws-source');
    assert.equal(JSON.stringify(exported).includes('ghp_private'), false);
    assert.deepEqual(exported.definitions[0].runtimeProfile.options, { region: 'us' });
    assert.deepEqual(exported.attempts[0].runtimeProfile.options, { region: 'us' });
    assert.deepEqual(exported.runs[0].effectiveDefinition.capabilitySnapshot.entries[0].credentialBindingIds, []);
  });
});
