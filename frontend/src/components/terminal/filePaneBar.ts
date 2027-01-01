import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { MenuItem } from '../ContextMenu';

/**
 * What a File pane tells the bar above it. The pane has no row of its own:
 * its caption, its tab in a zoom and a phone's title draw these.
 */
export interface FilePaneBar {
  /** The file's own name; the pane's title can be a label given to it. */
  name: string;
  /** The folder it is in, without the name. */
  folder: string;
  /** The whole path, with the line a link opened it at. */
  path: string;
  /** Rendered or source, where the file has both. */
  source?: { on: boolean; toggle: () => void };
  /** 'updated': just read again after a change on disk; 'waiting': changed, and held for a comment being written; 'removed': gone, and still shown. */
  notice?: 'updated' | 'waiting' | 'removed';
  reload: () => void;
  /** The ⋯ menu's file actions. */
  actions: MenuItem[];
  /** Lines or pixels, size and time, under them. */
  facts: string;
}

const bars = new Map<string, FilePaneBar>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The pane's part: the bar above shows what it last gave here, until the pane goes. */
export function usePublishFilePaneBar(paneId: string, bar: FilePaneBar): void {
  const latest = useRef(bar);
  useLayoutEffect(() => {
    latest.current = bar;
    bars.set(paneId, bar);
    for (const listener of listeners) listener();
  }, [paneId, bar]);
  useLayoutEffect(() => () => {
    // A pane on its way out must not take the bar of the one that replaced it.
    if (bars.get(paneId) !== latest.current) return;
    bars.delete(paneId);
    for (const listener of listeners) listener();
  }, [paneId]);
}

export function useFilePaneBar(paneId: string | undefined): FilePaneBar | undefined {
  const snapshot = useCallback(() => (paneId ? bars.get(paneId) : undefined), [paneId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
