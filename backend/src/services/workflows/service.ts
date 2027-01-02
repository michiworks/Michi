/**
 * Script workflows (plan §3.1–3.2): propose, start, pause, resume, stop,
 * edit (in place before Start; edit and continue after), and taking runs up
 * again after a restart. Each run pauses while a feature it needs is off.
 *
 * One LiveRun drives each running script: its VM in the sandbox worker
 * (runner/vmPool.ts), its effect log (runner/effects.ts), its budget, and
 * its card (projection.ts → workflowRunHub). An effect the guest asks for is
 * answered from the log when the log has it, re-attached when it was in
 * flight, and otherwise handed to its executor (executors.ts). Results go
 * back one at a time, each when the guest is idle; a snapshot is taken at
 * such a point now and then (runner/snapshots.ts). Whatever the guest
 * sends, the runner itself refuses a role meta.agents lacks, a primitive
 * meta.uses lacks, and agents past meta.limits.agents.
 *
 * After a restart a running script restores from its snapshot when the
 * runner version matches, else replays its log from the start; either way
 * no logged step starts twice. A replay that asks for other steps than its
 * log pauses with a 'diverged' approval (gates.ts) before it starts any.
 */
import { randomUUID } from 'node:crypto';
import {
  isWorkflowScriptName,
  replaceWorkflowRole,
  setWorkflowMetaValue,
  WORKFLOW_LIMITS,
  WORKFLOW_ROLE_ACCESS,
  WORKFLOW_ROLE_CONTEXTS,
  type ChatPermissionMode,
  type DelegationPolicyV1,
  type DelegationProfileV1,
  type ReadyModelsDto,
  type WorkflowLogEntry,
  type WorkflowRoleAccess,
  type WorkflowRoleContext,
  type WorkflowRunDtoV1,
  type WorkflowScriptPermissionV1,
  type WorkflowScriptProblem,
  type WorkflowScriptProposalV1,
  type WorkflowScriptRoleViewV1,
  type WorkflowScriptSource,
  type WorkflowScriptStartedV1,
  type WorkflowScriptUse,
  type WorkflowStartedByDto,
  type WorkflowUsage,
} from 'michi-shared';
import type { TurnFinalizedEvent } from '../../agents/chatHub';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { log } from '../logger';
import { runInTransaction } from '../db';
import { getSavedTurn } from '../repository/turns';
import { threadTurnReceipt } from '../threadMessageWakeStore';
import { workflowRunId, type WorkflowRunHub } from '../workflowRunHub';
import { ScriptBudget, budgetStopText, type BudgetLimits, type BudgetStop } from './budget';
import { directRunDecision, recipeOverrides, type DirectRunInput, type NestedTemplate, type WorkflowTurnOrigin } from './directRun';
import {
  applyCompareEdit,
  checkDistinct,
  COMPARE_SYNTH,
  CompareEditError,
  comparePlanOf,
  compareRoleOverride,
  compareRunInput,
  resolveComparePick,
  type CompareEditOp,
  type ComparePick,
} from './compareEdits';
import { boundDeliveredText, type ScriptRunEndWakePort } from './endWake';
import type { WorkflowRequirements } from './featureGate';
import type {
  WorkflowEffectContext,
  WorkflowEffectOutcome,
  WorkflowEffectProgress,
  WorkflowExecutors,
  WorkflowRunRef,
  WorkflowWaitAction,
} from './executors';
import { askOnRun, approvalId, BUDGET_OPTIONS, DIVERGED_OPTIONS, gateOptions } from './gates';
import { builtinHasPlaceholderRoles, builtinScriptForRun, readWorkflowTemplate } from './library';
import { projectScriptRun, scriptPlanView, type RoleView } from './projection';
import { resolveRole, stepIsolation, stepIsolationRefusal, type ResolvedRole } from './roles';
import {
  EffectLog,
  EffectReplay,
  SqliteEffectLogStore,
  deliveryOf,
  isSettled,
  isSyncEffect,
  type EffectKind,
  type EffectLogStore,
  type EffectPatch,
  type EffectRow,
  type EffectStatus,
} from './runner/effects';
import type { EffectView, GuestEffectKind, WorkerEvent } from './runner/protocol';
import { SnapshotThrottle, SqliteSnapshotStore, usableSnapshot, type SnapshotStore } from './runner/snapshots';
import { WorkerVmPool, runnerVersion, type VmPool, type VmSession } from './runner/vmPool';
import { callsAgent, compileScript, usesAgentSteps, workflowCalls, type CompiledScript, type RuntimeCheck } from './scriptMeta';
import { SqliteScriptRunStore, rowStatus, type ScriptProposalCaller, type ScriptRunPlanV3, type ScriptRunRecord, type ScriptRunStore } from './store';

export type ScriptWorkflowErrorCode =
  | 'disabled' | 'not_found' | 'not_proposed' | 'not_running' | 'not_ended' | 'ended' | 'revision_mismatch' | 'refused' | 'invalid' | 'script_invalid'
  | 'unavailable' | 'not_waiting' | 'not_owner' | 'limit' | 'duplicate_model' | 'model_unavailable';

export class ScriptWorkflowError extends Error {
  constructor(readonly code: ScriptWorkflowErrorCode, message: string, readonly status: 400 | 404 | 409,
    readonly problems?: WorkflowScriptProblem[]) {
    super(message);
  }
}

const DISABLED = () => new ScriptWorkflowError('disabled', 'Workflows need Use agents on in Settings › Agents', 404);
const NOT_FOUND = () => new ScriptWorkflowError('not_found', 'No such workflow run', 404);
const STALE = () => new ScriptWorkflowError('revision_mismatch', 'The script changed since you read it', 409);
const NO_STEP = () => new ScriptWorkflowError('not_found', 'No such current workflow step', 404);
const NOT_COMPARE = () => new ScriptWorkflowError('refused', 'This workflow run is not a Compare', 409);

export interface ScriptWorkflowCaller {
  ownerUserId: string;
  workspaceId: string | null;
  nodeId: string | null;
  turnId?: string | null;
  messageId?: string | null;
  isAgentRun?: boolean;
}

export interface ScriptWorkflowServiceDeps {
  hub: Pick<WorkflowRunHub, 'update' | 'registerControls' | 'requestApproval' | 'withdrawApproval' | 'get'>;
  allowsRun: (requirements: WorkflowRequirements) => boolean;
  /** The chat's effective delegation policy (services/delegationPolicies.ts). */
  policyFor: (ownerUserId: string, nodeId: string) => DelegationPolicyV1 | null;
  /** Whether the chat's workspace folder is a Git repository; null when it has none. */
  workspaceIsGit?: (ownerUserId: string, nodeId: string) => boolean | null;
  runtimeCheck: RuntimeCheck;
  /** The chat's own runtime and model: the role of agent() without one. */
  callerProfile: (nodeId: string) => DelegationProfileV1 | null;
  /** The chat's workspace, checked against the caller's. */
  workspaceOfNode: (nodeId: string) => string | null;
  activeCallerTurnId: (nodeId: string, turnId?: string) => string | null;
  /**
   * Why a step with a schema cannot run on this role's runtime (no verified
   * structured result, structuredResult.ts structuredRefusal); null when it can.
   */
  structuredRefusal?: (role: ResolvedRole) => string | null;
  executors?: WorkflowExecutors;
  store?: ScriptRunStore;
  effects?: EffectLogStore;
  snapshots?: SnapshotStore;
  pool?: VmPool;
  now?: () => number;
  newId?: () => string;
  snapshotEvery?: { ms: number; effects: number };
  /**
   * The wake a run that completed or failed owes the chat that started it
   * (endWake.ts): owed with its end, delivered once the end's apply hook is
   * done, withdrawn when a retry reopens the run.
   */
  endWake?: ScriptRunEndWakePort;
  /** A runtime's and model's names for the plan card (multiModel/readyModels.ts labelsFor); the ids without it. */
  roleLabels?: RoleLabels;
  /** The template that runs by `name` in the chat's library (callerLibrary.ts), for run_workflow; null when it has none. */
  recipes?: (ownerUserId: string, workspaceId: string, name: string) => WorkflowRecipe | null;
  /** Who asked for the caller's turn (turnOrigin.ts, design §9 case 4); without it every recipe waits for Start. */
  turnOrigin?: (caller: ScriptWorkflowCaller) => WorkflowTurnOrigin;
  /** The live approval preference and the chat's effective permission mode (global setting first). */
  approvalFor?: (callerNodeId: string, ownerUserId: string) => { needsApproval: boolean; mode: ChatPermissionMode };
  /** The roles whose runtime or model cannot run now (design §9 case 6); none without it. */
  unavailableRoles?: (ownerUserId: string, roles: Readonly<Record<string, ResolvedRole>>) => Promise<string[]>;
  /** The runtimes and models ready now (multiModel/readyModels.ts), which the Compare card's picks are checked against; without it they are refused. */
  readyModels?: (ownerUserId: string) => Promise<ReadyModelsDto>;
  /**
   * The mode the chat runs under, global setting first
   * (resolveChatPermissionSetting), which its runs' branch steps ask by
   * (turnGuard.ts): the plan and run cards' permission line.
   */
  permissionOf?: (callerNodeId: string, ownerUserId: string) => { mode: ChatPermissionMode; approveForMe: boolean };
}

/** The input of compareEdit: one edit of the Compare card, against the plan revision the card shows. */
export type CompareEditInput = CompareEditOp & { expectedRevision?: number };

/** A saved template as run_workflow runs it: where it lives, its script as it is now, and whether that version is trusted. */
export interface WorkflowRecipe {
  name: string;
  source: WorkflowScriptSource;
  script: string;
  trusted: boolean;
  /** Not trusted because the file changed since the user trusted its name. */
  changed?: boolean;
  /** The file's sha256: what a run that starts without its plan card holds a template workflow() runs to. */
  sha256?: string;
}

/** What run_workflow's `agents` may set of a recipe's role for one run; context only of a thread role. */
const ROLE_OVERRIDE_KEYS: ReadonlySet<string> = new Set(['runtime', 'provider', 'model', 'effort', 'access', 'context']);
const LIMIT_OVERRIDE_KEYS: ReadonlySet<string> = new Set(['tokens', 'wallMin', 'agents']);

export type RoleLabels = (runtimeId: string, providerId: string | null, modelId: string | null) => { runtimeLabel: string; modelLabel: string };

const DEFAULT_ROLE = '';

