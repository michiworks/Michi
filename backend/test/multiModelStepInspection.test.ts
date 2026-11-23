import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { THREAD_MESSAGE_BODY_MARKER, type PlanV2 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getSavedTurn } from '../src/services/dbRepository';
import {
  StepInspection,
  type StepInspectionDeps,
  type StepLogPage,
  type StepOutputPage,
  type StepPart,
} from '../src/services/multiModel/graph/stepInspection';
import type { GraphRunInput, LedgerLive } from '../src/services/multiModel/graph/stepLedger';
import type { StepStateV2 } from '../src/services/multiModel/types';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR at a temporary directory for this file.

const NOW = 1_000_000_000;
const MIN = 60_000;
const OWNER = 'local-user';
const DRAFT_TURN = 'mm-1-w-author-g0-draft-a1';
const REVIEW_OLD_TURN = 'mm-1-w-reviewer-g0-review-a1';
const REVIEW_TURN = 'mm-1-w-reviewer-g1-review-a2';
const DRAFT_PROMPT = `[Workflow step] Step "draft"${THREAD_MESSAGE_BODY_MARKER}Do draft.`;
const DRAFT_ANSWER = '草稿。'.repeat(8_000);
const REVIEW_PROMPT = `[Workflow step] Step "review"${THREAD_MESSAGE_BODY_MARKER}Do review.\n\n<<michi-input step="draft" nonce="7f2c">>\n草稿。\n<</michi-input nonce="7f2c">>`;

function plan(): PlanV2 {
  const step = (id: string, lane: string, inputs: string[] = []) => ({
    id, lane, prompt: `Do ${id}.`, inputs: inputs.map((input) => ({ step: input, select: 'final' as const })),
    minInputs: inputs.length, quorumWaitMin: 10, timeoutMin: 20,
  });
  return {
    version: 2, title: 'Payments retry', task: 'Review the retry design', planRevision: 1, limits: {},
    lanes: [
      { key: 'author', label: 'Author', runtime: 'claude', context: 'fork', access: 'write' },
      { key: 'reviewer', label: 'Reviewer', runtime: 'codex', context: 'fresh', access: 'read-only' },
    ],
    steps: [step('draft', 'author'), step('review', 'reviewer', ['draft']), step('revise', 'author', ['review'])],
    finish: { kind: 'deliver', step: 'revise' },
  };
}

function stepState(extra: Partial<StepStateV2> = {}): StepStateV2 {
  return { status: 'pending', attempt: 0, attempts: [], activeMs: 0, waitingMs: 0, segments: [], ...extra };
}

const RUN: GraphRunInput = {
  id: 'wfr_run',
  plan: plan(),
  state: {
    version: 2, phase: 'running',
    budget: { limitTokens: null, usedTokens: 1_250, extensions: 0, unknownSteps: [] },
    lanes: {
      author: { childNodeId: 'n-author', generation: 0, previousChildNodeIds: [] },
      reviewer: { childNodeId: 'n-rev', generation: 1, previousChildNodeIds: ['n-rev-old'] },
    },
    steps: {
      draft: stepState({
        status: 'completed', turnId: DRAFT_TURN, attempt: 1, startedAt: NOW - 20 * MIN, endedAt: NOW - 10 * MIN,
        attempts: [{ attempt: 1, turnId: DRAFT_TURN, outcome: 'completed', tokens: { total: 1_200 } }],
      }),
      review: stepState({
        status: 'running', turnId: REVIEW_TURN, attempt: 2, startedAt: NOW - 6 * MIN, activeSince: NOW - 6 * MIN,
        attempts: [{
          attempt: 1, turnId: REVIEW_OLD_TURN, outcome: 'failed', errorKind: 'rate_limit', error: '429 Too Many Requests',
          startedAt: NOW - 9 * MIN, endedAt: NOW - 8 * MIN, tokens: { total: 50 },
        }],
        inputsReceived: [{ stepId: 'draft', chars: DRAFT_ANSWER.length, truncated: true, status: 'used' }],
      }),
      revise: stepState(),
    },
    finish: { status: 'pending', attempt: 0 },
  },
};

const TURNS: Record<string, ReturnType<StepInspectionDeps['turnsOfStep']>> = {
  draft: [{ turnId: DRAFT_TURN, nodeId: 'n-author', attempt: 1, outcome: 'completed', error: null, endedAt: NOW - 10 * MIN }],
  review: [
    { turnId: REVIEW_OLD_TURN, nodeId: 'n-rev-old', attempt: 1, outcome: 'failed', error: '429 Too Many Requests', endedAt: NOW - 8 * MIN },
    { turnId: REVIEW_TURN, nodeId: 'n-rev', attempt: 2, outcome: null, error: null, endedAt: null },
  ],
};

