/**
 * The script runner (services/workflows/service.ts) end to end with fake
 * executors: the real sandbox worker and prelude, the effect log, snapshots
 * and the hub. S6 (design §14): a run killed with steps in flight goes on in
 * a new service on the same database, from its snapshot or, with a snapshot
 * of another runner version, from its log, and no step starts twice. A
 * replay of a changed script pauses as diverged before it starts anything;
 * an edited script (edit and continue) reuses the steps it asks again.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkflowRunDto, replaceWorkflowRole } from 'michi-shared';
import { closeDb, getDb } from '../src/services/db';
import { configureScriptRunPanes } from '../src/agents/paneInspectionScript';
import { inspectPaneTool, readPaneOutputTool, waitPaneTool } from '../src/agents/paneInspectionTools';
import type { ScriptWorkflowService } from '../src/services/workflows/service';
import { ScriptWorkflowsFeatureGate } from '../src/services/workflows/featureGate';
import type { WorkflowRunHub } from '../src/services/workflowRunHub';
import type { EffectScopeView, EffectView, WorkerRequest } from '../src/services/workflows/runner/protocol';
import { WorkerVmPool, type VmListener, type VmPool, type VmSession } from '../src/services/workflows/runner/vmPool';
import {
  answerGates, caller, CALLER, FakeSteps, makeService, OWNER, readFixture, runOf, setupDb, until, WORKSPACE, type StepCall,
} from './helpers/scriptWorkflows';

const SCRIPT = readFixture('reviewLoop.js');
const MODULES = ['runner', 'effects', 'snapshots', 'projection', 'waits'];
const ARGS = { task: 'workflow sandbox', modules: MODULES };

const paragraphs = (topic: string, count: number) => Array.from({ length: count }, (_, i) => `Paragraph ${i + 1} on ${topic}.`).join('\n');

function answer(call: StepCall): unknown {
  if (call.kind === 'say') return paragraphs(call.prompt.slice(0, 30), 20);
  if (call.label === 'codex round 1') return { verdict: 'CHANGES_REQUESTED', findings: ['Idempotency keys are not mentioned', 'Backoff ignores Retry-After', 'No ceiling'] };
  if (call.label?.startsWith('codex') || call.label?.startsWith('kiro') || call.label?.startsWith('check')) return { verdict: 'APPROVED', findings: [] };
  return paragraphs(String(call.label), 5);
}

const EXPECTED = { rounds: 2, notes: ['APPROVED', 'APPROVED', 'APPROVED', 'APPROVED', 'APPROVED'] };
/** say ×2 (draft, revise), reviews ×4, outlines ×5, checks ×5. */
const STEPS = 16;

async function startRun(service: ScriptWorkflowService, script = SCRIPT): Promise<string> {
  const proposal = await service.propose(caller(), { script, args: ARGS });
  await service.start(OWNER, proposal.runId);
  return proposal.runId;
}

function result(hub: WorkflowRunHub, runId: string): Record<string, unknown> {
  const run = runOf(hub, runId);
  assert.equal(run.status, 'completed', `${run.status}: ${run.statusDetail ?? ''}`);
  return JSON.parse(run.result!) as Record<string, unknown>;
}

function deliveredSeq(runId: string): number {
  return Number((getDb().prepare('SELECT MAX(seq) AS seq FROM workflow_effects WHERE run_id = ?').get(runId) as { seq: number | null }).seq ?? 0);
}

function snapshotSeq(runId: string): number | null {
  const row = getDb().prepare('SELECT effect_seq FROM workflow_snapshots WHERE run_id = ?').get(runId) as { effect_seq: number } | undefined;
  return row ? row.effect_seq : null;
}

/** A run stopped as a crash stops it: the five checks in flight, its snapshot taken after the last result it got. */
async function crashWithChecksInFlight(steps: FakeSteps, script = SCRIPT): Promise<{ runId: string; held: string[] }> {
  steps.hold = (call) => !!call.label?.startsWith('check ');
  const { service, hub } = makeService(steps);
  const stopAnswering = answerGates(hub, () => 'Hand back');
  const runId = await startRun(service, script);
  await until(() => steps.heldKeys().length === MODULES.length, 'the five checks in flight');
  await until(() => snapshotSeq(runId) === deliveredSeq(runId), 'a snapshot after the last delivery');
  const held = steps.heldKeys();
  stopAnswering();
  await service.close();
  steps.hold = () => false;
  return { runId, held };
}

const EDITED = SCRIPT.replace('Check this outline of', 'Verify this outline of');

/** A one-role script: `uses` and `limits` go into meta as written. */
function tiny(body: string, opts: { name?: string; uses?: string; limits?: string } = {}): string {
  return `export const meta = {
  name: '${opts.name ?? 'tiny'}', description: 'A few steps',
  agents: { kiroRev: { taskClass: 'review', access: 'read-only' } },
  uses: [${opts.uses ?? ''}],${opts.limits ? `\n  limits: ${opts.limits},` : ''}
  phases: [{ title: 'Ask', agents: ['kiroRev'] }],
}
${body}`;
}

function effectRow(runId: string, key: string): { seq: number; status: string } | undefined {
  return getDb().prepare('SELECT seq, status FROM workflow_effects WHERE run_id = ? AND key = ?').get(runId, key) as { seq: number; status: string } | undefined;
}

function storedSnapshot(runId: string): Buffer | null {
  const row = getDb().prepare('SELECT bytes FROM workflow_snapshots WHERE run_id = ?').get(runId) as { bytes: Uint8Array } | undefined;
  return row ? Buffer.from(row.bytes) : null;
}

/** A VM the test plays by hand: it sends what a guest that got around the prelude would, and keeps what the runner settles. */
class ForgedGuest implements VmPool {
  readonly settled = new Map<string, { ok: boolean; value: unknown }>();
  private listener: VmListener | null = null;

  constructor(private readonly react: (request: WorkerRequest, ask: (key: string, kind: string, request: unknown, scopes?: EffectScopeView[]) => void) => void) {}

  open(runId: string, listener: VmListener): VmSession {
    this.listener = listener;
    const emit = (event: object) => this.listener?.({ ...event, runId } as never);
    const ask = (key: string, kind: string, request: unknown, scopes: EffectScopeView[] = []) => {
      const view: EffectView = { order: 1, phase: null, label: null, node: key, scopes };
      emit({ type: 'effect', key, kind, role: '', request, view });
    };
    return {
      send: (request) => setImmediate(() => {
        if (request.type === 'settle') this.settled.set(request.key, { ok: request.ok, value: request.value });
        this.react(request, ask);
        if (request.type === 'create' || request.type === 'settle') emit({ type: 'idle' });
      }),
      close: () => { this.listener = null; },
    };
  }

  async close(): Promise<void> {}
}

/** The real pool, but the first VM's snapshots reach the runner only when released: late, as after a slow gzip. */
class LateFirstSnapshots implements VmPool {
  private readonly inner = new WorkerVmPool();
  private opened = 0;
  readonly late: Array<() => void> = [];
  readonly lateBytes: Buffer[] = [];

  open(runId: string, listener: VmListener): VmSession {
    const first = ++this.opened === 1;
    return this.inner.open(runId, (event, crashed) => {
      if (first && event.type === 'snapshot') {
        this.lateBytes.push(Buffer.from(event.bytes));
        this.late.push(() => listener(event, crashed));
        return;
      }
      listener(event, crashed);
    });
  }