function checkSynthesisAccess(recipe: ScriptRunPlanV3['recipe'] | null, compiled: CompiledScript): void {
  if (recipe?.source === 'builtin' && recipe.name === 'compare' && compiled.roles[COMPARE_SYNTH]?.access === 'write') {
    throw new ScriptWorkflowError('invalid', 'The built-in Compare synthesis must be read-only', 400);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** A proposal's `args`: an object of argument name → value, {} when absent. */
function argsOf(value: unknown): Record<string, unknown> {
  const args = value === undefined ? {} : record(value);
  if (!args) throw new ScriptWorkflowError('invalid', 'args must be an object of argument name → value', 400);
  return args;
}

/** The arguments a run gets: meta.args defaults, then the values given. */
function withDefaults(meta: CompiledScript['meta'], args: Record<string, unknown>): Record<string, unknown> {
  const defaults = Object.entries(meta.args ?? {}).flatMap(([name, spec]) => (typeof spec === 'object' ? [[name, spec.default] as const] : []));
  return { ...Object.fromEntries(defaults), ...args };
}

/** A role as the models line names it: its model, else its runtime. */
function roleLabel(labels: RoleLabels | undefined, role: ResolvedRole): string {
  const { runtimeId } = role.profile;
  const providerId = role.profile.providerId ?? null;
  const modelId = role.profile.modelId ?? null;
  const named = labels?.(runtimeId, providerId, modelId);
  return modelId ? named?.modelLabel ?? modelId : named?.runtimeLabel ?? runtimeId;
}

/** A role's runtime and model as the plan card names them ("Codex · GPT-6.1"): what roleLabel() gives a script. */
function roleFullLabel(labels: RoleLabels | undefined, role: ResolvedRole): string {
  const { runtimeId } = role.profile;
  const modelId = role.profile.modelId ?? null;
  const named = labels?.(runtimeId, role.profile.providerId ?? null, modelId) ?? { runtimeLabel: runtimeId, modelLabel: modelId ?? 'Default model' };
  return `${named.runtimeLabel} · ${named.modelLabel}`;
}

/**
 * The recipe's script with run_workflow's `agents` and `limits` written
 * into its meta for this run (the file does not change): a role's runtime,
 * provider, model and effort as the plan card's model button writes them
 * (replaceWorkflowRole), its access, a thread role's context, and the
 * run's limits.
 */
function overriddenScript(name: string, script: string, roles: Readonly<Record<string, ResolvedRole>>, agents: unknown, limits: unknown): string {
  const bad = (message: string) => new ScriptWorkflowError('invalid', message, 400);
  let out = script;
  if (agents !== undefined) {
    const byRole = record(agents);
    if (!byRole) throw bad(`agents must be an object of role name → {${[...ROLE_OVERRIDE_KEYS].join(', ')}}`);
    for (const [key, raw] of Object.entries(byRole)) {
      const current = Object.hasOwn(roles, key) ? roles[key] : undefined;
      if (!current) throw bad(`The workflow "${name}" has no role "${key}". Its roles: ${Object.keys(roles).join(', ') || '(none)'}`);
      const fields = record(raw);
      if (!fields) throw bad(`agents.${key} must be an object such as {"runtime": "codex", "model": "..."}`);
      for (const field of Object.keys(fields)) {
        if (!ROLE_OVERRIDE_KEYS.has(field)) throw bad(`agents.${key} has an unknown field "${field}"; it takes ${[...ROLE_OVERRIDE_KEYS].join(', ')}`);
        if (typeof fields[field] !== 'string' || !(fields[field] as string)) throw bad(`agents.${key}.${field} must be text`);
      }
      const { runtime, provider, model, effort, access, context } = fields as Record<string, string | undefined>;
      if (access !== undefined && !WORKFLOW_ROLE_ACCESS.includes(access as WorkflowRoleAccess)) throw bad(`agents.${key}.access must be ${WORKFLOW_ROLE_ACCESS.join(' or ')}`);
      if (context !== undefined && !WORKFLOW_ROLE_CONTEXTS.includes(context as WorkflowRoleContext)) throw bad(`agents.${key}.context must be ${WORKFLOW_ROLE_CONTEXTS.join(' or ')}`);
      if (context !== undefined && current.executor !== 'thread') throw bad(`agents.${key}.context applies only to a thread role; "${key}" runs as an Agent Run, which always starts fresh`);
      if (runtime !== undefined || provider !== undefined || model !== undefined || effort !== undefined) {
        const own = current.profile;
        const moved = runtime !== undefined && runtime !== own.runtimeId;
        const picked = replaceWorkflowRole(out, key, {
          runtimeId: runtime ?? own.runtimeId,
          providerId: provider ?? (moved ? null : own.providerId ?? null),
          modelId: model ?? (moved ? null : own.modelId ?? null),
          reasoning: effort ?? null,
        });
        if (picked === null) throw bad(`The workflow "${name}" cannot take another model for "${key}" this way: its meta is not one Michi can edit`);
        out = picked;
      }
      // A saved read-only Compare branch keeps its access when a card edit rebuilds the template.
      const isolation = current.executor === 'thread' && current.access === 'write' && access === 'read-only' ? 'none' : undefined;
      for (const [field, value] of [['access', access], ['context', context], ['isolation', isolation]] as const) {
        if (value === undefined) continue;
        const set = setWorkflowMetaValue(out, ['agents', key, field], value);
        if (set === null) throw bad(`The workflow "${name}" cannot take another ${field} for "${key}" this way: its meta is not one Michi can edit`);
        out = set;
      }
    }
  }
  if (limits !== undefined) {
    const given = record(limits);
    if (!given) throw bad('limits must be an object such as {"tokens": 2000000}');
    for (const [key, value] of Object.entries(given)) {
      if (!LIMIT_OVERRIDE_KEYS.has(key)) throw bad(`limits has an unknown field "${key}"; it takes ${[...LIMIT_OVERRIDE_KEYS].join(', ')}`);
      if (!Number.isSafeInteger(value) || (value as number) < 1) throw bad(`limits.${key} must be a whole number`);
      const set = setWorkflowMetaValue(out, ['limits', key], value as number);
      if (set === null) throw bad(`The workflow "${name}" cannot take other limits this way: its meta is not one Michi can edit`);
      out = set;
    }
  }
  return out;
}

/** The built-in template `name` as run_workflow runs it, whatever file of the library has its name. */
function builtinRecipe(name: string): WorkflowRecipe | null {
  const template = readWorkflowTemplate({ workspaceDir: null, configDir: null }, 'builtin', name);
  return template ? { name, source: 'builtin', script: template.script, trusted: false, sha256: template.sha256 } : null;
}

function limitsOf(meta: CompiledScript['meta']): BudgetLimits {
  return { tokens: meta.limits?.tokens ?? null, wallMin: meta.limits?.wallMin ?? null, agents: meta.limits?.agents ?? null };
}

/** A script checked under the chat's policy, with the default role (ScriptWorkflowService.compile). */
type CompiledRun = CompiledScript & { allRoles: Record<string, ResolvedRole> };

/** A Compare edit's refusal (compareEdits.ts) as the routes answer it. */
function compareRefusal<T>(edit: () => T): T {
  try {
    return edit();
  } catch (error) {
    if (error instanceof CompareEditError) throw new ScriptWorkflowError(error.code, error.message, error.status);
    throw error;
  }
}

/** The key a step answers under now: its content key, or its latest retry's. */
function currentKeyOf(run: ScriptRunRecord, key: string): string {
  const base = key.replace(/\|retry\d+$/, '');
  const count = run.state.stepRetries?.[base] ?? 0;
  return count ? `${base}|retry${count}` : base;
}

/** The step a card's effect key names: its content key or its current retry's; an older retry's is no current step. */
function currentRowOf(run: ScriptRunRecord, rows: readonly EffectRow[], effectKey: string): EffectRow | undefined {
  const key = currentKeyOf(run, effectKey);
  if (effectKey !== key && effectKey !== key.replace(/\|retry\d+$/, '')) return undefined;
  return rows.find((row) => row.key === key && !isSyncEffect(row));
}

/** The say() step `role` answers in now; the latest asked when it says more than once. */
function currentStepOf(run: ScriptRunRecord, rows: readonly EffectRow[], role: string): EffectRow | null {
  const current = rows.filter((row) => row.kind === 'say' && row.role === role && row.key === currentKeyOf(run, row.key));
  return current.sort((a, b) => (a.view?.order ?? 0) - (b.view?.order ?? 0)).at(-1) ?? null;
}

function settledRefusal(status: EffectStatus): ScriptWorkflowError {
  return new ScriptWorkflowError('refused', `This step is ${status}. Only a step that is waiting to start, running or waiting can be stopped`, 409);
}

export class ScriptWorkflowService {
  readonly store: ScriptRunStore;
  readonly effects: EffectLogStore;
  readonly snapshots: SnapshotStore;
  readonly pool: VmPool;
  readonly now: () => number;
  private readonly newId: () => string;
  private readonly live = new Map<string, LiveRun>();
  /** Branch threads that no longer speak for their role: a Compare branch whose model was replaced keeps its chat, and its next say() opens a new one. */
  private readonly retired = new Set<string>();
  /** The Compare edits and replacements of each run, one after another. */
  private readonly serials = new Map<string, Promise<unknown>>();

  constructor(readonly deps: ScriptWorkflowServiceDeps) {
    this.store = deps.store ?? new SqliteScriptRunStore();
    this.effects = deps.effects ?? new SqliteEffectLogStore();
    this.snapshots = deps.snapshots ?? new SqliteSnapshotStore();
    this.pool = deps.pool ?? new WorkerVmPool();
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
  }

  allowsRecord(run: ScriptRunRecord): boolean {
    const { plan, state } = run;
    return this.deps.allowsRun({
      source: plan.recipe?.source ?? null,
      usesAgentSteps: state.calledAgent || (plan.usesAgentSteps ?? usesAgentSteps(plan.body, plan.roles)),
    }) && Object.keys(state.nestedRoles).every((name) => this.deps.allowsRun(state.nestedRequirements?.[name] ?? {
      source: null, usesAgentSteps: Object.values(state.nestedRoles[name]).some((role) => role.executor === 'run'),
    }));
  }

  private ownedRun(ownerUserId: string, runId: string): ScriptRunRecord {
    const run = this.live.get(runId)?.record ?? this.store.get(ownerUserId, runId);
    if (!run || run.ownerUserId !== ownerUserId) throw NOT_FOUND();
    if (!this.allowsRecord(run)) throw DISABLED();
    return run;
  }

  /** The script checked under the chat's policy, with the default role; `runtimeReplaced` roles' runtimes are not checked. */
  async compile(ownerUserId: string, nodeId: string, script: unknown, opts: { runtimeReplaced?: ReadonlySet<string> } = {}):
    Promise<CompiledScript & { allRoles: Record<string, ResolvedRole> }> {
    const result = await compileScript(script, {
      policy: this.deps.policyFor(ownerUserId, nodeId), runtimeCheck: this.deps.runtimeCheck,
      workspaceIsGit: this.deps.workspaceIsGit?.(ownerUserId, nodeId) ?? undefined, ...opts,
    });
    if (!result.ok) {
      throw new ScriptWorkflowError('script_invalid',
        result.problems.map((problem) => `${problem.path}: ${problem.message}. ${problem.fix}`).join('\n'), 400, result.problems);
    }
    const allRoles: Record<string, ResolvedRole> = { ...result.script.roles };
    const own = this.deps.callerProfile(nodeId);
    if (own) {
      const resolved = resolveRole(null, { runtime: own.runtimeId, ...(own.modelId ? { model: own.modelId } : {}), ...(own.providerId ? { provider: own.providerId } : {}) }, 'agent()');
      if (resolved.ok) {
        // A chat whose own runtime cannot run this kind of step has no default role: agent() must name one.
        const why = this.deps.runtimeCheck(resolved.role.profile.runtimeId, resolved.role.executor, resolved.role.access);
        if (!why) allRoles[DEFAULT_ROLE] = resolved.role;
        else if (Object.keys(result.script.meta.agents).length === 0 && callsAgent(result.script.body)) {
          const problem = {
            path: 'meta.agents',
            message: `This chat's runtime cannot run an agent() step without a role: ${why}`,
            fix: 'Add a role to meta.agents on a runtime list_ready_models shows, and pass {role} to each agent()',
          };
          throw new ScriptWorkflowError('script_invalid', `${problem.path}: ${problem.message}. ${problem.fix}`, 400, [problem]);
        }
      }
    }
    return { ...result.script, allRoles };
  }

  /** The chat a proposal's card goes under, and its workspace; an Agent Run or a chat without one is refused. */
  private proposingChat(caller: ScriptWorkflowCaller): ScriptProposalCaller {
    if (caller.isAgentRun) throw new ScriptWorkflowError('refused', 'An Agent Run cannot propose a workflow: only a chat can start it', 409);
    if (!caller.nodeId) throw new ScriptWorkflowError('refused', 'Only a chat can propose a workflow', 409);
    const workspaceId = this.deps.workspaceOfNode(caller.nodeId);
    if (!workspaceId || (caller.workspaceId && caller.workspaceId !== workspaceId)) throw new ScriptWorkflowError('refused', 'This chat has no workspace', 409);
    return { ownerUserId: caller.ownerUserId, nodeId: caller.nodeId, workspaceId, turnId: caller.turnId ?? this.deps.activeCallerTurnId(caller.nodeId) };
  }

  /** propose_workflow: start now or revise the caller's waiting plan in place. */
  async propose(caller: ScriptWorkflowCaller, input: unknown): Promise<WorkflowScriptProposalV1 | WorkflowScriptStartedV1> {
    if (!this.deps.allowsRun({ source: null, usesAgentSteps: false })) throw DISABLED();
    const chat = this.proposingChat(caller);
    const raw = record(input) ?? {};
    const args = argsOf(raw.args);
    const compiled = await this.compile(caller.ownerUserId, chat.nodeId, raw.script);
    const runArgs = withDefaults(compiled.meta, args);
    const { decision, card } = await this.decideRun(caller, chat, null, compiled, compiled, runArgs);
    const proposal = this.proposeCompiled(caller, chat, raw.script as string, compiled, runArgs, null, card);
    if (!decision.direct) return proposal;
    const run = await this.start(caller.ownerUserId, proposal.runId, {
      expectedRevision: proposal.planRevision, startedBy: { by: 'agent', ...this.callerModel(chat.nodeId) },
    });
    if (run.scriptPlan?.startRequested) return proposal;
    return {
      status: 'workflow_started', runId: proposal.runId, revision: proposal.planRevision, name: compiled.meta.name,
      next: 'The workflow is running; its card is under this reply. Tell the user in a sentence and end your turn: '
        + 'its result comes to this chat when it ends. inspect_pane { workflowRunId: runId } shows its progress.',
    };
  }

  /**
   * run_workflow (and `/name`): the saved template that wins `name` in the
   * chat's library (deps.recipes), with this run's `agents` and `limits`
   * written into its meta and its arguments over meta.args' defaults. A
   * shared direct-run decision (directRun.ts) either starts the workflow or
   * shows a plan card naming the recipe, its trust and why it
   * waits for Start, revised in place as propose is.
   *
   * `source: 'builtin'` runs the template Michi ships even where a file of
   * the chat's library has its name (propose_multi_model_plan's Compare). A
   * built-in template may run only the roles its args use (library.ts
   * builtinScriptForRun), and a role whose runtime `agents` replaces is not
   * held to the template's own runtime.
   */
  async runTemplate(caller: ScriptWorkflowCaller, input: unknown): Promise<WorkflowScriptProposalV1 | WorkflowScriptStartedV1> {
    const chat = this.proposingChat(caller);
    const raw = record(input) ?? {};
    const name = raw.name;
    if (!isWorkflowScriptName(name)) throw new ScriptWorkflowError('invalid', 'name must be a workflow template\'s name, as list_workflows shows it', 400);
    if (raw.source !== undefined && raw.source !== 'builtin') throw new ScriptWorkflowError('invalid', 'source may only be "builtin": the template Michi ships', 400);
    const args = argsOf(raw.args);
    const found = this.deps.recipes?.(caller.ownerUserId, chat.workspaceId, name) ?? null;
    const library = raw.source === 'builtin' && found?.source !== 'builtin' ? builtinRecipe(name) : found;
    if (!library) throw new ScriptWorkflowError('not_found', `This chat has no workflow template "${name}": list_workflows lists the ones it can run`, 404);
    if (!this.deps.allowsRun({ source: library.source, usesAgentSteps: false })) throw DISABLED();
    const forRun = library.source === 'builtin' ? builtinScriptForRun(library.name, args) : null;
    const recipe = forRun === null ? library : { ...library, script: forRun };
    const replaced = new Set(Object.entries(record(raw.agents) ?? {}).flatMap(([key, fields]) => (record(fields)?.runtime !== undefined ? [key] : [])));
    let saved: Awaited<ReturnType<ScriptWorkflowService['compile']>>;
    try {
      saved = await this.compile(caller.ownerUserId, chat.nodeId, recipe.script, { runtimeReplaced: replaced });
    } catch (error) {
      if (!(error instanceof ScriptWorkflowError)) throw error;
      throw new ScriptWorkflowError(error.code, `The workflow template "${name}" (${recipe.source}) cannot run as it is; its file needs fixing:\n${error.message}`,
        error.status, error.problems);
    }
    const declared = Object.keys(saved.meta.args ?? {});
    const unknown = Object.keys(args).filter((key) => !declared.includes(key));
    if (unknown.length > 0) {
      throw new ScriptWorkflowError('invalid', `The workflow "${name}" has no argument ${unknown.map((key) => `"${key}"`).join(', ')}. `
        + (declared.length > 0 ? `Its arguments: ${declared.join(', ')}` : 'It takes no arguments'), 400);
    }
    const script = overriddenScript(name, recipe.script, saved.roles, raw.agents, raw.limits);
    let compiled = saved;
    // Every role's runtime is checked here, the replaced ones on their new runtime.
    if (script !== recipe.script || replaced.size > 0) {
      try {
        compiled = await this.compile(caller.ownerUserId, chat.nodeId, script);
      } catch (error) {
        if (!(error instanceof ScriptWorkflowError)) throw error;
        throw new ScriptWorkflowError(error.code, `This run's agents or limits do not fit the workflow "${name}":\n${error.message}`, error.status, error.problems);
      }
    }
    const runArgs = withDefaults(compiled.meta, args);
    // A built-in whose roles are placeholders has no models of its own: a run that sets them swaps nothing,
    // so the recipe it records keeps none. Its decision still checks each role's access and context
    // against the built-in's, with the model this run gives it.
    const placeholders = library.source === 'builtin' && builtinHasPlaceholderRoles(library.name);
    const savedRoles = placeholders ? {} : saved.roles;
    const checkedRoles = placeholders
      ? Object.fromEntries(Object.entries(saved.roles).map(([key, role]) => [key, { ...role, profile: compiled.roles[key]?.profile ?? role.profile }]))
      : saved.roles;
    const { decision, card, origin } = await this.decideRun(caller, chat, recipe, { meta: saved.meta, roles: checkedRoles }, compiled, runArgs);
    const proposal = this.proposeCompiled(caller, chat, script, compiled, runArgs, {
      name: recipe.name, source: recipe.source, trusted: recipe.trusted, saved: { meta: saved.meta, roles: savedRoles },
    }, {
      ...(script !== recipe.script ? { proposedScript: recipe.script } : {}),
      ...card,
    });
    if (!decision.direct) return proposal;
    const startedBy: WorkflowStartedByDto = origin.kind === 'user' && origin.typed === recipe.name
      ? { by: 'user', recipe: recipe.name }
      : { by: 'agent', recipe: recipe.name, ...this.callerModel(chat.nodeId) };
    const run = await this.start(caller.ownerUserId, proposal.runId, { expectedRevision: proposal.planRevision, startedBy });
    if (run.scriptPlan?.startRequested) return proposal;
    return {
      status: 'workflow_started', runId: proposal.runId, revision: proposal.planRevision, name: recipe.name,
      ...(decision.overrides.length > 0 ? { overrides: decision.overrides } : {}),
      next: `The workflow /${recipe.name} is running; its card is under this reply`
        + (decision.overrides.length > 0 ? ' and says how this run differs from the recipe' : '')
        + '. Tell the user in a sentence and end your turn: its result comes to this chat when it ends. inspect_pane { workflowRunId: runId } shows its progress.',
    };
  }

  private async decideRun(caller: ScriptWorkflowCaller, chat: ScriptProposalCaller, recipe: DirectRunInput['recipe'],
    saved: DirectRunInput['saved'], compiled: CompiledRun, args: Record<string, unknown>) {
    const unavailable = await this.deps.unavailableRoles?.(caller.ownerUserId, compiled.roles) ?? [];
    const calls = workflowCalls(compiled.body);
    const nested = calls.names.map((name) => ({ name, found: this.deps.recipes?.(caller.ownerUserId, chat.workspaceId, name) ?? null }));
    const templates: NestedTemplate[] = nested.map(({ name, found }) => ({ name, found }));
    const origin = this.deps.turnOrigin?.(caller) ?? { kind: 'unknown' as const };
    const approval = this.deps.approvalFor?.(chat.nodeId, caller.ownerUserId);
    const ask = approval?.mode === 'ask';
    const decision = directRunDecision({
      recipe, nested: { templates, dynamic: calls.dynamic }, origin,
      requireApproval: ask || approval?.needsApproval === true,
      ...(ask ? { approvalReason: 'ask' as const } : approval?.needsApproval ? { approvalReason: 'setting' as const } : {}),
      saved, run: { meta: compiled.meta, roles: compiled.roles, args }, unavailable,
      label: (role) => roleLabel(this.deps.roleLabels, role),
    });
    return { decision, origin, card: {
      ...(!decision.direct && decision.needsStart ? { needsStart: decision.needsStart } : {}),
      ...(unavailable.length > 0 ? { unavailable } : {}), overrides: decision.overrides,
      // Hold every directly started script to the nested templates checked by the decision.
      ...(decision.direct ? { nestedPins: Object.fromEntries(nested.map(({ name, found }) => [name, found?.sha256 ?? ''])) } : {}),
    } };
  }

  /** The caller chat's model as the run card names who started it (U10). */
  private callerModel(nodeId: string): { model?: string } {
    const own = this.deps.callerProfile(nodeId);
    if (!own) return {};
    const named = this.deps.roleLabels?.(own.runtimeId, own.providerId ?? null, own.modelId ?? null);
    const model = own.modelId ? named?.modelLabel ?? own.modelId : named?.runtimeLabel ?? own.runtimeId;
    return { model };
  }

  /** The proposed run of a checked script: a new plan card, or the caller's card revised in place (version + 1). */
  private proposeCompiled(caller: ScriptWorkflowCaller, chat: ScriptProposalCaller, script: string,
    compiled: CompiledScript & { allRoles: Record<string, ResolvedRole> }, args: Record<string, unknown>,
    recipe: NonNullable<ScriptRunPlanV3['recipe']> | null,
    card: { proposedScript?: string; needsStart?: string; unavailable?: string[]; overrides?: string[]; nestedPins?: Record<string, string> } = {}): WorkflowScriptProposalV1 {
    checkSynthesisAccess(recipe, compiled);
    const at = this.now();
    const needsAgents = usesAgentSteps(compiled.body, compiled.roles);
    if (!this.deps.allowsRun({ source: recipe?.source ?? null, usesAgentSteps: needsAgents })) throw DISABLED();
    const existing = this.store.proposedFor(chat);
    const overrides = card.overrides?.length ? { overrides: card.overrides } : {};
    let run: ScriptRunRecord;
    if (existing) {
      run = existing;
      // The new script is the plan now: Michi's edits of the old one, and the recipe it came from, go with it.
      const { proposedScript: _edited, recipe: _recipe, needsStart: _why, unavailable: _unavailable, nestedPins: _pins, ...plan } = run.plan;
      run.plan = {
        ...plan, script, body: compiled.body, meta: compiled.meta, args, roles: compiled.allRoles, usesAgentSteps: needsAgents, planRevision: run.plan.planRevision + 1,
        ...(recipe ? { recipe } : {}), ...card.proposedScript !== undefined ? { proposedScript: card.proposedScript } : {},
        ...(card.needsStart ? { needsStart: card.needsStart } : {}), ...(card.unavailable?.length ? { unavailable: card.unavailable } : {}),
        ...(card.nestedPins ? { nestedPins: card.nestedPins } : {}),
      };
      const { overrides: _overrides, ...state } = run.state;
      run.state = { ...state, limits: limitsOf(compiled.meta), ...overrides };
      run.callerTurnId = chat.turnId ?? run.callerTurnId;
      run.callerMessageId = caller.messageId ?? run.callerMessageId;
      this.store.save(run, at);
    } else {
      const nativeId = `wfs_${this.newId()}`;
      const fresh: Omit<ScriptRunRecord, 'revision' | 'updatedAt'> = {
        id: workflowRunId(caller.ownerUserId, 'michi', nativeId), nativeId, ownerUserId: caller.ownerUserId, workspaceId: chat.workspaceId,
        callerNodeId: chat.nodeId, callerTurnId: chat.turnId, callerMessageId: caller.messageId ?? null, status: 'proposed',
        plan: {
          version: 3, kind: 'script', script, body: compiled.body, meta: compiled.meta, args, planRevision: 1, scriptRevision: 0, roles: compiled.allRoles, usesAgentSteps: needsAgents,
          ...(recipe ? { recipe } : {}), ...card.proposedScript !== undefined ? { proposedScript: card.proposedScript } : {},
          ...(card.needsStart ? { needsStart: card.needsStart } : {}), ...(card.unavailable?.length ? { unavailable: card.unavailable } : {}),
          ...(card.nestedPins ? { nestedPins: card.nestedPins } : {}),
        },
        state: { version: 3, phase: 'proposed', pause: null, log: [], logSeq: 0, currentPhase: null, limits: limitsOf(compiled.meta), nestedRoles: {}, ...overrides },
        createdAt: at, startedAt: null, endedAt: null,
      };
      this.store.insert(fresh, at);
      run = { ...fresh, revision: 0, updatedAt: at };
    }
    this.commitStored(run);
    const startHint = run.state.startRequest
      ? 'The user pressed Start. Your final revision runs when you finish your turn.'
      : 'The user can press Start now. If they do, the latest plan runs when you finish your turn.';
    return {
      status: 'proposed', shape: 'script', runId: run.id, planRevision: run.plan.planRevision,
      name: compiled.meta.name, description: compiled.meta.description, phases: compiled.meta.phases,
      roles: Object.fromEntries(Object.entries(compiled.roles).map(([name, role]) => [name, {
        runtime: role.profile.runtimeId, ...(role.profile.modelId ? { model: role.profile.modelId } : {}), access: role.access, executor: role.executor,
      }])),
      next: recipe
        ? `The plan card shows /${recipe.name}. ${startHint}${card.needsStart && !run.state.startRequest ? ` ${card.needsStart}` : ''}`
          + `${card.unavailable?.length ? ` ${card.unavailable.join(', ')} cannot run now: the user picks another model on the card.` : ''}`
          + ' End your turn now. To change its arguments, models or limits, call run_workflow again; '
          + 'to change its steps, call propose_workflow with the whole script: the same card updates. Once it runs, inspect_pane { workflowRunId: runId } shows its progress.'
        : `The plan card shows this workflow. ${startHint}${card.needsStart && !run.state.startRequest ? ` ${card.needsStart}` : ''} End your turn now. To change it, call propose_workflow again with the whole script: the same card updates. Once it runs, inspect_pane { workflowRunId: runId } shows its progress.`,
    };
  }

  /** The plan card's Start, or a recipe that runs without one (startedBy). */
  async start(ownerUserId: string, runId: string, opts: { expectedRevision?: number; startedBy?: WorkflowStartedByDto } = {}): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    if (run.status !== 'proposed') throw new ScriptWorkflowError('not_proposed', 'This workflow already started or ended', 409);
    if (run.state.startRequest) return this.commitStored(run);
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== run.plan.planRevision) {
      throw new ScriptWorkflowError('revision_mismatch', `The plan changed (version ${run.plan.planRevision}); look at it again before Start`, 409);
    }
    if (!opts.startedBy && run.callerTurnId && this.deps.activeCallerTurnId(run.callerNodeId, run.callerTurnId) === run.callerTurnId) {
      const at = this.now();
      run.state.startRequest = { userId: ownerUserId, at };
      this.store.save(run, at);
      return this.commitStored(run);
    }
    return this.startProposedRun(run, opts.startedBy);
  }

  private startProposedRun(run: ScriptRunRecord, startedBy?: WorkflowStartedByDto): WorkflowRunDtoV1 {
    const at = this.now();
    // Chat tools may supply only the turn ID. Persist its reply once so every agent step and retry uses the same anchor.
    if (run.callerTurnId && !run.callerMessageId) {
      run.callerMessageId = getSavedTurn(run.callerNodeId, run.callerTurnId, run.ownerUserId)?.message?.id ?? null;
    }
    run.status = 'running';
    run.startedAt = at;
    run.state = { ...run.state, phase: 'running', startedBy: startedBy ?? run.state.startedBy ?? { by: 'user', ...(run.plan.recipe ? { recipe: run.plan.recipe.name } : {}) } };
    this.store.save(run, at);
    const live = this.attach(run);
    live.begin({ through: 0, lenient: false });
    return live.commitNow();
  }

  callerTurnFinalized(turn: Pick<TurnFinalizedEvent, 'nodeId' | 'turnId' | 'ownerUserId' | 'workspaceId' | 'outcome'>): void {
    const run = this.store.proposedFor({ ...turn, ownerUserId: turn.ownerUserId ?? LOCAL_AGENT_OWNER_ID });
    if (run?.state.startRequest) this.resolveStartRequest(run, turn.outcome);
  }

  private resolveStartRequest(run: ScriptRunRecord, outcome: TurnFinalizedEvent['outcome'] | null): void {
    if (outcome === 'completed' && this.allowsRecord(run)) {
      this.startProposedRun(run);
      return;
    }
    // A stopped or failed turn may have left a draft. Return the decision to the card.
    if (outcome !== 'active') {
      delete run.state.startRequest;
      this.store.save(run, this.now());
    }
    this.commitStored(run);
  }

  /**
   * A new script for the run: before Start it replaces the proposal, as
   * Michi's own edit of meta (the plan card's model buttons, U15): the
   * version stays, and the agent's script is kept for View script to mark
   * what changed (the agent revises in place with propose_workflow, which
   * counts the version up). While it runs, the run replays the new script
   * from the start, and steps it asks again come from the log (edit and continue).
   */
  async edit(ownerUserId: string, runId: string, input: { script: unknown; expectedRevision?: number }): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    if (run.status !== 'proposed' && run.status !== 'running') throw new ScriptWorkflowError('ended', 'This workflow ended', 409);
    const revision = run.status === 'proposed' ? run.plan.planRevision : run.plan.scriptRevision;
    if (input.expectedRevision !== undefined && input.expectedRevision !== revision) {
      throw new ScriptWorkflowError('revision_mismatch', 'The script changed since you read it', 409);
    }
    const compiled = await this.compile(ownerUserId, run.callerNodeId, input.script);
    // The run may have started, been edited or ended while the script compiled.
    const current = this.ownedRun(ownerUserId, runId);
    if (current.status !== 'proposed' && current.status !== 'running') throw new ScriptWorkflowError('ended', 'This workflow ended', 409);
    const latest = current.status === 'proposed' ? current.plan.planRevision : current.plan.scriptRevision;
    if (current.status !== run.status || latest !== revision) throw new ScriptWorkflowError('revision_mismatch', 'The script changed since you read it', 409);
    const plan = this.editedPlan(current, input.script as string, compiled);
    if (current.status === 'proposed') return this.saveProposalEdit(current, plan, compiled);
    current.plan = { ...plan, scriptRevision: current.plan.scriptRevision + 1 };
    const live = this.live.get(current.id) ?? this.attach(current);
    live.replaceScript(limitsOf(compiled.meta));
    return live.commitNow();
  }

  /** The run's plan with this script in place of its own. */
  private editedPlan(current: ScriptRunRecord, script: string, compiled: CompiledRun): ScriptRunPlanV3 {
    checkSynthesisAccess(current.plan.recipe, compiled);
    // The user's edit stands for the Start a card would have had: workflow() no longer holds to the versions of a start without one.
    const { nestedPins: _pins, ...kept } = current.plan;
    const needsAgents = usesAgentSteps(compiled.body, compiled.roles);
    if (!this.deps.allowsRun({ source: kept.recipe?.source ?? null, usesAgentSteps: needsAgents })) throw DISABLED();
    return { ...kept, script, body: compiled.body, meta: compiled.meta, roles: compiled.allRoles, usesAgentSteps: needsAgents };
  }

  /** A proposal edited before Start, as Michi's edit of meta: the version stays, and the agent's script is kept for View script. */
  private saveProposalEdit(current: ScriptRunRecord, plan: ScriptRunPlanV3, compiled: CompiledRun): WorkflowRunDtoV1 {
    const proposedScript = current.plan.proposedScript ?? current.plan.script;
    const { proposedScript: _kept, unavailable: _unavailable, ...edited } = plan;
    // A role given another model is no longer the one that could not run.
    const unavailable = (current.plan.unavailable ?? []).filter((key) => {
      const before = current.plan.roles[key]?.profile;
      const after = compiled.roles[key]?.profile;
      return !!after && before?.runtimeId === after.runtimeId && before?.providerId === after.providerId && before?.modelId === after.modelId;
    });
    current.plan = {
      ...(proposedScript === plan.script ? edited : { ...edited, proposedScript }),
      ...(unavailable.length > 0 ? { unavailable } : {}),
    };
    const saved = current.plan.recipe?.saved;
    const { overrides: _overrides, ...state } = current.state;
    const overrides = saved ? recipeOverrides(saved, { meta: compiled.meta, roles: compiled.roles, args: plan.args }, (role) => roleLabel(this.deps.roleLabels, role)) : [];
    current.state = { ...state, limits: limitsOf(compiled.meta), ...(overrides.length > 0 ? { overrides } : {}) };
    this.store.save(current, this.now());
    return this.commitStored(current);
  }

  /**
   * The Compare card's edit before Start (POST …/compare/edit): a branch
   * added (on the first free key of t1…t5, fresh), removed, given another
   * model or context, or the synthesis given another model; checked as
   * propose_multi_model_plan checks its threads (compareEdits.ts). compare.js
   * is built again from the new args.branches and each role's model, as
   * run_workflow builds it, and replaces the proposal as edit() does: the
   * version stays, and expectedRevision is checked against it the same way.
   */
  compareEdit(ownerUserId: string, runId: string, input: CompareEditInput): Promise<WorkflowRunDtoV1> {
    return this.serial(runId, async () => {
      const run = this.ownedRun(ownerUserId, runId);
      const plan = comparePlanOf(run);
      if (!plan) throw NOT_COMPARE();
      if (run.status !== 'proposed') throw new ScriptWorkflowError('not_proposed', 'This workflow already started or ended', 409);
      if (input.expectedRevision !== undefined && input.expectedRevision !== run.plan.planRevision) throw STALE();
      const ready = await this.readyFor(ownerUserId);
      const next = compareRefusal(() => applyCompareEdit(plan, input, ready));
      const { args, agents } = compareRunInput(run, next);
      const base = builtinScriptForRun('compare', args);
      if (base === null) throw new ScriptWorkflowError('invalid', 'This Compare\'s branches cannot be built again', 400);
      const compiledBase = await this.compile(ownerUserId, run.callerNodeId, base, { runtimeReplaced: new Set(Object.keys(agents)) });
      const script = overriddenScript('compare', base, compiledBase.roles, agents, run.plan.meta.limits);
      const compiled = await this.compile(ownerUserId, run.callerNodeId, script);
      // The run may have started, been revised or ended while the script compiled.
      const current = this.ownedRun(ownerUserId, runId);
      if (current.status !== 'proposed') throw new ScriptWorkflowError('not_proposed', 'This workflow already started or ended', 409);
      if (current.plan.planRevision !== run.plan.planRevision || current.plan.script !== run.plan.script) throw STALE();
      return this.saveProposalEdit(current, { ...this.editedPlan(current, script, compiled), args: withDefaults(compiled.meta, args) }, compiled);
    });
  }

  /**
   * After Start (POST …/compare/replace): one branch of a Compare answers
   * again with another model, as a retry of its step (retryStep), in a new
   * branch chat; its old branch keeps its history. The synthesis, whose
   * prompt holds that answer, runs again too, and one still running is
   * stopped first. A branch still answering must be stopped first.
   */
  compareReplace(ownerUserId: string, runId: string, input: { key: string; pick: ComparePick }): Promise<WorkflowRunDtoV1> {
    return this.serial(runId, async () => {
      const run = await this.settledRun(ownerUserId, runId);
      const plan = comparePlanOf(run);
      if (!plan) throw NOT_COMPARE();
      if (run.startedAt === null) throw new ScriptWorkflowError('refused', 'This Compare has not started: change its models on its plan card', 409);
      if (!plan.branches.some((branch) => branch.key === input.key)) {
        throw new ScriptWorkflowError('invalid', `This Compare has no branch "${input.key}"; its branches: ${plan.branches.map((branch) => branch.key).join(', ')}`, 400);
      }
      const label = roleFullLabel(this.deps.roleLabels, run.plan.roles[input.key]);
      const step = this.replaceableStep(run, input.key, label);
      const ready = await this.readyFor(ownerUserId);
      const picked = compareRefusal(() => {
        const resolved = resolveComparePick(ready, input.pick, plan.roles[input.key].access);
        checkDistinct(plan, ready, input.key, resolved);
        return resolved;
      });
      const agents = { [input.key]: compareRoleOverride(picked.role) };
      const script = overriddenScript('compare', run.plan.script, run.plan.roles, agents, undefined);
      const compiled = await this.compile(ownerUserId, run.callerNodeId, script);
      // The run may have been edited, or the branch asked again, while the script compiled.
      const current = await this.settledRun(ownerUserId, runId);
      if (current.plan.scriptRevision !== run.plan.scriptRevision || current.plan.script !== run.plan.script) throw STALE();
      if (this.replaceableStep(current, input.key, label).key !== step.key) throw STALE();
      // The synthesis reads every answer: one still running has the old one, or none.
      this.live.get(runId)?.stopRole(COMPARE_SYNTH);
      const nextPlan = { ...this.editedPlan(current, script, compiled), scriptRevision: current.plan.scriptRevision + 1 };
      return this.retryNow(this.ownedRun(ownerUserId, runId), step.key, {
        plan: nextPlan,
        retire: step.threadNodeId ? [step.threadNodeId] : [],
        log: `${label} replaced by ${picked.label}: it answers again in a new branch`,
        // compare.js names each branch's step by its role's model (roleLabel), as the run resolves it.
        label: { from: label, to: roleFullLabel(this.deps.roleLabels, nextPlan.roles[input.key]) },
      });
    });
  }

  /** The current step of a Compare branch, which may take another model: one that has answered, failed or been stopped. */
  private replaceableStep(run: ScriptRunRecord, key: string, label: string): EffectRow {
    const step = currentStepOf(run, this.rowsOf(run.id), key);
    if (!step) throw new ScriptWorkflowError('refused', `${label} has not been asked yet`, 409);
    if (!isSettled(step)) throw new ScriptWorkflowError('refused', `${label} is still answering: stop it first, then give it another model`, 409);
    return step;
  }

  /**
   * Stop of one step (POST …/steps/:key/stop), for any script run: a step
   * that waits to start, runs or waits is cancelled now, and its executor
   * told (a say()'s turn and an agent()'s Agent Run are cancelled). The
   * script gets it as a cancelled step (its promise rejects) and goes on: an
   * intentional stop, which the step shows as cancelled with no error.
   */
  async stopStep(ownerUserId: string, runId: string, effectKey: string): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    const live = this.live.get(runId);
    if (live?.stopStep(effectKey)) return live.commitNow();
    const row = run.status === 'proposed' ? undefined : currentRowOf(run, this.rowsOf(runId), effectKey);
    if (!row) throw NO_STEP();
    if (isSettled(row)) throw settledRefusal(row.status);
    throw new ScriptWorkflowError('not_running', 'This workflow is not running', 409);
  }

  /** The branch thread `role` of the run speaks in: its latest say()'s, unless that branch was retired. */
  branchThreadOf(runId: string, role: string): string | null {
    return this.rowsOf(runId).sort((a, b) => b.seq - a.seq)
      .find((row) => row.kind === 'say' && row.role === role && row.threadNodeId && !this.retired.has(row.threadNodeId))?.threadNodeId ?? null;
  }

  /** Whether this branch thread no longer speaks for its role (a Compare branch whose model was replaced). */
  retiredBranch(nodeId: string): boolean {
    return this.retired.has(nodeId);
  }

  /** The run's effect rows: the live run's, else as stored. */
  private rowsOf(runId: string): EffectRow[] {
    const live = this.live.get(runId);
    return live ? [...live.log.rows.values()] : this.effects.list(runId);
  }

  /** The run once its end hooks are done: the terminal card can be visible while they apply worktrees. */
  private async settledRun(ownerUserId: string, runId: string): Promise<ScriptRunRecord> {
    const finishing = this.live.get(runId)?.finishing;
    if (finishing) await finishing;
    return this.ownedRun(ownerUserId, runId);
  }

  private async readyFor(ownerUserId: string): Promise<ReadyModelsDto> {
    if (!this.deps.readyModels) throw new ScriptWorkflowError('unavailable', 'This Michi cannot check which models are ready', 409);
    return this.deps.readyModels(ownerUserId);
  }

  /** One Compare edit or replacement of the run at a time: each reads what the one before it wrote. */
  private serial<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.serials.get(runId) ?? Promise.resolve()).catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.serials.set(runId, tail);
    void tail.then(() => { if (this.serials.get(runId) === tail) this.serials.delete(runId); });
    return next;
  }

  pause(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    return this.command(ownerUserId, runId, (live) => live.pauseByUser());
  }

  resume(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    return this.command(ownerUserId, runId, (live) => live.resumeByUser());
  }

  /** Stop: a proposed run is cancelled (the card's Cancel), a running one stops its steps and ends. */
  async stop(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    if (run.status === 'proposed') {
      const at = this.now();
      run.status = 'cancelled';
      run.endedAt = at;
      delete run.state.startRequest;
      run.state = { ...run.state, phase: 'cancelled' };
      this.store.save(run, at);
      return this.commitStored(run);
    }
    return this.command(ownerUserId, runId, (live) => live.stop('Stopped'));
  }

  /** The plan card's Cancel: a proposed run is cancelled; one that started is left to Stop. */
  async cancel(ownerUserId: string, runId: string): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    if (run.status !== 'proposed') throw new ScriptWorkflowError('not_proposed', 'This workflow already started or ended', 409);
    return this.stop(ownerUserId, runId);
  }

  async retryStep(ownerUserId: string, runId: string, effectKey: string): Promise<WorkflowRunDtoV1> {
    return this.retryNow(await this.settledRun(ownerUserId, runId), effectKey, null);
  }

  /**
   * The step asked again: a new row under its next retry key, the log after
   * it parked, and the script replayed. `replace` (compareReplace) also puts
   * the run on a new plan, retires the step's branch thread so the new row
   * opens another, and says so in the run's log.
   */
  private retryNow(run: ScriptRunRecord, effectKey: string,
    replace: { plan: ScriptRunPlanV3; retire: string[]; log: string; label: { from: string; to: string } } | null): WorkflowRunDtoV1 {
    const runId = run.id;
    const key = effectKey.replace(/\|retry\d+$/, '');
    const count = run.state.stepRetries?.[key] ?? 0;
    const currentKey = currentKeyOf(run, key);
    const retryKey = `${key}|retry${count + 1}`;
    const reopened = run.endedAt !== null;
    const { result: _result, error: _error, changes: _changes, deliveredText: _delivery, saved: _saved, ...state } = run.state;
    const next: ScriptRunRecord = {
      ...run, status: 'running', endedAt: null,
      ...(replace ? { plan: replace.plan } : {}),
      state: {
        ...state, stepRetries: { ...state.stepRetries, [key]: count + 1 },
        ...(reopened ? { phase: 'running', pause: null, endGeneration: (state.endGeneration ?? 0) + 1 } : {}),
        ...(replace ? {
          retiredBranches: [...new Set([...(state.retiredBranches ?? []), ...replace.retire])],
          log: [...state.log, { at: this.now(), text: replace.log }].slice(-WORKFLOW_LIMITS.log),
        } : {}),
      },
    };
    let afterReopen: (() => void) | undefined;
    runInTransaction(() => {
      const effects = new EffectLog(runId, this.effects);
      const step = effects.get(currentKey);
      if (!step || isSyncEffect(step) || (effectKey !== key && effectKey !== currentKey)) throw NO_STEP();
      if (step.status !== 'failed' && step.status !== 'completed' && step.status !== 'cancelled') {
        throw new ScriptWorkflowError('refused', `This step is ${step.status}. Only completed, failed or cancelled steps can be retried`, 409);
      }
      // Preserve the deliveries leading up to this step. Later results stay cached by content.
      new EffectReplay(effects, step.seq > 0 ? step.seq - 1 : effects.deliveredSeq, true).parkRest();
      // Keep its turn, worktree and usage for trust, discard and budget accounting.
      effects.update(step, { result: undefined });
      effects.add({
        ...step, key: retryKey, status: 'pending', agentRunId: null, turnId: null,
        // Another model answers in a branch of its own, under its own name; a plain retry speaks again in the role's branch.
        ...(replace ? {
          threadNodeId: null,
          view: step.view && step.view.label === replace.label.from ? { ...step.view, label: replace.label.to } : step.view,
        } : {}),
        result: undefined, error: null, usage: null, startedAt: null, endedAt: null,
      });
      this.snapshots.remove(runId);
      // The end it reopens no longer wakes the caller; its next end owes a wake of its own.
      if (reopened) afterReopen = this.deps.endWake?.reopened(run);
      this.store.save(next, this.now());
    });
    // Once the reopen is committed: a wake of the old end whose turn was already starting is cancelled.
    afterReopen?.();
    for (const nodeId of replace?.retire ?? []) this.retired.add(nodeId);
    const live = this.attach(next);
    live.restartForRetry(next);
    return live.commitNow();
  }

  /** The script of a finished run that offers Save (U13): what POST /workflows/save writes; null for any other run. */
  savableScript(ownerUserId: string, runId: string, callerNodeId?: string): { name: string; script: string } | null {
    const run = this.store.get(ownerUserId, runId);
    if (!run || !this.allowsRecord(run) || !offersSave(run) || (callerNodeId !== undefined && run.callerNodeId !== callerNodeId)) return null;
    return { name: run.plan.meta.name, script: run.plan.script };
  }

  /** The run's script was saved as a template (and so trusted): its save row says where. */
  markSaved(ownerUserId: string, runId: string, source: 'repo' | 'personal'): WorkflowRunDtoV1 | null {
    const run = this.store.get(ownerUserId, runId);
    if (!run || !this.allowsRecord(run) || run.state.phase !== 'completed') return null;
    run.state = { ...run.state, saved: { source } };
    this.store.save(run, this.now());
    return this.commitStored(run);
  }

  /**
   * U12 after the end: the writing steps' worktrees applied into this
   * checkout in effect order, or discarded (P9's Apply and Discard, through
   * the end-of-run hooks); the summary becomes the card's Changes.
   */
  async changes(ownerUserId: string, runId: string, action: 'apply' | 'discard'): Promise<WorkflowRunDtoV1> {
    const run = this.ownedRun(ownerUserId, runId);
    const phase = run.state.phase;
    if (phase !== 'completed' && phase !== 'failed' && phase !== 'cancelled') {
      throw new ScriptWorkflowError('not_ended', 'Its changes can be applied or discarded once the workflow ends', 409);
    }
    const hook = action === 'apply' ? this.executors.apply : this.executors.discard;
    if (!hook) throw new ScriptWorkflowError('unavailable', 'This backend cannot apply worktree changes', 409);
    const changes = await hook({
      runId: run.id, ownerUserId: run.ownerUserId, workspaceId: run.workspaceId, callerNodeId: run.callerNodeId,
      status: phase, writingRuns: writingRunsOf(run, this.effects.list(run.id), action === 'apply' ? 'completed' : 'all'),
    });
    const current = this.ownedRun(ownerUserId, runId);
    if (current.status === 'running' || current.state.endGeneration !== run.state.endGeneration) {
      throw new ScriptWorkflowError('not_ended', 'This workflow reopened while its changes were being processed', 409);
    }
    if (changes) {
      current.state = { ...current.state, changes };
      this.store.save(current, this.now());
    }
    return this.commitStored(current);
  }

  private async command(ownerUserId: string, runId: string, fn: (live: LiveRun) => void | Promise<void>): Promise<WorkflowRunDtoV1> {
    this.ownedRun(ownerUserId, runId);
    const live = this.live.get(runId);
    if (!live) throw new ScriptWorkflowError('not_running', 'This workflow is not running', 409);
    await fn(live);
    return live.commitNow();
  }

  /** A watch node's Check now or Stop waiting (U5). */
  waitAction(ownerUserId: string, runId: string, action: WorkflowWaitAction, nodeId: string): Promise<WorkflowRunDtoV1> {
    return this.command(ownerUserId, runId, (live) => live.waitAction(action, nodeId));
  }

  /** A script run of the owner's, for the pane tools: its record, effects and card. */
  describe(ownerUserId: string, runId: string): { record: ScriptRunRecord; effects: EffectRow[]; run: WorkflowRunDtoV1 | null } | null {
    const live = this.live.get(runId);
    const run = live?.record ?? this.store.get(ownerUserId, runId);
    if (!run || run.ownerUserId !== ownerUserId) return null;
    const effects = live ? [...live.log.rows.values()] : this.effects.list(run.id);
    return { record: run, effects, run: this.deps.hub.get(ownerUserId, run.id) };
  }

  /** Owner-scoped eligibility for run routes and pane tools. */
  isScriptRun(ownerUserId: string, runId: string): boolean {
    const run = this.live.get(runId)?.record ?? this.store.get(ownerUserId, runId);
    return !!run && run.ownerUserId === ownerUserId && this.allowsRecord(run);
  }

  /**
   * Boot, before anything settles the hub's deferred Michi runs: every open
   * script run is back on the hub (so settleDeferred leaves it), and running
   * ones go on from their snapshot or log, or pause while Workflows is off.
   */
  resumeAtBoot(): void {
    for (const run of this.store.listOpen()) {
      try {
        if (run.status === 'proposed') {
          if (run.state.startRequest) {
            const turn = run.callerTurnId ? threadTurnReceipt(run.callerTurnId) : null;
            this.resolveStartRequest(run, turn?.nodeId === run.callerNodeId ? turn.status : null);
          } else {
            this.commitStored(run);
          }
          continue;
        }
        const live = this.attach(run);
        if (this.allowsRecord(run)) live.recover();
        else live.holdForFeature();
      } catch (error) {
        log.warn('chat', 'script workflow recovery failed', { runId: run.id, error: errorText(error) });
      }
    }
  }

  /** Settings › Agents › Use agents changed: runs pause while it is off and go on when it is back. */
  featureSwitched(): void {
    for (const live of this.live.values()) {
      if (this.allowsRecord(live.record)) live.releaseFeatureHold();
      else live.holdForFeature();
    }
  }

  /** Stops the sandbox worker (shutdown, tests). Runs stay as stored. */
  async close(): Promise<void> {
    for (const live of this.live.values()) live.detach();
    this.live.clear();
    await this.pool.close();
  }

  private attach(run: ScriptRunRecord): LiveRun {
    const existing = this.live.get(run.id);
    if (existing) return existing;
    for (const nodeId of run.state.retiredBranches ?? []) this.retired.add(nodeId);
    const live = new LiveRun(this, run, () => { this.live.delete(run.id); });
    this.live.set(run.id, live);
    return live;
  }

  /** A run nothing drives here (proposed, ended): its card from the stored record. */
  commitStored(run: ScriptRunRecord): WorkflowRunDtoV1 {
    const effects = run.status === 'proposed' ? [] : this.effects.list(run.id);
    const committed = commitRun(this.deps, run, effects, new Map(), usedTokensOf(effects));
    if (!committed) throw new Error('The run could not be tracked');
    return committed;
  }

  get executors(): WorkflowExecutors {
    return this.deps.executors ?? {};
  }
}

