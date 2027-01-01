/**
 * Script workflows (Settings › Experimental › Workflows): a workflow
 * template is a JavaScript file whose `export const meta = {...}` is a plain
 * literal, read without running the script. The plan card, the recipe
 * direct-run check and role resolution look only at `meta`; the body runs in
 * the QuickJS sandbox and may call only the roles `meta.agents` declares.
 *
 * Templates live in three places, the first winning on a name clash:
 * `<workspace>/.michi/workflows/<name>.js` (repo), `MICHI_CONFIG_DIR/workflows/<name>.js`
 * (personal) and the templates Michi ships (builtin). A template runs without
 * a plan card only once the user trusted the file's current sha256; only the
 * UI (the UI-token guard, backend/src/routes/middleware/uiToken.ts) writes trust.
 */
import { isChatPermissionMode, type ChatPermissionMode } from './chatPermissions';
import type { RuntimeReasoning } from './reasoning';
import { clampText } from './text';

/** Where a template comes from, highest priority first. */
export const WORKFLOW_SCRIPT_SOURCES = ['repo', 'personal', 'builtin'] as const;
export type WorkflowScriptSource = typeof WORKFLOW_SCRIPT_SOURCES[number];

/** A script larger than this is refused before it is compiled. */
export const WORKFLOW_SCRIPT_MAX_BYTES = 64 * 1024;

/** A template's `meta.name` and file name; see isWorkflowScriptName. */
export const WORKFLOW_SCRIPT_NAME = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * A template's name, which is also its file name (`<name>.js`) and what `/name`
 * runs: lowercase letters, digits and '-', starting with a letter, 2-32
 * characters (the preset rule), so it is always one safe path segment.
 */
export function isWorkflowScriptName(value: unknown): value is string {
  return typeof value === 'string' && WORKFLOW_SCRIPT_NAME.test(value);
}

/**
 * One template of the library (GET /workflows): every source's file is listed,
 * a name a higher source also has marked `shadowedBy`.
 */
export interface WorkflowTemplateSummaryV1 {
  name: string;
  source: WorkflowScriptSource;
  /** Relative to its source directory: `<name>.js`. */
  relPath: string;
  /** Of the file's bytes as they are now. */
  sha256: string;
  bytes: number;
  description?: string;
  whenToUse?: string;
  /** The user trusted exactly these bytes (a recipe runs without a plan card only then). */
  trusted: boolean;
  /** The user's trust of this name, also when the file changed since (then `trusted` is false); DELETE /workflows/trust/:id revokes it. */
  trust?: { id: string; trustedAt: number };
  /** The higher source whose template of the same name `/name` runs instead. */
  shadowedBy?: WorkflowScriptSource;
  /** What Settings › Workflows draws, read from meta without running the script; absent when meta is not a plain literal. */
  shape?: WorkflowTemplateShapeV1;
}

/**
 * A template's steps as meta writes them: `meta.phases` titles with the
 * roles each names, the runtime meta gives each role, and `meta.uses`. How
 * many times a step fans out and where a loop goes back to live in the
 * body, so they are not here.
 */
export interface WorkflowTemplateShapeV1 {
  phases: Array<{ title: string; detail?: string; agents: string[] }>;
  /**
   * Role name → its runtime when meta writes one (absent: chosen when it
   * runs, by the delegation policy or the run's models), and `writes` when
   * meta gives it access 'write'.
   */
  roles: Record<string, { runtime?: string; writes?: true }>;
  uses: WorkflowScriptUse[];
  limits?: WorkflowScriptLimitsV1;
  /** meta.args names, in order. */
  args: string[];
}

/** GET /workflows/:source/:name: a template with its script. */
export interface WorkflowTemplateV1 extends WorkflowTemplateSummaryV1 {
  script: string;
}

/** read-only (the default) reads the workspace; write changes files, in a worktree unless isolation is none. */
export const WORKFLOW_ROLE_ACCESS = ['read-only', 'write'] as const;
export type WorkflowRoleAccess = typeof WORKFLOW_ROLE_ACCESS[number];

/** run (the default): an Agent Run. thread: a branch thread the user can open and keep talking in. */
export const WORKFLOW_ROLE_EXECUTORS = ['run', 'thread'] as const;
export type WorkflowRoleExecutor = typeof WORKFLOW_ROLE_EXECUTORS[number];

/** A thread role's start: fresh, or a fork of the chat that started the run. */
export const WORKFLOW_ROLE_CONTEXTS = ['fresh', 'fork'] as const;
export type WorkflowRoleContext = typeof WORKFLOW_ROLE_CONTEXTS[number];

/** A writing run defaults to a worktree. A thread can request a persistent conversation worktree, falling back to the shared checkout. */
export const WORKFLOW_ROLE_ISOLATION = ['worktree', 'none'] as const;
export type WorkflowRoleIsolation = typeof WORKFLOW_ROLE_ISOLATION[number];

