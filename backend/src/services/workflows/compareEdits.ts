/**
 * The compare card's edits of a compare.js run (builtin/compare.ts), as
 * service.ts compareEdit and compareReplace make them: which branches answer
 * (t1…t5, each fresh or a fork of the chat), and the model of each branch and
 * of the synthesis. A run's plan is read back from the run itself: its
 * args.branches and each role as it resolved, so an edit keeps what the card
 * does not show (a role's access, the run's limits).
 *
 * Picks are checked as propose_multi_model_plan checks them
 * (agents/multiModelTool.ts): each resolves against the ready models
 * (multiModel/readyModels.ts resolveReadyPick), no two branches answer with
 * the same model, and 1 to 5 branches answer; the synthesis may use any
 * ready model. Pure: the ready list comes in, errors go out as CompareEditError.
 */
import type { ReadyModelsDto, WorkflowRoleAccess, WorkflowRoleContext } from 'michi-shared';
import { MultiModelError } from '../../agents/multiModelTool';
import { listedPickEntries, resolveReadyPick } from '../multiModel/readyModels';
import { COMPARE_BRANCH_KEYS } from './builtin/compare';
import type { ResolvedRole } from './roles';
import type { ScriptRunRecord } from './store';

/** A model the card picked: a ready runtime, and its provider and model (their defaults when absent). */
export interface ComparePick {
  runtimeId: string;
  providerId?: string | null;
  modelId?: string | null;
}

export type CompareEditOp =
  | { op: 'add'; pick: ComparePick }
  | { op: 'remove'; key: string }
  | { op: 'replace'; key: string; pick: ComparePick }
  | { op: 'context'; key: string; context: WorkflowRoleContext };

/** One role of the run: its model, and the access it resolved to. */
export interface CompareRole {
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
  reasoning: string | null;
  access: WorkflowRoleAccess;
}

/** A compare.js run's branches in their order, and the roles of the branches and of synth. */
export interface ComparePlan {
  branches: Array<{ key: string; context: WorkflowRoleContext }>;
  roles: Record<string, CompareRole>;
}

export type CompareEditCode = 'invalid' | 'limit' | 'duplicate_model' | 'model_unavailable';

export class CompareEditError extends Error {
  constructor(readonly code: CompareEditCode, message: string, readonly status: 400 | 409) {
    super(message);
  }
}

export const COMPARE_SYNTH = 'synth';

const DEFAULT_ACCESS: WorkflowRoleAccess = 'read-only';

function roleOf(role: ResolvedRole): CompareRole {
  const { profile } = role;
  return {
    runtimeId: profile.runtimeId, providerId: profile.providerId ?? null, modelId: profile.modelId ?? null,
    reasoning: profile.reasoning ?? null, access: role.access,
  };
}

/** Whether the run is the built-in compare.js: the card these edits are for. */
export function isCompareRun(run: ScriptRunRecord): boolean {
  return run.plan.recipe?.source === 'builtin' && run.plan.recipe.name === 'compare' && run.plan.meta.card === 'compare';
}

/** The plan a compare.js run has now: args.branches with each one's context as it resolved, and every role's model. */
export function comparePlanOf(run: ScriptRunRecord): ComparePlan | null {
  if (!isCompareRun(run)) return null;
  const given = Array.isArray(run.plan.args.branches) ? run.plan.args.branches : [];
  const branches: ComparePlan['branches'] = [];
  const roles: ComparePlan['roles'] = {};
  for (const item of given) {
    const key = item && typeof item === 'object' ? (item as Record<string, unknown>).key : undefined;
    const role = typeof key === 'string' ? run.plan.roles[key] : undefined;
    if (typeof key !== 'string' || !role) return null;
    branches.push({ key, context: role.context });
    roles[key] = roleOf(role);
  }
  const synth = run.plan.roles[COMPARE_SYNTH];
  if (!synth || branches.length === 0) return null;
  roles[COMPARE_SYNTH] = roleOf(synth);
  return { branches, roles };
}

function sameModel(a: Pick<CompareRole, 'runtimeId' | 'providerId' | 'modelId'>, b: Pick<CompareRole, 'runtimeId' | 'providerId' | 'modelId'>): boolean {
  return a.runtimeId === b.runtimeId && a.providerId === b.providerId && a.modelId === b.modelId;
}

