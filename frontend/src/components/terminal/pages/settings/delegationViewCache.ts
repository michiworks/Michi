import type { DelegationScopeRef, DelegationViewV1 } from '../../../../services/api/delegationPolicies';

/**
 * The last view Settings › Delegation read of each scope, for this window:
 * the page shows it at once when it opens again and reads it again behind
 * it. A write at a connection drops that connection's other views, whose
 * inherited policy it may have changed.
 */
const views = new Map<string, { connectionId: string; view: DelegationViewV1 }>();
const MAX_VIEWS = 32;

export function delegationViewKey(connectionId: string, ref: DelegationScopeRef): string {
  return JSON.stringify([connectionId, ref.scope, ref.workspaceId, ref.nodeId]);
}

export function peekDelegationView(key: string): DelegationViewV1 | null {
  return views.get(key)?.view ?? null;
}

export function rememberDelegationView(key: string, connectionId: string, view: DelegationViewV1): void {
  views.delete(key);
  views.set(key, { connectionId, view });
  if (views.size > MAX_VIEWS) views.delete(views.keys().next().value!);
}

/** After a write at `connectionId`: its views other than `keep`'s go. */
export function forgetDelegationViews(connectionId: string, keep?: string): void {
  for (const [key, entry] of views) if (entry.connectionId === connectionId && key !== keep) views.delete(key);
}
