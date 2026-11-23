/**
 * One step of a plan v2 run in full, for the step drawer (GET
 * /multi-model-runs/:id/steps/:stepId) and the agent's pane tools
 * (inspect_pane and read_pane_output with workflowRunId and stepId): its
 * ledger record, and the first page of each of its parts: the prompt its
 * turn was sent, what it received of its inputs, its answer, its tool calls
 * and its attempts. pagePart reads a part on, by UTF-8 bytes. It returns
 * data; the tools write their own text from it.
 *
 * Owner-scoped: another owner's run is not found, like a run that does not
 * exist. A tool call is its title, status and duration; what it returned
 * never leaves here.
 */
import {
  clampText,
  isActiveToolStatus,
  PANE_INSPECTION_LIMITS,
  usageSummaryTotalTokens,
  WORKFLOW_LIMITS,
  type ChatStreamPayloads,
  type ErrorKind,
  type GraphInputReceipt,
  type GraphStepStatus,
  type GraphTokens,
  type StepRecord,
} from 'michi-shared';
import { MultiModelError } from '../../../agents/multiModelTool';
import { getDb } from '../../db';
import { getSavedTurn } from '../../dbRepository';
import { capAnswer } from '../formatters';
import type { MultiModelTurnRecord } from '../store';
import { buildStepRecords, type GraphRunInput, type LedgerHubRun, type LedgerLive, type StepLiveActivity, type StepLiveTool } from './stepLedger';

export const STEP_PARTS = ['prompt', 'inputs', 'output', 'log', 'attempts'] as const;
export type StepPart = typeof STEP_PARTS[number];

/** An input as the step received it, and the start of that answer (the input step's own output part has all of it). */
export interface StepInput extends GraphInputReceipt {
  excerpt?: string;
}

/** A tool call of the step's current turn. */
export interface StepTool {
  id: string;
  title: string;
  status: string;
  startedAt?: number;
  /** Up to now while it runs. */
  durationMs?: number;
  /** It waits for the user's approval (live activity only: the call is not persisted yet). */
  awaitingApproval?: true;
}

export interface StepAttempt {
  attempt: number;
  turnId: string;
  /** The branch it ran in: a Retry after its branch was deleted runs in a new one. */
  nodeId?: string;
  /** Null while it runs. */
  outcome: string | null;
  errorKind?: ErrorKind;
  error?: string;
  startedAt?: number;
  endedAt?: number;
  tokens?: GraphTokens;
}

interface TextPage {
  text: string;
  /** UTF-8 bytes of the whole text. */
  totalBytes: number;
  nextCursor: string | null;
}

interface EntriesPage<T> {
  entries: T[];
  total: number;
  nextCursor: string | null;
}

export interface StepPromptPage extends TextPage {
  part: 'prompt';
  /** plan: no turn was sent yet, so the text is the step's instructions as planned. */
  source: 'turn' | 'plan';
}

export interface StepOutputPage extends TextPage {
  part: 'output';
  /** The step's turn has not ended: what it wrote so far. */
  partial: boolean;
  usage?: GraphTokens;
}

export interface StepInputsPage extends EntriesPage<StepInput> { part: 'inputs' }
export interface StepLogPage extends EntriesPage<StepTool> { part: 'log' }
export interface StepAttemptsPage extends EntriesPage<StepAttempt> { part: 'attempts' }

export type StepPartPage = StepPromptPage | StepInputsPage | StepOutputPage | StepLogPage | StepAttemptsPage;

export interface StepDetail {
  record: StepRecord;
  /** The first page of each part; pagePart reads on from its nextCursor. */
  prompt: StepPromptPage;
  inputs: StepInputsPage;
  output: StepOutputPage;
  tools: StepLogPage;
  attempts: StepAttemptsPage;
}

type StepTurn = Pick<MultiModelTurnRecord, 'turnId' | 'nodeId' | 'attempt' | 'outcome' | 'error' | 'endedAt'>;

