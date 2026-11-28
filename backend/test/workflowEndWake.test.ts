/**
 * Plan §3.2 step 7 (endWake.ts): a script run that completed or failed
 * wakes the chat that started it with one turn Michi requests there, with
 * how it ended, its result and its Changes; an untrusted branch turn makes
 * that turn untrusted. The wake is owed in the transaction that stores the
 * run's end, and the wake dispatcher delivers it once the end's apply hook
 * is done, or at the next boot if the backend stopped first. A retry that
 * reopens the run withdraws the wake of the end it reopened, or cancels its
 * turn when that wake's start is already committing. A run the user
 * stopped wakes nothing; a Stop of the turn that started the run withdraws
 * nothing (spec D3); a chat that can no longer take such a turn gets an
 * undeliverable wake.
 */
import { afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowChangesDto } from 'michi-shared';
import type { StartRequestedSelfTurnArgs } from '../src/agents/chatHub';
import type { ChatTargetUnavailable } from '../src/services/chatTarget';
import { getDb } from '../src/services/db';
import { log } from '../src/services/logger';
import { getWake } from '../src/services/wakes/wakeStore';
import type { WorkflowExecutors } from '../src/services/workflows/executors';
import type { ScriptWorkflowCaller, ScriptWorkflowService } from '../src/services/workflows/service';
import type { ScriptRunRecord } from '../src/services/workflows/store';
import { caller, CALLER, FakeSteps, makeService, OWNER, runOf, setupDb, THREAD_NODE, until } from './helpers/scriptWorkflows';
import { recordingWakeHub } from './helpers/agentRunWakes';
import { scriptRunEndWakeHarness } from './helpers/scriptRunEndWakes';

before(() => setupDb());

const script = (body: string) => `export const meta = {
  name: 'wake-test', description: 'Asks a branch',
  agents: { talker: { runtime: 'kiro', executor: 'thread' } },
  phases: [{ title: 'Talk', agents: ['talker'] }],
}
${body}`;

const APPLIED: WorkflowChangesDto = { status: 'applied', worktrees: 1, files: [{ path: 'src/a.ts', added: 3, removed: 1 }] };

/** Every harness's dispatcher and service, stopped after each test. */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  // The tests share one database: a wake one test leaves owed is not another's.
  getDb().exec('DELETE FROM wakes');
});

/** The wake's turn id for a run's end: `wf-<native id>-end`, then `-<generation>` for an end a retry reopened. */
const wakeIdOf = (record: ScriptRunRecord) => `wf-${record.nativeId.slice(4)}-end${record.state.endGeneration ? `-${record.state.endGeneration}` : ''}`;

function harness(opts: {
  unavailable?: ChatTargetUnavailable | null; changes?: WorkflowChangesDto | null; hold?: boolean;
  /** The end's apply hook; by default it gives `changes`. */
  apply?: NonNullable<WorkflowExecutors['apply']>;
  openAt?: number | false;
  wakeHub?: ReturnType<typeof recordingWakeHub>;
} = {}) {
  const changes = { value: opts.changes ?? null };
  const ended: ScriptRunRecord[] = [];
  /** At each owe(): whether it ran inside a transaction, and the run's stored status then. */
  const owed: Array<{ inTransaction: boolean; status: string | undefined }> = [];
  let service!: ScriptWorkflowService;
  const wakes = scriptRunEndWakeHarness(() => service, {
    unavailable: () => opts.unavailable ?? null, openAt: opts.openAt, sessionId: CALLER,
    ...(opts.wakeHub ? { hub: opts.wakeHub } : {}),
  });
  const steps = new FakeSteps(() => 'hi there');
  if (opts.hold) steps.hold = () => true;
  // A branch step reports its thread and turn, as the thread executor does.
  const thread: WorkflowExecutors['thread'] = {
    say: (ctx, request) => {
      ctx.progress({ threadNodeId: THREAD_NODE, turnId: 't-branch-1' });
      return steps.executors().thread!.say(ctx, request);
    },
  };
  const { service: runs, hub } = makeService(steps, {
    executors: { thread, apply: opts.apply ?? (async () => changes.value) },
    endWake: {
      owe: (record) => {
        owed.push({ inTransaction: getDb().isTransaction, status: runs.store.get(OWNER, record.id)?.status });
        wakes.port.owe(record);
      },
      ready: (record) => { ended.push(record); wakes.port.ready(record); },
      reopened: (record) => wakes.port.reopened(record),
    },
  });
  service = runs;
  let closed: Promise<void> | null = null;
  const close = () => (closed ??= runs.close());
  cleanups.push(() => wakes.dispatcher.stop(), close);
  return { close, runs, hub, steps, started: wakes.hub.started, carried: wakes.carried, dispatcher: wakes.dispatcher, ended, owed, changes };
}