/**
 * One entry of `meta.agents`. It names exactly one target: a delegation
 * policy rule (`taskClass`, as spawn_agent takes it), a policy profile
 * (`profile`), or a runtime and model written out (`runtime` with optional
 * provider, model, effort and tier). The rest says how the role works.
 */
export interface WorkflowRoleSpecV1 {
  taskClass?: string;
  profile?: string;
  runtime?: string;
  provider?: string;
  model?: string;
  effort?: RuntimeReasoning;
  /** A speed tier id (serviceTiers.ts), such as "ultrafast". */
  tier?: string;
  access?: WorkflowRoleAccess;
  executor?: WorkflowRoleExecutor;
  /** thread roles only. */
  context?: WorkflowRoleContext;
  isolation?: WorkflowRoleIsolation;
  /** An Agent Library definition whose instructions, tools and skills the role uses. */
  agent?: string;
}

/** Primitives a script declares before it may call them; the plan card and the direct-run check read them. */
export const WORKFLOW_SCRIPT_USES = ['loop', 'gate', 'waitFor'] as const;
export type WorkflowScriptUse = typeof WORKFLOW_SCRIPT_USES[number];

/** What waitFor can wait on in this version. */
export const WORKFLOW_WAIT_SOURCES = ['cr', 'pipeline', 'time'] as const;
export type WorkflowWaitSource = typeof WORKFLOW_WAIT_SOURCES[number];

/** Hard ceilings of one run. tokens counts while steps run; the run pauses at a safe point when it is reached. */
export interface WorkflowScriptLimitsV1 {
  tokens?: number;
  wallMin?: number;
  /** Agents the run may start, every step and retry counted. */
  agents?: number;
}

/**
 * One numbered step of the plan card, and the run card's stage of the same
 * number: `detail` is one plain sentence, `agents` the roles the step uses
 * (rendered as model buttons).
 */
export interface WorkflowScriptPhaseV1 {
  title: string;
  detail?: string;
  agents?: string[];
}

/**
 * A card a client draws instead of the generic plan and run cards, for a
 * template whose args it knows (`compare`: services/workflows/builtin/compare.ts).
 * A client that does not know it draws the generic ones.
 */
export const WORKFLOW_SCRIPT_CARDS = ['compare'] as const;
export type WorkflowScriptCard = typeof WORKFLOW_SCRIPT_CARDS[number];

/** A meta.args entry with a default: what the argument is, and the value a run without it gets. */
export interface WorkflowScriptArgV1 {
  about: string;
  default: string | number | boolean;
}

/** A template's `export const meta`: a plain literal (no calls, spreads or computed keys). */
export interface WorkflowScriptMetaV1 {
  /** What `/name` runs; the file is `<name>.js`. */
  name: string;
  description: string;
  /** When an agent should pick this template (list_workflows). */
  whenToUse?: string;
  /**
   * Argument name → what to pass, or {about, default}. A run without the
   * argument gets the default; a value given for a run overrides it (U19).
   */
  args?: Record<string, string | WorkflowScriptArgV1>;
  /** Role name → role. A call to a role not listed here fails. */
  agents: Record<string, WorkflowRoleSpecV1>;
  uses?: WorkflowScriptUse[];
  limits?: WorkflowScriptLimitsV1;
  phases: WorkflowScriptPhaseV1[];
  /** The card clients draw for its runs (WorkflowScriptPlanViewV1.card). */
  card?: WorkflowScriptCard;
}

/**
 * A field of a script that is wrong, and how to fix it; the same path/fix
 * form as preset and delegation policy problems. `path` names the field
 * (`meta.agents.codexRev.runtime`), or a line for a compile error (`script:12`).
 */
export interface WorkflowScriptProblem {
  path: string;
  message: string;
  fix: string;
}

/** One role of a proposed run as its plan card shows it: the model button of the steps that use it. */
export interface WorkflowScriptProposalRoleV1 {
  runtime: string;
  model?: string;
  access: WorkflowRoleAccess;
  executor: WorkflowRoleExecutor;
}

/**
 * propose_workflow's result, which the plan card renders from the tool
 * receipt (MultiModelReceipt's way): the run, its plan revision (a proposal
 * revised in place keeps its runId and counts up), and `meta.phases` as the
 * numbered steps with the roles each uses.
 */
export interface WorkflowScriptProposalV1 {
  status: "proposed";
  shape: "script";
  /** The workflow run id ("wfr_…"); inspect_pane takes it as workflowRunId. */
  runId: string;
  planRevision: number;
  name: string;
  description: string;
  phases: WorkflowScriptPhaseV1[];
  roles: Record<string, WorkflowScriptProposalRoleV1>;
  /** What the agent does next, in a sentence. */
  next: string;
}

