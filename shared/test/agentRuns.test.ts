import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus, isAgentRunTerminal, parseAgentRunBackupFragmentV2, isValidAgentRunTransition, parseAgentRunDtoV1, parseSpawnAgentRunRequestV1, isDelegatedSubagentRun } from '../src/index';

test('an Agent Run is terminal exactly when the state machine leaves it nowhere to go', () => {
  const statuses = Object.values(AgentRunStatus);
  for (const status of statuses) {
    const stuck = statuses.every((next) => !isValidAgentRunTransition(status, next));
    assert.equal(isAgentRunTerminal(status), stuck, status);
  }
});

const run = {
  version: 1, id: 'ar_1', ownerUserId: 'owner', workspaceId: 'ws', definitionId: null, definitionRevision: null,
  effectiveDefinition: {
    version: 1, name: 'step', description: 'step', instructions: '', runtimeProfile: { version: 1, runtimeId: 'codex' }, fallbackChain: [],
    capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 1, maxWallTimeMs: 1000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 100 },
  },
  invocationMode: AgentRunInvocationMode.Manual, completionMode: AgentRunCompletionMode.Detach,
  parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
  task: 'Review the draft', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
  executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: 'ws', snapshotHash: 'c'.repeat(64), createdAt: 1 },
  status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: null, resultBundle: null, latestEventSeq: 0,
  createdAt: 100, startedAt: 100, completedAt: null, archivedAt: null, expiresAt: null,
};

test('an Agent Run that is a script workflow\'s step keeps its workflow run; others have none', () => {
  assert.equal(parseAgentRunDtoV1({ ...run, workflowRunId: 'wfr_script' }).workflowRunId, 'wfr_script');
  assert.equal('workflowRunId' in parseAgentRunDtoV1(run), false);
  assert.equal('workflowRunId' in parseAgentRunDtoV1({ ...run, workflowRunId: null }), false);
});

test('direct subagents inherit permission policy in every delegated completion mode', () => {
  const delegated = { ...run, invocationMode: AgentRunInvocationMode.Delegated };
  const chat = { ...delegated, parentNodeId: 'chat', parentTurnId: 'turn', parentMessageId: 'message' };
  const nested = { ...delegated, parentRunId: 'parent', parentAttemptId: 'attempt' };
  for (const completionMode of Object.values(AgentRunCompletionMode)) {
    for (const child of [chat, nested]) {
      assert.equal(isDelegatedSubagentRun(parseAgentRunDtoV1({ ...child, completionMode })), true);
      assert.equal(isDelegatedSubagentRun({ ...child, workflowRunId: 'script' }), false);
    }
  }
  assert.equal(isDelegatedSubagentRun(parseAgentRunDtoV1(run)), false);
  assert.equal(isDelegatedSubagentRun(delegated), false);
});

test('worktree base survives request and snapshot parsing', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const environment = { version: 1, kind: 'git_worktree' };
  const snapshot = { ...run.executionEnvironment, ...environment, baseCommit: 'commit' };
  for (const base of ['head', 'checkout']) {
    assert.deepEqual(parseSpawnAgentRunRequestV1({ ...request, environment: { ...environment, base } }).environment, { ...environment, base });
    assert.equal(parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, base } }).executionEnvironment.base, base);
  }
  assert.equal(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment.base, undefined);
  assert.throws(() => parseSpawnAgentRunRequestV1({ ...request, environment: { ...environment, base: 'branch' } }), /environment.base/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, base: 'branch' } }), /executionEnvironment.base/);
});

test('only clean worktree requests accept branch, tag or commit names', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const worktree = { version: 1, kind: 'git_worktree' };
  const parse = (environment: unknown) => parseSpawnAgentRunRequestV1({ ...request, environment }).environment;
  for (const baseRef of ['feat/review', 'v1.2-rc_1', 'abc123', 'x'.repeat(200)]) {
    for (const environment of [{ ...worktree, baseRef }, { ...worktree, base: 'head', baseRef }]) {
      assert.deepEqual(parse(environment), environment);
    }
  }
  for (const baseRef of [null, '', '-x', 'a..b', 'refs//a', 'a/', 'a.', 'a.lock', 'HEAD~1', 'x\n', 'x'.repeat(201)]) {
    assert.throws(() => parse({ ...worktree, baseRef }), /environment.baseRef/);
  }
  const baseRef = 'feat/review';
  assert.throws(() => parse({ ...worktree, base: 'checkout', baseRef }), /baseRef.*checkout/);
  for (const kind of ['auto', 'shared_workspace']) {
    assert.throws(() => parse({ version: 1, kind, access: 'read_only', baseRef }), /baseRef.*git_worktree/);
  }
  const snapshot = { ...run.executionEnvironment, ...worktree, base: 'head', baseRef, baseCommit: 'abc123' };
  assert.deepEqual(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment, snapshot);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...run.executionEnvironment, baseRef } }), /baseRef.*git_worktree/);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...snapshot, baseRef: 123 } }), /baseRef.*string/);
});

test('a backup fragment bounds each record by the public payload budget, not the whole owner history', () => {
  const event = (i: number) => ({ id: `event-${i}`, payload: { version: 1, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 } });
  const fragment = { version: 2, scope: 'owner_full', workspaceId: null, definitions: [], runs: [], attempts: [],
    events: Array.from({ length: 1_000 }, (_, i) => event(i)), interactions: [], watches: [], deliveries: [] };
  assert.equal(parseAgentRunBackupFragmentV2(fragment).events.length, 1_000);
  assert.throws(() => parseAgentRunBackupFragmentV2({ ...fragment, events: [{ ...event(0), payload: { apiKey: 'x' } }] }),
    /backup\.events\[0\]\.payload\.apiKey: secret-bearing fields are forbidden/);
  assert.throws(() => parseAgentRunBackupFragmentV2({ ...fragment, events: [{ ...event(0), payload: { list: Array(300).fill(0) } }] }),
    /backup\.events\[0\]\.payload\.list: must contain at most 256 items/);
});

test('writable folders ride on read-write environments only, normalized', () => {
  const request = { ...run, agentId: 'agent', ephemeralDefinition: null, permissionRestriction: null, runTtlMs: null };
  const parse = (environment: unknown) => parseSpawnAgentRunRequestV1({ ...request, environment }).environment;
  assert.deepEqual(parse({ version: 1, kind: 'git_worktree', writable: ['./docs/'] }), { version: 1, kind: 'git_worktree', writable: ['docs'] });
  assert.deepEqual(parse({ version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs', 'docs/a'] }),
    { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
  for (const environment of [
    { version: 1, kind: 'auto', writable: ['docs'] },
    { version: 1, kind: 'shared_workspace', access: 'read_only', writable: ['docs'] },
    { version: 1, kind: 'git_worktree', writable: ['../x'] },
    { version: 1, kind: 'git_worktree', writable: [] },
  ]) assert.throws(() => parse(environment), /environment.writable/);
  const snapshot = { ...run.executionEnvironment, kind: 'git_worktree', baseCommit: 'abc123', writable: ['docs'] };
  assert.deepEqual(parseAgentRunDtoV1({ ...run, executionEnvironment: snapshot }).executionEnvironment.writable, ['docs']);
  assert.throws(() => parseAgentRunDtoV1({ ...run, executionEnvironment: { ...run.executionEnvironment, kind: 'shared_workspace', access: 'read_only', writable: ['docs'] } }),
    /executionEnvironment.writable/);
});