/** meta.agents in order, each as it resolved, named for the plan card. */
function planRoleViews(run: ScriptRunRecord, labels: RoleLabels | undefined): WorkflowScriptRoleViewV1[] {
  return Object.keys(run.plan.meta.agents ?? {}).flatMap((key): WorkflowScriptRoleViewV1[] => {
    const role = run.plan.roles[key];
    if (!role) return [];
    const { runtimeId } = role.profile;
    const providerId = role.profile.providerId ?? null;
    const modelId = role.profile.modelId ?? null;
    const named = labels?.(runtimeId, providerId, modelId) ?? { runtimeLabel: runtimeId, modelLabel: modelId ?? 'Default model' };
    return [{
      key, runtimeId, runtimeLabel: named.runtimeLabel, providerId, modelId, modelLabel: named.modelLabel, access: role.access, executor: role.executor,
      ...(role.executor === 'thread' ? { context: role.context } : {}),
      ...(run.plan.unavailable?.includes(key) ? { unavailable: true as const } : {}),
    }];
  });
}

/** The mode the run's branch threads ask by: the caller chat's, global setting first; null for a run with no thread role, or one that ended. */
function planPermission(deps: Pick<ScriptWorkflowServiceDeps, 'permissionOf'>, run: ScriptRunRecord, ended: boolean): WorkflowScriptPermissionV1 | null {
  if (ended || !deps.permissionOf || !Object.values(run.plan.roles).some((role) => role.executor === 'thread')) return null;
  try {
    const { mode, approveForMe } = deps.permissionOf(run.callerNodeId, run.ownerUserId);
    return { mode, ...(approveForMe ? { approveForMe: true } : {}) };
  } catch (error) {
    log.warn('chat', 'script workflow permission read failed', { runId: run.id, error: errorText(error) });
    return null;
  }
}

