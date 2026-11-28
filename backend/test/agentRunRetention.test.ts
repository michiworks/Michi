import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunStatus, MAX_RUN_TTL_MS, MIN_RUN_TTL_MS, type AgentRunDtoV1, type AgentRunListQueryV1 } from 'michi-shared';
import { AgentRunRetention, deriveRunExpiresAt } from '../src/agents/runs/agentRunRetention';
import type { AgentRunChangesV1 } from '../src/services/agentRunActions';

const noWorktrees = { changes: async () => assert.fail('unexpected worktree inspection') };

describe('Agent Run retention', () => {
  test('delegated Runs default to 14 days within the platform ceiling', () => {
    const policy = { now: 1_000, invocationMode: 'delegated' as const, requestedTtlMs: null,
      definitionDefaultTtlMs: null, platformMaxTtlMs: MAX_RUN_TTL_MS };
    assert.equal(deriveRunExpiresAt(policy), policy.now + 14 * 24 * 60 * 60 * 1_000);
    assert.equal(deriveRunExpiresAt({ ...policy, platformMaxTtlMs: MIN_RUN_TTL_MS }), policy.now + MIN_RUN_TTL_MS);
    assert.equal(deriveRunExpiresAt({ ...policy, invocationMode: 'manual' }), null);
  });

  test('explicit and definition TTLs take precedence, and a delegated Parent can only shorten a definition TTL', () => {
    const longTtl = 30 * 24 * 60 * 60 * 1_000;
    const policy = { now: 1_000, invocationMode: 'delegated' as const, platformMaxTtlMs: MAX_RUN_TTL_MS };
    assert.equal(deriveRunExpiresAt({ ...policy, requestedTtlMs: longTtl, definitionDefaultTtlMs: null }), policy.now + longTtl);
    assert.equal(deriveRunExpiresAt({ ...policy, requestedTtlMs: null, definitionDefaultTtlMs: longTtl }), policy.now + longTtl);
    assert.equal(deriveRunExpiresAt({ ...policy, requestedTtlMs: MIN_RUN_TTL_MS, definitionDefaultTtlMs: longTtl }), policy.now + MIN_RUN_TTL_MS);
    assert.equal(deriveRunExpiresAt({ ...policy, requestedTtlMs: longTtl, definitionDefaultTtlMs: MIN_RUN_TTL_MS }), policy.now + MIN_RUN_TTL_MS);
    assert.equal(deriveRunExpiresAt({ ...policy, invocationMode: 'manual', requestedTtlMs: longTtl, definitionDefaultTtlMs: MIN_RUN_TTL_MS }), policy.now + longTtl);
  });

  test('expired active/waiting Runs remain durable and searchable', async () => {
    const expired = [AgentRunStatus.Running, AgentRunStatus.Waiting]
      .map((status) => ({ id: `run-${status}`, status, expiresAt: 10 } as AgentRunDtoV1));
    const touched: string[] = [];
    const repository = {
      listTtlCandidates: () => expired,
      archiveRun: (_owner: string, id: string) => { touched.push(`archive:${id}`); return true; },
      deleteRun: (_owner: string, id: string) => { touched.push(`delete:${id}`); return true; },
    };
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => { touched.push(`cleanup:${id}`); } }, noWorktrees);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 11), []);
    assert.deepEqual(touched, []);
  });

  test('terminal cleanup releases resources, archives, and deletes idempotently', async () => {
    const runs = new Map([['run-1', { id: 'run-1', status: AgentRunStatus.Completed, expiresAt: 10,
      executionEnvironment: { kind: 'shared_workspace', access: 'read_only' } } as AgentRunDtoV1]]);
    const archived: string[] = []; const cleaned: string[] = [];
    const repository = {
      listTtlCandidates: () => [...runs.values()],
      archiveRun: (_owner: string, id: string) => { archived.push(id); return true; },
      deleteRun: (_owner: string, id: string) => runs.delete(id),
    };
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => { cleaned.push(id); } }, noWorktrees);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 100), ['run-1']);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 100), []);
    assert.deepEqual(archived, ['run-1']);
    assert.deepEqual(cleaned, ['run-1']);
  });

  test('keeps pending or conflicted worktree changes and retries inspection on later passes', async () => {
    const runs = new Map(['dirty', 'conflicted', 'unreadable', 'applied', 'discarded', 'clean', 'shared', 'read-only'].map((id) =>
      [id, { id, ownerUserId: 'owner', workspaceId: 'ws', status: AgentRunStatus.Completed, expiresAt: 10, resultBundle: null,
        executionEnvironment: { kind: ['shared', 'read-only'].includes(id) ? 'shared_workspace' : 'git_worktree',
          access: id === 'read-only' ? 'read_only' : 'read_write' } } as AgentRunDtoV1]));
    const archived: string[] = []; const cleaned: string[] = [];
    const repository = {
      listTtlCandidates: () => [...runs.values()],
      archiveRun: (_owner: string, id: string) => { archived.push(id); return true; },
      deleteRun: (_owner: string, id: string) => runs.delete(id),
    };
    let reverted = false;
    const inspected: string[] = [];
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => { cleaned.push(id); } }, {
      async changes(owner, id, request): Promise<AgentRunChangesV1> {
        inspected.push(id);
        assert.equal(owner, 'owner');
        assert.equal(request.workspaceId, 'ws');
        assert.equal(runs.get(id)?.executionEnvironment.kind, 'git_worktree');
        if (id === 'unreadable' && !reverted) throw new Error('worktree inspection failed');
        const status = id === 'applied' || id === 'discarded' ? id : id === 'conflicted' ? 'conflict' : 'pending';
        const files = id === 'clean' || reverted ? [] : [{ path: 'output.txt', added: 1, removed: 0 }];
        return { version: 1, runId: id, status, files, conflicts: [] };
      },
    });
    const eligible = ['applied', 'discarded', 'clean', 'shared', 'read-only'];
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 100), eligible);
    assert.deepEqual(archived, eligible);
    assert.deepEqual(cleaned, eligible);
    reverted = true;
    inspected.length = 0;
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 101), []);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 60_100), ['unreadable']);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 3_600_099), []);
    assert.deepEqual(inspected, ['unreadable']);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 3_600_100), ['dirty', 'conflicted']);
  });

  test('failed cleanup leaves the Run visible and backs off while later candidates are cleaned', async () => {
    const runs = new Map(['failing', 'healthy'].map((id) => [id, {
      id, status: AgentRunStatus.Completed, expiresAt: 1, archivedAt: null, executionEnvironment: { kind: 'shared_workspace' },
    } as AgentRunDtoV1]));
    const failing = runs.get('failing')!;
    const repository = {
      listTtlCandidates: () => [...runs.values()],
      archiveRun: (_owner: string, id: string, now: number) => { runs.get(id)!.archivedAt = now; return true; },
      deleteRun: (_owner: string, id: string) => runs.delete(id),
    };
    const attempts: string[] = [];
    let broken = true;
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => {
      attempts.push(id);
      assert.equal(runs.get(id)?.archivedAt, null);
      if (broken && id === failing.id) throw new Error('worktree removal failed');
    } }, noWorktrees);
    const pass = (now: number) => retention.cleanupExpired('owner', 'ws', now);
    const first = pass(100);
    assert.equal(pass(101), first, 'overlapping maintenance shares the ongoing cleanup');
    assert.deepEqual(await first, ['healthy']);
    assert.equal(failing.archivedAt, null);
    assert.deepEqual(attempts, ['failing', 'healthy']);
    let now = 100;
    for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
      now += minutes * 60_000;
      const count = attempts.length;
      assert.deepEqual(await pass(now - 1), []);
      assert.equal(attempts.length, count);
      assert.deepEqual(await pass(now), []);
      assert.equal(attempts.length, count + 1);
      assert.equal(failing.archivedAt, null);
    }
    broken = false;
    assert.deepEqual(await pass(now + 60 * 60_000), ['failing']);
    assert.equal(runs.size, 0);
  });

  test('a Run a pending wake still renders is kept on the TTL and page-scan paths until the wake begins or settles', async () => {
    const runs = ['held', 'free'].map((id) => ({ id, status: AgentRunStatus.Completed, expiresAt: 1,
      executionEnvironment: { kind: 'shared_workspace' } } as AgentRunDtoV1));
    const held = new Set(['held']);
    const repository = {
      // The TTL query's own guard is SQL (agentRunsRepository.test.ts); this fake lists every Run so the port is what holds it.
      listTtlCandidates: () => runs.filter((run) => !cleaned.includes(run.id)),
      listRuns: (_owner: string, query: AgentRunListQueryV1) => runs
        .filter((run) => !cleaned.includes(run.id) && (!query.cursor || run.id > query.cursor)).slice(0, query.limit),
      runHeldByPendingWake: (id: string) => held.has(id),
      archiveRun: () => true,
      deleteRun: () => true,
    };
    const cleaned: string[] = [];
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => { cleaned.push(id); } }, noWorktrees);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 10), ['free']);
    // A page the size of the candidates sends the next pass down the page scan (listRuns): the guard holds there too.
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 11, 1), []);
    assert.deepEqual(await retention.cleanupExpired('owner', 'ws', 12, 1), []);
    assert.deepEqual(cleaned, ['free']);
    held.clear();
    const later = [...await retention.cleanupExpired('owner', 'ws', 13), ...await retention.cleanupExpired('owner', 'ws', 14)];
    assert.deepEqual(later, ['held']);
  });

  test('a full page of retained worktrees lets later expired Runs be cleaned', async () => {
    const runs = ['a', 'b', 'c', 'd'].map((id) => ({ id, status: AgentRunStatus.Completed,
      expiresAt: id === 'b' ? null : id === 'c' ? 999 : 1, executionEnvironment: { kind: id === 'a' ? 'git_worktree' : 'shared_workspace' },
    } as AgentRunDtoV1));
    const repository = {
      listTtlCandidates: () => [runs[0]],
      listRuns: (_owner: string, query: AgentRunListQueryV1) => runs.filter((run) => !query.cursor || run.id > query.cursor).slice(0, query.limit),
      archiveRun: () => true,
      deleteRun: () => true,
    };
    const cleaned: string[] = [];
    const retention = new AgentRunRetention(repository as any, { cleanup: async (id) => { cleaned.push(id); } }, {
      changes: async () => ({ version: 1, runId: 'a', status: 'pending', files: [{ path: 'pending', added: 1, removed: 0 }], conflicts: [] }),
    });
    for (let pass = 0; pass < 5; pass++) await retention.cleanupExpired('owner', 'ws', 10 + pass, 1);
    assert.deepEqual(cleaned, ['d']);
  });
});