const live: LedgerLive = {
  activity: (stepId) => (stepId !== 'review' ? undefined : {
    now: 'Waiting for your approval', excerpt: 'Looking at the retry', currentTool: 'gh pr view 123', toolCount: 3, lastEventAt: NOW - 30_000,
    tools: [
      { id: 't2', title: 'rg retry', status: 'completed', startedAt: NOW - 2 * MIN, endedAt: NOW - MIN },
      { id: 't3', title: 'gh pr view 123', status: 'pending', startedAt: NOW - 30_000 },
    ],
  }),
  holdsSession: () => false,
  approvalTitle: () => undefined,
  admission: { run: { used: 1, limit: 4 }, runtime: () => ({ used: 1, limit: 2 }), heldBy: () => null },
  turnsUsed: 3,
  labels: (lane) => ({ runtimeLabel: lane.runtime, modelLabel: 'Default model' }),
};

const inspection = new StepInspection({
  getRun: (ownerUserId, runId) => (ownerUserId === OWNER && runId === RUN.id ? RUN : null),
  turnsOfStep: (runId, stepId) => (runId === RUN.id ? TURNS[stepId] ?? [] : []),
  // As store.readAnswer: the message the turn's receipt names, with the usage summary in its metadata.
  readAnswer: (nodeId, turnId) => {
    const message = getSavedTurn(nodeId, turnId)?.message;
    return message ? { content: message.content, usageSummary: message.metadata ? JSON.parse(message.metadata).usageSummary : undefined } : null;
  },
  ledger: () => ({ live, hubRun: null }),
  now: () => NOW,
});

