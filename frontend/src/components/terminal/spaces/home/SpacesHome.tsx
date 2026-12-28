import React from 'react';
import { toast } from 'sonner';
import type { WorkspaceHomeSummaryDto } from 'michi-shared';
import { UpdateIcon } from '../../icons';
import { useSpaceActivity, useSpacesHome, useSpacesHomeWorkspaces } from '../../../../state/pages/useSpacesHome';
import { retryMetaAgentGuard, useMetaAgent } from '../../../../state/metaAgent/useMetaAgent';
import { metaAgentStatus, type MetaAgentStatusKind } from '../../../../state/metaAgent/metaAgentStatus';
import { firstRunActive, firstRunProgress, retrySpacesFirstRunNow, spacesHomeUpdating, useSpacesFirstRun } from '../../../../state/metaAgent/spacesFirstRun';
import { pauseMetaAgentMaintenance, refreshMetaAgentOverview, useMetaAgentOverview } from '../../../../state/metaAgent/useMetaAgentOverview';
import { retryStoppedMetaAgent, runMetaAgentUpdate, useMetaAgentUpdate } from '../../../../state/metaAgent/metaAgentUpdate';
import { requestWorkspaceHome } from '../../../../state/pages/workspaceHomeNav';
import { endsTextSelectionIn } from '../../../../lib/cardClick';
import { Button } from '../../../ui/controls';
import { useMinuteClock } from '../../content/home/useMinuteClock';
import { requestMetaAgentSettings } from '../../scheduled/metaAgent/metaAgentNav';
import { MetaAgentGuardAlert } from '../../settings/metaAgent/MetaAgentGuardAlert';
import { metaAgentRuntimeLabel } from '../../settings/metaAgent/runtimeCopy';
import { HomePlaceholder, useHomeDocument } from './HomeDocument';
import { SpaceActivityList } from './HomeActivity';
import { NewChatSheetSlot, type SpaceConversationScope } from './homeLinks';
import { DEFAULT_META_STATUS, MetaAgentStatusLine, type MetaAgentHomeStatus, type MetaAgentLineMode } from './MetaAgentStatusLine';
import { homeDateLabel, latestAgentWrite, splitHomeBlocks } from './homeFormat';
import { formatMichiAgo } from '../../content/michiFormat';
import { useHomeNavigation } from './useHomeNavigation';
import { LayoutRulesMenuButton } from '../layoutRules/LayoutRulesMenu';
import './home.css';
import { usePageArrival } from '../usePageArrival';
import { useFadeOnShow } from '../../useFadeOnShow';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';

export interface SpacesHomeViewProps {
  now?: Date;
}

/**
 * The status line's mode for each state; a failed restriction check shows its own alert instead. A finished first
 * read is an ordinary state here: the line shows only while paused, failing or on the first run (Q8).
 */
const LINE_MODE: Record<MetaAgentStatusKind, MetaAgentLineMode> = {
  offline: 'offline', 'guard-failed': 'stopped', 'not-running': 'not-running', unsupported: 'unavailable', stopped: 'stopped',
  'first-run': 'first-run', paused: 'paused', 'just-read': 'normal', normal: 'normal',
};

/** A table row on the Home whose first cell names a workspace opens that workspace's home. */
function useWorkspaceRowLinks(ref: React.RefObject<HTMLElement | null>, workspaces: readonly WorkspaceHomeSummaryDto[], connectionId: string) {
  React.useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const byName = new Map(workspaces.map((workspace) => [workspace.workspaceName.trim().toLowerCase(), workspace.workspaceId] as const));
    for (const row of Array.from(root.querySelectorAll<HTMLTableRowElement>('.spaces-home-blocks tbody tr'))) {
      const id = byName.get(row.cells[0]?.textContent?.trim().toLowerCase() ?? '');
      // A linked row opens its workspace, so a click on it does not also target the table's block.
      if (id) { row.setAttribute('data-home-workspace', id); row.setAttribute('data-michi-interactive', ''); }
      else { row.removeAttribute('data-home-workspace'); row.removeAttribute('data-michi-interactive'); }
    }
  });
  return React.useCallback((event: React.MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('a, button, input, textarea, [contenteditable="true"]')) return;
    const row = target.closest<HTMLElement>('tr[data-home-workspace]');
    const workspaceId = row?.getAttribute('data-home-workspace');
    if (row && workspaceId && !endsTextSelectionIn(row)) requestWorkspaceHome({ workspaceId, backendConnectionId: connectionId });
  }, [connectionId]);
}

