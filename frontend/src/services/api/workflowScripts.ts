import {
  parseWorkflowRunDto,
  readApiError,
  WORKFLOW_SCRIPT_SOURCES,
  WORKFLOW_SCRIPT_USES,
  type MultiModelModelPick,
  type WorkflowRunDtoV1,
  type WorkflowScriptSource,
  type WorkflowScriptLimitsV1,
  type WorkflowScriptUse,
  type WorkflowTemplateShapeV1,
  type WorkflowTemplateSummaryV1,
  type WorkflowTemplateV1,
} from 'michi-shared';
import { serverEntityId } from '../../config/backendIdentity';
import { backendApiBase, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { HttpResponseError, jsonResponse } from './httpError';
import { sendWithUiToken } from './uiToken';
import { requestRun } from './workflowRuns';

/**
 * Script workflows on one backend (Settings › Experimental › Workflows):
 * the template library and trust (backend/src/routes/workflowScripts.ts,
 * GET /workflows and the writes only Michi's UI may make), a proposed run's
 * Start, Cancel and meta edit, an ended run's Apply and Discard (U12), one
 * step's Retry (U16) and Stop, a Compare's plan edits and its Replace model
 * after Start, and a wait's Check now and Stop waiting (U5) through the
 * run's actions.
 *
 * A backend with Workflows off answers the library 404
 * `script_workflows_disabled`; one from before Workflows answers 404 without
 * it, which `WorkflowScriptsMissingError` names, so the UI leaves the
 * library and the plan card out there.
 */

/** This backend has no script workflow routes (it predates them). */
export class WorkflowScriptsMissingError extends Error {
  constructor() {
    super('This backend has no workflows');
    this.name = 'WorkflowScriptsMissingError';
  }
}

/** Workflows are off on this backend (Settings › Experimental). */
export class WorkflowScriptsOffError extends Error {
  constructor() {
    super('Workflows are off on this backend. Turn them on in Settings › Experimental.');
    this.name = 'WorkflowScriptsOffError';
  }
}

const SOURCES: ReadonlySet<string> = new Set(WORKFLOW_SCRIPT_SOURCES);
const SHA256 = /^[0-9a-f]{64}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : undefined;
}

const USES: ReadonlySet<string> = new Set(WORKFLOW_SCRIPT_USES);
/** As many steps and roles as meta may have (WORKFLOW_META_LIMITS), and as many arguments. */
const MAX_PARTS = 20;

function strings(value: unknown, max: number): string[] {
  return Array.isArray(value) ? value.flatMap((item) => text(item, 64) ?? []).slice(0, max) : [];
}

/** The steps and roles drawn in Settings › Workflows; null when malformed. */
function parseShape(value: unknown): WorkflowTemplateShapeV1 | null {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.phases)) return null;
  const phases = raw.phases.slice(0, MAX_PARTS).flatMap((item) => {
    const phase = record(item);
    const title = text(phase?.title, 120);
    if (!phase || !title) return [];
    const detail = text(phase.detail, 400);
    return [{ title, ...(detail ? { detail } : {}), agents: strings(phase.agents, MAX_PARTS) }];
  });
  const roles: WorkflowTemplateShapeV1['roles'] = {};
  for (const [name, item] of Object.entries(record(raw.roles) ?? {}).slice(0, MAX_PARTS)) {
    const role = record(item);
    if (!role) continue;
    const runtime = text(role.runtime, 64);
    roles[name] = { ...(runtime ? { runtime } : {}), ...(role.writes === true ? { writes: true as const } : {}) };
  }
  const limitsRaw = record(raw.limits);
  const limits: WorkflowScriptLimitsV1 = {};
  for (const key of ['tokens', 'wallMin', 'agents'] as const) {
    const n = limitsRaw?.[key];
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) limits[key] = n;
  }
  return {
    phases,
    roles,
    uses: strings(raw.uses, USES.size).filter((use): use is WorkflowScriptUse => USES.has(use)),
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
    args: strings(raw.args, MAX_PARTS),
  };
}

