import { useCallback, useMemo, useRef, useState } from 'react';
import type { MichiDbEditOp, MichiDbRow, ThreadCardItem } from 'michi-shared';
import { ALL_TASKS_COLUMN, taskThreadIds, TASK_COLUMN, TASK_VIEW } from 'michi-shared';
import { editPageDatabase, pageEditFailure } from '../../../../services/api/pages';
import { fetchTaskOrigin, saveAllTasksViews } from '../../../../services/api/taskDatabase';
import { notifyPageChanged } from '../../../../state/pages/pageEvents';
import { undoPageBatches } from '../../../../state/pages/pageUndo';
import { recordUndo } from '../../../../state/undoStack';
import { openConversationFromSpaces, openThreadCard } from '../../../../state/sourceNav/sourceNav';
import { DatabaseView } from '../../content/db/DatabaseView';
import { Button } from '../../../ui/controls';
import { LiveThreadsContext, type LiveThreads } from '../../content/db/liveThreads';
import { pageViewOps } from '../../content/db/nativeDatabaseAdapter';
import { TaskActivityContext, type TaskActivityView } from '../../content/db/taskActivity';
import type { DbEditOptions } from '../../content/db/views/viewTypes';
import type { MichiNoticeTone } from '../../content/page/editorTypes';
import { workspaceConversations } from '../taskConversations';
import { useThreadStatesAcross } from '../useThreadStates';
import { allTasksBoard, conversationsInTaskWorkspaces, planAllTasksEdit, replaceSource, splitAllTasksRowId } from './allTasksDb';
import { useAllTasks, type AllTasksRemote } from './useAllTasks';
import '../home/home.css';
import './allTasks.css';
import { remoteConnectionIdsOf } from '../../../../config/backendConnections';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { useOptionalChatProjects } from '../../../../state/chatStore';
import { useOfflineConnections } from '../../../../state/metaAgent/remoteSpaces';
import { useBackendConnections } from '../../../../state/useBackendConnections';
import { remoteMachineName } from '../../../WorkspaceLocation';

/** A write All tasks made to one workspace's task database, for Undo. */
interface WrittenBatch { batchId: string; backendConnectionId: string; workspaceId: string; databaseId: string }

/** The remote connections with workspaces listed here that are not offline, each with its machine's name. */
function useReachableRemotes(): AllTasksRemote[] {
  const projects = useOptionalChatProjects()?.projects;
  const connections = useBackendConnections();
  const offline = useOfflineConnections();
  const key = JSON.stringify(remoteConnectionIdsOf((projects ?? []).filter((project) => !project.system && !project.deletedAt && !project.archivedAt))
    .filter((connectionId) => !offline.has(connectionId))
    .sort()
    .map((connectionId) => ({ connectionId, machine: remoteMachineName(connectionId, connections) ?? connectionId })));
  return useMemo(() => JSON.parse(key) as AllTasksRemote[], [key]);
}

/**
 * All tasks: the tasks of every workspace, on this computer and on each
 * reachable remote connection, in one database, with the full set of views
 * (kept per person on this computer). A task stays in its own workspace's
 * Tasks database: a change made here is written there, through its own
 * connection, and Undo puts it back. Tasks are added, put in order and given
 * columns on a workspace's own board.
 */