// ---- The plan card's view of a script run (WorkflowRunDtoV1.scriptPlan) ----

/**
 * One `meta.agents` role as the plan card shows it: what the role resolved
 * to (resolveRole), named for people. `unavailable`: the runtime or model
 * cannot run now (design §9 case 6), so the card asks for another.
 * `context`: how a thread role's branch starts, as this run resolved it
 * (meta, then the run's own overrides); absent for an Agent Run role.
 */
export interface WorkflowScriptRoleViewV1 {
  key: string;
  runtimeId: string;
  runtimeLabel: string;
  providerId: string | null;
  modelId: string | null;
  modelLabel: string;
  access: WorkflowRoleAccess;
  executor: WorkflowRoleExecutor;
  context?: WorkflowRoleContext;
  unavailable?: true;
}

/**
 * The permission a run's branch threads ask by: that of the chat that started
 * the run as it runs now, the global setting first (its mode, and Approve for
 * me on top of Ask).
 */
export interface WorkflowScriptPermissionV1 {
  mode: ChatPermissionMode;
  approveForMe?: boolean;
}

/** The saved template a run comes from: where it lives and whether this version is trusted. */
export interface WorkflowScriptTemplateRefV1 {
  name: string;
  source: WorkflowScriptSource;
  trusted: boolean;
}

/**
 * A script run's plan, from proposal to Start: `meta.phases` as the numbered
 * steps, each role resolved, and the script while it waits for Start.
 * `proposedScript` is the script as the agent proposed it, present once
 * Michi edited `meta` for this run (U15), so View script can mark the lines
 * that changed. `needsStart` says why a saved recipe still waits for Start
 * (one of design §9's cases). The plan stays proposed while a requested
 * Start waits for its turn. It becomes started when execution begins, or
 * cancelled when cancelled or replaced before execution.
 */
export interface WorkflowScriptPlanViewV1 {
  phase: 'proposed' | 'started' | 'cancelled';
  /** The user pressed Start while the proposing turn was still writing the plan. */
  startRequested?: true;
  planRevision: number;
  phases: WorkflowScriptPhaseV1[];
  roles: WorkflowScriptRoleViewV1[];
  script?: string;
  proposedScript?: string;
  template?: WorkflowScriptTemplateRefV1;
  needsStart?: string;
  /** meta.card: the card to draw for this run, when the client knows it. */
  card?: WorkflowScriptCard;
  /** A run with thread roles, until it ends: what a branch it opens starts with (the card's permission line). */
  permission?: WorkflowScriptPermissionV1;
}

/**
 * What propose_workflow and run_workflow return to the agent (JSON first,
 * as the multi-model tools do): the run whose card the reply shows, and the
 * plan revision proposed. `workflow_started`: the script or template started
 * directly.
 */
export interface WorkflowScriptToolResult {
  status: 'workflow_proposed' | 'workflow_started';
  runId: string;
  revision: number;
}

/**
 * A script or template's result when it started directly
 * (design §9): the run, the plan revision it started, and how this run
 * differs from the recipe (U19), as the run card says it.
 */
export interface WorkflowScriptStartedV1 extends WorkflowScriptToolResult {
  status: 'workflow_started';
  name: string;
  overrides?: string[];
  /** What the agent does next, in a sentence. */
  next: string;
}

const VIEW_LIMITS = {
  phases: 20,
  roles: 20,
  agentsPerPhase: 12,
  label: 200,
  line: 400,
} as const;

const PLAN_PHASES = new Set(['proposed', 'started', 'cancelled']);
const ACCESS: ReadonlySet<string> = new Set(WORKFLOW_ROLE_ACCESS);
const EXECUTORS: ReadonlySet<string> = new Set(WORKFLOW_ROLE_EXECUTORS);
const CONTEXTS: ReadonlySet<string> = new Set(WORKFLOW_ROLE_CONTEXTS);
const SOURCES: ReadonlySet<string> = new Set(WORKFLOW_SCRIPT_SOURCES);
const CARDS: ReadonlySet<string> = new Set(WORKFLOW_SCRIPT_CARDS);

function rec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** An id-like string: non-empty, at most a label long. */
function idOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= VIEW_LIMITS.label ? value : undefined;
}

function scriptText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= WORKFLOW_SCRIPT_MAX_BYTES ? value : undefined;
}

function parsePhase(value: unknown): WorkflowScriptPhaseV1 | null {
  const raw = rec(value);
  const title = clampText(raw?.title, VIEW_LIMITS.label);
  if (!raw || !title) return null;
  const detail = clampText(raw.detail, VIEW_LIMITS.line);
  const agents = Array.isArray(raw.agents) ? [...new Set(raw.agents.flatMap((key) => idOf(key) ?? []))].slice(0, VIEW_LIMITS.agentsPerPhase) : [];
  return { title, ...(detail ? { detail } : {}), ...(agents.length > 0 ? { agents } : {}) };
}