/** One library entry as the backend wrote it; null when malformed. */
function parseSummary(value: unknown): WorkflowTemplateSummaryV1 | null {
  const raw = record(value);
  const name = text(raw?.name, 64);
  const sha256 = raw?.sha256;
  if (!raw || !name || !SOURCES.has(raw.source as string) || typeof sha256 !== 'string' || !SHA256.test(sha256)) return null;
  const trust = record(raw.trust);
  const trustId = text(trust?.id, 200);
  const description = text(raw.description, 400);
  const whenToUse = text(raw.whenToUse, 400);
  const shape = parseShape(raw.shape);
  return {
    name,
    source: raw.source as WorkflowScriptSource,
    relPath: text(raw.relPath, 200) ?? `${name}.js`,
    sha256,
    bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
    ...(description ? { description } : {}),
    ...(whenToUse ? { whenToUse } : {}),
    trusted: raw.trusted === true,
    ...(trust && trustId && typeof trust.trustedAt === 'number' ? { trust: { id: trustId, trustedAt: trust.trustedAt } } : {}),
    ...(SOURCES.has(raw.shadowedBy as string) ? { shadowedBy: raw.shadowedBy as WorkflowScriptSource } : {}),
    ...(shape ? { shape } : {}),
  };
}

function libraryUrl(connectionId: string, path: string, workspaceId: string | null): string {
  const query = workspaceId ? `?workspaceId=${encodeURIComponent(serverEntityId(workspaceId, connectionId))}` : '';
  return `${backendApiBase(connectionId)}${path}${query}`;
}

/** The body of a failed request as an error: Workflows missing or off, else its message. */
async function failure(response: Response, operation: string): Promise<Error> {
  const body: unknown = await response.json().catch(() => null);
  const { message, code } = readApiError(body);
  if (response.status === 404 && (record(body)?.error === 'script_workflows_disabled' || record(body)?.error === 'workflows_disabled')) return new WorkflowScriptsOffError();
  if (response.status === 404 && !code) return new WorkflowScriptsMissingError();
  return new HttpResponseError(message ?? `${operation} failed: ${response.status}`, response.status, code);
}

async function readJson(response: Response, operation: string): Promise<Record<string, unknown> | null> {
  if (!response.ok) throw await failure(response, operation);
  return record(await response.json().catch(() => null));
}

/**
 * A write only the UI may make, with this window's UI token. A remote's
 * write goes through this window's own backend, whose proxy checks the token
 * before it adds the remote's bearer token, and never forwards it.
 */
function sendUiWrite(url: string, init: { method: string; body?: unknown }): Promise<Response> {
  return sendWithUiToken((headers) => backendFetch(url, {
    method: init.method,
    headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }, { mapPayload: false }));
}

/**
 * Every source's templates (a same-name one higher up marks the rest
 * shadowed), with whether this version is trusted. Null when the answer is
 * not a library (a backend that answers every path).
 */
export async function listWorkflowTemplates(connectionId: string, workspaceId: string | null, signal?: AbortSignal): Promise<WorkflowTemplateSummaryV1[] | null> {
  const body = await readJson(await backendFetch(libraryUrl(connectionId, '/workflows', workspaceId), { signal }, { mapPayload: false }), 'listWorkflowTemplates');
  if (!Array.isArray(body?.templates)) return null;
  return body.templates.flatMap((item) => parseSummary(item) ?? []);
}

/** One template with its script, as it is now. */
export async function getWorkflowTemplate(connectionId: string, source: WorkflowScriptSource, name: string, workspaceId: string | null): Promise<WorkflowTemplateV1> {
  const url = libraryUrl(connectionId, `/workflows/${encodeURIComponent(source)}/${encodeURIComponent(name)}`, workspaceId);
  const body = await readJson(await backendFetch(url, undefined, { mapPayload: false }), 'getWorkflowTemplate');
  const template = record(body?.template);
  const summary = parseSummary(template);
  if (!summary || typeof template?.script !== 'string') throw new Error('getWorkflowTemplate returned a malformed template');
  return { ...summary, script: template.script };
}