/** A role by name: one of meta.agents, or `template/role` of a template workflow() ran. */
function roleOf(run: ScriptRunRecord, name: string): ResolvedRole | null {
  const slash = name.indexOf('/');
  if (slash > 0) return run.state.nestedRoles[name.slice(0, slash)]?.[name.slice(slash + 1)] ?? null;
  return run.plan.roles[name] ?? null;
}

/**
 * The Agent Runs of the run's writing steps that worked in a worktree, in
 * the order their effects were asked. Apply takes only the steps that
 * completed: a step that failed, timed out or was stopped handed the script
 * nothing (it got null and went on without it), so its partial changes are
 * not merged with the rest; its worktree stays with its own Agent Run, and
 * the card's Discard removes it with the others.
 */
function writingRunsOf(run: ScriptRunRecord, rows: readonly EffectRow[], which: 'completed' | 'all'): Array<{ agentRunId: string; nodeId: string; key: string }> {
  return rows
    .filter((row) => {
      if (which === 'completed' && (row.status !== 'completed' || (run.state.stepRetries && row.seq < 0))) return false;
      // Each where it actually worked: the call's isolation within its role's.
      const role = row.kind === 'agent' && row.agentRunId ? roleOf(run, row.role ?? '') : null;
      return !!role && stepIsolation(role, record(row.input)?.isolation) === 'worktree';
    })
    .sort((a, b) => (a.view?.order ?? 0) - (b.view?.order ?? 0))
    .map((row) => ({ agentRunId: row.agentRunId!, nodeId: row.nodeId, key: row.key }));
}

