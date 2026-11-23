import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { BlockedBy, PlanV2, StepRecord } from 'michi-shared';
import type { RunStateV2, StepStateV2 } from '../src/services/multiModel/types';
import {
  blockedByOf,
  blockedChain,
  buildStepRecords,
  classifyStepError,
  needsYouRank,
  stalledOf,
  waveOf,
  type GraphRunInput,
  type LedgerHubRun,
  type LedgerLive,
  type StepLiveActivity,
} from '../src/services/multiModel/graph/stepLedger';

const NOW = 1_000_000_000;
const MIN = 60_000;

/** The review loop: Author drafts, three reviewers read the draft, Author revises with all three reviews. */
function reviewLoop(): PlanV2 {
  const lane = (key: string, label: string, runtime: string, access: 'read-only' | 'write' = 'read-only') =>
    ({ key, label, runtime, context: 'fresh' as const, access });
  const step = (id: string, laneKey: string, inputs: string[] = []) =>
    ({ id, lane: laneKey, prompt: `Do ${id}.`, inputs: inputs.map((input) => ({ step: input, select: 'final' as const })), minInputs: inputs.length, quorumWaitMin: 0, timeoutMin: 20 });
  return {
    version: 2, title: 'Payments retry', task: 'Review the design', planRevision: 1, limits: {},
    lanes: [lane('author', 'Author', 'claude', 'write'), lane('reviewer-a', 'Reviewer A', 'codex'), lane('reviewer-b', 'Reviewer B', 'codex'),
      lane('reviewer-c', 'Reviewer C', 'kiro')],
    steps: [step('draft', 'author'), step('review-a', 'reviewer-a', ['draft']), step('review-b', 'reviewer-b', ['draft']),
      step('review-c', 'reviewer-c', ['draft']), step('revise', 'author', ['review-a', 'review-b', 'review-c'])],
    finish: { kind: 'deliver', step: 'revise' },
  };
}

function stepState(extra: Partial<StepStateV2> = {}): StepStateV2 {
  return { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [], ...extra };
}

function runOf(steps: Record<string, Partial<StepStateV2>>, extra: Partial<RunStateV2> = {}, plan = reviewLoop()): GraphRunInput {
  return {
    id: 'wfr_run',
    plan,
    state: {
      version: 2, phase: 'running',
      budget: { limitTokens: null, usedTokens: 0, extensions: 0, unknownSteps: [] },
      lanes: { author: { childNodeId: 'n-author', generation: 0, previousChildNodeIds: [] } },
      steps: Object.fromEntries(Object.entries(steps).map(([id, step]) => [id, stepState(step)])),
      finish: { status: 'pending', attempt: 0 },
      ...extra,
    },
  };
}

function liveOf(extra: Partial<LedgerLive> = {}, activity: Record<string, StepLiveActivity> = {}): LedgerLive {
  return {
    activity: (stepId) => activity[stepId],
    holdsSession: () => false,
    approvalTitle: () => undefined,
    admission: { run: { used: 0, limit: 4 }, runtime: () => ({ used: 0, limit: 2 }), heldBy: () => null },
    turnsUsed: 0,
    labels: (lane) => ({ runtimeLabel: lane.runtime[0].toUpperCase() + lane.runtime.slice(1), modelLabel: lane.model ?? 'Default model' }),
    ...extra,
  };
}

const done = { status: 'completed' as const };
const running = { status: 'running' as const, startedAt: NOW - MIN, activeSince: NOW - MIN };
const reviewsRunning = { draft: done, 'review-a': running, 'review-b': running, 'review-c': running };

function blocked(run: GraphRunInput, stepId: string, live = liveOf(), hubRun: LedgerHubRun | null = null): BlockedBy | undefined {
  return blockedByOf(run, live, hubRun, stepId, NOW);
}

function chainOf(run: GraphRunInput, stepId: string, live = liveOf()): Pick<BlockedBy, 'root' | 'needsYou'> | undefined {
  const held = buildStepRecords(run, live, null, NOW).find((record) => record.stepId === stepId)?.blockedBy;
  return held && { root: held.root, ...(held.needsYou ? { needsYou: held.needsYou } : {}) };
}

