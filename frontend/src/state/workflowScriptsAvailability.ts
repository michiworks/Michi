import { useEffect, useSyncExternalStore } from 'react';
import { LOCAL_BACKEND_CONNECTION_ID } from '../config/backendConnections';
import { usePrefs } from './prefs';
import { listWorkflowTemplates, WorkflowScriptsMissingError, WorkflowScriptsOffError } from '../services/api/workflowScripts';

/**
 * Whether a backend has script workflows (GET /workflows), asked once per
 * connection in this window: `missing` for a backend from before them (a
 * 404 without the Workflows-off code), which then shows neither Settings ›
 * Workflows nor plan cards; `present` otherwise, Workflows on or off. An
 * answer that says neither (a failed request, an unreadable body) leaves it
 * `unknown`, which hides nothing, and is asked again next time.
 */
export type WorkflowScriptsAvailability = 'unknown' | 'present' | 'missing';

const known = new Map<string, WorkflowScriptsAvailability>();
const asking = new Set<string>();
const listeners = new Set<() => void>();

function set(connectionId: string, value: WorkflowScriptsAvailability): void {
  if (known.get(connectionId) === value) return;
  known.set(connectionId, value);
  for (const listener of listeners) listener();
}

/** Asks the backend once (again while unknown); a missing or present answer stands for this window. */
export function probeWorkflowScripts(connectionId: string): void {
  const current = known.get(connectionId);
  if ((current && current !== 'unknown') || asking.has(connectionId)) return;
  asking.add(connectionId);
  listWorkflowTemplates(connectionId, null).then(
    (templates) => set(connectionId, templates ? 'present' : 'unknown'),
    (error: unknown) => set(connectionId, error instanceof WorkflowScriptsMissingError ? 'missing' : error instanceof WorkflowScriptsOffError ? 'present' : 'unknown'),
  ).finally(() => { asking.delete(connectionId); });
}

/** What this window knows of a backend now. */
export function workflowScriptsAvailability(connectionId: string): WorkflowScriptsAvailability {
  return known.get(connectionId) ?? 'unknown';
}

/** What a list or read of the library learned: a 404 without the Workflows code means a backend without them. */
export function noteWorkflowScriptsAnswer(connectionId: string, error: unknown): void {
  if (error instanceof WorkflowScriptsMissingError) set(connectionId, 'missing');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The backend's answer, asked for while `enabled` (the caller would show script workflows). */
export function useWorkflowScriptsAvailability(connectionId: string, enabled = true): WorkflowScriptsAvailability {
  const value = useSyncExternalStore(subscribe, () => workflowScriptsAvailability(connectionId));
  useEffect(() => { if (enabled) probeWorkflowScripts(connectionId); }, [connectionId, enabled]);
  return value;
}

/**
 * Whether Settings › Workflows is offered: Settings › Experimental ›
 * Workflows is on, and this window's backend has the library.
 */
export function useWorkflowsSettingsShown(): boolean {
  const on = usePrefs().prefs.enableScriptWorkflows === true;
  return useWorkflowScriptsAvailability(LOCAL_BACKEND_CONNECTION_ID, on) !== 'missing' && on;
}

/** @testonly */
export function resetWorkflowScriptsAvailability(): void {
  known.clear();
  asking.clear();
}