function roleViews(run: ScriptRunRecord): Record<string, RoleView> {
  const out: Record<string, RoleView> = {};
  const add = (name: string, role: ResolvedRole) => {
    out[name] = { runtime: role.profile.runtimeId, ...(role.profile.modelId ? { model: role.profile.modelId } : {}) };
  };
  for (const [name, role] of Object.entries(run.plan.roles)) add(name, role);
  for (const [template, roles] of Object.entries(run.state.nestedRoles)) for (const [name, role] of Object.entries(roles)) add(`${template}/${name}`, role);
  return out;
}

/** The card last pushed per run, so pushing the same card again changes nothing. */
const lastCommitted = new Map<string, string>();

function usedTokensOf(effects: readonly EffectRow[]): number {
  return effects.reduce((total, row) => total + (row.usage?.totalTokens ?? 0), 0);
}

function offersSave(run: ScriptRunRecord): boolean {
  return run.state.phase === 'completed' && (!run.plan.recipe || run.plan.recipe.source === 'builtin');
}

/** Pushes the run's card to the hub; the same card twice changes nothing. */
function commitRun(deps: Pick<ScriptWorkflowServiceDeps, 'hub' | 'roleLabels' | 'permissionOf'>, run: ScriptRunRecord, effects: readonly EffectRow[],
  live: ReadonlyMap<string, WorkflowEffectProgress>, usedTokens: number): WorkflowRunDtoV1 | null {
  const { hub } = deps;
  const { state, plan } = run;
  const ended = state.phase === 'completed' || state.phase === 'failed' || state.phase === 'cancelled';
  const permission = planPermission(deps, run, ended);
  // During a retry the parked suffix belongs to the earlier execution. Show its
  // steps again as replay reaches them. Cancelled, undelivered steps remain actionable.
  const cardEffects = state.stepRetries ? effects.filter((row) => {
    const key = row.key.replace(/\|retry\d+$/, '');
    const retry = state.stepRetries?.[key];
    if (retry && row.key !== `${key}|retry${retry}`) return false;
    return row.seq > 0 || !isSettled(row) || row.status === 'cancelled';
  }) : effects;
  const patch = projectScriptRun({
    meta: plan.meta, script: plan.script, phase: state.phase,
    statusDetail: pauseDetail(run) ?? (ended ? state.error : undefined),
    effects: cardEffects, live, roles: roleViews(run), log: state.log, usedTokens, tokenLimit: state.limits.tokens,
    startedBy: state.startedBy, overrides: state.overrides, changes: state.changes,
    ...(offersSave(run) ? { save: {
      name: plan.meta.name,
      ...(readWorkflowTemplate({ workspaceDir: null, configDir: null }, 'builtin', plan.meta.name) ? { hides: 'builtin' as const } : {}),
      ...(state.saved ? { saved: state.saved } : {}),
    } } : {}),
    result: state.result, error: state.error, startedAt: run.startedAt ?? run.createdAt, ...(run.endedAt !== null ? { endedAt: run.endedAt } : {}),
    scriptPlan: scriptPlanView({
      phase: state.phase, started: run.startedAt !== null, planRevision: plan.planRevision, meta: plan.meta, script: plan.script,
      startRequested: !!state.startRequest,
      ...(plan.proposedScript !== undefined ? { proposedScript: plan.proposedScript } : {}),
      ...(plan.recipe ? { template: { name: plan.recipe.name, source: plan.recipe.source, trusted: plan.recipe.trusted === true } } : {}),
      ...(plan.needsStart ? { needsStart: plan.needsStart } : {}),
      // Named only while the plan card shows them: a running card commits often, and the names are read from disk.
      roles: planRoleViews(run, state.phase === 'proposed' ? deps.roleLabels : undefined),
      ...(permission ? { permission } : {}),
    }),
  });
  const serialized = JSON.stringify(patch);
  return hub.update({ ownerUserId: run.ownerUserId, workspaceId: run.workspaceId, nodeId: run.callerNodeId }, 'michi', run.nativeId, (current) => {
    if (current.revision > 0 && lastCommitted.get(run.id) === serialized) return current;
    const next = { ...current, ...patch, parentToolCallId: current.parentToolCallId };
    for (const key of ['statusDetail', 'usage', 'result', 'endedAt', 'limits', 'runtimes', 'overrides', 'changes', 'save', 'interrupted'] as const) {
      if (!(key in patch)) delete next[key];
    }
    lastCommitted.set(run.id, serialized);
    if (ended) lastCommitted.delete(run.id);
    return next;
  });
}

