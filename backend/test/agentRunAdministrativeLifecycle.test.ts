import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { closeDb, getDb, initDb } from '../src/services/db';
import { AgentRunAdministrativeLifecycle } from '../src/services/agentRunAdministrativeLifecycle';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { importRunHeaders } from '../src/services/runs/runImporter';
import { oweWake } from '../src/services/wakes/wakeStore';

let dataDir: string;

function seedRun(id: string, status: 'queued' | 'running' | 'completed', lease = false): void {
  const completedAt = status === 'completed' ? 2 : null;
  getDb().prepare(`INSERT INTO agent_runs (
    id, owner_user_id, workspace_id, effective_definition, invocation_mode, completion_mode,
    task, context_manifest, execution_environment, status, lease_token, lease_owner,
    lease_expires_at, created_at, updated_at, completed_at
  ) VALUES (?, 'owner-a', 'ws-a', ?, 'manual', 'detach', 'task', ?, ?, ?, ?, ?, ?, 1, 1, ?)`)
    .run(
      id,
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1 }),
      status,
      lease ? `lease-${id}` : null,
      lease ? 'instance-a' : null,
      lease ? 99 : null,
      completedAt,
    );
}

describe('AgentRunAdministrativeLifecycle', () => {
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-agent-admin-'));
    process.env.MICHI_DATA_DIR = dataDir;
    closeDb();
    initDb();
    getDb().prepare("INSERT INTO workspaces (id,name,owner_user_id,created_at,updated_at) VALUES ('ws-a','Workspace','owner-a',1,1)").run();
    getDb().prepare(`INSERT INTO agent_definitions (
      id, owner_user_id, scope, workspace_id, name, description, instructions, runtime_profile,
      context_policy, status, revision, created_at, updated_at
    ) VALUES ('definition-a','owner-a','workspace','ws-a','Worker','','Work',?,?,'draft',1,1,1)`)
      .run(JSON.stringify({ version: 1, runtimeId: 'pi' }), JSON.stringify({ version: 1 }));
  });

  afterEach(() => {
    closeDb();
    delete process.env.MICHI_DATA_DIR;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('aborts destructive deletion when a Run remains active or leased', async () => {
    seedRun('run-stuck', 'running', true);
    const lifecycle = new AgentRunAdministrativeLifecycle({
      quiesceRun: async () => {},
      cleanupRun: async () => {},
    });
    await assert.rejects(() => lifecycle.prepareOwnerDeletion('owner-a'), /could not be quiesced.*run-stuck/);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_runs').get() as { count: number }).count, 1);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_owner_deletions').get() as { count: number }).count, 0);
  });

  test('rechecks the deletion barrier inside the delete transaction', async () => {
    seedRun('run-done', 'completed');
    const lifecycle = new AgentRunAdministrativeLifecycle({
      quiesceRun: async () => {},
      cleanupRun: async () => {},
    });
    const prepared = await lifecycle.prepareOwnerDeletion('owner-a');
    seedRun('run-late', 'queued');
    assert.throws(() => new AgentRunsRepository().claimRun(
      'owner-a', 'run-late', 'other-instance', 'late-lease', Date.now() + 30_000, -1,
    ), /being deleted/);
    assert.throws(() => lifecycle.deleteOwnerAgentRows(prepared), /could not be quiesced.*run-late/);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_runs').get() as { count: number }).count, 2);
    lifecycle.abortOwnerDeletion(prepared);
  });

  test('deleting the owner\'s Agent Run rows deletes their Run wakes, and no other wakes', async () => {
    seedRun('run-done', 'completed');
    getDb().exec(`INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('chat', 'ws-a', 'chat', 'idle', 1)`);
    for (const [id, kind, owner] of [['agent-watch-w1', 'run_end', 'owner-a'], ['agent-attention-i1', 'run_question', 'owner-a'],
      ['wf-1-end', 'workflow_end', 'owner-a'], ['agent-watch-w2', 'run_end', 'owner-b']] as const) {
      oweWake({ id, ownerUserId: owner, workspaceId: 'ws-a', targetNodeId: 'chat', sourceKind: kind, sourceRef: `${id}-ref`, callerTurnId: null });
    }
    const lifecycle = new AgentRunAdministrativeLifecycle({ quiesceRun: async () => {}, cleanupRun: async () => {} });
    const prepared = await lifecycle.prepareOwnerDeletion('owner-a');
    lifecycle.deleteOwnerAgentRows(prepared);
    assert.deepEqual((getDb().prepare('SELECT id FROM wakes ORDER BY id').all() as Array<{ id: string }>).map((row) => row.id),
      ['agent-watch-w2', 'wf-1-end']);
    await lifecycle.cleanupPreparedDeletion(prepared);
    lifecycle.finishOwnerDeletion(prepared);
  });

  test('persists failed cleanup and removes the durable job on a later retry', async () => {
    seedRun('run-done', 'completed');
    assert.equal((await importRunHeaders()).written, 1);
    let fail = true;
    const lifecycle = new AgentRunAdministrativeLifecycle({
      quiesceRun: async () => {},
      cleanupRun: async () => {
        if (fail) throw new Error('filesystem busy');
      },
    });
    const prepared = await lifecycle.prepareOwnerDeletion('owner-a');
    getDb().exec('BEGIN');
    try {
      lifecycle.deleteOwnerAgentRows(prepared);
      getDb().exec('COMMIT');
    } catch (error) {
      getDb().exec('ROLLBACK');
      throw error;
    }
    const first = await lifecycle.cleanupPreparedDeletion(prepared);
    assert.equal(getDb().prepare("SELECT 1 FROM runs WHERE id = 'run-done'").get(), undefined);
    assert.deepEqual(first.failed, [{ runId: 'run-done', message: 'filesystem busy' }]);
    fail = false;
    const retried = await lifecycle.retryPendingCleanup();
    assert.deepEqual(retried.cleanedRunIds, ['run-done']);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM agent_run_cleanup_jobs').get() as { count: number }).count, 0);
    lifecycle.finishOwnerDeletion(prepared);
  });
});
