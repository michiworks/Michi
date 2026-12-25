import { lazy, Suspense, useEffect, useMemo } from 'react';
import type { BotMadePage } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';
import { subscribeBotsChanged } from '../../../../state/bots/botsChangedFeed';
import { useBot, useMadePage } from '../../../../state/bots/workHooks';
import { pagePaneId, type PagePaneItem } from '../../../../state/paneItems';
import { notifyPageChanged } from '../../../../state/pages/pageEvents';
import { DocumentSkeleton } from '../../../ui/Loading';
import { ExternalLinkIcon } from '../../icons';
import { PageBotProvider } from '../../pageview/pageBot';
import type { PageHead } from '../../spaces/PagePane';
import { SideCaption } from '../SideCaption';
import { useMadeNotes } from './useMadeNotes';

const PagePane = lazy(() => import('../../spaces/PagePane'));

/** A Bot at work tells of every action: the page is read again at most this often. */
const LIVE_MS = 1_000;

/**
 * Reads the page again as Bots work, so what one writes appears while it
 * is on screen. Its database and its file are read with it: they listen
 * for the workspace's pages (state/pages/pageEvents.ts).
 */
function useLive(workspaceId: string | null): void {
  useEffect(() => {
    if (!workspaceId) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = null;
        notifyPageChanged({ backendConnectionId: LOCAL_BACKEND_CONNECTION_ID, workspaceId });
      }, LIVE_MS);
    };
    const stop = subscribeBotsChanged({ changed: soon, reopened: soon });
    return () => { stop(); if (timer) clearTimeout(timer); };
  }, [workspaceId]);
}

const paneItem = ({ id: pageId, workspaceId, title }: BotMadePage): PagePaneItem => ({
  id: pagePaneId(LOCAL_BACKEND_CONNECTION_ID, workspaceId, pageId), kind: 'page', projectId: workspaceId, treeId: null,
  title: title || 'Page', createdAt: 0, backendConnectionId: LOCAL_BACKEND_CONNECTION_ID, workspaceId, pageId,
});

/** A page a Bot made, beside its Bot. */
export function BotMadeView({ pageId, onBack, onClose }: { pageId: string; onBack?: () => void; onClose: () => void }) {
  const made = useMadePage(pageId);
  const item = useMemo(() => (made ? paneItem(made) : null), [made]);
  const bot = useMadeNotes(made, useBot(made?.botId ?? null));
  useLive(made?.workspaceId ?? null);
  const caption = (head?: PageHead) => (
    <SideCaption title={head?.title ?? item?.title ?? 'Page'} under={head?.under} onBack={onBack} onClose={onClose}
      menu={head?.openInPages && [{ id: 'open-in-pages', label: 'Open in Pages', icon: <ExternalLinkIcon />, onSelect: head.openInPages }]} />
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
