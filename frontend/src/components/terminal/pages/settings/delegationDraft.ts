import {
  DELEGATION_LIMITS, PROFILE_NAME, TASK_CLASS, delegationAccessTakesFolders,
  type DelegationAccess, type DelegationLimitsV1, type DelegationPolicyBodyV1, type DelegationProfileV1,
} from '../../../../services/api/delegationPolicies';
import { minutes, taskClassLabel } from '../../delegation/delegationPresentation';

/**
 * Settings › Agents's draft: a policy as the page edits it, one route per
 * rule with its own runtime and model. Saving turns the routes back into
 * rules and profiles: a route keeps the profile it was read with while that
 * profile is unchanged, routes with the same runtime and model share one, and
 * profiles no rule names are kept as they were (spawn_agent can still name them).
 * A route saved before the four access tiers (write, scoped_write) is read as
 * Workspace folder, a scoped one with its folders, and saves as that.
 */

export interface RouteEntry {
  key: number;
  /** As the page shows it: "Simple research". */
  label: string;
  /** The task class it was read with; kept while the label still reads as it. */
  taskClass: string;
  when: string;
  access: DelegationAccess;
  /** Limit to folders is on: Git worktree and Workspace folder Runs write only `writable`. Kept while another tier is picked. */
  limited: boolean;
  writable: string[];
  worktreeBase?: 'head' | 'checkout';
  profile: DelegationProfileV1;
  /** The profile it was read with, by name; null for a new route. */
  profileName: string | null;
}

export type LimitKey = keyof DelegationLimitsV1;

export interface Draft {
  /** False: turned off, routes kept. */
  enabled: boolean;
  nativeSubagents: DelegationPolicyBodyV1['nativeSubagents'];
  routes: RouteEntry[];
  limits: DelegationLimitsV1;
  guidance: string;
  /** The profiles as read, by name. */
  readProfiles: Record<string, DelegationProfileV1>;
}

const L = DELEGATION_LIMITS;
let nextKey = 0;
const newRouteKey = () => (nextKey += 1);

/** A profile with only what is set, in one order, so equal profiles compare equal. */
function cleanProfile(profile: DelegationProfileV1): DelegationProfileV1 {
  const out: DelegationProfileV1 = { runtimeId: profile.runtimeId };
  if (profile.providerId) out.providerId = profile.providerId;
  if (profile.modelId) out.modelId = profile.modelId;
  if (profile.reasoning) out.reasoning = profile.reasoning;
  if (profile.serviceTier) out.serviceTier = profile.serviceTier;
  return out;
}
const profileKey = (profile: DelegationProfileV1) => JSON.stringify(cleanProfile(profile));

export function toDraft(policy: DelegationPolicyBodyV1): Draft {
  return {
    enabled: policy.enabled !== false,
    nativeSubagents: policy.nativeSubagents,
    routes: policy.rules.map((rule) => ({
      key: newRouteKey(),
      label: taskClassLabel(rule.taskClass),
      taskClass: rule.taskClass,
      when: rule.when ?? '',
      access: rule.access,
      limited: delegationAccessTakesFolders(rule.access) && rule.writable !== undefined,
      writable: [...rule.writable ?? []],
      ...(rule.worktreeBase ? { worktreeBase: rule.worktreeBase } : {}),
      profile: cleanProfile(policy.profiles[rule.profile] ?? { runtimeId: '' }),
      profileName: rule.profile,
    })),
    limits: { ...policy.limits },
    guidance: policy.guidance ?? '',
    readProfiles: policy.profiles,
  };
}

export const EMPTY_DRAFT = (): Draft => toDraft({ nativeSubagents: 'prompt', profiles: {}, rules: [] });

export function newRoute(profile: DelegationProfileV1 = { runtimeId: '' }): RouteEntry {
  return { key: newRouteKey(), label: '', taskClass: '', when: '', access: 'read', limited: false, writable: [], profile, profileName: null };
}

/** "PR review" → pr_review; a name that starts with a digit gets task_ before it. */
export function slugTaskClass(label: string): string {
  const slug = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (/^[0-9]/.test(slug) ? `task_${slug}` : slug).slice(0, L.taskClass).replace(/_+$/, '');
}

/** Whether the route's Runs write only its folders: the toggle is on, on a tier folders narrow. */
export const routeIsLimited = (route: RouteEntry): boolean => route.limited && delegationAccessTakesFolders(route.access);

/** The task class a route saves under: the one it was read with while its name reads the same. */
export function routeTaskClass(route: RouteEntry): string {
  return route.taskClass && route.label.trim() === taskClassLabel(route.taskClass) ? route.taskClass : slugTaskClass(route.label);
}