function pauseDetail(run: ScriptRunRecord): string | undefined {
  const pause = run.state.pause;
  if (!pause || run.state.phase !== 'paused') return undefined;
  if (pause.detail) return pause.detail;
  switch (pause.reason) {
    case 'user': return 'Paused';
    case 'budget': return 'Paused: the run reached its limit';
    case 'diverged': return 'Paused: this run took a different path than its log';
    case 'feature_off': return 'Paused: Use agents is off in Settings › Agents';
  }
}

interface AskedEffect {
  key: string;
  kind: GuestEffectKind;
  role: string;
  request: unknown;
  view: EffectView;
}

/**
 * The meta.uses an effect needs: gate() 'gate'; the question a loop asks
 * at its limit (request.loop) 'loop'; waitFor() 'waitFor' (the runner's
 * own timers, source 'timer', need none).
 */
function useOf(ask: AskedEffect): WorkflowScriptUse | null {
  const request = record(ask.request);
  if (ask.kind === 'gate') return typeof request?.loop === 'string' ? 'loop' : 'gate';
  if (ask.kind === 'wait') return request?.source === 'timer' ? null : 'waitFor';
  return null;
}

/** One running script: its VM, log, budget, steps in flight and card. */
class LiveRun {
  readonly log: EffectLog;
  finishing: Promise<void> | null = null;
  private session: VmSession | null = null;
  private replay: EffectReplay | null = null;
  private budget: ScriptBudget;
  private readonly inflight = new Map<string, AbortController>();
  private readonly progress = new Map<string, WorkflowEffectProgress>();
  /** Settled steps the guest has not been handed yet, oldest first. */
  private readonly ready: EffectRow[] = [];
  /** Steps asked while the run may not start anything (paused, at its limit). */
  private readonly held: EffectRow[] = [];
  /** Asks the runner refuses (an undeclared role, the agents limit), handed back as errors. */
  private readonly refusals: Array<{ key: string; message: string }> = [];
  /** Asks a diverged replay holds until the user answers. */
  private divergedAsks: AskedEffect[] = [];
  private idle = false;
  private ended = false;
  private diverged = false;
  private divergenceApproval: AbortController | null = null;
  private budgetAsked = false;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly throttle: SnapshotThrottle;
  private readonly approvalAborts = new Set<AbortController>();

  constructor(private readonly service: ScriptWorkflowService, public record: ScriptRunRecord, private readonly forget: () => void) {
    this.log = new EffectLog(record.id, service.effects);
    this.budget = new ScriptBudget(record.state.limits, record.startedAt ?? service.now());
    for (const row of this.log.rows.values()) {
      if (isSettled(row)) this.budget.record(row.key, row.usage?.totalTokens);
      // A VM restored from its snapshot does not ask again for what it was handed: count those here.
      if ((row.kind === 'agent' || row.kind === 'say') && !(row.status === 'pending' && /\|retry\d+$/.test(row.key))) this.budget.countAsked(row.key);
    }
    const every = service.deps.snapshotEvery;
    this.throttle = new SnapshotThrottle(every?.ms, every?.effects);
  }

  private get ref(): WorkflowRunRef {
    return {
      runId: this.record.id, ownerUserId: this.record.ownerUserId, workspaceId: this.record.workspaceId, callerNodeId: this.record.callerNodeId,
      nativeId: this.record.nativeId, callerTurnId: this.record.callerTurnId, callerMessageId: this.record.callerMessageId,
    };
  }

  private get hubOwner() {
    return { ownerUserId: this.record.ownerUserId, nativeId: this.record.nativeId };
  }

  // ---- Lifecycle ------------------------------------------------------------

  /** A new VM for the script: `through` 0 replays the whole log (empty for a fresh run). */
  begin(opts: { through: number; lenient: boolean }): void {
    this.openSession();
    this.replay = new EffectReplay(this.log, opts.through, opts.lenient);
    const { plan, state } = this.record;
    const roles = [...Object.keys(plan.meta.agents)];
    this.session!.send({
      type: 'create', runId: this.record.id, body: plan.body, args: plan.args,
      config: {
        roles, uses: [...(plan.meta.uses ?? [])], tokens: state.limits.tokens, stepRetries: state.stepRetries,
        // Each role as it resolves now, so a model swapped on the plan card is named as it is; the same on every replay of this plan.
        labels: Object.fromEntries(roles.flatMap((key) => (plan.roles[key] ? [[key, roleFullLabel(this.service.deps.roleLabels, plan.roles[key])]] : []))),
      },
      sync: this.log.syncValues(),
    });
    this.syncControls();
  }

  /**
   * After a restart (or when the sandbox worker died): the snapshot when
   * this build can restore it, else the log from the start. A pause for a
   * replay that went another way is found again by the replay; one at the
   * limit asks again while the run is still over it.
   */
  recover(): void {
    const snapshot = usableSnapshot(this.service.snapshots, this.record.id, runnerVersion());
    this.appendLog(snapshot ? 'Resumed after a restart, from where it was' : 'Resumed after a restart: replaying its log; no step runs twice');
    const pause = this.record.state.pause?.reason;
    if (pause === 'feature_off' || pause === 'diverged' || (pause === 'budget' && !this.budget.stop(this.service.now()))) {
      this.record.state = { ...this.record.state, phase: 'running', pause: null };
      this.save();
    }
    this.commitNow();
    if (!snapshot) {
      this.service.snapshots.remove(this.record.id);
      this.begin({ through: 0, lenient: false });
    } else {
      this.openSession();
      this.replay = new EffectReplay(this.log, snapshot.effectSeq, false);
      this.session!.send({ type: 'restore', runId: this.record.id, bytes: snapshot.bytes, sync: this.log.syncValues() });
      this.syncControls();
    }
    if (this.record.state.pause?.reason === 'budget') {
      const stop = this.budget.stop(this.service.now());
      if (stop) this.raiseBudget(stop);
    }
  }

  /** Edit and continue: the new script replays from the start; what it asks again comes from the log. */
  replaceScript(limits: BudgetLimits): void {
    this.closeSession();
    this.service.snapshots.remove(this.record.id);
    this.throttle.reset();
    this.idle = false;
    this.ready.length = 0;
    this.refusals.length = 0;
    this.divergedAsks = [];
    this.diverged = false;
    this.divergenceApproval?.abort();
    this.budget.limits = { ...limits, tokens: Math.max(limits.tokens ?? 0, this.record.state.limits.tokens ?? 0) || limits.tokens };
    this.record.state = { ...this.record.state, deliveredText: undefined, limits: this.budget.limits, log: this.record.state.log, logSeq: 0 };
    if (this.record.state.pause?.reason === 'diverged') this.record.state = { ...this.record.state, phase: 'running', pause: null };
    this.appendLog(`Script edited (version ${this.record.plan.scriptRevision + 1}): steps it asks again come from the log`);
    // Rows waiting to start start again only if the new script asks for them.
    for (const row of this.held.splice(0)) this.log.remove(row);
    this.save();
    this.begin({ through: 0, lenient: true });
  }

  restartForRetry(run: ScriptRunRecord): void {
    this.record = run;
    this.log.reload();
    this.throttle.reset();
    this.held.length = 0;
    this.divergedAsks = [];
    this.diverged = false;
    this.divergenceApproval?.abort();
    if (run.state.pause?.reason === 'diverged') {
      run.state = { ...run.state, phase: 'running', pause: null };
      this.save();
    }
    this.begin({ through: 0, lenient: true });
  }

  /** Paused because Workflows is off: nothing new starts and the controls refuse until it is back on. */
  holdForFeature(): void {
    if (this.ended) return;
    if (this.record.state.phase !== 'paused') {
      this.record.state = { ...this.record.state, phase: 'paused', pause: { reason: 'feature_off', at: this.service.now() } };
      this.save();
    }
    this.syncControls();
    this.commitNow();
  }

  releaseFeatureHold(): void {
    if (this.ended) return;
    if (this.record.state.pause?.reason === 'feature_off') {
      this.record.state = { ...this.record.state, phase: 'running', pause: null };
      this.save();
    }
    if (!this.session) return this.recover();
    if (this.mayStart()) this.startHeld();
    this.pump();
    this.syncControls();
    this.commitNow();
  }

  pauseByUser(): void {
    if (this.ended || this.record.state.phase === 'paused') return;
    this.record.state = { ...this.record.state, phase: 'paused', pause: { reason: 'user', at: this.service.now() } };
    this.appendLog('Paused: steps already running finish; nothing new starts');
    this.save();
    this.syncControls();
  }

  resumeByUser(): void {
    if (this.ended || this.record.state.pause?.reason !== 'user') {
      throw new ScriptWorkflowError('not_running', 'This workflow is not paused by you', 409);
    }
    this.record.state = { ...this.record.state, phase: 'running', pause: null };
    this.appendLog('Resumed');
    this.save();
    this.syncControls();
    this.startHeld();
    this.pump();
  }

  async stop(detail: string): Promise<void> {
    await this.finish('cancelled', { error: detail });
  }

  /**
   * The step the card's effect key names, stopped (ScriptWorkflowService.stopStep):
   * false when this run no longer drives its steps (it ended).
   */
  stopStep(effectKey: string): boolean {
    if (this.ended || this.finishing) return false;
    const row = currentRowOf(this.record, [...this.log.rows.values()], effectKey);
    if (!row) throw NO_STEP();
    if (isSettled(row)) throw settledRefusal(row.status);
    this.stopRow(row);
    return true;
  }

  /** Every unfinished agent() and say() step of a role, stopped. */
  stopRole(role: string): void {
    if (this.ended || this.finishing) return;
    for (const row of [...this.log.rows.values()]) {
      if (row.role === role && (row.kind === 'agent' || row.kind === 'say') && !isSettled(row)) this.stopRow(row);
    }
  }

  /**
   * A step stopped on purpose: its executor's cancellation runs (a say()'s
   * turn, an agent()'s Agent Run), and the step is cancelled now, with no
   * error; what the executor answers later is not used.
   */
  private stopRow(row: EffectRow): void {
    const abort = this.inflight.get(row.key);
    this.inflight.delete(row.key);
    abort?.abort();
    const held = this.held.indexOf(row);
    if (held >= 0) this.held.splice(held, 1);
    this.appendLog(`Stopped ${row.view?.label ?? (row.role || row.kind)}`);
    this.settleAs(row, 'cancelled', {});
  }

  /** Check now or Stop waiting on the waitFor() that `nodeId` shows, while it waits. */
  async waitAction(action: WorkflowWaitAction, nodeId: string): Promise<void> {
    const row = [...this.log.rows.values()].find((candidate) => candidate.kind === 'wait' && candidate.nodeId === nodeId
      && record(candidate.input)?.source !== 'timer' && !isSettled(candidate) && this.inflight.has(candidate.key));
    const executor = this.service.executors.wait;
    const notWaiting = () => new ScriptWorkflowError('not_waiting', 'This step is not waiting', 409);
    if (!row || !executor) throw notWaiting();
    if (action === 'stop_wait') {
      if (!executor.stop?.(this.ref, row.key)) throw notWaiting();
      return;
    }
    const checked = executor.checkNow ? await executor.checkNow(this.ref, row.key) : 'not_waiting';
    if (checked === 'not_waiting') throw notWaiting();
    if (checked === 'not_owner') throw new ScriptWorkflowError('not_owner', 'Another Michi process on this computer does the checking', 409);
  }

  /** Forgets the run without ending it (shutdown): its rows stay for the next process, and nothing more is written. */
  detach(): void {
    this.ended = true;
    this.closeSession();
    for (const abort of this.approvalAborts) abort.abort();
    if (this.commitTimer) clearTimeout(this.commitTimer);
  }

  private openSession(): void {
    this.closeSession();
    const session = this.service.pool.open(this.record.id, (event, crashed) => {
      // A VM this run replaced (edit and continue, a recovery) no longer speaks for it.
      if (this.session === session) this.onEvent(event, crashed);
    });
    this.session = session;
    this.idle = false;
    // A new VM asks again for what it waits on; results the old one never took answer from the log then.
    this.ready.length = 0;
    this.refusals.length = 0;
  }

  private closeSession(): void {
    this.session?.close();
    this.session = null;
  }

  // ---- Guest events ---------------------------------------------------------

