import { useCallback, useEffect, useState } from 'react';
import type { AllTasksDto } from 'michi-shared';
import { fetchAllTasks } from '../../../../services/api/taskDatabase';
import { subscribePageChanges } from '../../../../state/pages/pageEvents';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';
import { useVisiblePoll } from '../../../../state/visiblePoll';
import { allTasksPart, mergeAllTasks, withMachine, type AllTasksPart } from './allTasksDb';

/** How often a visible All tasks reads every task database again; focusing the window and a database change read them too. */
const REFRESH_MS = 60_000;

/** A reachable remote connection whose task databases All tasks lists, and its machine's name for their labels. */
export interface AllTasksRemote {
  connectionId: string;
  machine: string;
}

const NO_REMOTES: readonly AllTasksRemote[] = [];
const EMPTY: AllTasksPart = { sources: [], rows: [] };

export interface AllTasksState {
  dto: AllTasksDto | null;
  /** Why the last read failed; what an earlier read said stays. */
  error: string | null;
  refresh: () => void;
  /** All tasks as a write answered, until the next read. */
  replace: (update: (dto: AllTasksDto) => AllTasksDto) => void;
}

/** A remote backend from before All tasks answers 404: it has no tasks to list, which is not a failure. */
const missingRoute = (reason: unknown) => (reason as { status?: unknown } | null)?.status === 404;

/**
 * Every task database on this computer and on each reachable remote
 * connection, for All tasks. Views are this computer's. A connection whose
 * read fails keeps what it said before; one no longer listed (gone offline)
 * drops out.
 */
export function useAllTasks(remotes: readonly AllTasksRemote[] = NO_REMOTES): AllTasksState {
  const [dto, setDto] = useState<AllTasksDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  const remoteKey = JSON.stringify(remotes.map((remote) => [remote.connectionId, remote.machine]));
  useEffect(() => {
    const controller = new AbortController();
    const wanted = JSON.parse(remoteKey) as Array<[string, string]>;
    const connections = [LOCAL_BACKEND_CONNECTION_ID, ...wanted.map(([connectionId]) => connectionId)];
    void Promise.allSettled(connections.map((connectionId) => fetchAllTasks(connectionId, controller.signal))).then((results) => {
      if (controller.signal.aborted) return;
      const failure = results.find((result, index): result is PromiseRejectedResult =>
        result.status === 'rejected' && !(index > 0 && missingRoute(result.reason)));
      setDto((current) => {
        const local = results[0];
        if (local.status === 'rejected' && !current) return current;
        const parts = connections.map((connectionId, index): AllTasksPart => {
          const result = results[index];
          if (result.status === 'fulfilled') return index === 0 ? result.value : withMachine(result.value, wanted[index - 1][1]);
          if (index > 0 && missingRoute(result.reason)) return EMPTY;
          return current ? allTasksPart(current, connectionId) : EMPTY;
        });
        // A save answered while this read was out: the read still has the views from before it, but its rows are the fresh ones.
        const views = local.status === 'fulfilled' && !(current && local.value.viewsRevision < current.viewsRevision) ? local.value : current!;
        return mergeAllTasks(views, parts);
      });
      setError(failure ? (failure.reason instanceof Error ? failure.reason.message : "Couldn't read the tasks just now.") : null);
    });
    return () => controller.abort();
  }, [reads, remoteKey]);
  useEffect(() => {
    // Any database may be a task database; a change to a page's own blocks is not.
    const connections = [LOCAL_BACKEND_CONNECTION_ID, ...(JSON.parse(remoteKey) as Array<[string, string]>).map(([connectionId]) => connectionId)];
    const stops = connections.map((backendConnectionId) => subscribePageChanges({ backendConnectionId }, (changed) => { if (changed.databaseId) refresh(); }));
    return () => { for (const stop of stops) stop(); };
  }, [refresh, remoteKey]);
  useVisiblePoll(refresh, { intervalMs: REFRESH_MS });
  const replace = useCallback((update: (dto: AllTasksDto) => AllTasksDto) => setDto((current) => (current ? update(current) : current)), []);
  return { dto, error, refresh, replace };
}