function rootOf(run: GraphRunInput, stepId: string, live = liveOf()): string | undefined {
  return chainOf(run, stepId, live)?.root;
}

describe('blockedByOf', () => {
  test('a paused or pausing run holds every step that has not started its turn', () => {
    const budget = { limitTokens: 1_500_000, usedTokens: 1_520_000, extensions: 0, unknownSteps: [] };
    const paused = runOf({ draft: done, 'review-a': done, 'review-b': { status: 'queued' } }, { phase: 'paused', pauseReason: 'budget', budget });
    const text = 'waits for you to continue: the token budget is used up (1.52M of 1.5M)';
    assert.deepEqual(blocked(paused, 'revise'), { kind: 'run_paused', text, refs: [] });
    assert.deepEqual(blocked(paused, 'review-b'), { kind: 'run_paused', text, refs: [] });
    const pausing = runOf({ draft: done, 'review-a': running, 'review-b': { status: 'waiting', startedAt: NOW - MIN } }, { pauseRequested: true });
    assert.deepEqual(blocked(pausing, 'revise'), { kind: 'run_paused', text: 'waits for you to resume the run', refs: [] });
    assert.equal(blocked(pausing, 'review-a'), undefined);
    assert.equal(blocked(pausing, 'review-b')?.kind, 'approval');
  });

  test('a waiting step names the approval it waits on, from the mirror, then the hub, then its state', () => {
    const run = runOf({ draft: done, 'review-c': { status: 'waiting', waitingReason: { kind: 'approval', title: 'stored title', approvalId: 'ap-1' } } });
    const hubRun: LedgerHubRun = { approvals: [{ id: 'ap-hub', nodeId: 'review-c', title: 'hub   title' }] };
    assert.deepEqual(blocked(run, 'review-c', liveOf({ approvalTitle: () => 'gh pr view 123' }), hubRun),
      { kind: 'approval', text: 'waits for your approval of gh pr view 123', refs: ['ap-1'] });
    assert.equal(blocked(run, 'review-c', liveOf(), hubRun)?.text, 'waits for your approval of hub title');
    assert.equal(blocked(run, 'review-c')?.text, 'waits for your approval of stored title');
    const bare = runOf({ draft: done, 'review-c': { status: 'waiting' } });
    assert.deepEqual(blocked(bare, 'review-c', liveOf(), hubRun), { kind: 'approval', text: 'waits for your approval of hub title', refs: ['ap-hub'] });
    assert.deepEqual(blocked(bare, 'review-c'), { kind: 'approval', text: 'waits for your approval', refs: [] });
    assert.deepEqual(blocked(runOf({ draft: done, 'review-c': { status: 'waiting', waitingReason: { kind: 'question' } } }), 'review-c'),
      { kind: 'question', text: 'waits for your answer in its branch', refs: [] });
  });

  test('a queued step waits for the user\'s turn in its branch, then for the previous turn to end, else is starting', () => {
    const run = runOf({ draft: done, 'review-a': done, 'review-b': done, 'review-c': done, revise: { status: 'queued', turnId: 't' } });
    assert.deepEqual(blocked(run, 'revise', liveOf({ holdsSession: (nodeId) => nodeId === 'n-author' }), null),
      { kind: 'lane_busy_user', text: 'waits for your turn in Author to end', refs: [] });
    assert.deepEqual(blocked(run, 'revise', liveOf({}, { revise: { waitingForParent: true } })),
      { kind: 'runtime_cleanup', text: 'waits for the previous turn in Author to end', refs: [] });
    assert.deepEqual(blocked(run, 'revise'), { kind: 'starting', text: 'is starting', refs: [] });
  });

  test('a pending step waits for the step before it in its lane, then for its inputs', () => {
    const run = runOf({ draft: running, 'review-a': done, 'review-b': done, 'review-c': done });
    assert.deepEqual(blocked(run, 'revise'), { kind: 'lane_order', text: 'waits for draft', refs: ['draft'] });
    assert.deepEqual(blocked(runOf(reviewsRunning), 'revise'),
      { kind: 'inputs', text: 'waits for Reviewer A, Reviewer B and Reviewer C (0/3 inputs)', refs: ['review-a', 'review-b', 'review-c'], completed: 0 });
  });

  test('a step with its quorum waits for the rest until quorumWaitMin passes', () => {
    const plan = reviewLoop();
    Object.assign(plan.steps[4], { minInputs: 2, quorumWaitMin: 10 });
    const run = runOf({ ...reviewsRunning, 'review-a': done, 'review-b': done, revise: { quorumReachedAt: NOW - 3 * MIN - 1 } }, {}, plan);
    assert.deepEqual(blocked(run, 'revise'), { kind: 'quorum_wait', text: 'has 2/3 inputs and waits up to 7 more min for Reviewer C', refs: ['review-c'], completed: 2 });
    run.state.steps.revise.quorumReachedAt = NOW - 10 * MIN;
    assert.equal(blocked(run, 'revise'), undefined);
    assert.deepEqual(blocked(runOf({ ...reviewsRunning, 'review-a': done }, {}, plan), 'revise'),
      { kind: 'inputs', text: 'waits for Reviewer B and Reviewer C (1/3 inputs)', refs: ['review-b', 'review-c'], completed: 1 });
  });

  test('a ready step waits for admission, then the write lock, then the turn budget', () => {
    const run = runOf({ draft: done, 'review-a': done, 'review-b': done, 'review-c': done });
    const admission = (extra: Partial<LedgerLive['admission']>) => liveOf({ admission: { ...liveOf().admission, ...extra } });
    assert.deepEqual(blocked(run, 'revise', admission({ run: { used: 4, limit: 4 } })),
      { kind: 'admission_run', text: 'waits for a free turn: 4 turns of this run are running', refs: [] });
    assert.deepEqual(blocked(run, 'revise', admission({ runtime: (id) => ({ used: id === 'claude' ? 2 : 0, limit: 2 }) })),
      { kind: 'admission_runtime', text: 'waits for a free Claude turn (2/2 in use)', refs: [] });
    assert.deepEqual(blocked(run, 'revise', admission({ heldBy: () => ({ runId: 'wfr_run', stepId: 'draft' }) })),
      { kind: 'write_lock', text: "waits for the checkout's write lock, held by draft", refs: ['draft'] });
    assert.deepEqual(blocked(run, 'revise', admission({ heldBy: () => ({ runId: 'wfr_other', stepId: 'build' }) })),
      { kind: 'write_lock', text: "waits for the checkout's write lock, held by step build of run wfr_other", refs: [] });
    assert.equal(blocked(run, 'revise', admission({ heldBy: () => ({ runId: 'wfr_run', stepId: 'revise' }) })), undefined);
    const reviewer = runOf({ draft: done });
    assert.equal(blocked(reviewer, 'review-a', admission({ heldBy: () => ({ runId: 'wfr_other', stepId: 'build' }) })), undefined);
    assert.deepEqual(blocked(run, 'revise', liveOf({ turnsUsed: 24 })), { kind: 'turn_budget', text: 'cannot start: the run has used all 24 turns', refs: [] });
  });

  test('a running step is held by nothing unless it stalled; a run that is neither running nor paused holds nothing', () => {
    const run = runOf({ draft: { ...running, activeSince: NOW - 7 * MIN } });
    assert.deepEqual(blocked(run, 'draft'), { kind: 'stalled', text: 'has had no output for 7 min', refs: [] });
    assert.equal(blocked(runOf({ draft: running }), 'draft'), undefined);
    for (const phase of ['proposed', 'completed', 'failed', 'interrupted'] as const) {
      assert.equal(blocked(runOf({ draft: done }, { phase }), 'revise'), undefined, phase);
    }
    assert.equal(blocked(runOf({ draft: done }), 'draft'), undefined);
  });
});