  private onEvent(event: Exclude<WorkerEvent, { type: 'ready' }>, crashed?: boolean): void {
    if (this.ended) return;
    try {
      switch (event.type) {
        case 'effect': return this.onAsk({ key: event.key, kind: event.kind, role: event.role, request: event.request, view: event.view });
        case 'record': return this.onRecord(event.key, event.kind, event.value);
        case 'note': return this.onNote(event.kind, event.data);
        case 'cancel': return this.onCancel(event.keys);
        case 'idle':
          this.idle = true;
          return this.pump();
        case 'restored':
          for (const key of event.pending) this.onAskKey(key);
          this.idle = true;
          return this.pump();
        case 'snapshot':
          if (this.service.snapshots.save(this.record.id, { runnerVersion: runnerVersion(), effectSeq: event.seq, bytes: event.bytes, createdAt: this.service.now() })) {
            this.throttle.taken(this.service.now(), event.seq);
          }
          return;
        case 'done':
          // A step the user stopped, whose cancellation the script let through, cancels the run rather than failing it:
          // stopping is intentional, so the caller is not woken with an error.
          if (!event.ok && event.value === 'cancelled') void this.finish('cancelled', {});
          else void this.finish(event.ok ? 'completed' : 'failed', event.ok ? { result: event.value } : { error: String(event.value) });
          return;
        case 'failed':
          if (crashed) {
            // The worker went away, not the script: start the VM again from its snapshot or log.
            this.session = null;
            this.appendLog('The workflow sandbox restarted; going on from where it was');
            if (this.service.allowsRecord(this.record)) this.recover();
            else this.holdForFeature();
            return;
          }
          void this.finish('failed', { error: `The script stopped: ${event.error}` });
          return;
        case 'disposed':
          return;
      }
    } catch (error) {
      log.warn('chat', 'script workflow event failed', { runId: this.record.id, type: event.type, error: errorText(error) });
    }
  }

  /** A key the restored guest still waits on: in flight (re-attach), settled (handed back in turn) or lost. */
  private onAskKey(key: string): void {
    const row = this.log.get(key);
    if (!row) return;
    this.onAsk({ key, kind: row.kind as GuestEffectKind, role: row.role ?? '', request: row.input, view: row.view! });
  }

  private onAsk(ask: AskedEffect): void {
    const refusal = this.refusal(ask);
    if (refusal) {
      this.refusals.push({ key: ask.key, message: refusal });
      return;
    }
    if (this.diverged) {
      const row = this.log.get(ask.key);
      if (!row) { this.divergedAsks.push(ask); return; }
    }
    const outcome = this.replay!.ask(ask.key);
    switch (outcome) {
      case 'queued':
      case 'cached':
        return;
      case 'attach': {
        const row = this.log.get(ask.key)!;
        if (this.inflight.has(row.key) || this.held.includes(row)) return;
        if (row.status === 'pending') this.startOrHold(row);
        else this.run(row, { agentRunId: row.agentRunId, threadNodeId: row.threadNodeId, turnId: row.turnId, startedAt: row.startedAt });
        return;
      }
      case 'new':
        this.startOrHold(this.addRow(ask));
        this.scheduleCommit();
        return;
      case 'diverged':
        this.divergedAsks.push(ask);
        this.raiseDiverged(`It asks for a ${ask.kind}${ask.role ? ` of ${ask.role}` : ''} the log does not have; ${this.replay!.remaining} logged results are not used.`);
        return;
    }
  }

  private refusal(ask: AskedEffect): string | null {
    if (ask.kind === 'agent' || ask.kind === 'say') {
      if (ask.kind === 'agent' && !this.record.plan.usesAgentSteps && !this.record.state.calledAgent) {
        // Aliases, eval and nested scripts can ask for agent() even when the source scan didn't see it.
        if (!this.service.deps.allowsRun({ source: this.record.plan.recipe?.source ?? null, usesAgentSteps: true })) {
          return 'agent() needs Use agents on in Settings › Agents';
        }
        this.record.state = { ...this.record.state, calledAgent: true };
        this.save();
      }
      const role = this.roleFor(ask.role);
      if (!role) return ask.role ? `role "${ask.role}" is not in meta.agents` : 'This chat\'s runtime cannot run agent() without a role: name a role from meta.agents';
      if (ask.kind === 'say' && !ask.role) return 'say() needs a thread role';
      // A worktree rule's role keeps its worktree: the plan card and the delegation policy say so (meta only).
      const isolation = ask.kind === 'agent' ? stepIsolationRefusal(ask.role, role, record(ask.request)?.isolation) : null;
      if (isolation) return isolation;
      // A schema step only on a runtime whose structured result is verified (plan §8).
      const schema = record(ask.request)?.schema;
      const structured = schema !== undefined && schema !== null ? this.service.deps.structuredRefusal?.(role) ?? null : null;
      if (structured) return structured;
      if (!this.budget.admitAgent(ask.key)) return `This run reached its limit of ${this.budget.limits.agents} agents (meta.limits.agents)`;
    }
    // The prelude checks meta.uses too; this is the check a script cannot get around.
    const use = useOf(ask);
    if (use && !this.usesAt(ask.view).includes(use)) return `${use}() is not in meta.uses: add "${use}" to it`;
    return null;
  }