function parseRole(value: unknown): WorkflowScriptRoleViewV1 | null {
  const raw = rec(value);
  const key = idOf(raw?.key);
  const runtimeId = idOf(raw?.runtimeId);
  if (!raw || !key || !runtimeId || !ACCESS.has(raw.access as string) || !EXECUTORS.has(raw.executor as string)) return null;
  return {
    key,
    runtimeId,
    runtimeLabel: clampText(raw.runtimeLabel, VIEW_LIMITS.label) ?? runtimeId,
    providerId: idOf(raw.providerId) ?? null,
    modelId: idOf(raw.modelId) ?? null,
    modelLabel: clampText(raw.modelLabel, VIEW_LIMITS.label) ?? 'Default model',
    access: raw.access as WorkflowRoleAccess,
    executor: raw.executor as WorkflowRoleExecutor,
    ...(raw.executor === 'thread' && CONTEXTS.has(raw.context as string) ? { context: raw.context as WorkflowRoleContext } : {}),
    ...(raw.unavailable === true ? { unavailable: true as const } : {}),
  };
}

function parsePermission(value: unknown): WorkflowScriptPermissionV1 | null {
  const raw = rec(value);
  if (!raw || !isChatPermissionMode(raw.mode)) return null;
  return { mode: raw.mode, ...(raw.approveForMe === true ? { approveForMe: true } : {}) };
}

/** Validate an untrusted plan view; null when unusable. Malformed phases and roles are dropped. */
export function parseWorkflowScriptPlanView(value: unknown): WorkflowScriptPlanViewV1 | null {
  const raw = rec(value);
  const planRevision = raw?.planRevision;
  if (!raw || !PLAN_PHASES.has(raw.phase as string) || !Number.isSafeInteger(planRevision) || (planRevision as number) < 1) return null;
  const phases = Array.isArray(raw.phases) ? raw.phases.flatMap((item) => parsePhase(item) ?? []).slice(0, VIEW_LIMITS.phases) : [];
  const seen = new Set<string>();
  const roles: WorkflowScriptRoleViewV1[] = [];
  for (const role of Array.isArray(raw.roles) ? raw.roles.flatMap((item) => parseRole(item) ?? []) : []) {
    if (seen.has(role.key) || roles.length >= VIEW_LIMITS.roles) continue;
    seen.add(role.key);
    roles.push(role);
  }
  const plan: WorkflowScriptPlanViewV1 = { phase: raw.phase as WorkflowScriptPlanViewV1['phase'], planRevision: planRevision as number, phases, roles };
  if (plan.phase === 'proposed' && raw.startRequested === true) plan.startRequested = true;
  const script = scriptText(raw.script);
  if (script) plan.script = script;
  const proposedScript = scriptText(raw.proposedScript);
  if (proposedScript) plan.proposedScript = proposedScript;
  const template = rec(raw.template);
  const templateName = idOf(template?.name);
  if (template && templateName && SOURCES.has(template.source as string) && typeof template.trusted === 'boolean') {
    plan.template = { name: templateName, source: template.source as WorkflowScriptSource, trusted: template.trusted };
  }
  const needsStart = clampText(raw.needsStart, VIEW_LIMITS.line);
  if (needsStart) plan.needsStart = needsStart;
  if (CARDS.has(raw.card as string)) plan.card = raw.card as WorkflowScriptCard;
  const permission = parsePermission(raw.permission);
  if (permission) plan.permission = permission;
  return plan;
}

/**
 * A propose_workflow or run_workflow result; null for anything else (a
 * legacy multi-model proposal included). Script-shaped Compare results
 * also name their run here, whether proposed or already started.
 */
export function parseWorkflowScriptToolResult(value: unknown): WorkflowScriptToolResult | null {
  const raw = rec(value);
  const runId = idOf(raw?.runId);
  if ((raw?.status === 'proposed' || raw?.status === 'started') && raw.shape === 'script' && runId?.startsWith('wfr_')) {
    const planRevision = raw.planRevision;
    if (!Number.isSafeInteger(planRevision) || (planRevision as number) < 1) return null;
    return { status: raw.status === 'started' ? 'workflow_started' : 'workflow_proposed', runId, revision: planRevision as number };
  }
  const revision = raw?.revision;
  if (!raw || (raw.status !== 'workflow_proposed' && raw.status !== 'workflow_started') || !runId?.startsWith('wfr_')) return null;
  if (!Number.isSafeInteger(revision) || (revision as number) < 1) return null;
  return { status: raw.status, runId, revision: revision as number };
}
