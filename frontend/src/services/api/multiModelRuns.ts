import {
  GRAPH_ERROR_KINDS,
  parseReadyModelsDto,
  type ChatPermissionChoice,
  type ErrorKind,
  type GraphInputReceipt,
  type GraphTokens,
  type MultiModelModelPick,
  type MultiModelPlanEdit,
  type ReadyModelsDto,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { jsonResponse } from './httpError';
import { requestRun } from './workflowRuns';

/**
 * Multi-model run commands (backend routes/multiModelRuns.ts). Each answers
 * with the updated run, like the workflow-run controls; approvals still go
 * through answerWorkflowApproval. A workflow plan (plan v2) shares Cancel,
 * Stop and Retry, and has its own Start, Skip, budget, step parts and
 * preset draft.
 */

function runUrl(backendConnectionId: string, runId: string, path: string): string {
  return `${backendApiBase(backendConnectionId)}/multi-model-runs/${encodeURIComponent(runId)}${path}`;
}

function threadPath(key: string, command: 'stop' | 'retry' | 'replace'): string {
  return `/threads/${encodeURIComponent(key)}/${command}`;
}

function stepPath(stepId: string): string {
  return `/steps/${encodeURIComponent(stepId)}`;
}

function send(url: string, operation: string, method: 'POST' | 'PATCH', body?: unknown): Promise<WorkflowRunDtoV1> {
  return requestRun(url, operation, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
}

/** The runtimes and models ready right now, for the plan card's model picker. */
export async function fetchReadyModels(backendConnectionId: string, workspaceId: string, signal?: AbortSignal): Promise<ReadyModelsDto> {
  const url = `${backendApiBase(backendConnectionId)}/multi-model/ready-models?${new URLSearchParams({ workspaceId })}`;
  const dto = parseReadyModelsDto(await jsonResponse(await backendFetch(url, { signal }), 'fetchReadyModels'));
  if (!dto) throw new Error('fetchReadyModels returned a malformed list');
  return dto;
}

export function editMultiModelPlan(backendConnectionId: string, runId: string, edit: MultiModelPlanEdit): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/plan'), 'editMultiModelPlan', 'PATCH', edit);
}

export function startMultiModelRun(backendConnectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/start'), 'startMultiModelRun', 'POST');
}

export function cancelMultiModelRun(backendConnectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/cancel'), 'cancelMultiModelRun', 'POST');
}

export function stopMultiModelRun(backendConnectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/stop'), 'stopMultiModelRun', 'POST');
}

export function retryMultiModelRun(backendConnectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/retry'), 'retryMultiModelRun', 'POST');
}

export function stopMultiModelThread(backendConnectionId: string, runId: string, key: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, threadPath(key, 'stop')), 'stopMultiModelThread', 'POST');
}

export function retryMultiModelThread(backendConnectionId: string, runId: string, key: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, threadPath(key, 'retry')), 'retryMultiModelThread', 'POST');
}

export function replaceMultiModelThread(backendConnectionId: string, runId: string, key: string, pick: MultiModelModelPick): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, threadPath(key, 'replace')), 'replaceMultiModelThread', 'POST', { pick });
}

/** Start of a workflow plan: the revision the card showed, the lanes' permissions, and a token budget (none: no limit). */
export interface MultiModelStartV2 {
  expectedRevision: number;
  autonomy: ChatPermissionChoice;
  budgetTokens?: number;
}

/** A 409 `revision_mismatch` when the agent revised the plan after `expectedRevision`. */
export function startMultiModelRunV2(backendConnectionId: string, runId: string, start: MultiModelStartV2): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/start'), 'startMultiModelRunV2', 'POST', start);
}

export function skipMultiModelStep(backendConnectionId: string, runId: string, stepId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, `${stepPath(stepId)}/skip`), 'skipMultiModelStep', 'POST');
}

/** A run paused at its token budget goes on with the budget raised by half. */
export function continueMultiModelBudget(backendConnectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/budget/continue'), 'continueMultiModelBudget', 'POST');
}

/** Save the preset the agent drafted from the run, the draft the card shows; a 409 when a newer draft replaced it or the preset changed. */
export function savePresetDraft(backendConnectionId: string, runId: string, draftRevision: number): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/preset-draft/confirm'), 'savePresetDraft', 'POST', { draftRevision });
}

export function discardPresetDraft(backendConnectionId: string, runId: string, draftRevision: number): Promise<WorkflowRunDtoV1> {
  return send(runUrl(backendConnectionId, runId, '/preset-draft/discard'), 'discardPresetDraft', 'POST', { draftRevision });
}

export type MultiModelStepPart = 'prompt' | 'inputs' | 'output' | 'log' | 'attempts';

/** An input as the step received it, with the start of that answer when it was used. */
export interface MultiModelStepInput extends GraphInputReceipt {
  excerpt?: string;
}

/** A tool call of the step's current turn: never what it returned. */
export interface MultiModelStepTool {
  id: string;
  title: string;
  status: string;
  startedAt?: number;
  /** Up to now while it runs. */
  durationMs?: number;
  /** It waits for the user's approval. */
  awaitingApproval?: true;
}

/**
 * One turn of the step. The backend's nodeId (the branch it ran in) is left
 * out: read without the connection's id mapping, it would name the wrong
 * branch on a remote backend.
 */