describe('blockedChain', () => {
  test('follows the inputs to what holds them, the branch that needs the user first', () => {
    const waiting = { status: 'waiting' as const, waitingReason: { kind: 'approval' as const, title: 'gh pr view 123', approvalId: 'ap-1' } };
    const chain = 'revise waits for Reviewer C; Reviewer C waits for your approval of gh pr view 123';
    assert.equal(rootOf(runOf({ draft: done, 'review-a': done, 'review-b': done, 'review-c': waiting }), 'revise'), chain);
    const codexFull = liveOf({ admission: { ...liveOf().admission, runtime: (id) => ({ used: id === 'codex' ? 2 : 0, limit: 2 }) } });
    assert.equal(rootOf(runOf({ draft: done, 'review-b': done, 'review-c': waiting }), 'revise', codexFull), chain);
    assert.equal(rootOf(runOf(reviewsRunning), 'revise'), 'revise waits for Reviewer A, Reviewer B and Reviewer C (0/3 inputs)');
    assert.equal(rootOf(runOf({ draft: waiting }), 'revise'), 'revise waits for draft; draft waits for your approval of gh pr view 123');
    assert.equal(rootOf(runOf({ draft: waiting }), 'draft'), 'draft waits for your approval of gh pr view 123');
  });

  test('follows the first held step when none leads to the user', () => {
    const live = liveOf({ admission: { ...liveOf().admission, runtime: (id) => ({ used: id === 'codex' ? 2 : 0, limit: 2 }) } });
    assert.equal(rootOf(runOf({ draft: done, 'review-c': done }), 'revise', live),
      'revise waits for Reviewer A; Reviewer A waits for a free Codex turn (2/2 in use)');
  });

  test('needs you when it ends at what only you can do: an approval, a question or a paused run', () => {
    const approval = { status: 'waiting' as const, waitingReason: { kind: 'approval' as const, title: 'gh pr view 123', approvalId: 'ap-1' } };
    const reviews = { draft: done, 'review-a': done, 'review-b': done };
    assert.deepEqual(chainOf(runOf({ ...reviews, 'review-c': approval }), 'revise'),
      { root: 'revise waits for Reviewer C; Reviewer C waits for your approval of gh pr view 123', needsYou: true });
    assert.deepEqual(chainOf(runOf({ ...reviews, 'review-c': { status: 'waiting', waitingReason: { kind: 'question' } } }), 'revise'),
      { root: 'revise waits for Reviewer C; Reviewer C waits for your answer in its branch', needsYou: true });
    assert.equal(chainOf(runOf({ ...reviews, 'review-c': done }, { phase: 'paused' }), 'revise')?.needsYou, true);
    // A stall is followed first, but a running step can go on by itself; nor does a turn slot need the user.
    const stalled = { ...running, activeSince: NOW - 7 * MIN };
    assert.deepEqual(chainOf(runOf({ ...reviews, 'review-c': stalled }), 'revise'),
      { root: 'revise waits for Reviewer C; Reviewer C has had no output for 7 min' });
    const codexFull = liveOf({ admission: { ...liveOf().admission, runtime: (id) => ({ used: id === 'codex' ? 2 : 0, limit: 2 }) } });
    assert.equal(chainOf(runOf({ draft: done, 'review-c': done }), 'revise', codexFull)?.needsYou, undefined);
  });

  const held = (refs: string[], kind: BlockedBy['kind'] = 'inputs', text = `waits for ${refs.join(', ')}`): BlockedBy => ({ kind, text, refs });

  test('stops at 12 links and never passes a step twice', () => {
    const letters = 'abcdefghijklmnopqrst'.split('');
    const long = new Map(letters.map((id, i) => [id, held([letters[i + 1] ?? 'z'])]));
    const links = blockedChain('a', long, (id) => id)!.root!.split('; ');
    assert.equal(links.length, 12);
    assert.equal(links[11], 'l waits for m');
    const cycle = new Map([['a', held(['b'])], ['b', held(['a'], 'write_lock', 'waits for the lock a holds')]]);
    assert.deepEqual(blockedChain('a', cycle, (id) => id), { root: 'a waits for b; b waits for the lock a holds' });
    assert.equal(blockedChain('x', cycle, (id) => id), undefined);
  });

  test('a chain longer than 200 characters keeps its first and last links', () => {
    const name = (id: string) => `${id} ${'·'.repeat(30)}`;
    const map = new Map([['a', held(['b'])], ['b', held(['c'])], ['c', held(['d'])], ['d', held([], 'approval', 'waits for your approval of rm')]]);
    const { root, needsYou } = blockedChain('a', map, name)!;
    assert.equal(root, `${name('a')} waits for ${name('b')}; …; ${name('d')} waits for your approval of rm`);
    assert.ok(root!.length <= 200);
    assert.equal(needsYou, true, 'the cut chain still ends at the approval');
  });
});

