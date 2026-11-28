import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isWorkflowRunActive,
  isWorkflowRunAwaitingStart,
  isWorkflowScriptRun,
  parseWorkflowRunDto,
  parseWorkflowScriptToolResult,
  summarizeWorkflowRun,
  WORKFLOW_LIMITS,
  type WorkflowRunDtoV1,
} from '../src/index';

const BASE = {
  version: 1, id: 'wfr_s', runtime: 'michi', nativeId: 'mm_s', workspaceId: 'ws-1', nodeId: 'n-caller', parentToolCallId: null,
  name: 'review-loop', status: 'running', log: [], actions: ['stop'], startedAt: 1, updatedAt: 2, revision: 3,
};

/** Through the wire and back, as a client reads a snapshot. */
function parsed(raw: Record<string, unknown>): WorkflowRunDtoV1 {
  const run = parseWorkflowRunDto(JSON.parse(JSON.stringify({ ...BASE, ...raw })));
  assert.ok(run);
  return run;
}

test('a script run keeps its steps\' runtime, where they open, their plan step, and what a wait waits for', () => {
  const run = parsed({
    nodes: [
      { id: 'a', kind: 'agent', title: 'codex round 1', status: 'running', runtime: 'codex', model: 'gpt', open: { run: 'ar_1' }, phaseIndex: 2 },
      { id: 't', kind: 'agent', title: 'author', status: 'completed', runtime: 'claude', open: { thread: 'n-branch' }, phaseIndex: 1 },
      { id: 'w', kind: 'watch', title: 'Wait', status: 'running', phaseIndex: 0, open: { other: 'x' },
        watch: { polls: 2, lastPollAt: 5, lastOutcome: 'idle', label: 'a new reviewer comment on CR-1', link: 'https://code.example/CR-1', nextCheckAt: 9, giveUpAt: 99 } },
    ],
    approvals: [
      { id: 'g', kind: 'question', title: 'Take it?', options: [{ optionId: 'yes', name: 'Take it' }], requestedAt: 4 },
      { id: 'x', kind: 'unknown', title: 'Run ls?', options: [{ optionId: 'ok', name: 'Allow' }], requestedAt: 4 },
    ],
  });
  assert.deepEqual(run.nodes.map((node) => [node.runtime, node.open, node.phaseIndex]), [
    ['codex', { run: 'ar_1' }, 2], ['claude', { thread: 'n-branch' }, 1], [undefined, undefined, undefined],
  ]);
  assert.deepEqual(run.nodes[2].watch, { polls: 2, lastPollAt: 5, lastOutcome: 'idle', label: 'a new reviewer comment on CR-1', link: 'https://code.example/CR-1', nextCheckAt: 9, giveUpAt: 99 });
  assert.deepEqual(run.approvals?.map((approval) => approval.kind), ['question', undefined], 'an unknown kind shows as a tool approval');
});

test('a wait links only to http(s)', () => {
  const run = parsed({ nodes: [{ id: 'w', kind: 'watch', title: 'Wait', status: 'running', watch: { polls: 0, lastPollAt: 1, lastOutcome: 'idle', link: 'javascript:alert(1)' } }] });
  assert.equal(run.nodes[0].watch?.link, undefined);
});