  close(): Promise<void> {
    return this.inner.close();
  }
}

describe('script runner (fake executors)', () => {
  before(setupDb);
  after(closeDb);

  test('starting a workflow from a chat tool’s turn ID saves the reply that anchors its agent steps', async (t) => {
    const { service, hub } = makeService(new FakeSteps(() => 'done'));
    t.after(() => service.close());
    getDb().prepare(`INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES ('agent-reply', ?, 'assistant', '', 0, 1)`).run(CALLER);
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
      VALUES ('agent-turn', ?, 'agent-reply', 'completed', 1, 1)`).run(CALLER);
    const proposal = await service.propose({ ...caller(), turnId: 'agent-turn' }, { script: tiny("return await agent('Read')") });
    await service.start(OWNER, proposal.runId);
    assert.equal(service.store.get(OWNER, proposal.runId)?.callerMessageId, 'agent-reply');
    // A run left running would be resumed by the next test's restart.
    await until(() => runOf(hub, proposal.runId).status === 'completed', 'the anchored run');
  });

  for (const outcome of ['cancelled', 'error'] as const) {
    test(`a ${outcome} proposing turn clears Start and leaves the plan startable`, async () => {
      const turnId = `turn-${outcome}`;
      let active = turnId;
      const { service, hub } = makeService(new FakeSteps(answer), { activeCallerTurnId: () => active });
      try {
        const { runId } = await service.propose({ ...caller(), turnId }, { script: tiny('return 42') });
        const waiting = await service.start(OWNER, runId);
        assert.equal(waiting.scriptPlan?.phase, 'proposed');
        active = 'a different turn in the same chat';
        service.callerTurnFinalized({ ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: CALLER, turnId, outcome });
        assert.equal(service.store.get(OWNER, runId)!.state.startRequest, undefined);
        assert.equal(runOf(hub, runId).scriptPlan?.startRequested, undefined);
        assert.equal((await service.start(OWNER, runId)).scriptPlan?.phase, 'started');
        await until(() => runOf(hub, runId).status === 'completed', 'the manually started run');
      } finally {
        await service.close();
      }
    });
  }

  test('Cancel withdraws a queued Start even when its turn subsequently completes', async () => {
    const turnId = 'turn-cancel-card';
    const { service } = makeService(new FakeSteps(answer), { activeCallerTurnId: () => turnId });
    try {
      const { runId } = await service.propose({ ...caller(), turnId }, { script: tiny('return 42') });
      assert.equal((await service.start(OWNER, runId)).scriptPlan?.phase, 'proposed');
      await service.cancel(OWNER, runId);
      service.callerTurnFinalized({ ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: CALLER, turnId, outcome: 'completed' });
      const run = service.store.get(OWNER, runId)!;
      assert.equal(run.status, 'cancelled');
      assert.equal(run.startedAt, null);
      assert.equal(run.state.startRequest, undefined);
    } finally {
      await service.close();
    }
  });

  for (const status of ['completed', 'error'] as const) {
    test(`a restart resolves a queued Start from the caller's ${status} receipt`, async () => {
      const turnId = `turn-boot-${status}`;
      const steps = new FakeSteps(answer);
      const first = makeService(steps, { activeCallerTurnId: () => turnId });
      let runId: string;
      try {
        ({ runId } = await first.service.propose({ ...caller(), turnId }, { script: tiny("return await agent('final', {role:'kiroRev'})") }));
        assert.equal((await first.service.start(OWNER, runId)).scriptPlan?.phase, 'proposed');
      } finally {
        await first.service.close();
      }
      getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES (?, ?, ?, ?, 1, 2)`).run(turnId, CALLER, `a-${turnId}`, status);
      const { service, hub } = makeService(steps);
      try {
        service.resumeAtBoot();
        if (status === 'completed') {
          await until(() => runOf(hub, runId).status === 'completed', 'the recovered Start');
          assert.deepEqual(steps.calls.map(call => call.prompt), ['final']);
        } else {
          assert.equal(runOf(hub, runId).scriptPlan?.phase, 'proposed');
          assert.equal(runOf(hub, runId).scriptPlan?.startRequested, undefined);
          assert.deepEqual(steps.calls, []);
          await service.cancel(OWNER, runId);
        }
      } finally {
        await service.close();
      }
    });
  }

  test('retry of a failed say replays changed consumers and keeps unrelated steps cached across a restart', async () => {
    const steps = new FakeSteps((call) => call.prompt === 'draft' ? undefined : call.prompt);
    const script = tiny(`
const t = thread('kiroRev')
const draft = await t.say('draft')
await t.say('review ' + draft)
return await t.say('unrelated')`);
    const first = makeService(steps);
    const runId = await startRun(first.service, script);
    try {
      const original = await until(() => runOf(first.hub, runId).status === 'completed' && runOf(first.hub, runId), 'the original run');
      const draft = parseWorkflowRunDto(original)?.nodes.find((node) => node.prompt === 'draft')?.effectKey;
      assert.ok(draft);
      assert.deepEqual(steps.calls.map((call) => call.prompt), ['draft', 'review null', 'unrelated']);
      assert.equal(effectRow(runId, draft)?.status, 'failed');
      await assert.rejects(first.service.retryStep('another-owner', runId, draft), { code: 'not_found' });
      steps.answer = (call) => call.prompt === 'draft' ? 'revised' : call.prompt;
      steps.hold = (call) => call.prompt === 'draft';
      const retry = await first.service.retryStep(OWNER, runId, draft);
      assert.equal(retry.status, 'running');
      assert.equal(retry.endedAt, undefined);
      assert.equal(retry.nodes.find((node) => node.prompt === 'draft')?.status, 'queued');
      // The new attempt is durable before its VM asks for it.
      await assert.rejects(first.service.retryStep(OWNER, runId, draft), /This step is pending/);
      await until(() => steps.heldKeys().length === 1, 'the retried draft');
      await assert.rejects(first.service.retryStep(OWNER, runId, draft), /This step is running/);
    } finally {
      await first.service.close();
    }
    const restarted = makeService(steps);
    try {
      restarted.service.resumeAtBoot();
      await until(() => runOf(restarted.hub, runId).status === 'completed', 'the resumed retry');
      assert.deepEqual(steps.calls.map((call) => [call.prompt, call.attached]), [
        ['draft', false], ['review null', false], ['unrelated', false],
        ['draft', false], ['draft', true], ['review revised', false],
      ]);
      assert.equal(steps.calls[3].key, steps.calls[4].key);
      assert.notEqual(steps.calls[0].key, steps.calls[3].key);
      assert.notEqual(steps.calls[1].key, steps.calls[5].key);
      const node = parseWorkflowRunDto(runOf(restarted.hub, runId))?.nodes.find((item) => item.prompt === 'draft');
      assert.equal(node?.effectKey, steps.calls[3].key);
    } finally {
      await restarted.service.close();
    }
  });

  test('retry reopens failed and cancelled runs and keeps an unrelated in-flight say attached to the live run', async () => {
    const steps = new FakeSteps((call) => call.prompt === 'draft' ? undefined : 'other');
    const { service, hub } = makeService(steps);
    const script = tiny(`
const t = thread('kiroRev')
const draft = await t.say('draft')
if (!draft) throw new Error('no draft')
return await t.say('hold')`);
    try {
      const runId = await startRun(service, script);
      await until(() => runOf(hub, runId).status === 'failed', 'the failed run');
      steps.answer = (call) => call.prompt;
      steps.hold = (call) => call.prompt === 'hold';
      const [draft] = steps.started;
      await service.retryStep(OWNER, runId, draft);
      await until(() => steps.heldKeys().length === 1, 'the recovered draft and in-flight say');
      const [held] = steps.heldKeys();
      await service.retryStep(OWNER, runId, draft);
      await until(() => steps.calls.length === 4 && (effectRow(runId, steps.calls[3].key)?.seq ?? 0) > 0, 'the second draft');
      assert.deepEqual(steps.heldKeys(), [held]);
      assert.deepEqual(steps.calls.map((call) => call.prompt), ['draft', 'draft', 'hold', 'draft']);
      await service.stop(OWNER, runId);
      assert.equal(effectRow(runId, held)?.status, 'cancelled');
      steps.hold = () => false;
      await service.retryStep(OWNER, runId, held);
      await until(() => runOf(hub, runId).status === 'completed', 'the reopened cancelled run');
      assert.equal(runOf(hub, runId).result, 'hold');
      assert.deepEqual(steps.calls.map((call) => call.prompt), ['draft', 'draft', 'hold', 'draft', 'hold']);
    } finally {
      await service.close();
    }
  });

  test('a built-in template checks agent calls and the actual source of templates it loads', async () => {
    const steps = new FakeSteps(() => 'agent result');
    const gate = new ScriptWorkflowsFeatureGate();
    const threadScript = tiny(`
try { await workflow('child') } catch (error) { log(error.message) }
return await globalThis['ag' + 'ent']('implicit caller')`).replace("taskClass: 'review'", "runtime: 'kiro', executor: 'thread'");
    const agentScript = tiny("return await agent('implicit caller')");
    const { service, hub } = makeService(steps, {
      allowsRun: gate.allowsRun.bind(gate),
      recipes: (_owner, _workspace, name) => ({
        name, source: name === 'override' ? 'repo' : 'builtin', script: name === 'agents' ? agentScript : threadScript, trusted: false,
      }),
      executors: { templates: { read: async () => ({ source: threadScript, librarySource: 'personal' }) } },
    });
    try {
      await assert.rejects(service.runTemplate(caller(), { name: 'override' }), { code: 'disabled' });
      await assert.rejects(service.runTemplate(caller(), { name: 'agents' }), { code: 'disabled' });
      const { runId } = await service.runTemplate(caller(), { name: 'threads' });
      await service.start(OWNER, runId);
      await until(() => runOf(hub, runId).status === 'failed', 'the dynamic agent call to be refused');
      assert.match(runOf(hub, runId).statusDetail ?? '', /agent\(\) needs Use agents on/);
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text.includes('features needed by workflow "child" are off')));
      assert.equal(steps.started.length, 0);
      gate.apply({ enableAgentRuns: true });
      const allowed = await service.runTemplate(caller(), { name: 'agents' });
      await service.start(OWNER, allowed.runId);
      await until(() => runOf(hub, allowed.runId).status === 'completed', 'the built-in Agent Run');
      assert.equal(runOf(hub, allowed.runId).result, 'agent result');
    } finally {
      await service.close();
    }
  });

  test('built-in thread runs can edit, cancel, start, recover and retry with agents off', async () => {
    const gate = new ScriptWorkflowsFeatureGate();
    const steps = new FakeSteps((call) => call.prompt);
    const script = tiny("return await thread('kiroRev').say('one')").replace("taskClass: 'review'", "runtime: 'kiro', executor: 'thread'");
    const options = {
      allowsRun: gate.allowsRun.bind(gate),
      recipes: (_owner: string, _workspace: string, name: string) => ({ name, source: 'builtin' as const, script, trusted: false }),
    };
    const first = makeService(steps, options);
    let runId: string;
    try {
      const cancelled = await first.service.runTemplate(caller(), { name: 'tiny' });
      assert.equal((await first.service.cancel(OWNER, cancelled.runId)).status, 'cancelled');
      ({ runId } = await first.service.runTemplate(caller(), { name: 'tiny' }));
      await assert.rejects(first.service.edit(OWNER, runId, { script: script.replace("thread('kiroRev').say('one')", "agent('one')") }), { code: 'disabled' });
      await first.service.edit(OWNER, runId, { script: script.replace("'one'", "'two'") });
      steps.hold = () => true;
      await first.service.start(OWNER, runId);
      await until(() => steps.heldKeys().length === 1, 'the built-in thread');
      gate.apply({ enableAgentRuns: true });
      first.service.featureSwitched();
      gate.apply(null);
      first.service.featureSwitched();
      assert.equal(first.service.store.get(OWNER, runId)?.state.phase, 'running');
      assert.equal(first.service.isScriptRun(OWNER, runId), true);
    } finally {
      await first.service.close();
    }
    const ended: string[] = [];
    steps.hold = () => false;
    const restarted = makeService(steps, { ...options, endWake: { ready: (run) => ended.push(String(run.state.result)) } });
    try {
      restarted.service.resumeAtBoot();
      await until(() => ended.length === 1, 'the recovered built-in run');
      await restarted.service.retryStep(OWNER, runId, steps.calls[0].key);
      await until(() => ended.length === 2, 'the built-in retry');
      assert.deepEqual(ended, ['two', 'two']);
      await assert.rejects(restarted.service.propose(caller(), { script }), { code: 'disabled' });
      gate.apply({ enableAgentRuns: true });
      const proposal = await restarted.service.propose(caller(), { script });
      await restarted.service.cancel(OWNER, proposal.runId);
    } finally {
      await restarted.service.close();
    }
  });

  test('a run goes through all its steps once, answers its gate and ends with the script\'s value', async () => {
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      const runId = await startRun(service);
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      const value = result(hub, runId);
      assert.equal(value.rounds, EXPECTED.rounds);
      assert.deepEqual(value.notes, EXPECTED.notes);
      assert.equal(steps.started.length, STEPS);
      assert.equal(new Set(steps.started).size, STEPS);
      assert.equal(snapshotSeq(runId), null, 'the snapshot goes when the run ends');
      const run = runOf(hub, runId);
      assert.ok(run.log.some((entry) => entry.text === 'Round 1: CHANGES_REQUESTED, APPROVED'), 'log() reaches the run log');
      assert.deepEqual(run.limits, { tokens: 3_000_000 });
      assert.equal(run.usage?.totalTokens, STEPS * steps.tokens);
    } finally {
      stop();
      await service.close();
    }
  });

  test('S6: killed with steps in flight, a new service restores the snapshot, re-attaches them, and starts nothing twice', async () => {
    const steps = new FakeSteps(answer);
    const { runId, held: heldAtCrash } = await crashWithChecksInFlight(steps);
    const before = [...steps.started];
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      service.resumeAtBoot();
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete after the restart');
      assert.deepEqual(result(hub, runId).notes, EXPECTED.notes);
      assert.equal(new Set(steps.started).size, steps.started.length, 'a step was started twice');
      assert.equal(steps.started.length, STEPS);
      assert.deepEqual(steps.started, before, 'every step had started before the crash');
      const attached = steps.calls.filter((call) => call.attached).map((call) => call.key).sort();
      assert.deepEqual(attached, heldAtCrash.sort(), 'exactly the steps in flight were taken up again');
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text === 'Resumed after a restart, from where it was'));
    } finally {
      stop();
      await service.close();
    }
  });

  test('S6: a second restart keeps what the run logged before it, the first restart\'s line included', async () => {
    const steps = new FakeSteps(answer);
    const { runId } = await crashWithChecksInFlight(steps);
    steps.hold = (call) => !!call.label?.startsWith('check ');
    const second = makeService(steps);
    second.service.resumeAtBoot();
    await until(() => runOf(second.hub, runId).log.some((entry) => entry.text === 'Resumed after a restart, from where it was'), 'the first recovery');
    await second.service.close();
    steps.hold = () => false;
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      service.resumeAtBoot();
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete after the second restart');
      const resumed = runOf(hub, runId).log.filter((entry) => entry.text.startsWith('Resumed after a restart'));
      assert.equal(resumed.length, 2, JSON.stringify(runOf(hub, runId).log.map((entry) => entry.text)));
    } finally {
      stop();
      await service.close();
    }
  });

  test('S6: with a snapshot of another runner version, a new service replays the log from the start and starts nothing twice', async () => {
    const steps = new FakeSteps(answer);
    const { runId } = await crashWithChecksInFlight(steps);
    getDb().prepare("UPDATE workflow_snapshots SET runner_version = 'qjs:older+prelude:older' WHERE run_id = ?").run(runId);
    const before = [...steps.started];
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      service.resumeAtBoot();
      await until(() => runOf(hub, runId).status === 'completed', 'the replayed run to complete');
      const value = result(hub, runId);
      assert.equal(value.rounds, EXPECTED.rounds);
      assert.deepEqual(value.notes, EXPECTED.notes);
      assert.deepEqual(steps.started, before, 'the replay started no step again');
      assert.equal(steps.calls.filter((call) => call.attached).length, MODULES.length);
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text.startsWith('Resumed after a restart: replaying its log')));
    } finally {
      stop();
      await service.close();
    }
  });

  test('a replay that asks for other steps than its log pauses as diverged before starting any; Stop ends it', async () => {
    const steps = new FakeSteps(answer);
    const { runId } = await crashWithChecksInFlight(steps);
    // The template changed under the run, and the snapshot cannot be used: the replay goes another way.
    const row = getDb().prepare('SELECT plan_json FROM multi_model_runs WHERE id = ?').get(runId) as { plan_json: string };
    const plan = JSON.parse(row.plan_json) as { body: string };
    plan.body = plan.body.replace('Check this outline of', 'Verify this outline of');
    getDb().prepare('UPDATE multi_model_runs SET plan_json = ? WHERE id = ?').run(JSON.stringify(plan), runId);
    getDb().prepare('DELETE FROM workflow_snapshots WHERE run_id = ?').run(runId);
    const before = [...steps.started];
    const { service, hub } = makeService(steps);
    try {
      service.resumeAtBoot();
      const approval = await until(() => runOf(hub, runId).approvals?.find((item) => item.kind === 'diverged'), 'the diverged approval');
      assert.deepEqual(approval.options.map((option) => option.name), ['Run the new steps', 'Stop']);
      assert.equal(runOf(hub, runId).status, 'paused');
      assert.deepEqual(steps.started, before, 'nothing new started');
      await hub.answerApproval(OWNER, runId, approval.id, 'stop');
      await until(() => runOf(hub, runId).status === 'cancelled', 'the run to stop');
      assert.deepEqual(steps.started, before);
      const open = getDb().prepare("SELECT COUNT(*) AS n FROM workflow_effects WHERE run_id = ? AND status IN ('pending', 'running', 'waiting')").get(runId) as { n: number };
      assert.equal(Number(open.n), 0, 'the steps it left in flight were cancelled');
    } finally {
      await service.close();
    }
  });

  test('a diverged replay goes on with "Run the new steps", and reuses the logged steps it still asks for', async () => {
    const steps = new FakeSteps(answer);
    const { runId } = await crashWithChecksInFlight(steps);
    const row = getDb().prepare('SELECT plan_json FROM multi_model_runs WHERE id = ?').get(runId) as { plan_json: string };
    const plan = JSON.parse(row.plan_json) as { body: string };
    plan.body = plan.body.replace('Check this outline of', 'Verify this outline of');
    getDb().prepare('UPDATE multi_model_runs SET plan_json = ? WHERE id = ?').run(JSON.stringify(plan), runId);
    getDb().prepare('DELETE FROM workflow_snapshots WHERE run_id = ?').run(runId);
    const before = [...steps.started];
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      service.resumeAtBoot();
      const approval = await until(() => runOf(hub, runId).approvals?.find((item) => item.kind === 'diverged'), 'the diverged approval');
      await hub.answerApproval(OWNER, runId, approval.id, 'run_new');
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete with the new steps');
      const fresh = steps.started.slice(before.length);
      assert.equal(fresh.length, MODULES.length, 'only the five changed checks ran');
      assert.ok(steps.calls.filter((call) => !call.attached).slice(before.length).every((call) => call.prompt.startsWith('Verify this outline')));
      assert.equal(new Set(steps.started).size, steps.started.length);
    } finally {
      stop();
      await service.close();
    }
  });

  test('edit and continue: an edited script replays from the start; the steps it asks again come from the log', async () => {
    const steps = new FakeSteps(answer);
    steps.hold = (call) => !!call.label?.startsWith('check ');
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    try {
      const runId = await startRun(service);
      await until(() => steps.heldKeys().length === MODULES.length, 'the five checks in flight');
      const before = [...steps.started];
      steps.hold = () => false;
      await service.edit(OWNER, runId, { script: SCRIPT.replace('Check this outline of', 'Verify this outline of') });
      await until(() => runOf(hub, runId).status === 'completed', 'the edited run to complete');
      assert.deepEqual(result(hub, runId).notes, EXPECTED.notes);
      const fresh = steps.started.slice(before.length);
      assert.equal(fresh.length, MODULES.length, 'only the five edited checks ran');
      assert.equal(new Set(steps.started).size, steps.started.length);
      assert.deepEqual(steps.heldKeys(), [], 'the checks the new script no longer asks for were cancelled');
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text.startsWith('Script edited (version 2)')));
    } finally {
      stop();
      await service.close();
    }
  });

  test('edit and continue: a snapshot the old VM sends after the edit is not kept', async () => {
    const steps = new FakeSteps(answer);
    steps.hold = (call) => !!call.label?.startsWith('check ');
    const pool = new LateFirstSnapshots();
    const { service, hub } = makeService(steps, { pool });
    const stop = answerGates(hub, () => 'Hand back');
    try {
      const runId = await startRun(service);
      await until(() => steps.heldKeys().length === MODULES.length && pool.late.length > 0, 'the five checks in flight and a snapshot asked for');
      assert.equal(storedSnapshot(runId), null);
      await service.edit(OWNER, runId, { script: EDITED });
      await until(() => steps.heldKeys().length === 2 * MODULES.length, 'the five edited checks in flight');
      await until(() => storedSnapshot(runId), 'a snapshot of the edited script');
      for (const release of pool.late.splice(0)) release();
      await new Promise((resolve) => setImmediate(resolve));
      const kept = storedSnapshot(runId);
      assert.ok(kept);
      assert.ok(pool.lateBytes.every((bytes) => !bytes.equals(kept)), 'the old script\'s snapshot replaced the edited one');
    } finally {
      stop();
      await service.close();
    }
  });

  test('edit and continue: an old step that ends after the edit is not handed over, and a replay without the snapshot does not diverge', async () => {
    const steps = new FakeSteps(answer);
    steps.hold = (call) => !!call.label?.startsWith('check ');
    const first = makeService(steps);
    let stop = answerGates(first.hub, () => 'Hand back');
    const runId = await startRun(first.service);
    await until(() => steps.heldKeys().length === MODULES.length, 'the five checks in flight');
    const [oldCheck] = steps.heldKeys();
    await first.service.edit(OWNER, runId, { script: EDITED });
    await until(() => steps.heldKeys().length === 2 * MODULES.length, 'the five edited checks in flight');
    steps.release((key) => key === oldCheck);
    const row = await until(() => effectRow(runId, oldCheck)?.status === 'completed' && effectRow(runId, oldCheck), 'the old check to end');
    assert.ok(row.seq < 0, 'the edited script was handed a step it never asked for');
    stop();
    await first.service.close();
    getDb().prepare('DELETE FROM workflow_snapshots WHERE run_id = ?').run(runId);
    steps.hold = () => false;
    const { service, hub } = makeService(steps);
    stop = answerGates(hub, () => 'Hand back');
    try {
      service.resumeAtBoot();
      await until(() => runOf(hub, runId).status === 'completed' || runOf(hub, runId).approvals?.some((item) => item.kind === 'diverged'),
        'the replay to complete or diverge');
      assert.equal(runOf(hub, runId).approvals?.some((item) => item.kind === 'diverged') ?? false, false, 'the replay diverged');
      assert.deepEqual(result(hub, runId).notes, EXPECTED.notes);
      assert.equal(new Set(steps.started).size, steps.started.length);
    } finally {
      stop();
      await service.close();
    }
  });

  test('an edit whose script compiles while the run ends is refused, and the run ends once', async () => {
    const steps = new FakeSteps(answer);
    steps.hold = (call) => !!call.label?.startsWith('check ');
    let applied = 0;
    const { service, hub } = makeService(steps, { executors: { apply: async () => { applied++; return null; } } });
    try {
      const runId = await startRun(service);
      await until(() => steps.heldKeys().length === MODULES.length, 'the five checks in flight');
      const edit = service.edit(OWNER, runId, { script: EDITED });
      await service.stop(OWNER, runId);
      await assert.rejects(edit, { code: 'ended' });
      assert.equal(runOf(hub, runId).status, 'cancelled');
      assert.equal(applied, 1);
    } finally {
      await service.close();
    }
  });

  test('meta.limits.agents counts the whole run after a restore from the snapshot', async () => {
    const script = tiny(`const out = []
for (const name of ['one', 'two', 'three']) out.push(await agent(\`Say \${name}\`, { role: 'kiroRev', label: name }))
try { out.push(await agent('Say four', { role: 'kiroRev', label: 'four' })) } catch (error) { out.push(error.message) }
return out`, { limits: '{ agents: 3 }' });
    const steps = new FakeSteps((call) => `${call.label} done`);
    steps.hold = (call) => call.label === 'three';
    const first = makeService(steps);
    const { runId } = await first.service.propose(caller(), { script });
    await first.service.start(OWNER, runId);
    await until(() => steps.heldKeys().length === 1, 'the third agent in flight');
    await until(() => snapshotSeq(runId) === 2 && deliveredSeq(runId) === 2, 'a snapshot after the second');
    await first.service.close();
    steps.hold = () => false;
    const { service, hub } = makeService(steps);
    try {
      service.resumeAtBoot();
      await until(() => runOf(hub, runId).status === 'completed', 'the restored run to complete');
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text === 'Resumed after a restart, from where it was'));
      assert.deepEqual(JSON.parse(runOf(hub, runId).result!), ['one done', 'two done', 'three done', 'This run reached its limit of 3 agents (meta.limits.agents)']);
      assert.equal(steps.calls.some((call) => call.label === 'four'), false);
    } finally {
      await service.close();
    }
  });

  test('a script cannot call __michi_start again to widen meta.uses', async () => {
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps);
    try {
      const script = tiny(`let message = 'started again'
try {
  __michi_start(async () => { await globalThis['ga' + 'te']('Go on?') }, {}, { roles: [], uses: ['gate', 'waitFor'], tokens: null })
} catch (error) { message = error.message }
return message`);
      const { runId } = await service.propose(caller(), { script });
      await service.start(OWNER, runId);
      await until(() => runOf(hub, runId).status === 'completed', 'the run to complete');
      assert.equal(runOf(hub, runId).result, '__michi_start is the runner\'s, and runs once');
      assert.equal(runOf(hub, runId).approvals?.length ?? 0, 0);
      const gates = getDb().prepare("SELECT COUNT(*) AS n FROM workflow_effects WHERE run_id = ? AND kind = 'gate'").get(runId) as { n: number };
      assert.equal(Number(gates.n), 0);
    } finally {
      await service.close();
    }
  });

  test('the runner refuses a gate, a loop\'s question and a waitFor that meta.uses lacks, whatever the guest sends', async () => {
    const child: EffectScopeView = { id: 'f1', kind: 'workflow', phase: null, title: '/child', name: 'child' };
    const other: EffectScopeView = { id: 'f2', kind: 'workflow', phase: null, title: '/other', name: 'other' };
    const question = (text: string) => ({ question: text, options: ['Continue'], timeoutMin: null, onTimeout: null });
    const pool = new ForgedGuest((request, ask) => {
      if (request.type === 'create') {
        ask('gate|1', 'gate', question('Top asks'));
        ask('loop|1', 'gate', { question: 'More rounds?', options: ['More', 'End the loop'], loop: 'l1' });
        ask('wait|1', 'wait', { source: 'cr', query: 'CR-1', timeoutMin: null });
        ask('workflow|1', 'workflow', { name: 'child', args: {} });
      }
      if (request.type === 'settle' && request.key === 'workflow|1') {
        ask('child-gate|1', 'gate', question('Child asks'), [child]);
        ask('child-loop|1', 'gate', { question: 'More rounds?', options: ['More', 'End the loop'], loop: 'f1.l1' }, [child]);
        ask('other-gate|1', 'gate', question('Other asks'), [other]);
      }
    });
    const template = tiny("return await gate('Child asks')", { name: 'child', uses: "'gate'" });
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps, {
      pool, executors: { templates: { read: async (_run, name) => (name === 'child' ? { source: template } : null) } },
    });
    try {
      const { runId } = await service.propose(caller(), { script: tiny('return 1') });
      await service.start(OWNER, runId);
      const approval = await until(() => runOf(hub, runId).approvals?.find((item) => item.kind === 'question'), 'the child\'s gate');
      assert.equal(approval.title, 'Child asks');
      await until(() => pool.settled.has('child-loop|1') && pool.settled.has('other-gate|1'), 'the nested refusals');
      const refused = (use: string) => ({ ok: false, value: `${use}() is not in meta.uses: add "${use}" to it` });
      assert.deepEqual(pool.settled.get('gate|1'), refused('gate'));
      assert.deepEqual(pool.settled.get('loop|1'), refused('loop'));
      assert.deepEqual(pool.settled.get('wait|1'), refused('waitFor'));
      assert.deepEqual(pool.settled.get('child-loop|1'), refused('loop'));
      assert.deepEqual(pool.settled.get('other-gate|1'), refused('gate'));
      assert.equal(pool.settled.has('child-gate|1'), false);
      const kinds = getDb().prepare('SELECT key FROM workflow_effects WHERE run_id = ? ORDER BY key').all(runId) as Array<{ key: string }>;
      assert.deepEqual(kinds.map((row) => row.key), ['child-gate|1', 'workflow|1']);
      await service.stop(OWNER, runId);
    } finally {
      await service.close();
    }
  });

  test('agent()\'s isolation: a worktree rule\'s role may not write in place; the Runs that had a worktree are the ones applied', async () => {
    const script = `export const meta = {
  name: 'isolation', description: 'Isolation per call',
  agents: {
    fixer: { taskClass: 'implement', access: 'write' },
    inPlace: { runtime: 'codex', access: 'write', isolation: 'none' },
    anyWhere: { runtime: 'codex', access: 'write' },
  },
  phases: [{ title: 'Fix', agents: ['fixer', 'inPlace', 'anyWhere'] }],
}
let refused = null
try { await agent('Fix in place', { role: 'fixer', isolation: 'none' }) } catch (error) { refused = error.message }
await agent('In a worktree after all', { role: 'inPlace', isolation: 'worktree' })
await agent('Breaks in a worktree', { role: 'inPlace', isolation: 'worktree' })
await agent('In place after all', { role: 'anyWhere', isolation: 'none' })
await agent('Fix', { role: 'fixer' })
return refused`;
    const started: Array<[string, unknown]> = [];
    let applied: string[] | null = null;
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps, {
      executors: {
        agent: {
          run: (ctx, request) => {
            started.push([request.prompt, request.isolation]);
            ctx.progress({ agentRunId: `run-${request.prompt}` });
            const outcome = request.prompt.startsWith('Breaks')
              ? { status: 'failed' as const, error: 'The step did not finish within 1 min' }
              : { status: 'completed' as const, value: 'done' };
            return new Promise((resolve) => setImmediate(() => resolve(outcome)));
          },
        },
        apply: async (run) => { applied = run.writingRuns.map((writing) => writing.agentRunId); return null; },
      },
    });
    // The fake Runs have no agent_runs rows; the effects may name them only with the foreign keys off.
    getDb().exec('PRAGMA foreign_keys = OFF');
    try {
      const { runId } = await service.propose(caller(), { script });
      await service.start(OWNER, runId);
      await until(() => applied, 'the end-of-run apply');
      assert.deepEqual(service.effects.list(runId).filter((row) => row.kind === 'agent').map((row) => [row.agentRunId, row.status]), [
        ['run-In a worktree after all', 'completed'], ['run-Breaks in a worktree', 'failed'], ['run-In place after all', 'completed'], ['run-Fix', 'completed'],
      ]);
      assert.equal(runOf(hub, runId).status, 'completed', runOf(hub, runId).statusDetail ?? '');
      assert.match(runOf(hub, runId).result ?? '', /^role "fixer" \(taskClass "implement"\) writes only in a worktree/);
      assert.deepEqual(started, [['In a worktree after all', 'worktree'], ['Breaks in a worktree', 'worktree'], ['In place after all', 'none'], ['Fix', null]]);
      assert.deepEqual(applied, ['run-In a worktree after all', 'run-Fix'], 'the step that failed is not applied with the rest');
    } finally {
      getDb().exec('PRAGMA foreign_keys = ON');
      await service.close();
    }
  });

  test('inspect_pane, read_pane_output and wait_pane read a script run by its workflowRunId', async () => {
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps);
    const stop = answerGates(hub, () => 'Hand back');
    configureScriptRunPanes({
      isScriptRun: (ownerUserId, runId) => service.isScriptRun(ownerUserId, runId),
      describe: (ownerUserId, runId) => service.describe(ownerUserId, runId),
      subscribe: (listener) => hub.subscribe((ownerUserId, run) => listener(ownerUserId, run)),
    });
    const binding = { ownerUserId: OWNER, workspaceId: WORKSPACE, runOwnerRunId: null, backendConnectionId: 'local', callerNodeId: CALLER };
    try {
      const runId = await startRun(service);
      const waited = await waitPaneTool(binding, { workflowRunId: runId, until: 'run_terminal', timeoutMs: 15_000 } as never);
      assert.match(waited.content[0].text, /^The run ended\.\nWorkflow “review-loop” · completed/);
      const inspected = inspectPaneTool(binding, { workflowRunId: runId } as never).content[0].text;
      assert.match(inspected, /\n2\. Review \(completed\)\n/);
      assert.match(inspected, /- l1\.p1\/a:codexRev:1 agent “codex round 2” · codexRev \(codex · openai\.gpt-6\.1-sol\) · completed · APPROVED · 1 earlier round/);
      const step = inspectPaneTool(binding, { workflowRunId: runId, stepId: 'l1.p1/a:codexRev:1' } as never).content[0].text;
      assert.match(step, /^Step l1\.p1\/a:codexRev:1 \(“codex round 2”\) of workflow “review-loop” · completed/);
      const prompt = readPaneOutputTool(binding, { workflowRunId: runId, stepId: 'l1.p1/a:codexRev:1', part: 'prompt' } as never).content[0].text;
      assert.match(prompt, /\[Model-written content follows[^\n]*\nReview this design:\n<<data from author · nonce /);
      const output = readPaneOutputTool(binding, { workflowRunId: runId, stepId: 'l1.p1/a:codexRev:1', part: 'output', limitBytes: 1024 } as never).content[0].text;
      assert.match(output, /"verdict": "APPROVED"/);
      const elsewhere = inspectPaneTool({ ...binding, ownerUserId: 'someone-else' }, { workflowRunId: runId } as never);
      assert.equal(elsewhere.isError, true);
    } finally {
      configureScriptRunPanes(null);
      stop();
      await service.close();
    }
  });

  test('a script with problems is refused with each path and fix; nothing is created', async () => {
    const steps = new FakeSteps(answer);
    const { service } = makeService(steps);
    try {
      await assert.rejects(service.propose(caller(), { script: SCRIPT.replace("uses: ['loop', 'gate'],", "uses: ['loop'],") }), (error: Error & { problems?: Array<{ path: string; fix: string }> }) => {
        assert.match(error.message, /calls gate\(\) but meta.uses does not name it/);
        assert.ok(error.problems?.some((problem) => /^script:\d+$/.test(problem.path) && problem.fix === 'Add "gate" to meta.uses'));
        return true;
      });
    } finally {
      await service.close();
    }
  });

  test('with Workflows off, propose, start and edit are refused', async () => {
    const steps = new FakeSteps(answer);
    let on = true;
    const { service } = makeService(steps, { enabled: () => on });
    try {
      const proposal = await service.propose(caller(), { script: SCRIPT, args: ARGS });
      on = false;
      await assert.rejects(service.propose(caller(), { script: SCRIPT }), { code: 'disabled' });
      await assert.rejects(service.start(OWNER, proposal.runId), { code: 'disabled' });
      await assert.rejects(service.edit(OWNER, proposal.runId, { script: SCRIPT }), { code: 'disabled' });
      await assert.rejects(service.stop(OWNER, proposal.runId), { code: 'disabled' });
      assert.equal(steps.calls.length, 0);
      on = true;
      await service.stop(OWNER, proposal.runId);
    } finally {
      await service.close();
    }
  });

  test('a proposal is revised in place: same run, the next version', async () => {
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps);
    try {
      const first = await service.propose(caller(), { script: SCRIPT, args: ARGS });
      assert.equal(first.status, 'proposed');
      const second = await service.propose(caller(), { script: SCRIPT.replace("'drafts the design'", "'drafts it'"), args: ARGS });
      assert.equal(second.status, 'proposed');
      assert.equal(second.runId, first.runId);
      assert.equal(second.planRevision, first.planRevision + 1);
      assert.equal(second.phases[0].detail, 'drafts it');
      assert.deepEqual(second.roles.codexRev, { runtime: 'codex', model: 'openai.gpt-6.1-sol', access: 'read-only', executor: 'run' });
      const run = runOf(hub, first.runId);
      assert.equal(run.status, 'paused');
      assert.deepEqual(run.nodes.filter((node) => node.kind === 'phase').map((node) => [node.phaseIndex, node.title, node.status]),
        [[1, 'Draft', 'queued'], [2, 'Review', 'queued'], [3, 'Revise', 'queued'], [4, 'Notes', 'queued'], [5, 'Decide', 'queued']]);
      await assert.rejects(service.start(OWNER, first.runId, { expectedRevision: first.planRevision }), { code: 'revision_mismatch' });
      await service.stop(OWNER, first.runId);
      assert.equal(runOf(hub, first.runId).status, 'cancelled');
    } finally {
      await service.close();
    }
  });

  test("the plan card's view: meta.phases and each role; Michi's edit keeps the version and the agent's script; Cancel ends only a proposal", async () => {
    const steps = new FakeSteps(answer);
    const { service, hub } = makeService(steps);
    try {
      const { runId } = await service.propose(caller(), { script: SCRIPT, args: ARGS });
      let plan = runOf(hub, runId).scriptPlan!;
      assert.equal(plan.phase, 'proposed');
      assert.equal(plan.planRevision, 1);
      assert.deepEqual(plan.phases.map((phase) => phase.title), ['Draft', 'Review', 'Revise', 'Notes', 'Decide']);
      assert.deepEqual(plan.roles.map((role) => [role.key, role.runtimeId, role.modelId]),
        [['author', 'claude', 'claude-opus-5-5'], ['codexRev', 'codex', 'openai.gpt-6.1-sol'], ['kiroRev', 'kiro', 'claude-sonnet-5'], ['worker', 'codex', 'openai.gpt-6.1']]);
      assert.deepEqual([plan.roles[0].access, plan.roles[0].executor, plan.roles[0].runtimeLabel, plan.roles[0].modelLabel], ['write', 'thread', 'claude', 'claude-opus-5-5']);
      assert.equal(plan.script, SCRIPT);
      assert.equal(plan.proposedScript, undefined);

      const edited = replaceWorkflowRole(SCRIPT, 'kiroRev', { runtimeId: 'codex', modelId: 'openai.gpt-6.1' })!;
      await service.edit(OWNER, runId, { script: edited, expectedRevision: 1 });
      plan = runOf(hub, runId).scriptPlan!;
      assert.equal(plan.planRevision, 1, 'a model swap is not a new version');
      assert.equal(plan.script, edited);
      assert.equal(plan.proposedScript, SCRIPT);
      assert.deepEqual(plan.roles.find((role) => role.key === 'kiroRev')?.runtimeId, 'codex');
      await service.edit(OWNER, runId, { script: SCRIPT, expectedRevision: 1 });
      assert.equal(runOf(hub, runId).scriptPlan?.proposedScript, undefined, 'swapped back, nothing differs');
      await service.edit(OWNER, runId, { script: edited });
      const revised = await service.propose(caller(), { script: SCRIPT.replace("'drafts the design'", "'drafts it'"), args: ARGS });
      assert.equal(revised.status, 'proposed');
      plan = runOf(hub, runId).scriptPlan!;
      assert.equal(revised.planRevision, 2);
      assert.equal(plan.planRevision, 2);
      assert.equal(plan.proposedScript, undefined, 'the agent\'s revision is the plan now');

      await service.cancel(OWNER, runId);
      const cancelled = runOf(hub, runId);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.scriptPlan?.phase, 'cancelled');
      assert.equal(cancelled.scriptPlan?.script, undefined);
      await assert.rejects(service.cancel(OWNER, runId), { code: 'not_proposed' });
    } finally {
      await service.close();
    }
  });

  test('run_workflow puts a saved template on the plan card with its trust when it cannot tell who asked, checks its arguments, and propose_workflow revises it into a script of its own', async () => {
    const steps = new FakeSteps(answer);
    const asked: string[][] = [];
    const { service, hub } = makeService(steps, {
      recipes: (owner, workspaceId, name) => {
        asked.push([owner, workspaceId, name]);
        return name === 'review-loop' ? { name, source: 'personal', script: SCRIPT, trusted: true } : null;
      },
    });
    try {
      const proposal = await service.runTemplate(caller(), { name: 'review-loop', args: ARGS });
      assert.deepEqual(asked, [[OWNER, WORKSPACE, 'review-loop']]);
      if (proposal.status !== 'proposed') throw new Error('a recipe nobody can be told asked for waits for Start');
      assert.equal(proposal.planRevision, 1);
      assert.match(proposal.next, /^The plan card shows \/review-loop\. The user can press Start now\./);
      let plan = runOf(hub, proposal.runId).scriptPlan!;
      assert.deepEqual([plan.phase, plan.script, plan.template], ['proposed', SCRIPT, { name: 'review-loop', source: 'personal', trusted: true }]);
      assert.equal(service.store.get(OWNER, proposal.runId)?.plan.args.task, 'workflow sandbox');

      await assert.rejects(service.runTemplate(caller(), { name: 'review-loop', args: { topic: 'x' } }),
        { code: 'invalid', message: 'The workflow "review-loop" has no argument "topic". Its arguments: task, modules' });
      await assert.rejects(service.runTemplate(caller(), { name: 'nope' }), { code: 'not_found' });
      await assert.rejects(service.runTemplate(caller(), { name: '../x' }), { code: 'invalid' });
      await assert.rejects(service.runTemplate({ ...caller(), isAgentRun: true }, { name: 'review-loop' }), { code: 'refused' });

      const revised = await service.propose(caller(), { script: SCRIPT.replace("'drafts the design'", "'drafts it'"), args: ARGS });
      assert.equal(revised.status, 'proposed');
      assert.deepEqual([revised.runId, revised.planRevision], [proposal.runId, 2]);
      plan = runOf(hub, proposal.runId).scriptPlan!;
      assert.equal(plan.template, undefined, 'the agent\'s own script is not the recipe');
      assert.equal((await service.runTemplate(caller(), { name: 'review-loop' }) as { planRevision: number }).planRevision, 3);
      assert.equal(runOf(hub, proposal.runId).scriptPlan?.template?.name, 'review-loop');
      await service.cancel(OWNER, proposal.runId);
    } finally {
      await service.close();
    }
  });

  test('only built-in recipes offer Save, using this run’s script and meta name', async () => {
    for (const source of ['builtin', 'repo', 'personal'] as const) {
      const script = tiny('return 1', { name: 'review-loop' });
      const { service, hub } = makeService(new FakeSteps(answer), {
        recipes: () => ({ name: 'review-loop', source, script, trusted: true }),
      });
      try {
        const { runId } = await service.runTemplate(caller(), { name: 'review-loop' });
        assert.equal(service.savableScript(OWNER, runId), null);
        await service.start(OWNER, runId);
        await until(() => runOf(hub, runId).status === 'completed', 'the recipe to end');
        if (source === 'builtin') {
          assert.deepEqual(service.savableScript(OWNER, runId), { name: 'review-loop', script });
          assert.deepEqual(parseWorkflowRunDto(runOf(hub, runId))?.save, { name: 'review-loop', hides: 'builtin' });
          service.markSaved(OWNER, runId, 'repo');
          assert.deepEqual(runOf(hub, runId).save, { name: 'review-loop', hides: 'builtin', saved: { source: 'repo' } });
        } else {
          assert.equal(service.savableScript(OWNER, runId), null);
          assert.equal(runOf(hub, runId).save, undefined);
        }
      } finally {
        await service.close();
      }
    }
  });

  test('a finished run offers Save, which the card shows once saved; Apply and Discard of its changes go through the hooks', async () => {
    const steps = new FakeSteps(answer);
    const hookCalls: Array<[string, string]> = [];
    const changesOf = (status: 'applied' | 'discarded') => ({ status, worktrees: 1, files: [{ path: 'src/a.ts', added: 2, removed: 1 }] });
    const { service, hub } = makeService(steps, { executors: {
      apply: async (run) => { hookCalls.push(['apply', run.status]); return changesOf('applied'); },
      discard: async (run) => { hookCalls.push(['discard', run.status]); return changesOf('discarded'); },
    } });
    try {
      const { runId } = await service.propose(caller(), { script: tiny("return await agent('Say hi', { role: 'kiroRev' })") });
      await assert.rejects(service.changes(OWNER, runId, 'apply'), { code: 'not_ended' });
      assert.equal(service.savableScript(OWNER, runId), null);
      await service.start(OWNER, runId);
      await until(() => runOf(hub, runId).status === 'completed' && runOf(hub, runId).changes, 'the run to end with its changes');
      const ended = runOf(hub, runId);
      assert.equal(ended.scriptPlan?.phase, 'started');
      assert.equal(ended.scriptPlan?.script, undefined);
      assert.deepEqual(ended.save, { name: 'tiny' });
      assert.deepEqual(hookCalls, [['apply', 'completed']], 'the end applies once');

      assert.equal(service.savableScript(OWNER, runId)?.name, 'tiny');
      assert.match(service.savableScript(OWNER, runId)?.script ?? '', /return await agent/);
      assert.equal(service.savableScript('someone-else', runId), null);
      service.markSaved(OWNER, runId, 'personal');
      assert.deepEqual(runOf(hub, runId).save, { name: 'tiny', saved: { source: 'personal' } });

      await service.changes(OWNER, runId, 'discard');
      assert.equal(runOf(hub, runId).changes?.status, 'discarded');
      assert.deepEqual(hookCalls.at(-1), ['discard', 'completed']);
      await service.changes(OWNER, runId, 'apply');
      assert.equal(runOf(hub, runId).changes?.status, 'applied');
    } finally {
      await service.close();
    }
  });
});

