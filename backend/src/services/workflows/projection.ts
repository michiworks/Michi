/**
 * A script run as its card shows it (WorkflowRunDtoV1, runtime 'michi'):
 * the effect log and meta.phases made into the node shapes the existing
 * cards draw (design §10.2), pushed through workflowRunHub by service.ts.
 *
 *  - Each meta.phases entry is a phase node, numbered (phaseIndex) as on the plan card.
 *  - agent() and say() are agent nodes with their runtime and model (U1) and where they open (U2).
 *  - gate() is a step the user answers; waitFor() a watch node (U5). A wait whose checks paused while
 *    Authentication is expired is paused, and so is the run while nothing else is open.
 *  - A loop is a loop node; its same step keeps one node every round, earlier rounds in `rounds` (U6).
 *  - parallel() is a parallel node; pipeline() a parallel node with a group per item (U7).
 *  - A structured result reads as one line (U8): its first enum field, then its lists' sizes.
 *
 * A node sits in the container it ran in when both are in the same phase;
 * a step that ran in a loop round but in a later phase (Revise after Review)
 * sits in its own phase, still one node per round. Pure: no database.
 */
import {
  clampText,
  isWorkflowContainerNode,
  WORKFLOW_LIMITS,
  type WorkflowChangesDto,
  type WorkflowLogEntry,
  type WorkflowNodeDto,
  type WorkflowNodeRoundDto,
  type WorkflowNodeStatus,
  type WorkflowRunDtoV1,
  type WorkflowRunStatus,
  type WorkflowSaveDto,
  type WorkflowScriptMetaV1,
  type WorkflowScriptPermissionV1,
  type WorkflowScriptPlanViewV1,
  type WorkflowScriptRoleViewV1,
  type WorkflowScriptTemplateRefV1,
  type WorkflowStartedByDto,
} from 'michi-shared';
import type { EffectRow } from './runner/effects';
import type { EffectScopeView } from './runner/protocol';
import type { WorkflowEffectProgress } from './executors';

export type ScriptRunPhase = 'proposed' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/** A role as the card names it: '' is agent() without a role (the chat's own model). */
export interface RoleView {
  runtime: string;
  model?: string;
}

export interface ScriptRunProjectionInput {
  meta: WorkflowScriptMetaV1;
  script: string;
  phase: ScriptRunPhase;
  statusDetail?: string;
  interrupted?: boolean;
  effects: readonly EffectRow[];
  /** What running steps reported last, by key. */
  live?: ReadonlyMap<string, WorkflowEffectProgress>;
  roles: Readonly<Record<string, RoleView>>;
  log: readonly WorkflowLogEntry[];
  usedTokens: number;
  tokenLimit: number | null;
  startedBy?: WorkflowStartedByDto;
  overrides?: string[];
  changes?: WorkflowChangesDto;
  save?: WorkflowSaveDto;
  result?: unknown;
  error?: string;
  startedAt: number;
  endedAt?: number;
  /** The plan card's view (scriptPlanView); every script run carries it, so clients know it is one. */
  scriptPlan?: WorkflowScriptPlanViewV1;
}

export type ScriptRunPatch = Pick<WorkflowRunDtoV1, 'name' | 'description' | 'definition' | 'status' | 'nodes' | 'log' | 'startedAt'>
  & Partial<Pick<WorkflowRunDtoV1, 'statusDetail' | 'interrupted' | 'usage' | 'result' | 'endedAt' | 'runtimes' | 'limits'
    | 'startedBy' | 'overrides' | 'changes' | 'save' | 'scriptPlan'>>;

const RUN_STATUS: Record<ScriptRunPhase, WorkflowRunStatus> = {
  proposed: 'paused', running: 'running', paused: 'paused', completed: 'completed', failed: 'failed', cancelled: 'cancelled',
};

const NODE_STATUS: Record<EffectRow['status'], WorkflowNodeStatus> = {
  pending: 'queued', running: 'running', waiting: 'running', completed: 'completed', failed: 'failed', skipped: 'skipped', cancelled: 'cancelled',
};

