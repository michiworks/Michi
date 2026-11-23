import {
  DELEGATION_ACCESS, DELEGATION_SCOPES, isReasoningLevel, isServiceTierId, readApiError,
  type AgentRunDelegationV1, type DelegationAccess, type DelegationLimitsV1, type DelegationPolicyBodyV1,
  type DelegationPolicyDraftV1 as SharedDraft, type DelegationPolicyV1 as SharedPolicy, type DelegationProfileV1,
  type DelegationRuleV1, type DelegationScope,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';
import { HttpResponseError, jsonResponse } from './httpError';

/**
 * Delegation policies: which subagent profile each kind of task goes to, at
 * three scopes (the user's defaults, a workspace, a chat). The one module
 * that calls the routes shared/src/delegationPolicy.ts documents; the
 * parsers, the routes and what a Run's detail says it was spawned under are
 * read here only.
 */

export {
  DELEGATION_ACCESS, DELEGATION_POLICY_LIMITS as DELEGATION_LIMITS, DELEGATION_PROFILE_NAME as PROFILE_NAME, DELEGATION_SCOPES,
  DELEGATION_TASK_CLASS as TASK_CLASS,
} from 'michi-shared';
export type {
  DelegationAccess, DelegationLimitsV1, DelegationPolicyBodyV1, DelegationProfileV1, DelegationRuleV1, DelegationScope, NativeSubagentMode,
} from 'michi-shared';

/** What the UI reads of a saved policy. */
export type DelegationPolicyV1 = Pick<SharedPolicy, 'version' | 'scope' | 'revision'> & DelegationPolicyBodyV1;

/** What the UI reads of a draft propose_delegation_policy stored, applied only once the user confirms it. */
export type DelegationPolicyDraftV1 = Pick<SharedDraft, 'version' | 'id' | 'scope' | 'policy' | 'baseRevision' | 'status'>;

/** A draft with the policy saved at its scope now, which confirming replaces. */
export interface DelegationDraftView {
  draft: DelegationPolicyDraftV1;
  current: DelegationPolicyV1 | null;
}

/** Where a policy is kept, by renderer ids. */
export interface DelegationScopeRef {
  scope: DelegationScope;
  workspaceId: string | null;
  nodeId: string | null;
}

const LIMIT_KEYS = ['maxConcurrentPerChat', 'maxWallTimeMs', 'maxAttempts', 'maxTokens'] as const satisfies ReadonlyArray<keyof DelegationLimitsV1>;

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : null);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const revision = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null);

function parseProfile(value: unknown): DelegationProfileV1 | null {
  const raw = record(value);
  const runtimeId = text(raw?.runtimeId);
  if (!raw || !runtimeId) return null;
  const profile: DelegationProfileV1 = { runtimeId };
  if (text(raw.modelId)) profile.modelId = raw.modelId as string;
  if (text(raw.providerId)) profile.providerId = raw.providerId as string;
  if (isReasoningLevel(raw.reasoning)) profile.reasoning = raw.reasoning;
  if (isServiceTierId(raw.serviceTier)) profile.serviceTier = raw.serviceTier;
  return profile;
}

function parseRule(value: unknown): DelegationRuleV1 | null {
  const raw = record(value);
  const taskClass = text(raw?.taskClass);
  const profile = text(raw?.profile);
  if (!raw || !taskClass || !profile || !DELEGATION_ACCESS.includes(raw.access as DelegationAccess)) return null;
  const when = text(raw.when);
  return { taskClass, profile, access: raw.access as DelegationAccess, ...(when ? { when } : {}) };
}

