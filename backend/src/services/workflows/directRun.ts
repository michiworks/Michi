/**
 * Design §9, as the owner changed it on 2026-12-21: whether a workflow an
 * agent proposes or runs starts at once or waits for Start on its plan card
 * (needsStart says why), and how a recipe run differs from the recipe (U19).
 * propose_workflow, run_workflow, `/name` and /compare all decide here.
 *
 * It starts at once unless one of these holds:
 *
 * 1. approval is required (Settings › Agents › Ask before
 *    multi-step work, or the chat is in Ask mode): then the rules before
 *    2026-12-21 apply, so a script that is no saved recipe and a built-in
 *    recipe wait, and only a recipe the user trusted starts at once;
 * 2. a repo template (.michi/workflows, a file that came with the repo) is
 *    not the version the user trusted, or a template it runs with
 *    workflow() is such a file (or is not there, or is named only when it
 *    runs); with approval required, any untrusted or built-in one counts;
 * 3. the turn read outside content (turnTrust.ts), or the user did not ask
 *    for it themselves: a check-in, a turn Michi started on its own, a
 *    message from another thread, or a turn Michi cannot identify;
 * 4. a recipe run asks for more than the recipe: a reading role that
 *    writes, a writing role with fewer bounds, a thread role that forks this
 *    chat where the recipe starts it fresh, a role or primitive the recipe
 *    lacks, or a higher limit;
 * 5. a model this run uses cannot run now (the card asks for another).
 *
 * Everything here reads the recipe's and this run's meta and resolved
 * roles, and the templates the caller found its workflow() calls name;
 * nothing is read from disk or the database.
 */
import type { WorkflowScriptMetaV1, WorkflowScriptSource, WorkflowScriptUse } from 'michi-shared';
import type { ResolvedRole } from './roles';

/** Who the turn that asked for the run came from (case 4); `typed`: the `/name` the user ran with its message. */
export type WorkflowTurnOrigin =
  | { kind: 'user'; typed: string | null }
  | { kind: 'untrusted' | 'checkin' | 'background' | 'thread' | 'unknown' };

/** A recipe as its file has it, or as this run has it: meta and each meta.agents role resolved. */
export interface RecipeVersion {
  meta: WorkflowScriptMetaV1;
  roles: Readonly<Record<string, ResolvedRole>>;
}

/** A template the script runs with workflow(name), as the library has it now; null when no source has it. */
export interface NestedTemplate {
  name: string;
  found: { source: WorkflowScriptSource; trusted: boolean; changed?: boolean } | null;
}

export interface DirectRunInput {
  /** The saved template; null for a script that is not one (case 1). */
  recipe: { name: string; source: WorkflowScriptSource; trusted: boolean; changed?: boolean } | null;
  /** The templates its workflow() calls name (scriptMeta.ts workflowCalls); `dynamic`: it runs one by a name read only when it runs. */
  nested?: { templates: readonly NestedTemplate[]; dynamic: boolean };
  origin: WorkflowTurnOrigin;
  /** Case 1: the setting is on or the chat is in Ask mode; the rules before 2026-12-21 apply. */
  requireApproval: boolean;
  /** Which of the two requires it, for the card's reason. */
  approvalReason?: 'ask' | 'setting';
  saved: RecipeVersion;
  run: RecipeVersion & { args: Readonly<Record<string, unknown>> };
  /** Roles of meta.agents whose runtime or model cannot run now (case 6). */
  unavailable: readonly string[];
  /** A role's model as people name it, such as "GPT-6.1" or "Kiro". */
  label: (role: ResolvedRole) => string;
}

export type DirectRunDecision =
  | { direct: true; overrides: string[] }
  | { direct: false; overrides: string[]; needsStart?: string };

const ORIGIN_WHY: Record<Exclude<WorkflowTurnOrigin['kind'], 'user'>, string> = {
  untrusted: 'This turn read outside content (a web page, a command\'s output or another tool\'s result), so the workflow waits for Start.',
  checkin: 'A check-in asked for this, so the workflow waits for Start.',
  background: 'Michi started this turn on its own, so the workflow waits for Start.',
  thread: 'This came from another thread, so the workflow waits for Start.',
  unknown: 'Michi could not tell who asked for this, so the workflow waits for Start.',
};

