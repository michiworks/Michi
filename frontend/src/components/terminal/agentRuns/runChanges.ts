import { useEffect, useSyncExternalStore } from 'react';
import { AgentRunStatus } from 'michi-shared';
import { agentResourceKey } from '../../../state/agentIdentity';
import { getAgentRunChanges, type AgentRunChanges } from '../../../services/api/agentRunActions';
import { runIdentity, type LocatedAgentRun } from './agentRunSelectors';

/**
 * A finished worktree Run's changes, one copy per Run for every view of it
 * (inside it in the Background work drawer, its detail in the conversation).
 * They are shown, not acted on: the agent that started the Run reviews its
 * commit and brings it in.
 */

export type RunChangesEntry =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; value: AgentRunChanges };

const entries = new Map<string, RunChangesEntry>();
const listeners = new Set<() => void>();

function set(key: string, entry: RunChangesEntry): void {
  entries.set(key, entry);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const keyOf = (resource: LocatedAgentRun) => agentResourceKey(runIdentity(resource));

export function hasWorktreeChanges(resource: LocatedAgentRun): boolean {
  const run = resource.value;
  return run.archivedAt == null && run.status === AgentRunStatus.Completed && run.executionEnvironment?.kind === 'git_worktree';
}

function read(resource: LocatedAgentRun): void {
  const key = keyOf(resource);
  set(key, { status: 'loading' });
  getAgentRunChanges(runIdentity(resource), resource.value.workspaceId).then(
    (value) => set(key, { status: 'ready', value }),
    (error: unknown) => set(key, { status: 'error', error: error instanceof Error ? error.message : String(error) }),
  );
}

export function useRunChanges(resource: LocatedAgentRun): RunChangesEntry | undefined {
  const key = keyOf(resource);
  const entry = useSyncExternalStore(subscribe, () => entries.get(key));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per Run, not per change of its record
  useEffect(() => { if (!entries.has(key)) read(resource); }, [key]);
  return entry;
}

export function changedLines(value: Pick<AgentRunChanges, 'files'>): { added: number; removed: number } {
  return value.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
}

/** @testonly */
export function resetRunChangesForTest(): void { entries.clear(); }
