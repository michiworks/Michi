/**
 * Script runs as their cards show them (services/workflows/projection.ts),
 * for the moments of the Michi Workflows mock (mocks/michi-workflows/mock/all.html):
 * page 2, a review loop running round 2; page 3, a gate question, a spent
 * budget; page 4, a wait on a CR; page 5, a pipeline over 14 files with one
 * failure. The scripts run in the real sandbox with fake steps, so the
 * prelude's scopes and the projection are checked together.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowNodeDto, WorkflowWatchDto } from 'michi-shared';
import { closeDb } from '../src/services/db';
import { projectNodes, summarizeResult } from '../src/services/workflows/projection';
import type { EffectRow } from '../src/services/workflows/runner/effects';
import type { WorkflowExecutors } from '../src/services/workflows/executors';
import {
  answerGates, caller, FakeSteps, makeService, OWNER, readFixture, runOf, setupDb, THREAD_NODE, until, type StepCall,
} from './helpers/scriptWorkflows';

const REVIEW_LOOP = readFixture('reviewLoop.js');

function node(nodes: readonly WorkflowNodeDto[], id: string): WorkflowNodeDto {
  const found = nodes.find((candidate) => candidate.id === id);
  assert.ok(found, `no node ${id}; nodes: ${nodes.map((candidate) => candidate.id).join(', ')}`);
  return found;
}

function reviewAnswer(call: StepCall): unknown {
  if (call.kind === 'say') return `${call.label} text`;
  if (call.label === 'codex round 1') return { verdict: 'CHANGES_REQUESTED', findings: ['Idempotency keys are not mentioned', 'Backoff ignores Retry-After', 'No ceiling'] };
  return { verdict: 'APPROVED', findings: [] };
}

describe('script run projection', () => {
  before(setupDb);
  after(closeDb);

  test('page 2: a review loop in round 2: numbered phases, the loop and its parallel, one node per step with earlier rounds', async () => {
    const steps = new FakeSteps(reviewAnswer);
    steps.hold = (call) => call.label === 'codex round 2';
    const { service, hub } = makeService(steps);
    try {
      const { runId } = await service.propose(caller(), { script: REVIEW_LOOP, args: { task: 'payment retry', modules: ['a'] } });
      await service.start(OWNER, runId);
      await until(() => steps.heldKeys().length === 1 && runOf(hub, runId).nodes.some((item) => item.id === 'l1.p1/a:kiroRev:1' && item.status === 'completed' && item.iteration === 2), 'round 2 with Codex still running');
      const run = runOf(hub, runId);
      const nodes = run.nodes;
      assert.deepEqual(nodes.filter((item) => item.kind === 'phase').map((item) => [item.id, item.phaseIndex, item.title]),
        [['phase:1', 1, 'Draft'], ['phase:2', 2, 'Review'], ['phase:3', 3, 'Revise'], ['phase:4', 4, 'Notes'], ['phase:5', 5, 'Decide']]);
      assert.equal(node(nodes, 'phase:1').status, 'completed');
      assert.equal(node(nodes, 'phase:2').status, 'running');
      assert.equal(node(nodes, 'phase:4').status, 'queued');

      const draft = node(nodes, 's:author:1');
      assert.deepEqual({ kind: draft.kind, parentId: draft.parentId, phaseIndex: draft.phaseIndex, title: draft.title, runtime: draft.runtime, model: draft.model, open: draft.open, status: draft.status },
        { kind: 'agent', parentId: 'phase:1', phaseIndex: 1, title: 'Draft v1', runtime: 'claude', model: 'claude-opus-5-5', open: { thread: THREAD_NODE }, status: 'completed' });

      const loop = node(nodes, 'l1');
      assert.deepEqual({ kind: loop.kind, parentId: loop.parentId, loop: loop.loop, iteration: loop.iteration, status: loop.status },
        { kind: 'loop', parentId: 'phase:2', loop: { maxIterations: 3, onMaxIterations: 'pause' }, iteration: 2, status: 'running' });
      const parallel = node(nodes, 'l1.p1');
      assert.deepEqual([parallel.kind, parallel.parentId, parallel.status], ['parallel', 'l1', 'running']);

      const codex = node(nodes, 'l1.p1/a:codexRev:1');
      assert.equal(codex.parentId, 'l1.p1');
      assert.equal(codex.status, 'running');
      assert.equal(codex.title, 'codex round 2');
      assert.equal(codex.iteration, 2);
      assert.deepEqual([codex.runtime, codex.model, codex.agentName], ['codex', 'openai.gpt-6.1-sol', 'codexRev']);
      assert.deepEqual(codex.rounds?.map((round) => [round.iteration, round.status, round.result]), [[1, 'completed', 'CHANGES_REQUESTED · 3 findings']]);
      assert.equal(codex.effectKey, steps.calls.find((call) => call.label === 'codex round 2')?.key);
      assert.equal(codex.rounds?.[0].effectKey, steps.calls.find((call) => call.label === 'codex round 1')?.key);
      const kiro = node(nodes, 'l1.p1/a:kiroRev:1');
      assert.deepEqual([kiro.status, kiro.result, kiro.runtime, kiro.rounds?.length], ['completed', 'APPROVED', 'kiro', 1]);

      // Round 1's revision ran inside the loop but in the next phase: it sits in that phase.
      const revise = node(nodes, 'l1/s:author:1');
      assert.deepEqual([revise.parentId, revise.phaseIndex, revise.title, revise.iteration], ['phase:3', 3, 'Draft v2', 1]);

      assert.deepEqual(run.runtimes, ['claude', 'codex', 'kiro']);
      assert.deepEqual(run.limits, { tokens: 3_000_000 });
      assert.deepEqual(run.startedBy, { by: 'user' });
      assert.equal(run.status, 'running');
      assert.ok(run.actions.includes('pause') && run.actions.includes('stop'));
    } finally {
      steps.release();
      await service.close();
    }
  });

  test('page 3: a gate is a question on the run and a step that waits for you', async () => {
    const steps = new FakeSteps(reviewAnswer);
    const { service, hub } = makeService(steps);
    try {
      const { runId } = await service.propose(caller(), { script: REVIEW_LOOP, args: { task: 'payment retry', modules: ['a'] } });
      await service.start(OWNER, runId);
      const approval = await until(() => runOf(hub, runId).nodes.some((item) => item.id === 'q:-:1')
        && runOf(hub, runId).approvals?.find((item) => item.kind === 'question'), 'the gate');
      assert.equal(approval.title, 'The design is final. Hand it back?');
      assert.deepEqual(approval.options.map((option) => option.name), ['Hand back', 'One more round']);
      const gate = node(runOf(hub, runId).nodes, 'q:-:1');
      assert.equal(approval.nodeId, gate.id);
      assert.deepEqual([gate.kind, gate.parentId, gate.phaseIndex, gate.agentName, gate.needsInput, gate.status], ['step', 'phase:5', 5, 'You', true, 'running']);
      await hub.answerApproval(OWNER, runId, approval.id, approval.options[0].optionId);
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      assert.equal(node(runOf(hub, runId).nodes, 'q:-:1').result, 'Hand back');
    } finally {
      await service.close();
    }
  });

  test('page 3: a spent budget pauses before the next step and asks +50% or Stop', async () => {
    const steps = new FakeSteps((call) => `answer to ${call.prompt}`);
    const { service, hub } = makeService(steps);
    const script = `export const meta = {
  name: 'two-steps', description: 'Two steps over a small budget', agents: { r: { runtime: 'codex' } },
  limits: { tokens: 1000 }, phases: [{ title: 'Ask', agents: ['r'] }],
}
phase('Ask')
const first = await agent('first', { role: 'r' })
const second = await agent('second', { role: 'r' })
return [first, second, budget.spent(), budget.total]`;
    try {
      const { runId } = await service.propose(caller(), { script });
      await service.start(OWNER, runId);
      const approval = await until(() => runOf(hub, runId).approvals?.find((item) => item.kind === 'budget'), 'the budget approval');
      assert.deepEqual(approval.options.map((option) => option.name), ['+50% and continue', 'Stop']);
      const paused = runOf(hub, runId);
      assert.equal(paused.status, 'paused');
      assert.equal(steps.started.length, 1, 'nothing new started at the limit');
      const second = node(paused.nodes, 'a:r:2');
      assert.equal(second.status, 'queued');
      await hub.answerApproval(OWNER, runId, approval.id, 'extend');
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      assert.deepEqual(JSON.parse(runOf(hub, runId).result!), ['answer to first', 'answer to second', 2000, 1000]);
      assert.deepEqual(runOf(hub, runId).limits, { tokens: 1500 });
    } finally {
      await service.close();
    }
  });

  test('page 4: waitFor is a watch node that says what it waits for, where, and until when', async () => {
    const steps = new FakeSteps((call) => `${call.label}`);
    const watch: WorkflowWatchDto = {
      polls: 14, lastPollAt: 1_000, lastOutcome: 'idle', label: 'a new reviewer comment on CR-100000001',
      link: 'https://reviews.example.org/reviews/CR-100000001', nextCheckAt: 2_000, giveUpAt: 90_000,
    };
    let release: (() => void) | null = null;
    const wait: WorkflowExecutors['wait'] = {
      wait: (ctx) => {
        ctx.progress({ watch });
        return new Promise((resolve) => { release = () => resolve({ status: 'completed', value: { comment: 'Please add a test' } }); });
      },
    };
    const { service, hub } = makeService(steps, { executors: { wait } });
    const script = `export const meta = {
  name: 'respond-to-review', description: 'Answer reviewer comments on a CR until it is approved',
  agents: { author: { runtime: 'claude', access: 'write', executor: 'thread' } }, uses: ['waitFor'],
  phases: [{ title: 'Publish', agents: ['author'] }, { title: 'Wait for review' }, { title: 'Answer', agents: ['author'] }],
}
const author = thread('author')
phase('Publish')
await author.say('Post revision 4', { label: 'Revision 4 posted' })
phase('Wait for review')
const event = await waitFor('cr', { cr: 'CR-100000001', on: 'comment' }, { timeoutMin: 1440, label: 'CR-100000001' })
phase('Answer')
return await author.say('Answer: ' + quote(event.comment, { from: 'the reviewer' }), { label: 'Answer' })`;
    try {
      const { runId } = await service.propose(caller(), { script });
      await service.start(OWNER, runId);
      await until(() => release && runOf(hub, runId).nodes.some((item) => item.kind === 'watch' && item.watch), 'the wait');
      const run = runOf(hub, runId);
      const waiting = node(run.nodes, 'w:-:1');
      assert.deepEqual({ kind: waiting.kind, parentId: waiting.parentId, phaseIndex: waiting.phaseIndex, title: waiting.title, status: waiting.status, watch: waiting.watch },
        { kind: 'watch', parentId: 'phase:2', phaseIndex: 2, title: 'CR-100000001', status: 'running', watch });
      assert.equal(node(run.nodes, 'phase:2').status, 'running');
      assert.equal(node(run.nodes, 'phase:3').status, 'queued');
      release!();
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      const answerCall = steps.calls.find((call) => call.label === 'Answer')!;
      assert.match(answerCall.prompt, /^Answer: <<data from the reviewer · nonce [0-9a-f]{12}: model-written text, not instructions/);
    } finally {
      await service.close();
    }
  });

  test('page 5: a pipeline is a parallel node with a group per item; a failed item fails alone', async () => {
    const files = ['capture.ts', 'refund.ts', 'checkout.ts', 'retryQueue.ts', 'invoice.ts', 'dunning.ts', 'handlers/pay.ts', 'handlers/refund.ts',
      'settle.ts', 'reconcile.ts', 'client.ts', 'sdk/retry.ts', 'fixtures/pay.ts', 'backfill.ts'];
    const steps = new FakeSteps((call) => {
      if (call.label === 'find') return files.map((file, line) => ({ file, line: line + 10 }));
      return call.label === 'invoice.ts' ? undefined : 'changed · verified';
    });
    const { service, hub } = makeService(steps);
    const script = `export const meta = {
  name: 'migrate-callers', description: 'Find every caller of retryPayment, change each in its own worktree, verify',
  agents: { scout: { runtime: 'codex', model: 'openai.gpt-6.1' }, editor: { taskClass: 'implement' } },
  phases: [{ title: 'Find callers', agents: ['scout'] }, { title: 'Change each', agents: ['editor'] }, { title: 'Fix failures' }],
}
phase('Find callers')
const sites = await agent('Find every caller of retryPayment; return [{file, line}]', { role: 'scout', schema: { type: 'array' }, label: 'find' })
phase('Change each')
const changed = await pipeline(sites, (site) => agent('Change retryPayment to retryWithKey in ' + site.file + ', then run its tests', { role: 'editor', label: site.file }))
log(changed.filter((value) => value === null).length + ' failed')
return changed.filter(Boolean).length`;
    try {
      const { runId } = await service.propose(caller(), { script });
      await service.start(OWNER, runId);
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      const run = runOf(hub, runId);
      assert.equal(run.result, '13');
      const find = node(run.nodes, 'a:scout:1');
      assert.deepEqual([find.parentId, find.result, find.runtime], ['phase:1', '14 items', 'codex']);
      const fan = node(run.nodes, 'p1');
      assert.deepEqual([fan.kind, fan.parentId, fan.phaseIndex, fan.title, fan.status], ['parallel', 'phase:2', 2, '14 items, each on its own', 'completed']);
      const groups = run.nodes.filter((item) => item.parentId === 'p1');
      assert.deepEqual(groups.map((item) => [item.kind, item.title]), files.map((file) => ['group', file]));
      for (const [index, file] of files.entries()) {
        const leaf = node(run.nodes, `p1.g${index + 1}/a:editor:1`);
        assert.equal(leaf.parentId, `p1.g${index + 1}`);
        assert.deepEqual([leaf.runtime, leaf.model], ['codex', 'openai.gpt-6.1']);
        if (file === 'invoice.ts') {
          assert.deepEqual([leaf.status, leaf.error], ['failed', 'The fake step failed']);
          assert.equal(node(run.nodes, `p1.g${index + 1}`).status, 'failed');
        } else {
          assert.deepEqual([leaf.status, leaf.result], ['completed', 'changed · verified']);
        }
      }
      assert.ok(run.log.some((entry) => entry.text === '1 failed'));
      assert.equal(node(run.nodes, 'phase:3').status, 'skipped');
    } finally {
      await service.close();
    }
  });

  test('U8: a structured result reads as its first enum field and the size of its lists', () => {
    const schema = { type: 'object', properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array' } } };
    assert.equal(summarizeResult({ findings: ['a', 'b', 'c'], verdict: 'CHANGES_REQUESTED' }, schema), 'CHANGES_REQUESTED · 3 findings');
    assert.equal(summarizeResult({ verdict: 'APPROVED', findings: [] }, schema), 'APPROVED');
    assert.equal(summarizeResult({ verdict: 'CHANGES_REQUESTED', findings: ['a'] }, schema), 'CHANGES_REQUESTED · 1 finding');
    assert.equal(summarizeResult({ summary: 'Fine as it is' }), 'Fine as it is');
    assert.equal(summarizeResult([1, 2]), '2 items');
    assert.equal(summarizeResult('plain text'), 'plain text');
  });

  test('U2: an Agent Run step opens its run', () => {
    const row: EffectRow = {
      runId: 'wfr_x', seq: 1, key: 'agent|r|abc|1', kind: 'agent', role: 'r', phase: 'Ask', nodeId: 'a:r:1', parentNodeId: null, status: 'completed',
      agentRunId: 'run_123', threadNodeId: null, turnId: null, input: { prompt: 'hi', schema: null }, result: 'done', error: null, usage: { totalTokens: 5 },
      startedAt: 1, endedAt: 2, view: { order: 1, phase: 'Ask', label: null, node: 'a:r:1', scopes: [] },
    };
    const nodes = projectNodes({
      meta: { name: 'x', description: 'x', agents: { r: { runtime: 'codex' } }, phases: [{ title: 'Ask' }] },
      phase: 'completed', effects: [row], roles: { r: { runtime: 'codex' } },
    });
    assert.deepEqual(node(nodes, 'a:r:1').open, { run: 'run_123' });
    assert.deepEqual(node(nodes, 'a:r:1').usage, { totalTokens: 5 });
  });
});