test('a script run keeps its runtimes, limit, starter, overrides, changes and save; malformed ones are dropped', () => {
  const run = parsed({
    nodes: [],
    runtimes: ['claude', 'codex', 'claude', '', 7],
    limits: { tokens: 3_000_000 },
    startedBy: { by: 'agent', recipe: 'compare-abc', model: 'Opus 5.5' },
    overrides: ['This run allows up to 5 rounds instead of 3', 9],
    changes: {
      status: 'pending', worktrees: 14,
      files: [{ path: 'src/a.ts', added: 14, removed: 11 }, { path: 'src/b.ts', added: -1, removed: 0 }],
      moreFiles: { count: 11, added: 181, removed: 160 },
      conflicts: [{ agentRunId: 'ar_9', nodeId: 'n9', files: ['src/c.ts'] }, { files: ['x'] }],
    },
    save: { name: 'review-loop', saved: { source: 'repo' } },
  });
  assert.deepEqual(run.runtimes, ['claude', 'codex']);
  assert.deepEqual(run.limits, { tokens: 3_000_000 });
  assert.deepEqual(run.startedBy, { by: 'agent', recipe: 'compare-abc', model: 'Opus 5.5' });
  assert.deepEqual(run.overrides, ['This run allows up to 5 rounds instead of 3']);
  assert.deepEqual(run.changes, {
    status: 'pending', worktrees: 14, files: [{ path: 'src/a.ts', added: 14, removed: 11 }],
    moreFiles: { count: 11, added: 181, removed: 160 }, conflicts: [{ agentRunId: 'ar_9', nodeId: 'n9', files: ['src/c.ts'] }],
  });
  assert.deepEqual(run.save, { name: 'review-loop', saved: { source: 'repo' } });

  const bad = parsed({
    nodes: [], limits: { tokens: 0 }, startedBy: { by: 'someone' }, changes: { status: 'merged', worktrees: 1, files: [] }, save: { saved: { source: 'repo' } },
    overrides: Array.from({ length: 20 }, (_, i) => `line ${i}`),
  });
  assert.deepEqual([bad.limits, bad.startedBy, bad.changes, bad.save], [undefined, undefined, undefined, undefined]);
  assert.equal(bad.overrides?.length, WORKFLOW_LIMITS.overrides);
});

test('only michi runs carry script fields', () => {
  const run = parseWorkflowRunDto({ ...BASE, runtime: 'claude', nodes: [], runtimes: ['codex'], startedBy: { by: 'user' } });
  assert.equal(run?.runtimes, undefined);
  assert.equal(run?.startedBy, undefined);
});