export interface MultiModelStepAttempt {
  attempt: number;
  turnId: string;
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

/**
 * One page of a step's part, as backend graph/stepInspection.ts pages it:
 * text by UTF-8 bytes, lists by whole entries; `nextCursor` reads the next
 * page and is null on the last.
 */
export type MultiModelStepPartPage =
  /** plan: no turn was sent yet, so the text is the step's instructions as planned. */
  | (TextPage & { part: 'prompt'; source: 'turn' | 'plan' })
  /** partial: the step's turn has not ended, so this is what it wrote so far. */
  | (TextPage & { part: 'output'; partial: boolean; usage?: GraphTokens })
  | (EntriesPage<MultiModelStepInput> & { part: 'inputs' })
  | (EntriesPage<MultiModelStepTool> & { part: 'log' })
  | (EntriesPage<MultiModelStepAttempt> & { part: 'attempts' });

const ERROR_KINDS: ReadonlySet<string> = new Set(GRAPH_ERROR_KINDS);
const INPUT_STATUSES: ReadonlySet<string> = new Set(['used', 'late', 'missing']);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const count = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function parseTokens(value: unknown): GraphTokens | undefined {
  if (!isRecord(value)) return undefined;
  const tokens = definedOnly<GraphTokens>({ total: finite(value.total), input: finite(value.input), output: finite(value.output), credits: finite(value.credits) });
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

function parseInput(value: unknown): MultiModelStepInput[] {
  if (!isRecord(value) || !text(value.stepId) || !INPUT_STATUSES.has(value.status as string)) return [];
  return [definedOnly<MultiModelStepInput>({
    stepId: value.stepId as string,
    chars: count(value.chars) ?? 0,
    truncated: value.truncated === true,
    status: value.status as MultiModelStepInput['status'],
    reason: text(value.reason),
    excerpt: text(value.excerpt),
  })];
}

function parseTool(value: unknown): MultiModelStepTool[] {
  if (!isRecord(value) || !text(value.id)) return [];
  return [definedOnly<MultiModelStepTool>({
    id: value.id as string,
    title: typeof value.title === 'string' ? value.title : '',
    status: typeof value.status === 'string' ? value.status : '',
    startedAt: finite(value.startedAt),
    durationMs: finite(value.durationMs),
    awaitingApproval: value.awaitingApproval === true ? true : undefined,
  })];
}

function parseAttempt(value: unknown): MultiModelStepAttempt[] {
  if (!isRecord(value) || !Number.isSafeInteger(value.attempt) || !text(value.turnId)) return [];
  return [definedOnly<MultiModelStepAttempt>({
    attempt: value.attempt as number,
    turnId: value.turnId as string,
    outcome: text(value.outcome) ?? null,
    errorKind: ERROR_KINDS.has(value.errorKind as string) ? value.errorKind as ErrorKind : undefined,
    error: text(value.error),
    startedAt: finite(value.startedAt),
    endedAt: finite(value.endedAt),
    tokens: parseTokens(value.tokens),
  })];
}

function parseEntries<T>(value: Record<string, unknown>, parse: (entry: unknown) => T[]): EntriesPage<T> | null {
  if (!Array.isArray(value.entries)) return null;
  const entries = value.entries.flatMap(parse);
  return { entries, total: count(value.total) ?? entries.length, nextCursor: text(value.nextCursor) ?? null };
}

function parseText(value: Record<string, unknown>): TextPage | null {
  if (typeof value.text !== 'string') return null;
  return { text: value.text, totalBytes: count(value.totalBytes) ?? 0, nextCursor: text(value.nextCursor) ?? null };
}

function parseStepPartPage(value: unknown, part: MultiModelStepPart): MultiModelStepPartPage | null {
  if (!isRecord(value) || value.part !== part) return null;
  switch (part) {
    case 'prompt': {
      const page = parseText(value);
      return page && { part, source: value.source === 'plan' ? 'plan' : 'turn', ...page };
    }
    case 'output': {
      const page = parseText(value);
      const usage = parseTokens(value.usage);
      return page && { part, partial: value.partial === true, ...(usage ? { usage } : {}), ...page };
    }
    case 'inputs': {
      const page = parseEntries(value, parseInput);
      return page && { part, ...page };
    }
    case 'log': {
      const page = parseEntries(value, parseTool);
      return page && { part, ...page };
    }
    case 'attempts': {
      const page = parseEntries(value, parseAttempt);
      return page && { part, ...page };
    }
  }
}

/**
 * GET /multi-model-runs/:runId/steps/:stepId?part=&cursor=. A backend from
 * before the route answers 404 (an HttpResponseError).
 */
export async function fetchMultiModelStepPart(
  backendConnectionId: string,
  runId: string,
  stepId: string,
  part: MultiModelStepPart,
  cursor?: string,
  signal?: AbortSignal,
): Promise<MultiModelStepPartPage> {
  const query = new URLSearchParams({ part, ...(cursor ? { cursor } : {}) });
  const url = `${runUrl(backendConnectionId, runId, stepPath(stepId))}?${query}`;
  // Step ids and the step's text, not ids of this renderer's entities.
  const page = parseStepPartPage(await jsonResponse(await backendFetch(url, { signal }, { mapPayload: false }), 'fetchMultiModelStepPart'), part);
  if (!page) throw new Error('fetchMultiModelStepPart returned a malformed page');
  return page;
}