describe('a chat whose own runtime cannot run a step has no default role', () => {
  const REFUSED = 'Runtime "claude" has no Agent Run adapter';
  const refusesCaller = (runtimeId: string) => (runtimeId === 'claude' ? REFUSED : null);
  const named = (body: string) => tiny(body).replace("taskClass: 'review'", "runtime: 'kiro', executor: 'run'");

  test('a script with no roles that calls agent() is refused when proposed, on meta.agents', async () => {
    const script = tiny("return await agent('Say hi')").replace("agents: { kiroRev: { taskClass: 'review', access: 'read-only' } }", 'agents: {}')
      .replace("phases: [{ title: 'Ask', agents: ['kiroRev'] }]", "phases: [{ title: 'Ask', agents: [] }]");
    const { service } = makeService(new FakeSteps(() => 'ok'), { runtimeCheck: refusesCaller });
    try {
      await assert.rejects(service.propose(caller(), { script }), (error: any) => {
        assert.equal(error.code, 'script_invalid');
        assert.equal(error.problems[0].path, 'meta.agents');
        assert.match(error.problems[0].message, /cannot run an agent\(\) step without a role: Runtime "claude" has no Agent Run adapter/);
        return true;
      });
    } finally {
      await service.close();
    }
  });

  test('a script that names a role is proposed without the default role, and agent() without one fails its step', async () => {
    const steps = new FakeSteps(() => 'ok');
    const { service, hub } = makeService(steps, { runtimeCheck: refusesCaller });
    try {
      const proposal = await service.propose(caller(), { script: named("return await agent('Say hi', { role: 'kiroRev' })") });
      assert.equal('' in service.store.get(OWNER, proposal.runId)!.plan.roles, false);
      const bare = await service.propose(caller(), { script: named("try { await agent('Say hi') } catch (error) { return error.message }") });
      await service.start(OWNER, bare.runId);
      await until(() => runOf(hub, bare.runId).status === 'completed', 'the bare agent() to be refused');
      assert.match(runOf(hub, bare.runId).result ?? '', /cannot run agent\(\) without a role: name a role from meta\.agents/);
      assert.equal(steps.started.length, 0);
    } finally {
      await service.close();
    }
  });

  test('a caller runtime that can run the step keeps the default role', async () => {
    const { service } = makeService(new FakeSteps(() => 'ok'));
    try {
      const proposal = await service.propose(caller(), { script: named("return await agent('Say hi')") });
      assert.ok('' in service.store.get(OWNER, proposal.runId)!.plan.roles);
    } finally {
      await service.close();
    }
  });
});

describe('sandbox pool', () => {
  test('a VM opened again for a run hears only its own events; the old one\'s late snapshot reaches no one', async () => {
    const pool = new WorkerVmPool();
    const runId = 'wfr_pool';
    const create: WorkerRequest = { type: 'create', runId, body: "await agent('Hold', { role: 'r' })", args: {}, config: { roles: ['r'], uses: [], tokens: null }, sync: {} };
    const first: string[] = [];
    const second: string[] = [];
    try {
      const old = pool.open(runId, (event) => first.push(event.type));
      old.send(create);
      old.send({ type: 'snapshot', runId, seq: 0 });
      old.close();
      const fresh = pool.open(runId, (event) => second.push(event.type));
      fresh.send(create);
      await until(() => second.includes('idle'), 'the new VM to go idle');
      // The old VM's create, snapshot (gzip on the thread pool) and dispose finish meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(first, []);
      assert.deepEqual(second, ['effect', 'idle']);
    } finally {
      await pool.close();
    }
  });
});