  /** meta.uses where the effect was asked: a nested workflow()'s own inside it, else the run's. */
  private usesAt(view: EffectView | null): readonly string[] {
    const nested = view?.scopes.find((scope) => scope.kind === 'workflow');
    if (!nested) return this.record.plan.meta.uses ?? [];
    const name = nested.name ?? nested.title?.replace(/^\//, '') ?? '';
    return this.record.state.nestedUses?.[name] ?? [];
  }

  private roleFor(name: string): ResolvedRole | null {
    return roleOf(this.record, name);
  }

  private addRow(ask: AskedEffect): EffectRow {
    const scopes = ask.view.scopes;
    return this.log.add({
      key: ask.key, kind: ask.kind as EffectKind, role: ask.role || null, phase: ask.view.phase, nodeId: ask.view.node,
      parentNodeId: scopes.length ? scopes[scopes.length - 1].id : null, status: 'pending', agentRunId: null, threadNodeId: null,
      turnId: null, input: ask.request, view: ask.view, error: null, usage: null, startedAt: null, endedAt: null,
    });
  }

  private onRecord(key: string, kind: 'now' | 'random', value: number): void {
    if (this.log.get(key)) return;
    const at = this.service.now();
    this.log.add({
      key, kind, role: null, phase: null, nodeId: '', parentNodeId: null, status: 'completed', agentRunId: null, threadNodeId: null, turnId: null,
      input: {}, view: null, result: value, error: null, usage: null, startedAt: at, endedAt: at,
    });
  }

  private onNote(kind: string, data: unknown): void {
    const note = record(data);
    if (kind === 'deliver' && typeof note?.text === 'string') {
      // Restoring a snapshot skips the call. Full replay repeats it and retains the first durable value.
      if (this.record.state.deliveredText === undefined) {
        this.record.state = { ...this.record.state, deliveredText: boundDeliveredText(note.text) };
        this.save();
      }
      return;
    }
    if (kind === 'phase' && typeof note?.title === 'string') {
      // Kept with the run: a VM restored from its snapshot does not say its phase again.
      this.record.state = { ...this.record.state, currentPhase: note.title };
      this.save();
      this.scheduleCommit();
      return;
    }
    if (kind === 'log' && typeof note?.text === 'string' && typeof note.seq === 'number') {
      if (note.seq <= this.record.state.logSeq) return;
      this.record.state = { ...this.record.state, logSeq: note.seq };
      this.appendLog(note.text.slice(0, WORKFLOW_LIMITS.line));
    }
  }

  private onCancel(keys: readonly string[]): void {
    for (const key of keys) {
      const row = this.log.get(key);
      if (!row || isSettled(row)) continue;
      const abort = this.inflight.get(key);
      if (abort) { abort.abort(); continue; }
      const held = this.held.indexOf(row);
      if (held >= 0) this.held.splice(held, 1);
      this.settle(row, { status: 'cancelled', error: 'cancelled' });
    }
  }

  // ---- Handing results back -------------------------------------------------

  /** The guest is idle: hand it one thing, or snapshot it while nothing is due. */
  private pump(): void {
    if (!this.idle || this.ended || !this.session || this.diverged || !this.service.allowsRecord(this.record)) return;
    const refusal = this.refusals.shift();
    if (refusal) return this.send(refusal.key, false, refusal.message, 0);
    const next = this.replay!.next();
    if (next.type === 'diverged') {
      this.raiseDiverged(`It did not ask for the ${next.expected.kind}${next.expected.role ? ` of ${next.expected.role}` : ''} its log has next; ${this.replay!.remaining} logged results are not used.`);
      return;
    }
    const row = next.type === 'deliver' ? next.row : this.takeReady();
    if (row) return this.deliver(row);
    this.maybeSnapshot();
    if (this.inflight.size === 0 && this.held.length === 0 && this.record.state.phase === 'running' && this.replay!.remaining === 0) {
      void this.finish('failed', { error: 'The script waits on nothing: no step is running and it has not returned' });
    }
  }

  /**
   * The oldest settled step this VM asked for. One it never asked (the old
   * script's, after an edit) is not handed over: it keeps its negative seq,
   * and answers from the log if the script asks for it later.
   */
  private takeReady(): EffectRow | undefined {
    const index = this.ready.findIndex((row) => this.replay!.hasAsked(row.key));
    return index >= 0 ? this.ready.splice(index, 1)[0] : undefined;
  }

  private deliver(row: EffectRow): void {
    const index = this.ready.indexOf(row);
    if (index >= 0) this.ready.splice(index, 1);
    this.log.delivered(row);
    const { ok, value, tokens } = deliveryOf(row);
    if (row.kind === 'workflow' && ok) this.registerNested(row);
    this.send(row.key, ok, value, tokens);
  }

  private send(key: string, ok: boolean, value: unknown, tokens: number): void {
    this.idle = false;
    this.session!.send({ type: 'settle', runId: this.record.id, key, ok, value, tokens });
  }

  private maybeSnapshot(): void {
    const seq = this.log.deliveredSeq;
    if (this.replay!.remaining > 0 || !this.throttle.due(this.service.now(), seq)) return;
    this.throttle.taken(this.service.now(), seq);
    this.session!.send({ type: 'snapshot', runId: this.record.id, seq });
  }

  // ---- Starting steps -------------------------------------------------------

  private mayStart(): boolean {
    return this.record.state.phase === 'running' && !this.diverged && this.service.allowsRecord(this.record);
  }

  private startOrHold(row: EffectRow): void {
    if (!this.mayStart()) {
      this.held.push(row);
      return;
    }
    const stop = this.finishesPastBudget(row) ? null : this.budget.stop(this.service.now());
    if (stop) {
      this.held.push(row);
      this.raiseBudget(stop);
      return;
    }
    this.run(row, null);
  }

  /**
   * The built-in Compare's synthesis starts past the run's token or time limit: the answers it
   * reads are already paid for, and holding it would hide them behind a pause (owner 2026-12-10).
   * The limit still holds every branch and retry before it.
   */
  private finishesPastBudget(row: EffectRow): boolean {
    const recipe = this.record.plan.recipe;
    return recipe?.source === 'builtin' && recipe.name === 'compare' && row.kind === 'say' && row.role === COMPARE_SYNTH;
  }

  private startHeld(): void {
    for (const row of this.held.splice(0)) this.startOrHold(row);
  }

  private run(row: EffectRow, attach: WorkflowEffectContext['attach']): void {
    const abort = new AbortController();
    this.inflight.set(row.key, abort);
    const at = this.service.now();
    this.log.update(row, { status: row.kind === 'gate' || row.kind === 'wait' ? 'waiting' : 'running', startedAt: row.startedAt ?? at });
    const ctx = this.contextFor(row, abort.signal, attach);
    let outcome: Promise<WorkflowEffectOutcome>;
    try {
      outcome = this.execute(row, ctx);
    } catch (error) {
      outcome = Promise.resolve({ status: 'failed', error: errorText(error) });
    }
    outcome.then(
      (result) => this.complete(row, abort, result),
      (error) => this.complete(row, abort, { status: abort.signal.aborted ? 'cancelled' : 'failed', error: abort.signal.aborted ? 'cancelled' : errorText(error) }),
    );
    this.scheduleCommit();
  }

  private contextFor(row: EffectRow, signal: AbortSignal, attach: WorkflowEffectContext['attach']): WorkflowEffectContext {
    return {
      run: this.ref, key: row.key, nodeId: row.nodeId, roleName: row.role ?? '', role: this.roleFor(row.role ?? '')!,
      phase: row.phase, label: row.view?.label ?? null, signal, attach,
      progress: (update) => this.onProgress(row, update),
    };
  }

  private execute(row: EffectRow, ctx: WorkflowEffectContext): Promise<WorkflowEffectOutcome> {
    const input = record(row.input) ?? {};
    const executors = this.service.executors;
    const missing = (what: string): Promise<WorkflowEffectOutcome> => Promise.resolve({ status: 'failed', error: `${what} are not available in this Michi yet` });
    switch (row.kind) {
      case 'agent':
        return executors.agent ? executors.agent.run(ctx, {
          prompt: String(input.prompt ?? ''), schema: input.schema ?? null,
          isolation: input.isolation === 'worktree' || input.isolation === 'none' ? input.isolation : null,
          timeoutMin: typeof input.timeoutMin === 'number' ? input.timeoutMin : null,
        }) : missing('Agent Run steps');
      case 'say':
        return executors.thread ? executors.thread.say(ctx, {
          prompt: String(input.prompt ?? ''), schema: input.schema ?? null, timeoutMin: typeof input.timeoutMin === 'number' ? input.timeoutMin : null,
        }) : missing('Branch thread steps');
      case 'gate':
        return this.gate(row, input, ctx.signal);
      case 'wait':
        if (input.source === 'timer') return this.timer(row, Number(input.ms) || 0, ctx.signal);
        return executors.wait ? executors.wait.wait(ctx, {
          source: input.source as 'cr' | 'pipeline' | 'time', query: input.query ?? null, timeoutMin: typeof input.timeoutMin === 'number' ? input.timeoutMin : null,
        }) : missing('External waits');
      case 'workflow':
        return this.template(String(input.name ?? ''));
      default:
        return Promise.resolve({ status: 'failed', error: `Unknown step ${row.kind}` });
    }
  }

  private onProgress(row: EffectRow, update: WorkflowEffectProgress): void {
    if (this.ended || isSettled(row)) return;
    const merged = { ...this.progress.get(row.key), ...update };
    this.progress.set(row.key, merged);
    const ids: Parameters<EffectLog['update']>[1] = {};
    if (update.agentRunId && update.agentRunId !== row.agentRunId) ids.agentRunId = update.agentRunId;
    if (update.threadNodeId && update.threadNodeId !== row.threadNodeId) ids.threadNodeId = update.threadNodeId;
    if (update.turnId && update.turnId !== row.turnId) ids.turnId = update.turnId;
    if (Object.keys(ids).length) this.log.update(row, ids);
    if (update.usage?.totalTokens !== undefined) this.budget.record(row.key, update.usage.totalTokens);
    this.scheduleCommit();
  }

  private complete(row: EffectRow, abort: AbortController, outcome: WorkflowEffectOutcome): void {
    if (this.inflight.get(row.key) !== abort) return;
    this.inflight.delete(row.key);
    if (this.ended) return;
    this.settle(row, outcome);
  }

  private settle(row: EffectRow, outcome: WorkflowEffectOutcome): void {
    this.settleAs(row, outcome.status, outcome.status === 'completed' ? { result: outcome.value ?? null } : { error: outcome.error }, outcome.usage);
  }

  private settleAs(row: EffectRow, status: EffectStatus, patch: EffectPatch, reported?: WorkflowUsage): void {
    const usage = reported ?? (this.progress.get(row.key)?.usage ?? null);
    this.progress.delete(row.key);
    this.log.update(row, { status, endedAt: this.service.now(), usage, ...patch });
    this.budget.record(row.key, usage?.totalTokens);
    this.ready.push(row);
    this.scheduleCommit();
    this.pump();
  }

  // ---- The runner's own steps -------------------------------------------------

  private async gate(row: EffectRow, input: Record<string, unknown>, signal: AbortSignal): Promise<WorkflowEffectOutcome> {
    const options = Array.isArray(input.options) ? input.options.map(String) : ['Continue'];
    const timeoutMs = typeof input.timeoutMin === 'number' && input.timeoutMin > 0 ? input.timeoutMin * 60_000 : null;
    const onTimeout = typeof input.onTimeout === 'string' ? input.onTimeout : null;
    const abort = new AbortController();
    signal.addEventListener('abort', () => abort.abort(), { once: true });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    if (timeoutMs !== null) {
      const left = Math.max(0, (row.startedAt ?? this.service.now()) + timeoutMs - this.service.now());
      timer = setTimeout(() => { timedOut = true; abort.abort(); }, left);
      timer.unref?.();
    }
    this.approvalAborts.add(abort);
    try {
      const choices = gateOptions(options);
      const answer = await askOnRun(this.service.deps.hub, this.hubOwner, {
        id: approvalId(this.record.id, row.key), kind: 'question', nodeId: row.nodeId, title: String(input.question ?? 'Continue?'), options: choices,
      }, abort.signal);
      if (timedOut) return onTimeout !== null ? { status: 'completed', value: onTimeout } : { status: 'completed', value: null };
      if (signal.aborted) return { status: 'cancelled', error: 'cancelled' };
      const chosen = choices.find((choice) => choice.optionId === answer);
      return chosen ? { status: 'completed', value: chosen.name } : { status: 'cancelled', error: 'The question lapsed' };
    } finally {
      if (timer) clearTimeout(timer);
      this.approvalAborts.delete(abort);
    }
  }

  private timer(row: EffectRow, ms: number, signal: AbortSignal): Promise<WorkflowEffectOutcome> {
    const left = Math.max(0, (row.startedAt ?? this.service.now()) + ms - this.service.now());
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ status: 'completed', value: true }), left);
      timer.unref?.();
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve({ status: 'cancelled', error: 'cancelled' }); }, { once: true });
    });
  }

  /** workflow(name): the template's body, roles and uses, checked like any script; its roles join the run's. */
  private async template(name: string): Promise<WorkflowEffectOutcome> {
    const source = this.service.executors.templates;
    if (!source) return { status: 'failed', error: 'workflow() needs the template library, which is not available in this Michi yet' };
    const found = await source.read(this.ref, name);
    if (!found) return { status: 'failed', error: `There is no workflow template "${name}"` };
    // A recipe that started without its plan card runs only the templates it was decided on, as they were then.
    const pins = this.record.plan.nestedPins;
    if (pins) {
      const recipe = this.record.plan.recipe?.name ?? this.record.plan.meta.name;
      if (!Object.hasOwn(pins, name)) {
        return { status: 'failed', error: `/${recipe} started without its plan card, and /${name} is not a workflow it names: run it from a plan card to use /${name}` };
      }
      if (!pins[name] || found.sha256 !== pins[name]) {
        return { status: 'failed', error: `/${name} changed after /${recipe} started without its plan card, so it does not run` };
      }
    }
    try {
      const compiled = await this.service.compile(this.record.ownerUserId, this.record.callerNodeId, found.source);
      const requirements = { source: found.librarySource ?? null, usesAgentSteps: usesAgentSteps(compiled.body, compiled.roles) };
      if (!this.service.deps.allowsRun(requirements)) return { status: 'failed', error: `The features needed by workflow "${name}" are off` };
      this.record.state = {
        ...this.record.state,
        nestedRequirements: { ...this.record.state.nestedRequirements, [name]: requirements },
        nestedRoles: { ...this.record.state.nestedRoles, [name]: compiled.roles },
        nestedUses: { ...this.record.state.nestedUses, [name]: [...(compiled.meta.uses ?? [])] },
      };
      this.save();
      return { status: 'completed', value: { body: compiled.body, roles: Object.keys(compiled.meta.agents), uses: compiled.meta.uses ?? [] } };
    } catch (error) {
      return { status: 'failed', error: `workflow "${name}" is not valid: ${errorText(error)}` };
    }
  }

  /** A replayed workflow() whose roles this process has not resolved: resolve them now. */
  private registerNested(row: EffectRow): void {
    const name = String(record(row.input)?.name ?? '');
    if (!name || this.record.state.nestedRoles[name]) return;
    log.warn('chat', 'script workflow replays a nested workflow without its roles', { runId: this.record.id, name });
  }

  // ---- Asking the user ------------------------------------------------------

  private raiseDiverged(detail: string): void {
    if (this.diverged) return;
    this.diverged = true;
    this.record.state = { ...this.record.state, phase: 'paused', pause: { reason: 'diverged', detail: 'Paused: this run took a different path than its log', at: this.service.now() } };
    this.appendLog(`The replay went another way: ${detail}`, 'warning');
    this.save();
    this.syncControls();
    this.commitNow();
    const abort = new AbortController();
    this.divergenceApproval = abort;
    this.approvalAborts.add(abort);
    void askOnRun(this.service.deps.hub, this.hubOwner, {
      id: approvalId(this.record.id, `diverged:${this.record.plan.scriptRevision}:${this.log.deliveredSeq}`), kind: 'diverged',
      title: 'This run took a different path than its log', detail, options: DIVERGED_OPTIONS.map((option) => ({ ...option })),
    }, abort.signal).then((answer) => {
      this.approvalAborts.delete(abort);
      if (this.divergenceApproval !== abort || abort.signal.aborted || this.ended || !this.diverged) return;
      this.divergenceApproval = null;
      if (answer === 'run_new') return this.acceptDivergence();
      if (answer === 'stop') return void this.finish('cancelled', { error: 'Stopped: the run took a different path than its log' });
    });
  }

  private acceptDivergence(): void {
    this.diverged = false;
    this.replay!.parkRest();
    this.record.state = { ...this.record.state, phase: 'running', pause: null };
    this.appendLog('Running the new steps');
    this.save();
    this.syncControls();
    const asks = this.divergedAsks;
    this.divergedAsks = [];
    for (const ask of asks) this.onAsk(ask);
    this.startHeld();
    this.commitNow();
    this.pump();
  }

  private raiseBudget(stop: BudgetStop): void {
    if (this.budgetAsked) return;
    this.budgetAsked = true;
    const text = budgetStopText(stop);
    this.record.state = { ...this.record.state, phase: 'paused', pause: { reason: 'budget', detail: `Paused: ${text.title.charAt(0).toLowerCase()}${text.title.slice(1)}`, at: this.service.now() } };
    this.appendLog(text.title, 'warning');
    this.save();
    this.syncControls();
    this.commitNow();
    const abort = new AbortController();
    this.approvalAborts.add(abort);
    void askOnRun(this.service.deps.hub, this.hubOwner, {
      id: approvalId(this.record.id, `budget:${stop.kind}:${stop.limit}`), kind: 'budget', title: text.title, detail: text.detail,
      options: BUDGET_OPTIONS.map((option) => ({ ...option })),
    }, abort.signal).then((answer) => {
      this.approvalAborts.delete(abort);
      this.budgetAsked = false;
      if (this.ended) return;
      if (answer === 'extend') {
        this.budget.extend(stop);
        this.record.state = { ...this.record.state, phase: 'running', pause: null, limits: this.budget.limits };
        this.appendLog('Limit raised by half; going on');
        this.save();
        this.syncControls();
        this.startHeld();
        this.commitNow();
        this.pump();
        return;
      }
      if (answer === 'stop') void this.finish('cancelled', { error: 'Stopped at its limit' });
    });
  }

  // ---- The end --------------------------------------------------------------

  private finish(phase: 'completed' | 'failed' | 'cancelled', outcome: { result?: unknown; error?: string }): Promise<void> {
    // Publish the promise before notifying hub subscribers of the terminal card.
    return this.finishing ??= Promise.resolve().then(() => this.finishOnce(phase, outcome));
  }

  private async finishOnce(phase: 'completed' | 'failed' | 'cancelled', outcome: { result?: unknown; error?: string }): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.closeSession();
    for (const abort of this.approvalAborts) abort.abort();
    for (const abort of this.inflight.values()) abort.abort();
    this.inflight.clear();
    const at = this.service.now();
    // Steps still in flight that the script did not wait for (or a stop) are cancelled.
    for (const row of this.log.rows.values()) {
      if (!isSettled(row)) this.log.update(row, { status: 'cancelled', endedAt: at, error: 'cancelled' });
    }
    this.service.snapshots.remove(this.record.id);
    this.record.status = rowStatus(phase);
    this.record.endedAt = at;
    this.record.state = {
      ...this.record.state, phase, pause: null,
      ...(outcome.result !== undefined ? { result: outcome.result } : {}),
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
    };
    // The end and the wake it owes the caller commit together: a crash after this cannot lose the wake.
    runInTransaction(() => {
      this.appendLog(phase === 'completed' ? 'Finished' : phase === 'failed' ? `Failed: ${outcome.error ?? ''}` : outcome.error ?? 'Stopped',
        phase === 'completed' ? 'success' : phase === 'failed' ? 'error' : 'warning');
      this.save();
      this.service.deps.endWake?.owe(this.record);
    });
    try {
      this.syncControls();
      this.commitNow();
      const apply = this.service.executors.apply;
      if (apply) {
        const writingRuns = writingRunsOf(this.record, [...this.log.rows.values()], 'completed');
        try {
          const changes = await apply({ ...this.ref, status: phase, writingRuns });
          if (changes) {
            this.record.state = { ...this.record.state, changes };
            this.save();
            this.commitNow();
          }
        } catch (error) {
          log.warn('chat', 'script workflow apply hook failed', { runId: this.record.id, error: errorText(error) });
        }
      }
    } catch (error) {
      // The card could not be tracked (commitNow): the end is stored, and the wake below still goes out.
      log.warn('chat', 'script workflow end not shown', { runId: this.record.id, error: errorText(error) });
    } finally {
      // Delivered after apply, so the wake names its Changes; also when the card could not be tracked.
      try { this.service.deps.endWake?.ready(this.record); } catch (error) {
        log.warn('chat', 'script workflow end wake not scheduled', { runId: this.record.id, error: errorText(error) });
      }
    }
    if (this.commitTimer) clearTimeout(this.commitTimer);
    this.forget();
  }

  // ---- Card and row ---------------------------------------------------------

  /** A line of the run's log, kept with the run at once: a restart before the next save would lose it (U14's recovery line too). */
  private appendLog(text: string, severity?: WorkflowLogEntry['severity']): void {
    const entry: WorkflowLogEntry = { at: this.service.now(), text, ...(severity ? { severity } : {}) };
    this.record.state = { ...this.record.state, log: [...this.record.state.log, entry].slice(-WORKFLOW_LIMITS.log) };
    this.save();
    this.scheduleCommit();
  }

  private save(): void {
    this.service.store.save(this.record, this.service.now());
  }

  private syncControls(): void {
    const enabled = this.service.allowsRecord(this.record);
    const { phase, pause } = this.record.state;
    const owner = this.record.ownerUserId;
    const controls = this.ended || !enabled ? {} : {
      stop: async () => { await this.service.stop(owner, this.record.id); },
      ...(phase === 'running' ? { pause: async () => { await this.service.pause(owner, this.record.id); } } : {}),
      ...(phase === 'paused' && pause?.reason === 'user' ? { resume: async () => { await this.service.resume(owner, this.record.id); } } : {}),
    };
    this.service.deps.hub.registerControls(owner, 'michi', this.record.nativeId, controls);
  }

  private scheduleCommit(): void {
    if (this.commitTimer || this.ended) return;
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      this.commitNow();
    }, 50);
    this.commitTimer.unref?.();
  }

  commitNow(): WorkflowRunDtoV1 {
    if (this.commitTimer) { clearTimeout(this.commitTimer); this.commitTimer = null; }
    const run = commitRun(this.service.deps, this.record, [...this.log.rows.values()], this.progress, this.budget.usedTokens);
    if (!run) throw new Error('The run could not be tracked');
    return run;
  }
}