describe('stalledOf', () => {
  test('a running step stalls 5 minutes after its last frame, 15 with a tool call open', () => {
    const step = { status: 'running' as const, startedAt: NOW - 60 * MIN, activeSince: NOW - 60 * MIN };
    assert.equal(stalledOf(step, { lastEventAt: NOW - 5 * MIN }, 'running', NOW), null);
    assert.deepEqual(stalledOf(step, { lastEventAt: NOW - 6 * MIN }, 'running', NOW), { since: NOW - MIN, text: 'has had no output for 6 min' });
    assert.equal(stalledOf(step, { lastEventAt: NOW - 12 * MIN, openTool: 'npm test' }, 'running', NOW), null);
    assert.deepEqual(stalledOf(step, { lastEventAt: NOW - 16 * MIN, openTool: 'npm test' }, 'running', NOW),
      { since: NOW - MIN, text: 'has been running npm test for 16 min without output' });
  });

  test('counts from when it became active again, and never while waiting or paused', () => {
    const resumed = { status: 'running' as const, startedAt: NOW - 60 * MIN, activeSince: NOW - 2 * MIN };
    assert.equal(stalledOf(resumed, { lastEventAt: NOW - 30 * MIN }, 'running', NOW), null);
    const quiet = { status: 'running' as const, startedAt: NOW - 30 * MIN };
    assert.equal(stalledOf(quiet, undefined, 'paused', NOW), null);
    assert.equal(stalledOf({ ...quiet, status: 'waiting' }, undefined, 'running', NOW), null);
    assert.equal(stalledOf(quiet, undefined, 'running', NOW)?.since, NOW - 25 * MIN);
  });
});

