import { useEffect } from 'react';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { subscribeBotsChanged } from '../../../../state/bots/botsChangedFeed';
import { notifyPageChanged } from '../../../../state/pages/pageEvents';

/** A Bot at work tells of every action: the page is read again at most this often. */
const LIVE_MS = 1_000;

/**
 * Reads the workspace's pages again as Bots work, so what one writes appears while it
 * is on screen. Its database and its file are read with it: they listen
 * for the workspace's pages (state/pages/pageEvents.ts).
 */
export function useLivePages(workspaceId: string | null): void {
  useEffect(() => {
    if (!workspaceId) return undefined;
    const backendConnectionId = entityConnectionId(workspaceId);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = null;
        notifyPageChanged({ backendConnectionId, workspaceId });
      }, LIVE_MS);
    };
    const its = (connectionId: string) => { if (connectionId === backendConnectionId) soon(); };
    const stop = subscribeBotsChanged({ changed: (_, connectionId) => its(connectionId), reopened: its });
    return () => { stop(); if (timer) clearTimeout(timer); };
  }, [workspaceId]);
}