/** The file changed since it was read: what the user reviewed is not what is there. */
export class WorkflowTemplateChangedError extends Error {
  constructor(message = 'The file changed since you read it. Review it again.') {
    super(message);
    this.name = 'WorkflowTemplateChangedError';
  }
}

async function writeResult(response: Response, operation: string): Promise<void> {
  if (response.status === 409) {
    const body = record(await response.json().catch(() => null));
    if (body?.error === 'template_changed') throw new WorkflowTemplateChangedError();
    throw new HttpResponseError(readApiError(body).message ?? `${operation} failed: 409`, 409, readApiError(body).code);
  }
  if (!response.ok) throw await failure(response, operation);
}

/** Trusts the version the user reviewed (its sha256): from now on it runs without a plan card. */
export async function trustWorkflowTemplate(connectionId: string, workspaceId: string | null,
  template: { source: WorkflowScriptSource; name: string; sha256: string }): Promise<void> {
  const body = { ...(workspaceId ? { workspaceId: serverEntityId(workspaceId, connectionId) } : {}), source: template.source, name: template.name, sha256: template.sha256 };
  await writeResult(await sendUiWrite(`${backendApiBase(connectionId)}/workflows/trust`, { method: 'POST', body }), 'trustWorkflowTemplate');
}

export async function revokeWorkflowTrust(connectionId: string, trustId: string): Promise<void> {
  await writeResult(await sendUiWrite(`${backendApiBase(connectionId)}/workflows/trust/${encodeURIComponent(trustId)}`, { method: 'DELETE' }), 'revokeWorkflowTrust');
}

/**
 * Saves the script a finished run ran as /name (U13), which trusts it; the
 * run's card then says where it went. A file of that name already there is
 * not replaced (WorkflowTemplateChangedError).
 */
export async function saveWorkflowRunAsTemplate(connectionId: string, input: {
  workspaceId: string;
  runId: string;
  name: string;
  source: 'repo' | 'personal';
}): Promise<void> {
  const body = { workspaceId: serverEntityId(input.workspaceId, connectionId), source: input.source, name: input.name, runId: input.runId, expectedSha256: null };
  const response = await sendUiWrite(`${backendApiBase(connectionId)}/workflows/save`, { method: 'POST', body });
  if (response.status === 409) {
    const answer = record(await response.clone().json().catch(() => null));
    if (answer?.error === 'template_changed') throw new WorkflowTemplateChangedError(`A workflow named /${input.name} is already there, so this one was not saved.`);
  }
  await writeResult(response, 'saveWorkflowRunAsTemplate');
}

function runUrl(connectionId: string, runId: string, command: string): string {
  return `${backendApiBase(connectionId)}/workflow-scripts/${encodeURIComponent(runId)}/${command}`;
}

/**
 * A command on a script run that answers with the run. Only the UI may send
 * these (middleware/uiToken.ts): on this window's backend with its token; a
 * remote's own app vouches for nothing here, and that backend takes the
 * request as it comes.
 */
async function runCommand(connectionId: string, runId: string, command: string, body: unknown, operation: string): Promise<WorkflowRunDtoV1> {
  const url = runUrl(connectionId, runId, command);
  const init = { method: 'POST', body: JSON.stringify(body) };
  if (connectionId !== LOCAL_BACKEND_CONNECTION_ID) return requestRun(url, operation, { ...init, headers: { 'Content-Type': 'application/json' } });
  const response = await sendWithUiToken((headers) => backendFetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...headers } }, { mapPayload: false }));
  const run = parseWorkflowRunDto(record(await jsonResponse(response, operation))?.run);
  if (!run) throw new Error(`${operation} returned a malformed run`);
  return run;
}

/** The plan card's Start, at the plan revision it shows; 409 revision_mismatch when the agent revised it since. */
export function startWorkflowScript(connectionId: string, runId: string, expectedRevision: number): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, 'start', { expectedRevision }, 'startWorkflowScript');
}

