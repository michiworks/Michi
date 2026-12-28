import { useLayoutEffect, useSyncExternalStore } from 'react';
import { usePaneShown } from '../../hooks/paneShown';

/**
 * The conversations Bot mode has up in this window: a Bot's own and the
 * one the last page on its right shows; on a phone, only the one on the top
 * page of the stack (the pages under it are hidden and inert). Each
 * BotConversation names its own while it is mounted on a page that is not hidden, and Bot mode is mounted only while the Bots
 * area is the current page, so nothing here outlives what the window shows.
 *
 * This is Bot mode's side of "shown in this window", beside the Dashboard
 * strip's and the Companion panel's (companionPanel.ts). Nothing reads it but
 * state/attention/targetVisibility.ts, which also measures whether Bot mode's
 * strip keeps a pane scrolled away, and useFailureSeen.ts and
 * usePanePresenceIntegration.ts for the list.
 */

/** One entry per mounted conversation, so the same one mounted twice leaves only with its last. */
const mounted = new Map<symbol, string>();
let nodeIds: readonly string[] = [];
const listeners = new Set<() => void>();

function changed(): void {
  nodeIds = [...new Set(mounted.values())];
  for (const listener of [...listeners]) listener();
}

/** Bot mode has the conversation up from now until the returned function is called. */
export function showInBotMode(nodeId: string): () => void {
  if (!nodeId) return () => {};
  const entry = Symbol(nodeId);
  mounted.set(entry, nodeId);
  changed();
  return () => {
    if (mounted.delete(entry)) changed();
  };
}

/** Bot mode has the conversation up, on a page that is not hidden. Whether its strip keeps it in view is targetVisibility's to measure. */
export function isInBotMode(nodeId: string): boolean {
  return nodeIds.includes(nodeId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getNodeIds = () => nodeIds;

/** The conversations isInBotMode answers true for; the same array until they change. */
export function useBotModeNodeIds(): readonly string[] {
  return useSyncExternalStore(subscribe, getNodeIds, getNodeIds);
}

const neverChanges = () => () => {};

/**
 * BotConversation's own: its conversation is up for as long as it is mounted
 * and its page is not a hidden one (a phone page under the top of the stack,
 * BotMode's PaneShownContext; a desktop has none, so nothing there is hidden).
 * Named in the commit that paints it, so nothing asks about it twice for a frame.
 */
export function useShownInBotMode(nodeId: string): void {
  const page = usePaneShown();
  const hidden = useSyncExternalStore(page?.subscribe ?? neverChanges, () => page?.hidden ?? false, () => false);
  useLayoutEffect(() => (hidden ? undefined : showInBotMode(nodeId)), [nodeId, hidden]);
}

/** @testonly Nothing is up in Bot mode. */
export function resetBotModeShownForTests(): void {
  mounted.clear();
  changed();
}