const CONTAINER_KIND: Record<EffectScopeView['kind'], WorkflowNodeDto['kind']> = {
  loop: 'loop', parallel: 'parallel', pipeline: 'parallel', group: 'group', workflow: 'group',
};

const ENDED: ReadonlySet<ScriptRunPhase> = new Set(['completed', 'failed', 'cancelled']);
const SUMMARY_CHARS = 160;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function singular(word: string, n: number): string {
  if (n !== 1) return word;
  if (/ies$/.test(word)) return word.replace(/ies$/, 'y');
  return word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

/**
 * One line for a step's result (U8): text as it is; an object as its first
 * enum field (by the schema's order) and the size of each list, e.g.
 * "CHANGES_REQUESTED · 3 findings"; the full value stays in the pane.
 */
export function summarizeResult(value: unknown, schema?: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return clampText(value, WORKFLOW_LIMITS.result);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? 'item' : 'items'}`;
  const object = record(value)!;
  const properties = record(record(schema)?.properties) ?? {};
  const keys = [...new Set([...Object.keys(properties), ...Object.keys(object)])].filter((key) => key in object);
  const parts: string[] = [];
  const enumKey = keys.find((key) => typeof object[key] === 'string' && Array.isArray(record(properties[key])?.enum))
    ?? keys.find((key) => typeof object[key] === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(object[key] as string));
  if (enumKey) parts.push(object[enumKey] as string);
  for (const key of keys) {
    const list = object[key];
    if (Array.isArray(list) && list.length > 0) parts.push(`${list.length} ${singular(key, list.length)}`);
  }
  if (parts.length === 0) {
    const text = keys.find((key) => typeof object[key] === 'string' && (object[key] as string).length <= SUMMARY_CHARS);
    if (text) parts.push(object[text] as string);
  }
  const line = parts.length ? parts.join(' · ') : JSON.stringify(value);
  return clampText(line, SUMMARY_CHARS);
}

interface Shown {
  row: EffectRow;
  order: number;
  phase: string | null;
  scopes: EffectScopeView[];
}

function shownEffects(effects: readonly EffectRow[]): Shown[] {
  return effects.flatMap((row): Shown[] => {
    if (!row.view) return [];
    if (row.kind === 'now' || row.kind === 'random' || row.kind === 'workflow') return [];
    if (row.kind === 'wait' && record(row.input)?.source === 'timer') return [];
    return [{ row, order: row.view.order, phase: row.view.phase, scopes: row.view.scopes }];
  }).sort((a, b) => a.order - b.order);
}

function containerTitle(scope: EffectScopeView): string {
  switch (scope.kind) {
    case 'loop': return `Up to ${scope.max ?? '?'} rounds`;
    case 'parallel': return 'In parallel';
    case 'pipeline': return `${scope.items ?? 0} ${scope.items === 1 ? 'item' : 'items'}, each on its own`;
    case 'group': return scope.title ?? `Item ${(scope.index ?? 0) + 1}`;
    case 'workflow': return scope.title ?? 'Workflow';
  }
}

function aggregate(statuses: readonly WorkflowNodeStatus[], ended: boolean): WorkflowNodeStatus {
  if (statuses.length === 0) return ended ? 'skipped' : 'queued';
  if (statuses.some((status) => status === 'running')) return 'running';
  // Only a wait whose checks are paused is ever paused: what holds it is paused too.
  if (statuses.some((status) => status === 'paused')) return 'paused';
  if (statuses.some((status) => status === 'queued')) return ended ? 'cancelled' : 'running';
  if (statuses.every((status) => status === 'skipped')) return 'skipped';
  if (statuses.every((status) => status === 'cancelled' || status === 'skipped')) return 'cancelled';
  if (statuses.every((status) => status === 'failed' || status === 'cancelled' || status === 'skipped')) return 'failed';
  return 'completed';
}

function previewOf(row: EffectRow): string | undefined {
  const input = record(row.input);
  const text = typeof input?.prompt === 'string' ? input.prompt : typeof input?.question === 'string' ? input.question : undefined;
  return text ? clampText(text, WORKFLOW_LIMITS.prompt) : undefined;
}

function resultOf(row: EffectRow): string | undefined {
  if (row.status !== 'completed') return undefined;
  return summarizeResult(row.result, record(row.input)?.schema);
}

function roundOf(scopes: readonly EffectScopeView[]): number | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].kind === 'loop') return scopes[i].round;
  return undefined;
}

/** A waitFor's row name when the script gave it no label: the CR, the pipeline and its stage. */
function waitTitle(input: Record<string, unknown> | null): string | undefined {
  const query = record(input?.query);
  if (input?.source === 'cr') {
    const cr = typeof input.query === 'string' ? input.query : query?.cr;
    return typeof cr === 'string' && cr.trim() ? cr.trim() : undefined;
  }
  if (input?.source === 'pipeline' && typeof query?.pipeline === 'string') {
    const part = typeof query.stage === 'string' ? query.stage : typeof query.target === 'string' ? query.target : null;
    return part ? `${query.pipeline} · ${part}` : query.pipeline;
  }
  return undefined;
}

function effectNode(shown: Shown, roles: Readonly<Record<string, RoleView>>, live: WorkflowEffectProgress | undefined): WorkflowNodeDto {
  const { row } = shown;
  const status = NODE_STATUS[row.status];
  const input = record(row.input);
  const role = row.role ?? '';
  const view = roles[role];
  const label = row.view?.label;
  const base = {
    id: row.nodeId,
    effectKey: row.key,
    status,
    ...(row.startedAt !== null ? { startedAt: row.startedAt } : {}),
    ...(row.endedAt !== null ? { endedAt: row.endedAt } : {}),
    ...(row.error ? { error: clampText(row.error, WORKFLOW_LIMITS.error) } : {}),
  };
  const iteration = roundOf(shown.scopes);
  const totalTokens = live?.usage?.totalTokens ?? row.usage?.totalTokens;
  if (row.kind === 'gate') {
    const waiting = row.status === 'running' || row.status === 'waiting';
    return {
      ...base, kind: 'step', title: clampText(label ?? (input?.question as string) ?? 'Your answer', WORKFLOW_LIMITS.title) ?? 'Your answer',
      agentName: 'You', prompt: previewOf(row),
      ...(row.status === 'completed' && typeof row.result === 'string' ? { result: row.result } : {}),
      ...(waiting ? { needsInput: true as const } : {}),
      ...(iteration !== undefined ? { iteration } : {}),
    };
  }
  if (row.kind === 'wait') {
    const watch = live?.watch;
    // Checks paused while Authentication is expired (U5): Paused, and why.
    const paused = live?.paused && (row.status === 'waiting' || row.status === 'running') ? live.paused : undefined;
    const message = paused?.node ?? (status === 'running' ? live?.statusMessage : undefined);
    return {
      ...base, kind: 'watch',
      ...(paused ? { status: 'paused' as const } : {}),
      title: clampText(label ?? waitTitle(input) ?? watch?.label ?? `Wait for ${String(input?.source ?? 'an event')}`, WORKFLOW_LIMITS.title) ?? 'Wait',
      ...(message ? { statusMessage: clampText(message, WORKFLOW_LIMITS.line) } : {}),
      ...(watch ? { watch } : {}),
      ...(row.status === 'completed' && row.result !== undefined ? { result: summarizeResult(row.result) } : {}),
      ...(iteration !== undefined ? { iteration } : {}),
    };
  }
  const agentRunId = live?.agentRunId ?? row.agentRunId;
  const threadNodeId = live?.threadNodeId ?? row.threadNodeId;
  const open = row.kind === 'say' ? (threadNodeId ? { thread: threadNodeId } : undefined) : (agentRunId ? { run: agentRunId } : undefined);
  return {
    ...base, kind: 'agent',
    title: clampText(label ?? (role ? role : 'Agent'), WORKFLOW_LIMITS.title) ?? 'Agent',
    ...(role ? { agentName: role } : {}),
    ...(view ? { runtime: view.runtime, ...(view.model ? { model: view.model } : {}) } : {}),
    ...(open ? { open } : {}),
    prompt: previewOf(row),
    ...(resultOf(row) ? { result: resultOf(row) } : {}),
    ...(totalTokens !== undefined ? { usage: { totalTokens } } : {}),
    ...(live?.currentTool && status === 'running' ? { currentTool: clampText(live.currentTool, WORKFLOW_LIMITS.line) } : {}),
    ...(live?.statusMessage && status === 'running' ? { statusMessage: clampText(live.statusMessage, WORKFLOW_LIMITS.line) } : {}),
    ...(live?.needsInput && status === 'running' ? { needsInput: true as const } : {}),
    ...(iteration !== undefined ? { iteration } : {}),
  };
}

function roundEntry(shown: Shown): WorkflowNodeRoundDto {
  const { row } = shown;
  return {
    iteration: roundOf(shown.scopes) ?? 0,
    effectKey: row.key,
    status: NODE_STATUS[row.status],
    ...(resultOf(row) ? { result: clampText(resultOf(row), WORKFLOW_LIMITS.roundText) } : {}),
    ...(row.error ? { error: clampText(row.error, WORKFLOW_LIMITS.roundText) } : {}),
    ...(row.startedAt !== null ? { startedAt: row.startedAt } : {}),
    ...(row.endedAt !== null ? { endedAt: row.endedAt } : {}),
  };
}

function phaseNodeId(index: number): string {
  return `phase:${index}`;
}

/** The nodes of a run: phases, containers and steps, parents before children. */
export function projectNodes(input: Pick<ScriptRunProjectionInput, 'meta' | 'phase' | 'effects' | 'live' | 'roles'>): WorkflowNodeDto[] {
  const ended = ENDED.has(input.phase);
  const shown = shownEffects(input.effects);
  const titles = input.meta.phases.map((phase) => phase.title);
  const extra: string[] = [];
  for (const item of shown) if (item.phase !== null && !titles.includes(item.phase) && !extra.includes(item.phase)) extra.push(item.phase);
  const phaseIds = new Map<string, string>([
    ...titles.map((title, index) => [title, phaseNodeId(index + 1)] as const),
    ...extra.map((title, index) => [title, `phase:x${index + 1}`] as const),
  ]);

  // Steps by node id: the latest is the node, earlier ones its rounds.
  const byNode = new Map<string, Shown[]>();
  for (const item of shown) {
    const list = byNode.get(item.row.nodeId) ?? [];
    list.push(item);
    byNode.set(item.row.nodeId, list);
  }

  // Containers: their latest view, the phase of their first step, and the steps inside them.
  interface Container { scope: EffectScopeView; phase: string | null; firstOrder: number; depth: number; ancestors: EffectScopeView[] }
  const containers = new Map<string, Container>();
  for (const item of shown) {
    item.scopes.forEach((scope, depth) => {
      const known = containers.get(scope.id);
      if (!known) containers.set(scope.id, { scope, phase: item.phase ?? scope.phase, firstOrder: item.order, depth, ancestors: item.scopes.slice(0, depth) });
      else known.scope = scope;
    });
  }

  const placeIn = (scopes: readonly EffectScopeView[], phase: string | null): string | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const container = containers.get(scopes[i].id);
      if (container && container.phase === phase) return scopes[i].id;
    }
    return phase !== null ? phaseIds.get(phase) : undefined;
  };

  const leaves: WorkflowNodeDto[] = [];
  const statusesIn = new Map<string, WorkflowNodeStatus[]>();
  for (const items of byNode.values()) {
    const latest = items[items.length - 1];
    const node = effectNode(latest, input.roles, input.live?.get(latest.row.key));
    const parentId = placeIn(latest.scopes, latest.phase);
    if (parentId) node.parentId = parentId;
    const phaseIndex = latest.phase !== null ? titles.indexOf(latest.phase) + 1 : 0;
    if (phaseIndex > 0) node.phaseIndex = phaseIndex;
    if (items.length > 1) node.rounds = items.slice(0, -1).map(roundEntry).slice(-WORKFLOW_LIMITS.rounds);
    leaves.push(node);
    for (const scope of latest.scopes) {
      const list = statusesIn.get(scope.id) ?? [];
      list.push(node.status);
      statusesIn.set(scope.id, list);
    }
    const phaseKey = latest.phase !== null ? `phase:${latest.phase}` : null;
    if (phaseKey) statusesIn.set(phaseKey, [...(statusesIn.get(phaseKey) ?? []), node.status]);
  }

  const containerNodes = [...containers.values()].sort((a, b) => a.depth - b.depth || a.firstOrder - b.firstOrder).map((container): WorkflowNodeDto => {
    const { scope } = container;
    const node: WorkflowNodeDto = {
      id: scope.id,
      kind: CONTAINER_KIND[scope.kind],
      title: clampText(containerTitle(scope), WORKFLOW_LIMITS.title) ?? scope.kind,
      status: aggregate(statusesIn.get(scope.id) ?? [], ended),
    };
    const parentId = placeIn(container.ancestors, container.phase);
    if (parentId) node.parentId = parentId;
    const phaseIndex = container.phase !== null ? titles.indexOf(container.phase) + 1 : 0;
    if (phaseIndex > 0) node.phaseIndex = phaseIndex;
    if (scope.kind === 'loop') {
      node.loop = {
        ...(scope.max !== undefined ? { maxIterations: scope.max } : {}),
        ...(scope.onMax ? { onMaxIterations: scope.onMax } : {}),
        ...(scope.until ? { until: scope.until } : {}),
      };
      if (scope.round) node.iteration = scope.round;
    }
    return node;
  });

  // Phases: what ran in each; a phase with nothing yet is queued, or skipped once the run ended.
  const latestPhase = shown.length ? shown[shown.length - 1].phase : null;
  const reached = new Set(shown.map((item) => item.phase));
  const allTitles = [...titles, ...extra];
  const phaseNodes = allTitles.map((title, index): WorkflowNodeDto => {
    const statuses = statusesIn.get(`phase:${title}`) ?? [];
    let status = aggregate(statuses, ended);
    const later = allTitles.slice(index + 1).some((next) => reached.has(next));
    if (!ended && status === 'completed' && title === latestPhase && !later) status = input.phase === 'paused' ? 'paused' : 'running';
    if (!ended && status === 'queued' && input.phase === 'proposed') status = 'queued';
    return {
      id: phaseIds.get(title)!,
      kind: 'phase',
      title: clampText(title, WORKFLOW_LIMITS.title) ?? title,
      status,
      ...(index < titles.length ? { phaseIndex: index + 1 } : {}),
    };
  });
  return [...phaseNodes, ...containerNodes, ...leaves];
}

/** The runtimes of the run's steps, first use first; a proposed run's, in meta.agents' order. */
function runtimesOf(input: ScriptRunProjectionInput): string[] {
  const out: string[] = [];
  const add = (runtime: string | undefined) => { if (runtime && !out.includes(runtime)) out.push(runtime); };
  for (const item of shownEffects(input.effects)) {
    if (item.row.kind === 'agent' || item.row.kind === 'say') add(input.roles[item.row.role ?? '']?.runtime);
  }
  if (out.length === 0) for (const name of Object.keys(input.meta.agents)) add(input.roles[name]?.runtime);
  return out.slice(0, WORKFLOW_LIMITS.runtimes);
}

function resultText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * A running script whose only open steps are waits paused for Authentication reads
 * as paused (U5): the run's line from the first such wait. Anything else at
 * work (a step, a question to the user, a wait still checking) keeps it running.
 */
function authPauseOf(input: ScriptRunProjectionInput, nodes: readonly WorkflowNodeDto[]): string | undefined {
  if (input.phase !== 'running') return undefined;
  const open = nodes.filter((node) => !isWorkflowContainerNode(node) && (node.status === 'running' || node.status === 'queued' || node.status === 'paused'));
  if (open.length === 0 || open.some((node) => node.kind !== 'watch' || node.status !== 'paused')) return undefined;
  for (const row of input.effects) {
    const paused = row.kind === 'wait' ? input.live?.get(row.key)?.paused : undefined;
    if (paused) return paused.run;
  }
  return undefined;
}

/** Every field of the run a script run owns. */
export function projectScriptRun(input: ScriptRunProjectionInput): ScriptRunPatch {
  const nodes = projectNodes(input);
  const auth = authPauseOf(input, nodes);
  const status = auth ? 'paused' : RUN_STATUS[input.phase];
  const ended = ENDED.has(input.phase);
  const result = ended ? resultText(input.result) : undefined;
  const runtimes = runtimesOf(input);
  return {
    name: input.meta.name || 'Workflow',
    description: input.meta.description,
    definition: input.script,
    status,
    ...(auth ? { statusDetail: auth } : input.statusDetail ? { statusDetail: input.statusDetail } : input.error && ended ? { statusDetail: input.error } : {}),
    ...(input.interrupted && status === 'cancelled' ? { interrupted: true as const } : {}),
    nodes,
    log: input.log.slice(-WORKFLOW_LIMITS.log),
    ...(input.usedTokens > 0 ? { usage: { totalTokens: input.usedTokens } } : {}),
    ...(result ? { result } : {}),
    startedAt: input.startedAt,
    ...(input.endedAt !== undefined && ended ? { endedAt: input.endedAt } : {}),
    ...(runtimes.length ? { runtimes } : {}),
    ...(input.tokenLimit !== null ? { limits: { tokens: input.tokenLimit } } : {}),
    ...(input.startedBy ? { startedBy: input.startedBy } : {}),
    ...(input.overrides?.length ? { overrides: input.overrides.slice(0, WORKFLOW_LIMITS.overrides) } : {}),
    ...(input.changes ? { changes: input.changes } : {}),
    ...(input.save ? { save: input.save } : {}),
    ...(input.scriptPlan ? { scriptPlan: input.scriptPlan } : {}),
  };
}

export interface ScriptPlanViewInput {
  phase: ScriptRunPhase;
  /** Whether Start was pressed (or a recipe started on its own): a run cancelled before it is a cancelled plan. */
  started: boolean;
  planRevision: number;
  meta: WorkflowScriptMetaV1;
  script: string;
  proposedScript?: string;
  /** The saved template the run comes from (run_workflow). */
  template?: WorkflowScriptTemplateRefV1;
  /** Why the saved template waits for Start (design §9). */
  needsStart?: string;
  /** meta.agents in order, as resolved and named for people. */
  roles: WorkflowScriptRoleViewV1[];
  /** What a branch thread of the run starts with (the caller chat's permission setting), while the run has thread roles and has not ended. */
  permission?: WorkflowScriptPermissionV1;
}

/**
 * The plan card's view of a script run (WorkflowRunDtoV1.scriptPlan, design
 * §10.1): meta.phases as the numbered steps and each role resolved; the
 * script (and the agent's own, once Michi edited meta) only until Start,
 * since View script lives on the plan card.
 */
export function scriptPlanView(input: ScriptPlanViewInput): WorkflowScriptPlanViewV1 {
  const phase: WorkflowScriptPlanViewV1['phase'] = input.phase === 'proposed' ? 'proposed'
    : input.phase === 'cancelled' && !input.started ? 'cancelled' : 'started';
  const proposed = phase === 'proposed';
  return {
    phase,
    planRevision: input.planRevision,
    phases: input.meta.phases,
    roles: input.roles,
    ...(proposed ? { script: input.script } : {}),
    ...(proposed && input.proposedScript !== undefined && input.proposedScript !== input.script ? { proposedScript: input.proposedScript } : {}),
    ...(input.template ? { template: input.template } : {}),
    ...(proposed && input.needsStart ? { needsStart: input.needsStart } : {}),
    ...(input.meta.card ? { card: input.meta.card } : {}),
    ...(input.permission ? { permission: input.permission } : {}),
  };
}