describe('StepInspection', () => {
  before(() => {
    closeDb();
    initDb();
    getDb().exec(`
      INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-a', 'A', NULL, 1, 1);
      INSERT INTO nodes (id, workspace_id, parent_node_id, kind, created_at) VALUES
        ('n-caller', 'ws-a', NULL, 'chat', 1), ('n-author', 'ws-a', 'n-caller', 'chat', 2), ('n-rev', 'ws-a', 'n-caller', 'chat', 3);
    `);
    const message = getDb().prepare('INSERT INTO messages (id, node_id, role, content, tool_calls, metadata, seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    message.run('u-draft', 'n-author', 'user', DRAFT_PROMPT, null, null, 1, 1);
    message.run('a-draft', 'n-author', 'assistant', DRAFT_ANSWER, null,
      JSON.stringify({ usageSummary: { inputTokens: 900, outputTokens: 300, charge: { amount: 0.5, unit: 'credits', provenance: 'native_metering' } } }), 2, 2);
    message.run('u-review', 'n-rev', 'user', REVIEW_PROMPT, null, null, 1, 3);
    message.run('a-review', 'n-rev', 'assistant', 'Looking at the retry', JSON.stringify([
      { id: 't1', title: 'Read a.ts', kind: 'read', status: 'completed', startedAt: NOW - 5 * MIN, endedAt: NOW - 5 * MIN + 2_000,
        detail: 'SECRET detail', inputJson: '{"path":"SECRET input"}', output: 'SECRET output' },
      { id: 't2', title: 'rg retry', status: 'in_progress', startedAt: NOW - 2 * MIN, output: 'SECRET partial output' },
    ]), null, 2, 4);
    const turn = getDb().prepare('INSERT INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    turn.run(DRAFT_TURN, 'n-author', 'u-draft', 'a-draft', 'completed', 1, 1);
    turn.run(REVIEW_TURN, 'n-rev', 'u-review', 'a-review', 'active', 3, 3);
  });
  after(() => closeDb());

  test('a step that ran: the ledger record, the prompt its turn was sent, its answer with all its usage, its attempt', () => {
    const detail = inspection.stepDetail(OWNER, RUN.id, 'draft');
    assert.deepEqual([detail.record.stepId, detail.record.status, detail.record.attemptsCount], ['draft', 'completed', 1]);
    assert.deepEqual(detail.prompt, { part: 'prompt', source: 'turn', text: DRAFT_PROMPT, totalBytes: Buffer.byteLength(DRAFT_PROMPT), nextCursor: null });
    assert.deepEqual([detail.output.partial, detail.output.usage, detail.output.totalBytes], [false, { total: 1_200, input: 900, output: 300, credits: 0.5 }, Buffer.byteLength(DRAFT_ANSWER)]);
    assert.deepEqual(detail.attempts.entries, [
      { attempt: 1, turnId: DRAFT_TURN, nodeId: 'n-author', outcome: 'completed', startedAt: NOW - 20 * MIN, endedAt: NOW - 10 * MIN, tokens: { total: 1_200 } },
    ]);
  });

  test('a running step: what it received with the start of each answer, its answer so far, each attempt in the branch it ran in', () => {
    const detail = inspection.stepDetail(OWNER, RUN.id, 'review');
    assert.deepEqual([detail.prompt.source, detail.prompt.text], ['turn', REVIEW_PROMPT]);
    assert.deepEqual(detail.inputs.entries, [
      { stepId: 'draft', chars: DRAFT_ANSWER.length, truncated: true, status: 'used', excerpt: DRAFT_ANSWER.slice(0, 2_000) },
    ]);
    assert.deepEqual([detail.output.partial, detail.output.text], [true, 'Looking at the retry']);
    assert.deepEqual(detail.attempts.entries, [
      { attempt: 1, turnId: REVIEW_OLD_TURN, nodeId: 'n-rev-old', outcome: 'failed', errorKind: 'rate_limit', error: '429 Too Many Requests',
        startedAt: NOW - 9 * MIN, endedAt: NOW - 8 * MIN, tokens: { total: 50 } },
      { attempt: 2, turnId: REVIEW_TURN, nodeId: 'n-rev', outcome: null, startedAt: NOW - 6 * MIN },
    ]);
  });

  test('tools: the persisted calls, updated by their live copies, then those only the live activity has; never what a call returned', () => {
    const detail = inspection.stepDetail(OWNER, RUN.id, 'review');
    assert.deepEqual(detail.tools.entries, [
      { id: 't1', title: 'Read a.ts', status: 'completed', startedAt: NOW - 5 * MIN, durationMs: 2_000 },
      { id: 't2', title: 'rg retry', status: 'completed', startedAt: NOW - 2 * MIN, durationMs: MIN },
      { id: 't3', title: 'gh pr view 123', status: 'pending', startedAt: NOW - 30_000, durationMs: 30_000 },
    ]);
    assert.equal(JSON.stringify(detail).includes('SECRET'), false);
  });

  test('a step not sent yet: its instructions as planned, nothing received, no answer', () => {
    const detail = inspection.stepDetail(OWNER, RUN.id, 'revise');
    assert.deepEqual([detail.prompt.source, detail.prompt.text], ['plan', 'Do revise.']);
    assert.deepEqual([detail.inputs.entries, detail.output.text, detail.output.partial, detail.tools.entries, detail.attempts.entries], [[], '', false, [], []]);
  });

  test('pages a part by UTF-8 bytes, never splitting a character: 16 KB by default, 64 KB at most; lists by whole entries', () => {
    const output = (cursor?: string, limitBytes?: number) => inspection.pagePart(OWNER, RUN.id, 'draft', 'output', cursor, limitBytes) as StepOutputPage;
    assert.deepEqual([output(undefined, 1).text, output(undefined, 1).nextCursor], ['草', '3'], 'a character longer than the limit goes whole');
    assert.equal(Buffer.byteLength(inspection.stepDetail(OWNER, RUN.id, 'draft').output.text), 16_383);
    assert.equal(Buffer.byteLength(output(undefined, 10 ** 9).text), 65_535);
    let text = '';
    let cursor: string | undefined;
    do {
      const page = output(cursor, 7_001);
      assert.ok(Buffer.byteLength(page.text) <= 7_001);
      text += page.text;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(text, DRAFT_ANSWER);

    const log = (cursor?: string) => inspection.pagePart(OWNER, RUN.id, 'review', 'log', cursor, 1) as StepLogPage;
    assert.deepEqual([log().entries.map((tool) => tool.id), log().total, log().nextCursor], [['t1'], 3, '1']);
    assert.deepEqual([log('2').entries.map((tool) => tool.id), log('2').nextCursor], [['t3'], null]);
    for (const bad of ['x', '-1', '4']) assert.throws(() => log(bad), { code: 'invalid', status: 400 }, bad);
  });

  test('another owner\'s run, an unknown run or step, and an unknown part are refused', () => {
    assert.throws(() => inspection.stepDetail('intruder', RUN.id, 'draft'), { code: 'not_found', status: 404 });
    assert.throws(() => inspection.pagePart('intruder', RUN.id, 'draft', 'output'), { code: 'not_found', status: 404 });
    assert.throws(() => inspection.stepDetail(OWNER, 'wfr_other', 'draft'), { code: 'not_found', status: 404 });
    assert.throws(() => inspection.stepDetail(OWNER, RUN.id, 'publish'), { code: 'not_found', status: 404 });
    assert.throws(() => inspection.pagePart(OWNER, RUN.id, 'draft', 'secrets' as StepPart), { code: 'invalid', status: 400 });
  });
});
