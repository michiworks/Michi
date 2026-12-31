import { lazy, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { BotMadePage } from 'michi-shared';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { dispatchBotRoute } from '../../../../state/bots/botRoute';
import { useBot, useMadePage, useTaskTree } from '../../../../state/bots/workHooks';
import { pagePaneId, type PagePaneItem } from '../../../../state/paneItems';
import { DocumentSkeleton } from '../../../ui/Loading';
import { HoverTip } from '../../../ui/Popover';
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, ListChecksIcon } from '../../icons';
import { PageBotProvider } from '../../pageview/pageBot';
import type { PageHead } from '../../spaces/PagePane';
import { SideCaption } from '../SideCaption';
import { madeIn } from './madeKind';
import { useLivePages } from './useLivePages';
import { useMadeNotes } from './useMadeNotes';
import { useWorkSnapshot } from './useWorkSnapshot';

const PagePane = lazy(() => import('../../spaces/PagePane'));

const paneItem = ({ id: pageId, workspaceId, title }: BotMadePage, backendConnectionId = entityConnectionId(pageId)): PagePaneItem => ({
  id: pagePaneId(backendConnectionId, workspaceId, pageId), kind: 'page', projectId: workspaceId, treeId: null,
  title: title || 'Page', createdAt: 0, backendConnectionId, workspaceId, pageId,
});

/** A page a Bot made, beside its Bot. `taskId`: the task whose page it was opened from, with the others of that task a step away. */
export function BotMadeView({ pageId, taskId = null, onBack, onClose }: { pageId: string; taskId?: string | null; onBack?: () => void; onClose: () => void }) {
  const made = useMadePage(pageId);
  const item = useMemo(() => (made ? paneItem(made) : null), [made]);
  const bot = useMadeNotes(made, useBot(made?.botId ?? null));
  useLivePages(made?.workspaceId ?? null);
  const source = taskId === null ? made?.task : undefined;
  const caption = (head?: PageHead) => (
    <>
      <SideCaption title={head?.title ?? item?.title ?? 'Page'} under={head?.under} onBack={onBack} onClose={onClose}
        pager={taskId !== null && <Pager taskId={taskId} pageId={pageId} />}
        menu={head?.openInPages && [{ id: 'open-in-pages', label: 'Open in Pages', icon: <ExternalLinkIcon />, onSelect: head.openInPages }]} />
      {source && (
        <button type="button" className="bot-mode__source" onClick={() => dispatchBotRoute({ type: 'over', page: { kind: 'task', taskId: source.id, stepId: null } })}>
          <ListChecksIcon /><span className="sr-only">Made for </span><span>{source.title}</span><ChevronRightIcon size="sm" />
        </button>
      )}
    </>
  );
  const waiting = <>{caption()}<div className="bot-mode__made"><DocumentSkeleton /></div></>;
  if (!item) return waiting;
  return (
    <PageBotProvider value={bot}>
      <Suspense fallback={waiting}>
        <PagePane item={item} head={caption} />
      </Suspense>
    </PageBotProvider>
  );
}

/** The step just taken and when: the page it leads to has a row of its own, and the keyboard stays on its button. */
let step: { to: 'Previous' | 'Next'; at: number } | null = null;
const STEP_MS = 3_000;

/** To the page before and after it, of those its task made. */
function Pager({ taskId, pageId }: { taskId: string; pageId: string }) {
  const { made } = useWorkSnapshot();
  const { tasks } = useTaskTree(taskId);
  const pages = madeIn(made, tasks);
  const at = pages.findIndex((page) => page.id === pageId);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!step || Date.now() - step.at > STEP_MS || (document.activeElement && document.activeElement !== document.body)) return;
    root.current?.querySelector<HTMLElement>(`[aria-label="${step.to}"]`)?.focus({ preventScroll: true });
  }, []);
  if (at < 0 || pages.length < 2) return null;
  const button = (label: 'Previous' | 'Next', to: number, icon: ReactNode) => (
    <HoverTip label={label}>
      <button type="button" className="t-icon-btn" aria-label={label} aria-disabled={!pages[to] || undefined} onClick={() => {
        if (!pages[to]) return;
        step = { to: label, at: Date.now() };
        dispatchBotRoute({ type: 'turn', page: { kind: 'made', pageId: pages[to].id } });
      }}>{icon}</button>
    </HoverTip>
  );
  return (
    <span ref={root} className="bot-mode__pager">
      {button('Previous', at - 1, <ChevronLeftIcon size="lg" />)}
      <span>{at + 1} / {pages.length}</span>
      {button('Next', at + 1, <ChevronRightIcon size="lg" />)}
    </span>
  );
}
