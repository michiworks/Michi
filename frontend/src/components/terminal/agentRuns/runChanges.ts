import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AgentRunStatus } from 'michi-shared';
import { agentResourceKey } from '../../../state/agentIdentity';
import { getAgentRunChanges, settleAgentRunChanges, type AgentRunChanges } from '../../../services/api/agentRunActions';
import { runIdentity, type LocatedAgentRun } from './agentRunSelectors';

/**
 * A finished worktree Run's changes, one copy per Run for every view of it
 * (its card in the Background work list, inside it, its detail in the
 * conversation), and Apply and Discard on them.
 */

export type RunChangesEntry =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; value: AgentRunChanges; settling?: 'apply' | 'discard'; error?: string };

const entries = new Map<string, RunChangesEntry>();
const listeners = new Set<() => void>();
let version = 0;

function set(key: string, entry: RunChangesEntry): void {
  entries.set(key, entry);
  version += 1;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
const keyOf = (resource: LocatedAgentRun) => agentResourceKey(runIdentity(resource));

export function hasWorktreeChanges(resource: LocatedAgentRun): boolean {
  const run = resource.value;
  return run.archivedAt == null && run.status === AgentRunStatus.Completed && run.executionEnvironment?.kind === 'git_worktree';
}

/** Reads them; a copy already read stays shown meanwhile, as another window may have applied it. */
function read(resource: LocatedAgentRun): void {
  const key = keyOf(resource);
  const before = entries.get(key);
  if (before?.status === 'loading' || (before?.status === 'ready' && before.settling)) return;
  if (before?.status !== 'ready') set(key, { status: 'loading' });
  getAgentRunChanges(runIdentity(resource), resource.value.workspaceId).then(
    (value) => {
      const now = entries.get(key);
      if (now?.status !== 'ready' || !now.settling) set(key, { status: 'ready', value });
    },
    (error: unknown) => { if (entries.get(key)?.status !== 'ready') set(key, { status: 'error', error: errorText(error) }); },
  );
}

export function useRunChanges(resource: LocatedAgentRun): RunChangesEntry | undefined {
  const key = keyOf(resource);
  const entry = useSyncExternalStore(subscribe, () => entries.get(key));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per Run, not per change of its record
  useEffect(() => { if (!entries.has(key)) read(resource); }, [key]);
  return entry;
}

/** Changes that still wait for the person: some, and neither applied nor discarded. Apply left out by a conflict can be tried again. */
export function changesWait(entry: RunChangesEntry | undefined): boolean {
  return entry?.status === 'ready' && entry.value.files.length > 0 && (entry.value.status === 'pending' || entry.value.status === 'conflict');
}

/**
 * Which of these Runs have changes waiting, read afresh each time the list
 * opens. The caller passes only the Runs whose changes could make a card.
 */
export function useRunsWithChanges(resources: readonly LocatedAgentRun[]): ReadonlySet<string> {
  const keys = resources.map(keyOf).join('\u0000');
  const at = useSyncExternalStore(subscribe, () => version);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `keys` names the Runs
  useEffect(() => { for (const resource of resources) read(resource); }, [keys]);
  return useMemo(() => {
    void at;
    return new Set((keys ? keys.split('\u0000') : []).filter((key) => changesWait(entries.get(key))));
  }, [keys, at]);
}

/** Apply puts them into the workspace's checkout; Discard drops them. The outcome, or why not, is on the entry. */
export async function settleRunChanges(resource: LocatedAgentRun, action: 'apply' | 'discard'): Promise<void> {
  const key = keyOf(resource);
  const before = entries.get(key);
  if (before?.status !== 'ready' || before.settling) return;
  set(key, { status: 'ready', value: before.value, settling: action });
  try {
    const value = await settleAgentRunChanges(runIdentity(resource), resource.value.workspaceId, action);
    // A reply can leave the files out: what it settled is what was shown.
    set(key, { status: 'ready', value: value.files.length > 0 ? value : { ...value, files: before.value.files }, ...(value.error ? { error: value.error } : {}) });
  } catch (error) {
    set(key, { status: 'ready', value: before.value, error: errorText(error) });
  }
}

export function changedLines(value: Pick<AgentRunChanges, 'files'>): { added: number; removed: number } {
  return value.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
}

/** @testonly */
export function resetRunChangesForTest(): void { entries.clear(); version += 1; }