/** A pick resolved against the ready list, as propose_multi_model_plan resolves a thread's; its label for messages. */
export function resolveComparePick(ready: ReadyModelsDto, pick: ComparePick): { role: CompareRole; label: string } {
  try {
    const choice = resolveReadyPick(listedPickEntries(ready), {
      runtimeId: pick.runtimeId, providerId: pick.providerId ?? null, modelId: pick.modelId ?? null, reasoning: null,
    });
    return {
      role: { runtimeId: choice.runtimeId, providerId: choice.providerId, modelId: choice.modelId, reasoning: choice.reasoning, access: DEFAULT_ACCESS },
      label: `${choice.runtimeLabel} · ${choice.modelLabel}`,
    };
  } catch (error) {
    if (error instanceof MultiModelError) throw new CompareEditError('model_unavailable', error.message, 409);
    throw error;
  }
}

/** A role's model as the ready list names it, its ids when the list does not have it: what "the same model" compares. */
function normalized(ready: ReadyModelsDto, role: CompareRole): CompareRole {
  try {
    return { ...role, ...resolveComparePick(ready, role).role, access: role.access, reasoning: role.reasoning };
  } catch {
    return role;
  }
}

function branchIndex(plan: ComparePlan, key: string): number {
  const index = plan.branches.findIndex((branch) => branch.key === key);
  if (index < 0) throw new CompareEditError('invalid', `This Compare has no branch "${key}"; its branches: ${plan.branches.map((branch) => branch.key).join(', ')}`, 400);
  return index;
}

/** The branch `key` would answer with `role`: refused when another branch already answers with that model. */
export function checkDistinct(plan: ComparePlan, ready: ReadyModelsDto, key: string, picked: { role: CompareRole; label: string }): void {
  const other = plan.branches.find((branch) => branch.key !== key && sameModel(normalized(ready, plan.roles[branch.key]), picked.role));
  if (other) throw new CompareEditError('duplicate_model', `${picked.label} already answers in this Compare (${other.key}); each branch needs a different model`, 409);
}

/** The plan after one edit of the card; the plan given is not changed. */
export function applyCompareEdit(plan: ComparePlan, op: CompareEditOp, ready: ReadyModelsDto): ComparePlan {
  const branches = plan.branches.map((branch) => ({ ...branch }));
  const roles = { ...plan.roles };
  switch (op.op) {
    case 'add': {
      const key = COMPARE_BRANCH_KEYS.find((candidate) => !branches.some((branch) => branch.key === candidate));
      if (!key) throw new CompareEditError('limit', `A Compare asks at most ${COMPARE_BRANCH_KEYS.length} models`, 409);
      const picked = resolveComparePick(ready, op.pick);
      checkDistinct(plan, ready, key, picked);
      branches.push({ key, context: 'fresh' });
      roles[key] = picked.role;
      break;
    }
    case 'remove': {
      const index = branchIndex(plan, op.key);
      if (branches.length === 1) throw new CompareEditError('limit', 'A Compare needs at least one model to answer', 409);
      branches.splice(index, 1);
      delete roles[op.key];
      break;
    }
    case 'replace': {
      const picked = resolveComparePick(ready, op.pick);
      if (op.key !== COMPARE_SYNTH) {
        branchIndex(plan, op.key);
        checkDistinct(plan, ready, op.key, picked);
      }
      // Another model: the effort the old one had is not carried over; the role keeps its access.
      roles[op.key] = { ...picked.role, access: plan.roles[op.key].access };
      break;
    }
    case 'context': {
      if (op.key === COMPARE_SYNTH) throw new CompareEditError('invalid', 'The synthesis always starts fresh: only a branch can start as a fork of this chat', 400);
      branches[branchIndex(plan, op.key)].context = op.context;
      break;
    }
  }
  return { branches, roles };
}

/** run_workflow's `agents` entry that puts a role on its model and access. */
export function compareRoleOverride(role: CompareRole): Record<string, string> {
  return {
    runtime: role.runtimeId,
    ...(role.providerId ? { provider: role.providerId } : {}),
    ...(role.modelId ? { model: role.modelId } : {}),
    ...(role.reasoning ? { effort: role.reasoning } : {}),
    access: role.access,
  };
}

/** The args and `agents` that run compare.js as this plan: what runTemplate would have been given for it. */
export function compareRunInput(run: ScriptRunRecord, plan: ComparePlan): { args: Record<string, unknown>; agents: Record<string, Record<string, string>> } {
  return {
    args: { ...run.plan.args, branches: plan.branches.map(({ key, context }) => ({ key, context })) },
    agents: Object.fromEntries([...plan.branches.map(({ key }) => key), COMPARE_SYNTH].map((key) => [key, compareRoleOverride(plan.roles[key])])),
  };
}