async function run(h: ReturnType<typeof harness>, body: string, from: ScriptWorkflowCaller = caller()): Promise<string> {
  const { runId } = await h.runs.propose(from, { script: script(body) });
  await h.runs.start(OWNER, runId);
  return runId;
}

/**
 * A wake hub whose begin commit waits for release(), after shouldStart, as
 * the worker's beginTurn does: the delivery stays committing until then. A
 * cancel before the begin reserves the id, so that turn begins cancelled.
 */
function heldBeginWakeHub() {
  const hub = recordingWakeHub();
  const held: Array<() => void> = [];
  const cancelled: Array<[string, string]> = [];
  /** Each begun turn's id and its status. */
  const begun: Array<[string, string]> = [];
  return Object.assign(hub, {
    held, cancelled, begun,
    cancel: (chatId: string, turnId?: string) => {
      cancelled.push([chatId, turnId ?? '']);
      return false;
    },
    startRequestedSelfTurn: async (args: StartRequestedSelfTurnArgs) => {
      if (args.shouldStart && !args.shouldStart()) throw new Error(`requested turn ${args.turnId} was withdrawn before it started`);
      await new Promise<void>((resolve) => held.push(resolve));
      const status = cancelled.some(([, id]) => id === args.turnId) ? 'cancelled' : 'completed';
      hub.started.push(args);
      begun.push([args.turnId, status]);
      getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
        VALUES (?, ?, ?, ?, 1, 1)`).run(args.turnId, args.nodeId, `self-${args.nodeId}-${args.turnId}`, status);
      return { turnId: args.turnId, assistantId: `self-${args.nodeId}-${args.turnId}`, existing: false, done: Promise.resolve() };
    },
  });
}

/** Lets pending deliveries settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('a script run that ended wakes the chat that started it', () => {
  test('deliver sends the branch text verbatim with its trust, capped at 48,000 characters', async () => {
    const h = harness({ changes: APPLIED });
    h.steps.answer = () => ' x\n'.repeat(20_000);
    const runId = await run(h, "deliver(await thread('talker').say('answer')); return 'internal result'");
    await until(() => h.started.length === 1, 'the delivered text');
    assert.equal(h.started[0].text, ' x\n'.repeat(20_000).slice(0, 47_999) + '…');
    assert.deepEqual(h.carried[0][0], { nodeId: THREAD_NODE, turnId: 't-branch-1' });
    assert.equal(h.runs.store.get(OWNER, runId)?.state.result, 'internal result');

    h.steps.answer = () => '  revised\n';
    const [key] = h.steps.started;
    assert.equal((await h.runs.retryStep(OWNER, runId, key)).status, 'running');
    await until(() => h.started.length === 2, 'the revised end wake');
    assert.equal(h.started[1].text, '  revised\n');
    assert.equal(h.started[1].turnId, `${h.started[0].turnId}-1`);
  });

  test('a second deliver call throws in the guest and preserves the first delivery', async () => {
    const h = harness();
    const runId = await run(h, "deliver('first'); try { deliver('second') } catch (e) { return e.message }");
    await until(() => h.started.length === 1, 'the wake');
    assert.equal(h.started[0].text, 'first');
    assert.match(String(h.runs.store.get(OWNER, runId)?.state.result), /deliver\(\).*once/);
  });

  test('a restarted run keeps its delivery through full log replay', async () => {
    const first = harness();
    first.steps.hold = (call) => call.prompt === 'hold';
    const runId = await run(first, "deliver(await thread('talker').say('draft')); await thread('talker').say('hold')");
    await until(() => first.steps.heldKeys().length === 1, 'the step following deliver');
    assert.equal(first.runs.store.get(OWNER, runId)?.state.deliveredText, 'hi there');
    await first.close();
    const restarted = harness();
    restarted.runs.snapshots.remove(runId);
    restarted.runs.resumeAtBoot();
    await until(() => restarted.started.length === 1, 'the replayed wake');
    assert.equal(restarted.started[0].text, 'hi there');
    assert.deepEqual(restarted.steps.calls.map((call) => [call.prompt, call.attached]), [['hold', true]]);
  });

  test('completed: one turn in the caller with its result and Changes, untrusted when a branch turn was', async () => {
    const h = harness({ changes: APPLIED });
    const runId = await run(h, "const said = await thread('talker').say('hello', { label: 'hello' })\nreturn { said }");
    await until(() => h.started.length === 1, 'the wake');
    const [turn] = h.started;
    assert.equal(turn.nodeId, CALLER);
    assert.equal(turn.turnId, wakeIdOf(h.ended[0]));
    assert.equal(turn.turnId, `wf-${h.ended[0].nativeId.slice(4)}-end`);
    const text = [
      'The workflow /wake-test started from this chat has completed.',
      '',
      'Its result:',
      '{"said":"hi there"}',
      '',
      'Its changes are in this checkout: 1 file (+3 −1).',
      '',
      `Tell the user in a few sentences what it found and what changed. inspect_pane { workflowRunId: "${runId}" } shows each step.`,
    ].join('\n');
    assert.equal(turn.text, text);
    assert.equal(turn.displayText, text);
    assert.equal(turn.ownerUserId, OWNER);
    assert.deepEqual(turn.userMetadata, {
      threadMessage: { fromNodeId: CALLER, fromTitle: 'The caller', hop: 2, plan: { runId, step: 'deliver', stepId: 'wake-test' } },
    });
    assert.deepEqual(h.carried, [[{ nodeId: THREAD_NODE, turnId: 't-branch-1' }, { nodeId: CALLER, turnId: turn.turnId }, 'claude']]);
    // Delivered: the turn began, so the wake row is gone.
    assert.equal(getWake(turn.turnId), null);
  });

  test('failed: the turn says why, without a result', async () => {
    const h = harness();
    await run(h, "throw new Error('no luck')");
    await until(() => h.started.length === 1, 'the wake');
    assert.match(h.started[0].text, /^The workflow \/wake-test started from this chat has failed: no luck\n\nTell the user in a sentence or two what went wrong\./);
  });

  test('the wake is owed in the transaction that stores the end, then delivered once apply is done', async () => {
    let finishApply!: () => void;
    const applied = new Promise<void>((resolve) => { finishApply = resolve; });
    const h = harness({ apply: async () => { await applied; return APPLIED; } });
    const runId = await run(h, 'return 1');
    await until(() => h.owed.length === 1, 'the end');
    // Owed inside the end's transaction, with the end already written there.
    assert.deepEqual(h.owed, [{ inTransaction: true, status: 'completed' }]);
    const wakeId = wakeIdOf(h.runs.store.get(OWNER, runId)!);
    assert.deepEqual([getWake(wakeId)?.state, getWake(wakeId)?.sourceKind, getWake(wakeId)?.sourceRef, getWake(wakeId)?.targetNodeId],
      ['pending', 'workflow_end', `${runId}:0`, CALLER]);
    await settle();
    assert.equal(h.started.length, 0, 'not delivered while apply runs');

    finishApply();
    await until(() => h.started.length === 1, 'the wake after apply');
    assert.match(h.started[0].text, /Its changes are in this checkout: 1 file \(\+3 −1\)\./);
    assert.equal(getWake(wakeId), null);
  });

  test('a backend that stops before apply is done delivers the owed wake at its next boot', async () => {
    const first = harness({ apply: () => new Promise(() => {}) });
    const runId = await run(first, 'return 1');
    await until(() => first.owed.length === 1, 'the end');
    const wakeId = wakeIdOf(first.runs.store.get(OWNER, runId)!);
    first.dispatcher.stop();
    await first.close();
    assert.equal(first.started.length, 0);
    assert.equal(getWake(wakeId)?.state, 'pending');

    // The next boot: nothing revisits the ended run, and the dispatcher's gate delivers what it owes.
    const restarted = harness({ openAt: false });
    restarted.runs.resumeAtBoot();
    restarted.dispatcher.open(Date.now());
    await until(() => restarted.started.length === 1, 'the wake at boot');
    assert.equal(restarted.started[0].turnId, wakeId);
    assert.match(restarted.started[0].text, /^The workflow \/wake-test started from this chat has completed\./);
    assert.doesNotMatch(restarted.started[0].text, /Its changes/, 'apply never finished');
    await settle();
    assert.equal(restarted.started.length, 1);
  });

  test('the owed wake is still delivered when the run card cannot be tracked', async (t) => {
    const warn = t.mock.method(log, 'warn', () => {});
    const h = harness();
    const update = h.hub.update.bind(h.hub);
    h.hub.update = ((...args: Parameters<typeof update>) => (h.owed.length > 0 ? null : update(...args))) as typeof h.hub.update;
    const runId = await run(h, 'return 1');
    await until(() => h.started.length === 1, 'the wake');
    assert.match(h.started[0].text, /has completed\./);
    const shown = warn.mock.calls.find((call) => call.arguments[1] === 'script workflow end not shown');
    assert.deepEqual(shown?.arguments[2], { runId, error: 'The run could not be tracked' });
  });

  test('a retry that reopens the run withdraws its end wake, and the next end owes its own', async () => {
    const h = harness({ openAt: false });
    const runId = await run(h, "return await thread('talker').say('hello')");
    await until(() => h.ended.length === 1, 'the first end');
    const first = wakeIdOf(h.ended[0]);
    assert.equal(getWake(first)?.state, 'pending');

    h.steps.answer = () => 'again';
    await h.runs.retryStep(OWNER, runId, h.steps.started[0]);
    assert.deepEqual([getWake(first)?.state, getWake(first)?.detail], ['withdrawn', 'reopened']);
    await until(() => h.ended.length === 2, 'the second end');
    const second = wakeIdOf(h.ended[1]);
    assert.equal(second, `${first}-1`);
    assert.deepEqual([getWake(second)?.state, getWake(second)?.sourceRef], ['pending', `${runId}:1`]);

    h.dispatcher.open(Date.now());
    await until(() => h.started.length === 1, 'the second end wake');
    await settle();
    assert.deepEqual(h.started.map((turn) => [turn.turnId, turn.text.split('\n')[3]]), [[second, 'again']]);
  });

  test('a retry while the end wake\'s turn is starting cancels that turn, and only the next end speaks', async () => {
    const wakeHub = heldBeginWakeHub();
    const h = harness({ wakeHub });
    const runId = await run(h, "return await thread('talker').say('hello')");
    await until(() => wakeHub.held.length === 1, 'the end wake past shouldStart');
    const first = wakeIdOf(h.ended[0]!);

    h.steps.answer = () => 'again';
    await h.runs.retryStep(OWNER, runId, h.steps.started[0]);
    // Its start is committing: the row is left to it, and its turn is cancelled.
    assert.equal(getWake(first)?.state, 'pending');
    assert.deepEqual(wakeHub.cancelled, [[CALLER, first]]);
    wakeHub.held[0]!();
    await until(() => getWake(first) === null, 'the cancelled turn begun');

    await until(() => wakeHub.held.length === 2, 'the next end wake');
    wakeHub.held[1]!();
    await until(() => wakeHub.begun.length === 2, 'the next end wake begun');
    assert.deepEqual(wakeHub.begun, [[first, 'cancelled'], [`${first}-1`, 'completed']]);
    assert.equal(h.started[1]!.text.split('\n')[3], 'again');
    assert.equal(wakeHub.cancelled.length, 1);
  });

  test('a wake owed for an end a retry reopened is withdrawn at delivery', async () => {
    const h = harness({ openAt: false });
    const runId = await run(h, "return await thread('talker').say('first')");
    await until(() => h.ended.length === 1, 'the end');
    const wakeId = wakeIdOf(h.ended[0]);
    // A build that settled nothing on reopen: the row stays pending while the run runs again.
    getDb().prepare("UPDATE multi_model_runs SET status = 'running' WHERE id = ?").run(runId);
    h.dispatcher.open(Date.now());
    await until(() => getWake(wakeId)?.state === 'withdrawn', 'the superseded wake');
    assert.equal(getWake(wakeId)?.detail, 'superseded');
    assert.equal(h.started.length, 0);
  });

  test('a Stop of the turn that started the run withdraws nothing (D3)', async () => {
    const h = harness({ openAt: false });
    await run(h, 'return 1', { ...caller(), turnId: 'turn-caller' });
    await until(() => h.ended.length === 1, 'the end');
    const wakeId = wakeIdOf(h.ended[0]);
    assert.equal(getWake(wakeId)?.callerTurnId, 'turn-caller');
    h.dispatcher.callerStopped('turn-caller');
    assert.equal(getWake(wakeId)?.state, 'pending');
    h.dispatcher.open(Date.now());
    await until(() => h.started.length === 1, 'the wake');
    assert.equal(h.started[0].turnId, wakeId);
  });

  test('a run the user stopped wakes nothing; a chat that cannot take the turn gets an undeliverable wake', async () => {
    const stopped = harness({ hold: true });
    const runId = await run(stopped, "return await thread('talker').say('hello')");
    await until(() => stopped.steps.heldKeys().length === 1, 'the step');
    await stopped.runs.stop(OWNER, runId);
    await until(() => stopped.ended.length === 1, 'the end');
    assert.equal(runOf(stopped.hub, runId).status, 'cancelled');
    await settle();
    assert.equal(stopped.started.length, 0);
    assert.equal(getWake(wakeIdOf(stopped.ended[0])), null, 'nothing owed');

    const archived = harness({ unavailable: 'archived' });
    await run(archived, 'return 1');
    await until(() => archived.ended.length === 1, 'the end');
    await settle();
    assert.equal(archived.started.length, 0);
    const wake = getWake(wakeIdOf(archived.ended[0]));
    assert.deepEqual([wake?.state, wake?.detail], ['undeliverable', 'archived']);

    const gone = harness({ unavailable: 'gone' });
    await run(gone, 'return 1');
    await until(() => gone.ended.length === 1, 'the end');
    assert.equal(getWake(wakeIdOf(gone.ended[0])), null, 'no row for a chat that is gone');
  });

  test('the Changes line says where the files went', async () => {
    const h = harness();
    const cases: Array<[WorkflowChangesDto, string]> = [
      [{ ...APPLIED, status: 'pending', moreFiles: { count: 2, added: 5, removed: 0 } }, 'Its changes (3 files (+8 −1)) wait for Apply or Discard on its card.'],
      [{ ...APPLIED, status: 'discarded' }, 'Its changes were discarded.'],
      [{ ...APPLIED, status: 'conflict', conflicts: [{ agentRunId: 'ar-1', files: ['src/b.ts', 'src/c.ts'] }] },
        'Some of its changes did not apply: they conflict with this checkout (src/b.ts, src/c.ts). Its card lists each step\'s files.'],
    ];
    for (const [changes, line] of cases) {
      h.changes.value = changes;
      await run(h, 'return 1');
      await until(() => h.started.length === h.ended.length && h.ended.length > 0 && h.ended.at(-1)!.state.changes === changes, 'the wake');
      assert.equal(h.started.at(-1)!.text.split('\n').find((text) => text.startsWith('Its changes') || text.startsWith('Some of its')), line);
    }
  });
});