function parseBody(raw: Raw): DelegationPolicyBodyV1 {
  const profiles = Object.fromEntries(Object.entries(record(raw.profiles) ?? {})
    .flatMap(([name, value]) => { const profile = parseProfile(value); return profile ? [[name, profile]] : []; }));
  const limitsRaw = record(raw.limits) ?? {};
  const limits = Object.fromEntries(LIMIT_KEYS.flatMap((key) => {
    const limit = limitsRaw[key];
    return typeof limit === 'number' && Number.isInteger(limit) && limit > 0 ? [[key, limit]] : [];
  })) as DelegationLimitsV1;
  const guidance = text(raw.guidance);
  return {
    nativeSubagents: raw.nativeSubagents === 'redirect' ? 'redirect' : 'prompt',
    profiles,
    rules: Array.isArray(raw.rules) ? raw.rules.flatMap((rule) => parseRule(rule) ?? []) : [],
    ...(Object.keys(limits).length ? { limits } : {}),
    ...(guidance ? { guidance } : {}),
  };
}

function parseScope(value: unknown): DelegationScope | null {
  return DELEGATION_SCOPES.includes(value as DelegationScope) ? value as DelegationScope : null;
}

function parsePolicy(value: unknown): DelegationPolicyV1 | null {
  const raw = record(value);
  const scope = parseScope(raw?.scope);
  const rev = revision(raw?.revision);
  if (!raw || raw.version !== 1 || !scope || rev === null) return null;
  return { version: 1, scope, ...parseBody(raw), revision: rev };
}

const DRAFT_STATUSES: ReadonlyArray<DelegationPolicyDraftV1['status']> = ['pending', 'confirmed', 'discarded', 'superseded'];

function parseDraft(value: unknown): DelegationPolicyDraftV1 | null {
  const raw = record(value);
  const scope = parseScope(raw?.scope);
  const id = text(raw?.id);
  const policy = record(raw?.policy);
  const status = raw?.status as DelegationPolicyDraftV1['status'];
  if (!raw || raw.version !== 1 || !scope || !id || !policy || !DRAFT_STATUSES.includes(status)) return null;
  return { version: 1, id, scope, policy: parseBody(policy), baseRevision: revision(raw.baseRevision), status };
}

/** The draft a propose_delegation_policy result names, among its values (normalizeToolResultEnvelope). */
export function proposedDelegationDraftId(values: readonly unknown[]): string | null {
  for (const value of values) {
    const raw = record(value);
    const id = raw?.status === 'delegation_policy_proposed' ? text(raw.draftId) : undefined;
    if (id) return id;
  }
  return null;
}

/** What a policy resolved for a Run at spawn, in its detail; taskClass is null when spawn_agent named the profile. */
export type RunDelegation = Pick<AgentRunDelegationV1, 'taskClass' | 'profileName'>;

export function parseRunDelegation(value: unknown): RunDelegation | null {
  const raw = record(value);
  const profileName = text(raw?.profileName);
  return raw && profileName ? { taskClass: text(raw.taskClass) ?? null, profileName } : null;
}

function policyUrl(connectionId: string, ref: DelegationScopeRef): string {
  const id = ref.scope === 'workspace' ? ref.workspaceId : ref.scope === 'chat' ? ref.nodeId : null;
  // These paths are not among the entity routes backendFetch maps: the remote's own id goes in.
  const path = id ? `${ref.scope}/${encodeURIComponent(serverEntityId(id, connectionId))}` : ref.scope;
  return `${backendApiBase(connectionId)}/delegation-policies/${path}`;
}

function draftUrl(connectionId: string, draftId: string, action?: 'confirm' | 'discard'): string {
  return `${backendApiBase(connectionId)}/delegation-policy-drafts/${encodeURIComponent(draftId)}${action ? `/${action}` : ''}`;
}

function policyOf(payload: unknown, operation: string): DelegationPolicyV1 | null {
  const value = record(payload)?.policy;
  if (value === null || value === undefined) return null;
  const policy = parsePolicy(value);
  if (!policy) throw new Error(`${operation} returned a malformed policy`);
  return policy;
}

/**
 * A refusal the caller words itself: the policy's problems (400
 * invalid_policy), the scope's policy changed since it was read (409
 * policy_changed), or the draft was answered already (409 draft_not_pending).
 */
type DelegationRefusal = { problems: string[] } | { changed: true } | { answered: DelegationPolicyDraftV1 };
type DelegationWriteResult<T> = { ok: true; value: T } | { ok: false; refusal: DelegationRefusal };