/**
 * The Spaces landing page. It is a real page: its own blocks edit like any
 * other, and between them sit Space activity and the cards of conversations
 * started from a Space. What needs you is Today's (D13): the page's
 * `home-section` block, where Waiting stood, is one line that opens it.
 */

function SpacesHomeView({ now }: SpacesHomeViewProps) {
  const backendConnectionId = LOCAL_BACKEND_CONNECTION_ID;
  const clock = useMinuteClock(true);
  const home = useSpacesHome(backendConnectionId);
  const workspaces = useSpacesHomeWorkspaces(backendConnectionId);
  const activity = useSpaceActivity(backendConnectionId);
  const agent = useMetaAgent();
  const firstRun = useSpacesFirstRun(backendConnectionId);
  const overviewLoad = useMetaAgentOverview();
  const overview = overviewLoad.kind === 'ready' ? overviewLoad.overview : null;
  const update = useMetaAgentUpdate();
  const running = firstRunActive(firstRun.data);
  const doc = useHomeDocument({
    backendConnectionId,
    initial: home.data?.page ?? null,
    allowEmptyEditor: !running,
    workspaceHomes: firstRun.data?.workspaces ?? workspaces.data,
  });
  const page = doc.page;
  const pending = home.status === 'loading' && !page;
  const arriving = usePageArrival(pending, backendConnectionId) && !!page;
  const nav = useHomeNavigation(backendConnectionId, page?.id ?? null);
  const rootRef = React.useRef<HTMLElement>(null);
  const homes = firstRun.data?.workspaces ?? workspaces.data ?? [];
  const onBlocksClick = useWorkspaceRowLinks(rootRef, homes, backendConnectionId);
  const openWorkspace = React.useCallback((workspaceId: string) => requestWorkspaceHome({ workspaceId, backendConnectionId }), [backendConnectionId]);

  const info = agent.info;
  const agentState = metaAgentStatus({
    info, infoStatus: agent.status, firstRun, overview, offline: home.stale, runtimeLabel: metaAgentRuntimeLabel,
  });
  const offline = agentState.kind === 'offline';
  const failures = agentState.kind === 'guard-failed' ? agentState.guardFailures : [];
  const runtimeId = info?.resolved.runtimeId;
  const status: MetaAgentHomeStatus = {
    ...DEFAULT_META_STATUS,
    runtimeLabel: runtimeId ? metaAgentRuntimeLabel(runtimeId) : null,
    followsGlobal: info?.resolved.followsGlobal,
    lastWrite: latestAgentWrite(activity.data),
  };
  const mode = LINE_MODE[agentState.kind];
  // Only while paused, failing or on its first run (Q8).
  const showAgentStatus = mode !== 'normal' || update.phase === 'failed' || !!overview?.cursors?.some(cursor => cursor.problem);

  const staleFade = useFadeOnShow(home.stale);
  const errorFade = useFadeOnShow(home.status === 'error' && !page);
  const statusFade = useFadeOnShow(showAgentStatus && (offline || failures.length === 0));
  const skeleton = <div className="michi-doc-skeleton michi-doc-skeleton--short" aria-hidden="true">
    <span style={{ width: '46%', height: 24 }} /><span style={{ width: '62%' }} /><span style={{ height: 64 }} />
  </div>;

  const update_ = () => {
    home.refresh();
    workspaces.refresh();
    activity.refresh();
    doc.pageState.refresh();
    void runMetaAgentUpdate(backendConnectionId);
  };

  const retryGuard = async () => {
    await retryMetaAgentGuard();
    if (firstRun.data?.haltedReason || firstRunProgress(firstRun.data).failed.length > 0) await retrySpacesFirstRunNow(backendConnectionId);
  };

  const blocks = page?.blocks ?? [];
  const segments = splitHomeBlocks(blocks);
  const empty = page !== null && blocks.length === 0;
  const homeScope: SpaceConversationScope = { backendConnectionId, pageId: page?.id ?? null, workspaceId: null, workspaceName: null, pageTitle: 'Home' };

  return (
    <main data-arriving={arriving || undefined} ref={rootRef} className="area-settings michi-doc space-doc spaces-home spaces-landing term-scrollbar" aria-labelledby="spaces-home-title" onClick={onBlocksClick}>
      <div className="area-settings__doc spaces-home__doc">
        <NewChatSheetSlot scope={homeScope} />
        <header className="spaces-home__head">
          <div className="spaces-home__title-row" data-still="">
            <h1 id="spaces-home-title" className="sr-only">Pages</h1>
            <span className="spaces-home__title">{homeDateLabel(now ?? new Date(clock))}</span>
            <span className="spaces-home-spacer" />
            <Button size="sm" className="spaces-home__update" onClick={update_} disabled={offline || update.phase === 'running'} aria-busy={update.phase === 'running' || undefined}>
              <UpdateIcon size="sm" aria-hidden="true" />Update
            </Button>
            <LayoutRulesMenuButton pageId={page?.id ?? null} backendConnectionId={backendConnectionId} readOnly={offline} />
          </div>
          {page && blocks.length > 0 && <p className="spaces-home__updated">
            <time dateTime={new Date(page.updatedAt).toISOString()} title={new Date(page.updatedAt).toLocaleString()}>Updated {formatMichiAgo(page.updatedAt, clock)}</time>
          </p>}
        </header>
        {failures.length > 0 && !offline
          ? <MetaAgentGuardAlert failures={failures} onRetry={retryGuard} onChangeRuntime={requestMetaAgentSettings} />
          : showAgentStatus && <div data-upkeep="" data-fade-in={statusFade}><MetaAgentStatusLine
            status={status}
            showLastWrite={false}
            workspaces={workspaces.data}
            clock={clock}
            mode={mode}
            reason={agentState.reason}
            stop={agentState.stop}
            firstRunDays={info?.settings.firstRunDays}
            firstRun={firstRun.data}
            cursors={overview?.cursors}
            recentRuns={overview?.recentRuns}
            update={update}
            homeUpdating={spacesHomeUpdating(firstRun.data)}
            onOpenSettings={requestMetaAgentSettings}
            onResume={() => {
              pauseMetaAgentMaintenance(false).catch((reason: unknown) => {
                toast.error(reason instanceof Error && reason.message ? reason.message : 'Couldn’t resume Pages upkeep');
                void refreshMetaAgentOverview();
              });
            }}
            onRetry={() => retryStoppedMetaAgent(backendConnectionId)}
            onOpenWorkspace={openWorkspace}
            onRetryWorkspace={(workspaceId) => { void retrySpacesFirstRunNow(backendConnectionId, workspaceId); }}
          /></div>}
        {home.status === 'error' && !page && <p data-fade-in={errorFade} className="spaces-home-muted" role="alert">
          {home.error || 'The summary in Pages could not be loaded.'} <button type="button" className="spaces-home-link" onClick={home.refresh}>Retry</button>
        </p>}
        {home.stale && <p data-fade-in={staleFade} className="spaces-home-muted" role="status">Showing the last saved Home. Reconnect before editing.</p>}

        <div className="spaces-home-arrival" data-arriving={arriving || undefined}>
          {(pending || arriving) && <div className={arriving ? 'spaces-arrival-ghost' : undefined} aria-hidden={arriving || undefined} inert={arriving || undefined}>
            {skeleton}
            {pending && <p className="sr-only" role="status">Loading Pages…</p>}
          </div>}
          {doc.renderBlocks(segments.lead, 'lead')}
          {empty && <HomePlaceholder />}
        </div>
        {doc.renderBlocks(segments.middle, 'middle')}
        {empty && <HomePlaceholder title="This week’s focus" />}
        <SpaceActivityList key={backendConnectionId} items={activity.data} clock={clock} onOpen={nav.openActivity} />
        {doc.renderBlocks(segments.beforeThreads, 'before-threads')}
        {empty && <HomePlaceholder title="Workspaces" />}
        {empty && <HomePlaceholder title="Cross-workspace decisions" />}
        {doc.renderBlocks(segments.rest, 'rest')}
      </div>
    </main>
  );
}

export default SpacesHomeView;