const PLAN = {
  phase: 'proposed', planRevision: 2,
  phases: [
    { title: 'Draft', detail: 'drafts the design', agents: ['author'] },
    { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev', 'codexRev', ''] },
    { detail: 'no title' },
  ],
  roles: [
    { key: 'author', runtimeId: 'claude', runtimeLabel: 'Claude', providerId: null, modelId: 'opus', modelLabel: 'Opus 5.5', access: 'write', executor: 'thread' },
    { key: 'codexRev', runtimeId: 'codex', runtimeLabel: 'Codex', modelId: 'gpt', modelLabel: 'GPT-6.1 sol', access: 'read-only', executor: 'run', unavailable: true },
    { key: 'codexRev', runtimeId: 'kiro', access: 'read-only', executor: 'run' },
    { key: 'bad', runtimeId: 'kiro', access: 'admin', executor: 'run' },
  ],
  script: 'export const meta = {}', proposedScript: 'export const meta = { }',
  template: { name: 'review-loop', source: 'repo', trusted: true },
  needsStart: 'This turn read a web page, so /review-loop won’t start on its own.',
};

test('a script run keeps its plan: phases, each role once, the script and why a recipe waits for Start', () => {
  const run = parsed({ nodes: [], status: 'paused', scriptPlan: PLAN });
  const plan = run.scriptPlan;
  assert.ok(plan);
  assert.deepEqual(plan.phases, [
    { title: 'Draft', detail: 'drafts the design', agents: ['author'] },
    { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev'] },
  ]);
  assert.deepEqual(plan.roles.map((role) => [role.key, role.runtimeId, role.modelLabel, role.unavailable]), [
    ['author', 'claude', 'Opus 5.5', undefined], ['codexRev', 'codex', 'GPT-6.1 sol', true],
  ]);
  assert.equal(plan.script, 'export const meta = {}');
  assert.equal(plan.proposedScript, 'export const meta = { }');
  assert.deepEqual(plan.template, { name: 'review-loop', source: 'repo', trusted: true });
  assert.match(plan.needsStart ?? '', /read a web page/);
  assert.equal(isWorkflowRunAwaitingStart(run), true);
  assert.equal(isWorkflowScriptRun(run), true);
  assert.equal(isWorkflowRunActive(run), false);
  const started = parsed({ nodes: [], scriptPlan: { ...PLAN, phase: 'started' } });
  assert.equal(isWorkflowRunActive(started), true);
});

test('a script plan keeps each thread role\'s context and the permission its branches start with', () => {
  const roles = [
    { key: 't1', runtimeId: 'codex', access: 'read-only', executor: 'thread', context: 'fork' },
    { key: 't2', runtimeId: 'kiro', access: 'read-only', executor: 'thread', context: 'fresh' },
    { key: 't3', runtimeId: 'pi', access: 'read-only', executor: 'thread', context: 'forked' },
    { key: 'rev', runtimeId: 'kiro', access: 'read-only', executor: 'run', context: 'fork' },
  ];
  const plan = parsed({ nodes: [], scriptPlan: { ...PLAN, roles, permission: { mode: 'ask', approveForMe: true } } }).scriptPlan;
  assert.deepEqual(plan?.roles.map((role) => [role.key, role.context]), [['t1', 'fork'], ['t2', 'fresh'], ['t3', undefined], ['rev', undefined]]);
  assert.deepEqual(plan?.permission, { mode: 'ask', approveForMe: true });
  assert.deepEqual(parsed({ nodes: [], scriptPlan: { ...PLAN, permission: { mode: 'yolo', approveForMe: 'yes' } } }).scriptPlan?.permission, { mode: 'yolo' });
  assert.equal(parsed({ nodes: [], scriptPlan: { ...PLAN, permission: { mode: 'always' } } }).scriptPlan?.permission, undefined);
  assert.equal(parsed({ nodes: [], scriptPlan: PLAN }).scriptPlan?.permission, undefined);
});

test('a malformed script plan, or one beside another view, is dropped', () => {
  assert.equal(parsed({ nodes: [], scriptPlan: { ...PLAN, phase: 'later' } }).scriptPlan, undefined);
  assert.equal(parsed({ nodes: [], scriptPlan: { ...PLAN, planRevision: 0 } }).scriptPlan, undefined);
  assert.equal(parsed({ nodes: [], multiModelGraph: { version: 99, phase: 'proposed', title: 'x' }, scriptPlan: PLAN }).scriptPlan, undefined);
});

test('a summary and a skeleton leave the plan\'s script to the full copy', () => {
  const run = parsed({ nodes: [], status: 'completed', scriptPlan: { ...PLAN, phase: 'started' } });
  const summary = summarizeWorkflowRun(run);
  assert.equal(summary.scriptPlan?.script, undefined);
  assert.equal(summary.scriptPlan?.proposedScript, undefined);
  assert.equal(summary.scriptPlan?.roles.length, 2);
  assert.equal(run.scriptPlan?.script, 'export const meta = {}', 'the run itself keeps it');
});

test('propose_workflow and run_workflow results name the run and revision; a multi-model proposal is not one', () => {
  assert.deepEqual(parseWorkflowScriptToolResult({ status: 'workflow_proposed', runId: 'wfr_1', revision: 2 }), { status: 'workflow_proposed', runId: 'wfr_1', revision: 2 });
  assert.deepEqual(parseWorkflowScriptToolResult({ status: 'workflow_started', runId: 'wfr_1', revision: 1 }), { status: 'workflow_started', runId: 'wfr_1', revision: 1 });
  assert.equal(parseWorkflowScriptToolResult({ status: 'proposed', runId: 'wfr_1', nativeId: 'mm_1', shape: 'graph', revision: 1 }), null);
  assert.equal(parseWorkflowScriptToolResult({ status: 'workflow_proposed', runId: 'x_1', revision: 1 }), null);
  assert.equal(parseWorkflowScriptToolResult({ status: 'workflow_proposed', runId: 'wfr_1', revision: 0 }), null);
});

test("propose_workflow's own answer (WorkflowScriptProposalV1) reads as the plan revision it proposed", () => {
  const proposal = { status: 'proposed', shape: 'script', runId: 'wfr_1', planRevision: 3, name: 'review-loop', description: 'd', phases: [], roles: {}, next: '' };
  assert.deepEqual(parseWorkflowScriptToolResult(proposal), { status: 'workflow_proposed', runId: 'wfr_1', revision: 3 });
  assert.equal(parseWorkflowScriptToolResult({ ...proposal, planRevision: 0 }), null);
  assert.equal(parseWorkflowScriptToolResult({ ...proposal, runId: 'mm_1' }), null);
  assert.equal(parseWorkflowScriptToolResult({ ...proposal, shape: 'parallel' }), null);
});