describe('classifyStepError', () => {
  test('prefers the runtime_error category', () => {
    assert.equal(classifyStepError({ message: 'Rate limit exceeded', category: 'auth' }), 'auth');
    assert.equal(classifyStepError({ message: 'Something broke', category: 'capacity' }), 'rate_limit');
    assert.equal(classifyStepError({ message: 'ACP process exited with code 1', category: 'terminal' }), 'runtime_error');
  });

  test('else classifies the message: capacity is a rate limit, a process that ended is a crash, the rest a runtime error', () => {
    // A bare 429 or 403 is left out: headless errors.ts reads those codes only on the runtime guard branch.
    const cases: Array<[string, string]> = [
      ['Rate limit exceeded, try later', 'rate_limit'],
      ['Too many requests', 'rate_limit'],
      ['Unauthorized: check your API key', 'auth'],
      ['ACP process exited with code 1', 'crash'],
      ['socket hang up', 'runtime_error'],
      ['Unknown model gpt-9', 'runtime_error'],
      ['The model refused', 'runtime_error'],
    ];
    for (const [message, kind] of cases) assert.equal(classifyStepError({ message }), kind, message);
  });
});

describe('waveOf', () => {
  test('places a step one wave after what it waits for: its inputs and the step before it in its lane', () => {
    assert.deepEqual(waveOf(reviewLoop()), { draft: 1, 'review-a': 2, 'review-b': 2, 'review-c': 2, revise: 3 });
    const plan = reviewLoop();
    plan.steps = [plan.steps[0], { ...plan.steps[1], inputs: [] }, { ...plan.steps[1], id: 'review-a2', inputs: [] }];
    assert.deepEqual(waveOf(plan), { draft: 1, 'review-a': 1, 'review-a2': 2 });
  });
});