/** codex + openai.gpt-6.2-astra → codex-gpt-6-2-astra: the model id without its vendor prefixes. */
export function baseProfileName(profile: DelegationProfileV1): string {
  let model = profile.modelId?.toLowerCase() ?? 'default';
  while (/^[a-z]+\.[a-z]/.test(model)) model = model.slice(model.indexOf('.') + 1);
  const raw = `${profile.runtimeId}-${model}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  const name = (/^[a-z]/.test(raw) ? raw : `p-${raw}`).slice(0, L.name).replace(/-+$/, '');
  return PROFILE_NAME.test(name) ? name : 'profile';
}

/** Each route's profile name, and the profiles the rules and the unused read profiles make. */
function routeProfiles(draft: Draft): { names: string[]; profiles: Record<string, DelegationProfileV1> } {
  const used = new Map<string, string>();
  const names: Array<string | undefined> = draft.routes.map(() => undefined);
  const unique = (base: string) => {
    if (!used.has(base) && !draft.readProfiles[base]) return base;
    for (let n = 2; ; n += 1) {
      const suffix = `-${n}`;
      const name = `${base.slice(0, L.name - suffix.length)}${suffix}`;
      if (!used.has(name) && !draft.readProfiles[name]) return name;
    }
  };
  // A route whose profile is as it was read keeps that profile's name.
  draft.routes.forEach((route, index) => {
    const read = route.profileName ? draft.readProfiles[route.profileName] : undefined;
    if (read && profileKey(read) === profileKey(route.profile)) {
      names[index] = route.profileName!;
      used.set(route.profileName!, profileKey(route.profile));
    }
  });
  // A changed or new route joins a profile that matches it, takes back its own if nothing else kept it, or gets one.
  draft.routes.forEach((route, index) => {
    if (names[index]) return;
    const key = profileKey(route.profile);
    const same = [...used].find(([, value]) => value === key)?.[0];
    const name = same ?? (route.profileName && !used.has(route.profileName) ? route.profileName : unique(baseProfileName(route.profile)));
    names[index] = name;
    used.set(name, key);
  });
  const profiles: Record<string, DelegationProfileV1> = {};
  draft.routes.forEach((route, index) => { profiles[names[index]!] = cleanProfile(route.profile); });
  for (const [name, profile] of Object.entries(draft.readProfiles)) if (!used.has(name)) profiles[name] = profile;
  return { names: names as string[], profiles };
}

export function toBody(draft: Draft): DelegationPolicyBodyV1 {
  const { names, profiles } = routeProfiles(draft);
  const limits = Object.fromEntries(Object.entries(draft.limits).filter(([, value]) => typeof value === 'number' && value > 0)) as DelegationLimitsV1;
  const guidance = draft.guidance.trim();
  return {
    ...(draft.enabled ? {} : { enabled: false }),
    nativeSubagents: draft.nativeSubagents,
    profiles,
    rules: draft.routes.map((route, index) => {
      const when = route.when.trim();
      return {
        taskClass: routeTaskClass(route),
        profile: names[index],
        access: route.access,
        ...(routeIsLimited(route) ? { writable: route.writable } : {}),
        ...(route.access !== 'read' && route.worktreeBase ? { worktreeBase: route.worktreeBase } : {}),
        ...(when ? { when } : {}),
      };
    }),
    ...(Object.keys(limits).length ? { limits } : {}),
    ...(guidance ? { guidance } : {}),
  };
}

export const sameBody = (a: DelegationPolicyBodyV1, b: DelegationPolicyBodyV1) => JSON.stringify(a) === JSON.stringify(b);

/** What stops a route from saving, one sentence each. */
export function routeProblems(draft: Draft, route: RouteEntry): string[] {
  const problems: string[] = [];
  const label = route.label.trim();
  const task = routeTaskClass(route);
  if (!label) problems.push('Name the route.');
  else if (!TASK_CLASS.test(task)) problems.push(`Name ${label} with letters or digits.`);
  else if (draft.routes.some((other) => other.key !== route.key && routeTaskClass(other) === task)) problems.push('Give each route its own name.');
  if (routeIsLimited(route) && route.writable.length === 0) problems.push('Add at least one folder.');
  if (!route.profile.runtimeId) problems.push(`Pick a runtime for ${label || 'the route'}.`);
  return problems;
}

/** Why the draft can't be saved; the backend checks the rest and says what it found. */
export function draftProblems(draft: Draft): string[] {
  const problems = [...new Set(draft.routes.flatMap((route) => routeProblems(draft, route)))];
  if (draft.routes.length === 0) problems.push('Add a route.');
  if (Object.keys(routeProfiles(draft).profiles).length > L.profiles) problems.push(`Use at most ${L.profiles} different models.`);
  return problems;
}

/** Limits: what each holds, and the choices its select offers besides No limit. */
export const LIMITS: ReadonlyArray<{ key: LimitKey; label: string; description?: string; presets: readonly number[]; format: (value: number) => string }> = [
  { key: 'maxConcurrentPerChat', label: 'Agents at once', description: 'Per chat', presets: [1, 2, 3, 4, 6, 8, 12, 16].filter((n) => n <= L.maxConcurrentPerChat), format: String },
  { key: 'maxWallTimeMs', label: 'Time per run', presets: [5, 10, 20, 30, 60, 120, 240].map((m) => m * 60_000), format: (ms) => `${minutes(ms)} min` },
  { key: 'maxAttempts', label: 'Attempts per run', presets: [1, 2, 3, 5, 8].filter((n) => n <= L.maxAttempts), format: String },
  { key: 'maxTokens', label: 'Tokens per run', presets: [100_000, 200_000, 400_000, 1_000_000, 2_000_000, 5_000_000], format: compactTokens },
];

/** 400000 → 400k, 2000000 → 2M; a number that isn't round keeps its digits. */
export function compactTokens(value: number): string {
  if (value >= 1_000_000 && value % 100_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}k`;
  return value.toLocaleString('en-US');
}

/** "4 at once · 20 min · 400k tokens"; None when nothing is set. */
export function limitsLine(limits: DelegationLimitsV1): string {
  const parts = [
    limits.maxConcurrentPerChat && `${limits.maxConcurrentPerChat} at once`,
    limits.maxWallTimeMs && `${minutes(limits.maxWallTimeMs)} min`,
    limits.maxAttempts && `${limits.maxAttempts} ${limits.maxAttempts === 1 ? 'attempt' : 'attempts'}`,
    limits.maxTokens && `${compactTokens(limits.maxTokens)} tokens`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'None';
}
