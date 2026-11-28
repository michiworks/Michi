import type { AgentSessionState } from 'michi-shared';
import type { SessionMode } from '../services/api';

/**
 * The agents a pane lists. `paneRuntimeId` is the runtime the chat runs on:
 * a session snapshot of another runtime says nothing about it, and the loaded
 * catalog (`catalogRuntimeId`'s) is shown only for the runtime it belongs to.
 */
export function sessionModeCatalog(
  state: AgentSessionState | undefined,
  fallback: SessionMode[],
  catalogRuntimeId?: string,
  paneRuntimeId?: string,
): SessionMode[] {
  const own = state && (paneRuntimeId === undefined || state.runtimeId === paneRuntimeId) ? state : undefined;
  // Kiro's catalog is global. A transient empty session snapshot must not
  // hide the loaded workspace catalog; other runtimes can be session-scoped.
  if (own?.runtimeId === 'kiro' && catalogRuntimeId === 'kiro' && own.availableModes?.length === 0) return fallback;
  if (own?.availableModes) return own.availableModes;
  return paneRuntimeId === undefined || paneRuntimeId === catalogRuntimeId ? fallback : [];
}