export interface StepInspectionDeps {
  /** store.getRun, plan v2 runs only: owner-scoped, so another owner's run is null. */
  getRun(ownerUserId: string, runId: string): GraphRunInput | null;
  /** store.turnsOfStep: the step's turns (thread_key = stepId), oldest first. */
  turnsOfStep(runId: string, stepId: string): readonly StepTurn[];
  /** store.readAnswer: the turn's answer, with all of the usage it reported. */
  readAnswer(nodeId: string, turnId: string): { content: string; usageSummary?: ChatStreamPayloads['usage_summary'] } | null;
  /** What the kernel, admission and the hub know of the run, as buildStepRecords reads them. */
  ledger(run: GraphRunInput): { live: LedgerLive; hubRun: LedgerHubRun | null };
  now?: () => number;
}

interface StepScope {
  ownerUserId: string;
  run: GraphRunInput;
  record: StepRecord;
  turns: readonly StepTurn[];
  /** The branch of the step's current turn. */
  nodeId: string | null;
  activity: StepLiveActivity | undefined;
  now: number;
}

const IN_FLIGHT: ReadonlySet<GraphStepStatus> = new Set(['queued', 'running', 'waiting']);
const INPUT_EXCERPT_CHARS = 2_000;

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function notFound(): MultiModelError {
  return new MultiModelError('not_found', 'not_found', 404);
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function pageBytes(limitBytes: number | undefined): number {
  if (limitBytes === undefined || !Number.isFinite(limitBytes)) return PANE_INSPECTION_LIMITS.readOutputDefaultBytes;
  return Math.min(Math.max(1, Math.floor(limitBytes)), PANE_INSPECTION_LIMITS.readOutputMaxBytes);
}

/** A cursor is where its page starts: a byte of the text, or an entry of the list. */
function cursorOffset(cursor: string | undefined, size: number): number {
  if (cursor === undefined) return 0;
  const offset = /^\d+$/.test(cursor) ? Number(cursor) : Number.NaN;
  if (!Number.isSafeInteger(offset) || offset > size) throw new MultiModelError('invalid', 'The cursor is not a page of this part', 400);
  return offset;
}

function isContinuation(bytes: Buffer, at: number): boolean {
  return at < bytes.length && (bytes[at] & 0xc0) === 0x80;
}

/** At most `limit` bytes of the text, never splitting a character; one longer than the limit goes whole, so each page moves on. */
function textPage(text: string, cursor: string | undefined, limit: number): TextPage {
  const bytes = Buffer.from(text, 'utf8');
  let start = cursorOffset(cursor, bytes.length);
  while (isContinuation(bytes, start)) start += 1;
  let end = Math.min(bytes.length, start + limit);
  while (end > start && isContinuation(bytes, end)) end -= 1;
  if (end === start && start < bytes.length) {
    do end += 1; while (isContinuation(bytes, end));
  }
  return { text: bytes.subarray(start, end).toString('utf8'), totalBytes: bytes.length, nextCursor: end < bytes.length ? String(end) : null };
}

/** Whole entries within `limit` bytes of JSON; one larger than the limit goes alone, so each page moves on. */
function entriesPage<T>(entries: readonly T[], cursor: string | undefined, limit: number): EntriesPage<T> {
  const start = cursorOffset(cursor, entries.length);
  let end = start;
  let used = 0;
  while (end < entries.length) {
    const bytes = Buffer.byteLength(JSON.stringify(entries[end]), 'utf8');
    if (end > start && used + bytes > limit) break;
    used += bytes;
    end += 1;
  }
  return { entries: entries.slice(start, end), total: entries.length, nextCursor: end < entries.length ? String(end) : null };
}

/** The user message of the turn (turns.user_message_id): the prompt as it was sent, its input blocks included. */
function sentPrompt(nodeId: string, turnId: string): string | null {
  const row = getDb().prepare(`SELECT m.content FROM turns t JOIN messages m ON m.id = t.user_message_id AND m.node_id = t.node_id
     WHERE t.turn_id = ? AND t.node_id = ?`).get(turnId, nodeId) as { content: string } | undefined;
  return row?.content ?? null;
}

/** The tool calls persisted on the turn's assistant message: id, title, status and times, nothing they returned. */
function persistedTools(nodeId: string, turnId: string, ownerUserId: string): StepLiveTool[] {
  const raw = getSavedTurn(nodeId, turnId, ownerUserId)?.message?.tool_calls;
  let calls: unknown;
  try {
    calls = raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((item): StepLiveTool[] => {
    const call = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    if (typeof call?.id !== 'string' || !call.id) return [];
    return [definedOnly<StepLiveTool>({
      id: call.id,
      title: typeof call.title === 'string' ? call.title : '',
      status: typeof call.status === 'string' ? call.status : '',
      startedAt: finite(call.startedAt),
      endedAt: finite(call.endedAt),
    })];
  });
}

function tokensOf(usage: ChatStreamPayloads['usage_summary'] | undefined): GraphTokens | undefined {
  if (!usage) return undefined;
  const tokens = definedOnly<GraphTokens>({
    total: usageSummaryTotalTokens(usage),
    input: usage.inputTokens,
    output: usage.outputTokens,
    credits: usage.charge?.unit === 'credits' ? usage.charge.amount : usage.totalCredits,
  });
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

export class StepInspection {
  constructor(private readonly deps: StepInspectionDeps) {}

  stepDetail(ownerUserId: string, runId: string, stepId: string): StepDetail {
    const scope = this.scope(ownerUserId, runId, stepId);
    const limit = PANE_INSPECTION_LIMITS.readOutputDefaultBytes;
    return {
      record: scope.record,
      prompt: this.promptPage(scope, undefined, limit),
      inputs: this.inputsPage(scope, undefined, limit),
      output: this.outputPage(scope, undefined, limit),
      tools: this.logPage(scope, undefined, limit),
      attempts: this.attemptsPage(scope, undefined, limit),
    };
  }

  /** One page of a part, from `cursor` (a page's nextCursor; absent for the first), of at most `limitBytes` (default 16 KB, at most 64 KB). */
  pagePart(ownerUserId: string, runId: string, stepId: string, part: StepPart, cursor?: string, limitBytes?: number): StepPartPage {
    if (!STEP_PARTS.includes(part)) throw new MultiModelError('invalid', `part must be one of ${STEP_PARTS.join(', ')}`, 400);
    const scope = this.scope(ownerUserId, runId, stepId);
    const limit = pageBytes(limitBytes);
    switch (part) {
      case 'prompt': return this.promptPage(scope, cursor, limit);
      case 'inputs': return this.inputsPage(scope, cursor, limit);
      case 'output': return this.outputPage(scope, cursor, limit);
      case 'log': return this.logPage(scope, cursor, limit);
      case 'attempts': return this.attemptsPage(scope, cursor, limit);
    }
  }

  private scope(ownerUserId: string, runId: string, stepId: string): StepScope {
    const run = this.deps.getRun(ownerUserId, runId);
    if (!run) throw notFound();
    const now = (this.deps.now ?? Date.now)();
    const { live, hubRun } = this.deps.ledger(run);
    const record = buildStepRecords(run, live, hubRun, now).find((entry) => entry.stepId === stepId);
    if (!record) throw notFound();
    const turns = this.deps.turnsOfStep(run.id, stepId);
    return {
      ownerUserId,
      run,
      record,
      turns,
      nodeId: turns.find((turn) => turn.turnId === record.turnId)?.nodeId ?? record.childNodeId,
      activity: IN_FLIGHT.has(record.status) ? live.activity(stepId) : undefined,
      now,
    };
  }

  private promptPage(scope: StepScope, cursor: string | undefined, limit: number): StepPromptPage {
    const { record, nodeId } = scope;
    const sent = record.turnId && nodeId ? sentPrompt(nodeId, record.turnId) : null;
    return { part: 'prompt', source: sent === null ? 'plan' : 'turn', ...textPage(sent ?? record.prompt ?? '', cursor, limit) };
  }

  private inputsPage(scope: StepScope, cursor: string | undefined, limit: number): StepInputsPage {
    const entries = scope.record.inputsReceived.map((receipt): StepInput => {
      const answer = receipt.status === 'used' ? this.finalAnswer(scope.run, receipt.stepId) : undefined;
      const excerpt = answer && capAnswer(answer, INPUT_EXCERPT_CHARS).text;
      return excerpt ? { ...receipt, excerpt } : { ...receipt };
    });
    return { part: 'inputs', ...entriesPage(entries, cursor, limit) };
  }

  /** A step's answer: its current turn's, read in the branch that turn ran in. */
  private finalAnswer(run: GraphRunInput, stepId: string): string | undefined {
    const turnId = run.state.steps[stepId]?.turnId;
    const nodeId = turnId && this.deps.turnsOfStep(run.id, stepId).find((turn) => turn.turnId === turnId)?.nodeId;
    return turnId && nodeId ? this.deps.readAnswer(nodeId, turnId)?.content : undefined;
  }

  private outputPage(scope: StepScope, cursor: string | undefined, limit: number): StepOutputPage {
    const { record, nodeId } = scope;
    const answer = record.turnId && nodeId ? this.deps.readAnswer(nodeId, record.turnId) : null;
    // Without a stored answer (a turn that has not checkpointed yet), what the ledger has: the end of what streamed.
    const text = answer ? capAnswer(answer.content, Number.POSITIVE_INFINITY).text : record.output ?? '';
    const usage = tokensOf(answer?.usageSummary);
    return { part: 'output', partial: IN_FLIGHT.has(record.status), ...(usage ? { usage } : {}), ...textPage(text, cursor, limit) };
  }

  /**
   * The current turn's tool calls: those persisted on its message, each
   * updated by its live copy, then those only the live activity has (a call
   * waiting on an approval is not persisted yet).
   */
  private logPage(scope: StepScope, cursor: string | undefined, limit: number): StepLogPage {
    const { record, nodeId, activity, now } = scope;
    const calls = new Map((record.turnId && nodeId ? persistedTools(nodeId, record.turnId, scope.ownerUserId) : []).map((tool) => [tool.id, tool]));
    for (const tool of activity?.tools ?? []) calls.set(tool.id, { ...calls.get(tool.id), ...tool });
    const running = IN_FLIGHT.has(record.status);
    const tools = [...calls.values()].map((tool): StepTool => {
      const end = tool.endedAt ?? (running && isActiveToolStatus(tool.status) ? now : undefined);
      return definedOnly<StepTool>({
        id: tool.id,
        title: clampText(tool.title, WORKFLOW_LIMITS.title) ?? '',
        status: tool.status,
        startedAt: tool.startedAt,
        durationMs: tool.startedAt !== undefined && end !== undefined ? Math.max(0, end - tool.startedAt) : undefined,
        awaitingApproval: tool.approvalRequestId !== undefined && tool.endedAt === undefined ? true : undefined,
      });
    });
    return { part: 'log', ...entriesPage(tools, cursor, limit) };
  }

  /** Each turn of the step with what its state kept of it (the error's kind, tokens); oldest first. */
  private attemptsPage(scope: StepScope, cursor: string | undefined, limit: number): StepAttemptsPage {
    const { record, turns } = scope;
    const kept = new Map((scope.run.state.steps[record.stepId]?.attempts ?? []).map((attempt) => [attempt.turnId, attempt]));
    const attempts = turns.map((turn): StepAttempt => {
      const state = kept.get(turn.turnId);
      kept.delete(turn.turnId);
      return definedOnly<StepAttempt>({
        attempt: turn.attempt,
        turnId: turn.turnId,
        nodeId: turn.nodeId,
        outcome: state?.outcome ?? turn.outcome,
        errorKind: state?.errorKind,
        error: state?.error ?? turn.error ?? undefined,
        startedAt: state?.startedAt ?? (turn.turnId === record.turnId ? record.startedAt : undefined),
        endedAt: state?.endedAt ?? turn.endedAt ?? undefined,
        tokens: state?.tokens,
      });
    });
    for (const state of kept.values()) attempts.push(definedOnly<StepAttempt>({ ...state }));
    attempts.sort((a, b) => a.attempt - b.attempt);
    return { part: 'attempts', ...entriesPage(attempts, cursor, limit) };
  }
}