const APPROVAL_WHY: Record<NonNullable<DirectRunInput['approvalReason']>, string> = {
  ask: 'This chat is in Ask mode, so the workflow waits for Start.',
  setting: 'Settings › Agents › Ask before multi-step work is on, so the workflow waits for Start.',
};

function tokensText(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

const LIMIT_NOUN = { tokens: 'tokens', wallMin: 'minutes', agents: 'agents' } as const;
const LIMIT_KEYS = ['tokens', 'wallMin', 'agents'] as const;

function limitText(key: typeof LIMIT_KEYS[number], value: number): string {
  return `${key === 'tokens' ? tokensText(value) : value} ${LIMIT_NOUN[key]}`;
}

function valueText(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

function sameModel(a: ResolvedRole, b: ResolvedRole): boolean {
  return a.profile.runtimeId === b.profile.runtimeId && (a.profile.providerId ?? null) === (b.profile.providerId ?? null)
    && (a.profile.modelId ?? null) === (b.profile.modelId ?? null) && (a.profile.reasoning ?? null) === (b.profile.reasoning ?? null)
    && (a.profile.serviceTier ?? null) === (b.profile.serviceTier ?? null);
}

/** A role's label for the models line; with its effort when the label alone does not tell the two apart. */
function modelLabels(from: ResolvedRole, to: ResolvedRole, label: DirectRunInput['label']): [string, string] {
  const a = label(from);
  const b = label(to);
  if (a !== b) return [a, b];
  const detail = (role: ResolvedRole) => [role.profile.reasoning, role.profile.serviceTier].filter(Boolean).join(' ');
  return [`${a}${detail(from) ? ` ${detail(from)}` : ''}`, `${b}${detail(to) ? ` ${detail(to)}` : ''}`];
}

/** A thread role started in another context than the recipe's; a run role has none. */
function changesContext(before: ResolvedRole, after: ResolvedRole): boolean {
  return before.executor === 'thread' && after.executor === 'thread' && before.context !== after.context;
}

function argDefault(spec: NonNullable<WorkflowScriptMetaV1['args']>[string] | undefined): { value: string | number | boolean } | null {
  return spec && typeof spec === 'object' ? { value: spec.default } : null;
}

/**
 * How this run differs from the recipe, one line each, as the run card's
 * notice says it (U19): the models it swapped, a thread role started in
 * another context (fork or fresh), a writing role kept to reading, the
 * limits it set, and arguments given other than their defaults.
 */
export function recipeOverrides(saved: RecipeVersion, run: DirectRunInput['run'], label: DirectRunInput['label']): string[] {
  const lines: string[] = [];
  const from: string[] = [];
  const to: string[] = [];
  for (const [name, before] of Object.entries(saved.roles)) {
    const after = run.roles[name];
    if (!after || sameModel(before, after)) continue;
    const [a, b] = modelLabels(before, after, label);
    from.push(a);
    to.push(b);
  }
  if (to.length > 0) lines.push(`This run uses ${to.join(', ')} instead of ${from.join(', ')}`);
  for (const [name, before] of Object.entries(saved.roles)) {
    if (before.access === 'write' && run.roles[name]?.access === 'read-only') lines.push(`This run keeps ${name} to reading instead of writing files`);
  }
  for (const [name, before] of Object.entries(saved.roles)) {
    const after = run.roles[name];
    if (!after || !changesContext(before, after)) continue;
    lines.push(after.context === 'fork'
      ? `This run starts ${name} as a fork of this chat's conversation instead of fresh`
      : `This run starts ${name} fresh instead of as a fork of this chat's conversation`);
  }
  for (const key of LIMIT_KEYS) {
    const before = saved.meta.limits?.[key];
    const after = run.meta.limits?.[key];
    if (after === undefined || after === before) continue;
    lines.push(before === undefined
      ? `This run allows up to ${limitText(key, after)}; the recipe sets no limit`
      : `This run allows up to ${limitText(key, after)} instead of ${limitText(key, before)}`);
  }
  for (const [name, spec] of Object.entries(saved.meta.args ?? {})) {
    const fallback = argDefault(spec);
    if (!fallback || !(name in run.args) || run.args[name] === fallback.value) continue;
    lines.push(`This run sets ${name} to ${valueText(run.args[name])} instead of ${valueText(fallback.value)}`);
  }
  return lines;
}

/** What this run may do that the recipe may not (case 5), one phrase each; empty when nothing. */
export function recipeEscalations(saved: RecipeVersion, run: RecipeVersion): string[] {
  const out: string[] = [];
  for (const [name, after] of Object.entries(run.roles)) {
    const before = saved.roles[name];
    if (!before) {
      out.push(`role ${name} is not in the recipe`);
      continue;
    }
    // A fork shares the caller's conversation, which a fresh thread does not see.
    if (changesContext(before, after) && after.context === 'fork') out.push(`${name} forks this chat's conversation`);
    if (after.access !== 'write') continue;
    if (before.access !== 'write') out.push(`${name} writes files`);
    else if (before.isolation === 'worktree' && after.isolation !== 'worktree') out.push(`${name} writes in this checkout instead of a worktree`);
    else if (before.source?.taskClass && after.source?.taskClass !== before.source.taskClass) out.push(`${name} writes outside the "${before.source.taskClass}" rule of your delegation policy`);
  }
  const uses = new Set<WorkflowScriptUse>(saved.meta.uses ?? []);
  for (const use of run.meta.uses ?? []) if (!uses.has(use)) out.push(`it uses ${use}`);
  for (const key of LIMIT_KEYS) {
    const before = saved.meta.limits?.[key];
    const after = run.meta.limits?.[key];
    if (before === undefined || (after !== undefined && after <= before)) continue;
    out.push(after === undefined ? `no ${LIMIT_NOUN[key]} limit instead of ${limitText(key, before)}` : `${limitText(key, after)} instead of ${limitText(key, before)}`);
  }
  return out;
}

/** Why a template the recipe runs with workflow() keeps the plan card (case 3); null when each is trusted as it is. */
function nestedWhy(recipe: string, nested: DirectRunInput['nested'], requireApproval: boolean): string | null {
  if (!nested) return null;
  if (nested.dynamic) return `${recipe} runs a workflow whose name is known only when it runs, so it waits for Start.`;
  for (const { name, found } of nested.templates) {
    if (!found) return `${recipe} runs /${name}, which is not one of your workflows, so it waits for Start.`;
    if (requireApproval && found.source === 'builtin') return `${recipe} runs built-in /${name}, whose models you have not picked, so it waits for Start.`;
    if (!found.trusted && (requireApproval || found.source === 'repo')) {
      return found.changed
        ? `${recipe} runs /${name}, which changed since you trusted it, so it waits for Start. Review the change in Settings › Skills.`
        : `${recipe} runs /${name}, which is not trusted yet, so it waits for Start. Trust it in Settings › Skills to run ${recipe} straight away.`;
    }
  }
  return null;
}

/** Design §9: run now, or the plan card with why; the overrides go on the run card either way. */
export function directRunDecision(input: DirectRunInput): DirectRunDecision {
  const overrides = input.recipe ? recipeOverrides(input.saved, input.run, input.label) : [];
  const card = (needsStart?: string): DirectRunDecision => ({ direct: false, overrides, ...(needsStart ? { needsStart } : {}) });
  const { recipe, origin, requireApproval } = input;
  if (!recipe && requireApproval) return card(APPROVAL_WHY[input.approvalReason ?? 'setting']);
  if (requireApproval && recipe?.source === 'builtin') {
    return card(`Built-in /${recipe.name} waits for Start: pick its models here. Save the run as your own workflow to start it at once next time.`);
  }
  if (recipe && !recipe.trusted && (requireApproval || recipe.source === 'repo')) {
    return card(recipe.changed
      ? `/${recipe.name} changed since you trusted it, so it waits for Start. Review the change in Settings › Skills.`
      : `/${recipe.name} is not trusted yet, so it waits for Start. Trust it in Settings › Skills to run it straight away.`);
  }
  const nested = nestedWhy(recipe ? `/${recipe.name}` : 'This workflow', input.nested, requireApproval);
  if (nested) return card(nested);
  if (origin.kind !== 'user') return card(ORIGIN_WHY[origin.kind]);
  const more = recipe ? recipeEscalations(input.saved, input.run) : [];
  if (recipe && more.length > 0) return card(`This run asks for more than /${recipe.name} allows (${more.join('; ')}), so it waits for Start.`);
  // The card's own line names the models that cannot run.
  if (input.unavailable.length > 0) return card();
  return { direct: true, overrides };
}