describe('needsYouRank', () => {
  const record = (stepId: string, extra: Partial<StepRecord>): StepRecord => ({
    stepId, lane: 'a', laneLabel: 'A', wave: 1, status: 'pending', runtimeId: 'codex', providerId: null, modelId: null, effort: null,
    runtimeLabel: 'Codex', modelLabel: 'Default model', access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, inputsReceived: [],
    childNodeId: null, activeMs: 0, waitingMs: 0, segments: [], attempt: 0, attemptsCount: 0, ...extra,
  });
  const by = (kind: BlockedBy['kind']): BlockedBy => ({ kind, text: kind, refs: [] });

  test('approvals and questions first, then a paused run, then a failed run\'s failures, then stalls; each oldest first', () => {
    const records = [
      record('stalled', { status: 'running', blockedBy: by('stalled'), stalledSince: 5 }),
      record('paused', { blockedBy: by('run_paused'), segments: [{ k: 'paused', from: 9 }] }),
      record('late-approval', { status: 'waiting', blockedBy: by('approval'), segments: [{ k: 'active', from: 1, to: 8 }, { k: 'approval', from: 8 }] }),
      record('question', { status: 'waiting', blockedBy: by('question'), segments: [{ k: 'question', from: 3 }] }),
      record('failed', { status: 'failed', endedAt: 2 }),
      record('pending', { blockedBy: by('inputs') }),
      record('done', { status: 'completed' }),
    ];
    assert.deepEqual([...needsYouRank(records, 'failed')], [['question', 1], ['late-approval', 2], ['paused', 3], ['failed', 4], ['stalled', 5]]);
    assert.equal(needsYouRank(records, 'running').has('failed'), false);
    assert.ok(needsYouRank([record('interrupted', { status: 'interrupted' })], 'interrupted').has('interrupted'));
  });
});

describe('buildStepRecords', () => {
  test('merges plan, state and live activity into each step\'s record, ranked and with its chain', () => {
    const segments = Array.from({ length: 50 }, (_, i) => ({ k: 'active' as const, from: i, to: i + 1 }));
    const run = runOf({
      draft: { status: 'completed', attempt: 1, turnId: 't-draft', excerpt: 'The design.', tokens: { total: 38_000 }, activeMs: 160_000,
        attempts: [{ attempt: 1, turnId: 't-draft', outcome: 'completed' }], segments },
      'review-a': { status: 'running', attempt: 1, startedAt: NOW - 2 * MIN, activeMs: 1_000, activeSince: NOW - MIN, excerpt: 'old' },
      'review-c': { status: 'waiting', attempt: 1, waitingMs: 500, waitingSince: NOW - 2_000,
        waitingReason: { kind: 'approval', title: 'gh pr view 123', approvalId: 'ap-1' }, segments: [{ k: 'approval', from: NOW - 2_000 }] },
    });
    const live = liveOf({}, {
      'review-a': { now: 'Running rg', excerpt: 'Reading the draft', currentTool: 'rg -n retry', toolCount: 3, lastEventAt: NOW - 1_000, usage: { total: 900 } },
      draft: { now: 'stale' },
    });
    const records = buildStepRecords(run, live, null, NOW);
    assert.deepEqual(records.map((entry) => entry.stepId), ['draft', 'review-a', 'review-b', 'review-c', 'revise']);
    const [draft, reviewA, reviewB, reviewC, revise] = records;
    assert.deepEqual(draft, {
      stepId: 'draft', lane: 'author', laneLabel: 'Author', wave: 1, status: 'completed', runtimeId: 'claude', providerId: null, modelId: null,
      effort: null, runtimeLabel: 'Claude', modelLabel: 'Default model', access: 'write', context: 'fresh', inputs: [], minInputs: 0,
      inputsReceived: [], prompt: 'Do draft.', output: 'The design.', childNodeId: 'n-author', turnId: 't-draft', activeMs: 160_000, waitingMs: 0,
      segments: segments.slice(-40), tokens: { total: 38_000 }, attempt: 1, attemptsCount: 1,
    });
    const { output, currentTool, statusMessage, toolCount, lastEventAt, activeMs, tokens, childNodeId, wave, blockedBy } = reviewA;
    assert.deepEqual({ output, currentTool, statusMessage, toolCount, lastEventAt, activeMs, tokens, childNodeId, wave, blockedBy }, {
      output: 'Reading the draft', currentTool: 'rg -n retry', statusMessage: 'Running rg', toolCount: 3, lastEventAt: NOW - 1_000,
      activeMs: 1_000 + MIN, tokens: { total: 900 }, childNodeId: null, wave: 2, blockedBy: undefined,
    });
    assert.equal(reviewB.blockedBy, undefined);
    assert.equal(reviewC.waitingMs, 2_500);
    assert.equal(reviewC.needsYouRank, 1);
    assert.equal(revise.blockedBy?.root, 'revise waits for Reviewer C; Reviewer C waits for your approval of gh pr view 123');
    assert.equal(revise.blockedBy?.needsYou, true);
    assert.equal(revise.needsYouRank, undefined);
  });
});