async function send(url: string, init: RequestInit, operation: string): Promise<DelegationWriteResult<unknown>> {
  const response = await backendFetch(url, init);
  if (response.status !== 400 && response.status !== 409) {
    return { ok: true, value: response.status === 204 ? null : await jsonResponse(response, operation) };
  }
  const body = await response.json().catch(() => null);
  const raw = record(body);
  if (raw?.error === 'invalid_policy' && Array.isArray(raw.problems)) {
    const problems = raw.problems.flatMap((item) => {
      const problem = record(item);
      const message = text(problem?.message);
      return message ? [[message, text(problem?.fix)].filter(Boolean).join('. ')] : [];
    });
    return { ok: false, refusal: { problems } };
  }
  if (raw?.error === 'policy_changed') return { ok: false, refusal: { changed: true } };
  const answered = raw?.error === 'draft_not_pending' ? parseDraft(raw.draft) : null;
  if (answered) return { ok: false, refusal: { answered } };
  const { message, code } = readApiError(body);
  throw new HttpResponseError(message ?? `${operation} failed: ${response.status}`, response.status, code);
}

/** The policy saved at one scope; null when there is none. */
export async function fetchDelegationPolicy(connectionId: string, ref: DelegationScopeRef, signal?: AbortSignal): Promise<DelegationPolicyV1 | null> {
  return policyOf(await jsonResponse(await backendFetch(policyUrl(connectionId, ref), { signal }), 'fetchDelegationPolicy'), 'fetchDelegationPolicy');
}

/** Saves a scope's policy over `expectedRevision`, the revision edited (null: there was none). */
export async function saveDelegationPolicy(connectionId: string, ref: DelegationScopeRef, policy: DelegationPolicyBodyV1,
  expectedRevision: number | null): Promise<DelegationWriteResult<DelegationPolicyV1>> {
  const sent = await send(policyUrl(connectionId, ref), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy, expectedRevision }),
  }, 'saveDelegationPolicy');
  if (!sent.ok) return sent;
  const saved = policyOf(sent.value, 'saveDelegationPolicy');
  if (!saved) throw new Error('saveDelegationPolicy returned no policy');
  return { ok: true, value: saved };
}

export async function deleteDelegationPolicy(connectionId: string, ref: DelegationScopeRef, expectedRevision: number): Promise<DelegationWriteResult<null>> {
  const sent = await send(`${policyUrl(connectionId, ref)}?expectedRevision=${expectedRevision}`, { method: 'DELETE' }, 'deleteDelegationPolicy')
    .catch((error: unknown) => {
      // Deleted meanwhile (another window): the scope has none, as asked.
      if (error instanceof HttpResponseError && error.status === 404 && error.message === 'not_found') return { ok: true as const, value: null };
      throw error;
    });
  return sent.ok ? { ok: true, value: null } : sent;
}

export async function fetchDelegationDraft(connectionId: string, draftId: string, signal?: AbortSignal): Promise<DelegationDraftView> {
  const payload = record(await jsonResponse(await backendFetch(draftUrl(connectionId, draftId), { signal }), 'fetchDelegationDraft'));
  const draft = parseDraft(payload?.draft);
  if (!draft) throw new Error('fetchDelegationDraft returned a malformed draft');
  return { draft, current: payload?.current ? parsePolicy(payload.current) : null };
}

export async function answerDelegationDraft(connectionId: string, draftId: string,
  action: 'confirm' | 'discard'): Promise<DelegationWriteResult<DelegationPolicyDraftV1>> {
  const operation = action === 'confirm' ? 'confirmDelegationDraft' : 'discardDelegationDraft';
  const sent = await send(draftUrl(connectionId, draftId, action), { method: 'POST' }, operation);
  if (!sent.ok) return sent;
  const draft = parseDraft(record(sent.value)?.draft);
  if (!draft) throw new Error(`${operation} returned a malformed draft`);
  return { ok: true, value: draft };
}