export default function AllTasksPage() {
  const { dto, error, refresh, replace } = useAllTasks(useReachableRemotes());
  // The callbacks below read the latest answer without being made again each time it changes.
  const dtoRef = useRef(dto);
  dtoRef.current = dto;
  const db = useMemo(() => (dto ? allTasksBoard(dto) : null), [dto]);
  const [viewId, setViewId] = useState<string | null>(TASK_VIEW.board);
  // A save that failed says so as an alert; a refused edit says why as plain information.
  const [notice, setNotice] = useState<{ text: string; tone: MichiNoticeTone } | null>(null);

  // Each task's cells hold its own backend's conversation ids, read from that connection.
  const linked = useMemo(() => {
    const byConnection = new Map<string, string[]>();
    for (const { databaseId, row } of dto?.rows ?? []) {
      const connection = entityConnectionId(databaseId);
      byConnection.set(connection, [...(byConnection.get(connection) ?? []), ...taskThreadIds(row.values[TASK_COLUMN.threads])]);
    }
    return byConnection;
  }, [dto]);
  const states = useThreadStatesAcross(linked, !!dto);
  const open = useCallback((item: ThreadCardItem) => {
    const connection = entityConnectionId(item.workspaceId);
    openThreadCard(connection, item, (card) => {
      void openConversationFromSpaces({ backendConnectionId: connection, workspaceId: card.workspaceId, nodeId: card.nodeId, messageId: card.messageId, focus: false });
    });
  }, []);
  const loadConversations = useCallback((row?: MichiDbRow) => {
    const workspaceId = row?.values[ALL_TASKS_COLUMN.workspace];
    return typeof workspaceId === 'string' && workspaceId ? workspaceConversations(entityConnectionId(workspaceId), workspaceId) : Promise.resolve([]);
  }, []);
  const { byNode: stateByNode, loaded: statesLoaded, failed: statesFailed } = states;
  const live = useMemo<LiveThreads | null>(() => (dto ? {
    byNode: conversationsInTaskWorkspaces(dto, stateByNode),
    loaded: statesLoaded,
    failed: statesFailed,
    workspaceId: null,
    open,
    loadConversations,
  } : null), [dto, stateByNode, statesLoaded, statesFailed, open, loadConversations]);
  const loadOrigin = useCallback((rowId: string) => {
    const at = splitAllTasksRowId(rowId);
    const source = at && dtoRef.current?.sources.find((item) => item.databaseId === at.databaseId);
    return at && source
      ? fetchTaskOrigin({ backendConnectionId: entityConnectionId(at.databaseId), workspaceId: source.workspaceId, databaseId: at.databaseId, rowId: at.rowId })
      : Promise.resolve(null);
  }, []);
  // All tasks says who made a task; the Meta agent's marks and suggestions stay on each workspace's board.
  const activity = useMemo<TaskActivityView>(() => ({ loadOrigin }), [loadOrigin]);

  // The undo-history entry for what an edit wrote: each workspace's batch put back, then All tasks read again.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const undoWritten = useCallback((batches: readonly WrittenBatch[]) => {
    // Each connection puts back its own batches.
    const byConnection = new Map<string, WrittenBatch[]>();
    for (const batch of batches) byConnection.set(batch.backendConnectionId, [...(byConnection.get(batch.backendConnectionId) ?? []), batch]);
    const reverts = [...byConnection].map(([backendConnectionId, list]) => undoPageBatches(backendConnectionId, list.map((batch) => ({
      batchId: batch.batchId,
      workspaceId: batch.workspaceId,
      changed: [{ backendConnectionId, workspaceId: batch.workspaceId, databaseId: batch.databaseId }],
    })), 'Change it back yourself.'));
    return async () => {
      try {
        let outcome: true | string = true;
        for (const revert of reverts) {
          const result = await revert();
          if (result !== true) outcome = result;
        }
        return outcome;
      } finally {
        refreshRef.current();
      }
    };
  }, []);

  // View saves go one at a time, each on the revision the one before it answered.
  const viewsRevision = useRef(0);
  if (dto) viewsRevision.current = Math.max(viewsRevision.current, dto.viewsRevision);
  const viewSaves = useRef<Promise<unknown>>(Promise.resolve());
  const saveViews = useCallback((views: Parameters<typeof pageViewOps>[0]) => {
    const run = viewSaves.current.catch(() => undefined).then(async () => {
      const saved = await saveAllTasksViews({ revision: viewsRevision.current, ops: pageViewOps(views) });
      viewsRevision.current = saved.viewsRevision;
      return saved;
    });
    viewSaves.current = run;
    return run;
  }, []);

  const edit = useCallback(async (ops: MichiDbEditOp[], label: string, options?: DbEditOptions): Promise<boolean> => {
    const current = dtoRef.current;
    if (!current || ops.length === 0) return false;
    setNotice(null);
    const plan = planAllTasksEdit(current, ops);
    if (!plan.ok) {
      setNotice({ text: plan.reason, tone: 'info' });
      return false;
    }
    const written: WrittenBatch[] = [];
    try {
      if (plan.views.length) {
        const saved = await saveViews(plan.views);
        replace((next) => ({ ...next, views: saved.views, viewsRevision: saved.viewsRevision }));
      }
      // One write per workspace's task database, not one atomic write: Undo puts back each one written.
      for (const [databaseId, rowOps] of plan.rows) {
        const source = current.sources.find((item) => item.databaseId === databaseId)!;
        const identity = { backendConnectionId: entityConnectionId(databaseId), workspaceId: source.workspaceId };
        const answer = await editPageDatabase(databaseId, { revision: source.revision, ops: rowOps }, identity);
        replace((next) => replaceSource(next, answer.database));
        const batchId = answer.changes.applied[0]?.batchId;
        if (batchId) written.push({ batchId, ...identity, databaseId });
        notifyPageChanged({ ...identity, databaseId });
      }
    } catch (cause) {
      const conflict = pageEditFailure(cause) === 'stale';
      setNotice({ text: conflict ? 'All tasks just changed, so it was refreshed. Try again.' : cause instanceof Error ? cause.message : "Couldn't save that just now.", tone: 'error' });
      if (written.length) recordUndo({ label: 'Only part of it was saved', undo: undoWritten(written), toast: true });
      refresh();
      return false;
    }
    // A move or a delete takes a task out of where it was, so its toast offers Undo.
    if (written.length) recordUndo({ label, undo: undoWritten(written), toast: options?.undo === true || ops.some((op) => op.op.endsWith('.delete')) });
    return true;
  }, [refresh, replace, saveViews, undoWritten]);

  const services = useMemo(() => ({
    notice: (text: string, tone: MichiNoticeTone = 'info') => setNotice({ text, tone }),
  }), []);

  return (
    <main className="area-settings michi-doc space-doc spaces-home all-tasks" aria-labelledby="all-tasks-title">
      <div className="area-settings__doc spaces-home__doc all-tasks__doc">
        <header className="spaces-home__head">
          <p className="area-settings__kicker">Every workspace</p>
          <div className="spaces-home__title-row">
            <h1 id="all-tasks-title" className="spaces-home__title">All tasks</h1>
            {db && (
              <span className="all-tasks__count michi-doc-mono">
                <span aria-hidden="true">{db.rows.length}</span>
                <span className="sr-only">{db.rows.length === 1 ? '1 task' : `${db.rows.length} tasks`}</span>
              </span>
            )}
          </div>
          <p className="spaces-home__updated">Each task stays in its own workspace's Tasks database; moving a card here changes it there.</p>
        </header>
        {!db || !live ? (
          error
            ? (
              <div className="michi-doc-retry">
                <p className="michi-doc-unknown" role="alert">{error}</p>
                <Button variant="ghost" size="sm" onClick={refresh}>Retry</Button>
              </div>
            )
            : <p className="michi-doc-unknown" role="status">Reading every workspace's tasks…</p>
        ) : (
          <TaskActivityContext.Provider value={activity}>
            <LiveThreadsContext.Provider value={live}>
              {notice && <p className="michi-doc-unknown" role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
              {error && <p className="all-tasks__hint" role="status">Couldn't read the tasks again just now; these are from the last read.</p>}
              {dto?.sources.length === 0 && (
                <p className="all-tasks__hint">No tasks yet. Add a Task board to a page, or ask the assistant to gather a workspace's tasks from its conversations.</p>
              )}
              {states.failed && <p className="all-tasks__hint" role="status">Couldn't read where the linked conversations stand just now.</p>}
              <DatabaseView db={db} edit={edit} viewId={viewId} onViewChange={setViewId} threadOf={() => undefined} now={Date.now()} services={services} />
            </LiveThreadsContext.Provider>
          </TaskActivityContext.Provider>
        )}
      </div>
    </main>
  );
}