/** Michi's edit of a proposed script's meta (the plan card's model buttons, U15): the whole script, over the revision shown. */
export function editWorkflowScript(connectionId: string, runId: string, script: string, expectedRevision: number): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, 'edit', { script, expectedRevision }, 'editWorkflowScript');
}

export function cancelWorkflowScript(connectionId: string, runId: string): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, 'cancel', {}, 'cancelWorkflowScript');
}

/** An ended run's worktree changes into this checkout, or dropped (U12). */
export function changeWorkflowScriptWorktrees(connectionId: string, runId: string, action: 'apply' | 'discard'): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, action, {}, action === 'apply' ? 'applyWorkflowChanges' : 'discardWorkflowChanges');
}

/** U16: run one step of a script run again, named by the effect key its projected node carries; the rest replays from the log. */
export function retryWorkflowScriptStep(connectionId: string, runId: string, effectKey: string): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, `steps/${encodeURIComponent(effectKey)}/retry`, {}, 'retryWorkflowScriptStep');
}

/** Stop one step of a running script run (a Compare's branch), named by its effect key; the run goes on without it. */
export function stopWorkflowScriptStep(connectionId: string, runId: string, effectKey: string): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, `steps/${encodeURIComponent(effectKey)}/stop`, {}, 'stopWorkflowScriptStep');
}

/** A model as the Compare routes take it: the runtime, and the provider and model the picker named. */
type CompareModelPick = Pick<MultiModelModelPick, 'runtimeId' | 'providerId' | 'modelId'>;

/**
 * One edit of a proposed Compare's plan (the compare skin): a branch added,
 * removed, given another model (the synthesis too, as `synth`) or another
 * context, which the backend writes into the built-in compare.js's script.
 */
type ComparePlanEdit =
  | { op: 'add'; pick: CompareModelPick }
  | { op: 'remove'; key: string }
  | { op: 'replace'; key: string; pick: CompareModelPick }
  | { op: 'context'; key: string; context: 'fork' | 'fresh' };

/** Only the pick's runtime, provider and model: nothing else the picker carries goes out. */
function comparePick(pick: CompareModelPick): CompareModelPick {
  return {
    runtimeId: pick.runtimeId,
    ...(pick.providerId !== undefined ? { providerId: pick.providerId } : {}),
    ...(pick.modelId !== undefined ? { modelId: pick.modelId } : {}),
  };
}

function comparePlanEditBody(edit: ComparePlanEdit): ComparePlanEdit {
  switch (edit.op) {
    case 'add': return { op: 'add', pick: comparePick(edit.pick) };
    case 'remove': return { op: 'remove', key: edit.key };
    case 'replace': return { op: 'replace', key: edit.key, pick: comparePick(edit.pick) };
    case 'context': return { op: 'context', key: edit.key, context: edit.context };
  }
}

/** A Compare's plan edit while it is proposed, over the plan revision the card shows; answers with the revised plan. */
export function editComparePlan(connectionId: string, runId: string, expectedRevision: number, edit: ComparePlanEdit): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, 'compare/edit', { expectedRevision, ...comparePlanEditBody(edit) }, 'editComparePlan');
}

/** After Start: a Compare's branch answers again on another model (its role `key`, as in the plan). */
export function replaceCompareBranch(connectionId: string, runId: string, key: string, pick: CompareModelPick): Promise<WorkflowRunDtoV1> {
  return runCommand(connectionId, runId, 'compare/replace', { key, pick: comparePick(pick) }, 'replaceCompareBranch');
}

/** U5: check a wait now, or stop waiting on it (the run goes on without it), through the run's actions. */
export function actOnWorkflowWait(connectionId: string, runId: string, action: 'check_wait' | 'stop_wait', nodeId: string): Promise<WorkflowRunDtoV1> {
  return requestRun(`${backendApiBase(connectionId)}/workflow-runs/${encodeURIComponent(runId)}/actions`, 'actOnWorkflowWait', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, nodeId }),
  });
}
