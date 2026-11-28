import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, ViewMode } from './chatTypes';
import { isPaneItem, type PaneItem } from './paneItems';
import { arrangeBoundPaneMap, boundReviewPaneId, reorderBoundPanes } from './boundReviewPanes';
export type { ViewMode } from './chatTypes';

type PaneUpdater<T> = T | ((prev: T) => T);

const PANE_OPEN_KEY = 'michi:panes:open';
const PANE_FOCUS_KEY = 'michi:panes:focus';
const PANE_ITEMS_KEY = 'michi:panes:items:v1';
const PANE_ZOOM_KEY = 'michi:panes:zoom';

function paneSlotKey(projectId: string, treeId: string | null): string {
  return `${projectId}::${treeId ?? 'workspace'}`;
}

function readPaneMap<T>(key: string, fallback: T): T {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
  } catch { /* corrupt or missing */ }
  return fallback;
}

function writePaneMap(key: string, value: unknown): void {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* quota or private browsing */ }
}

/**
 * The threads this window had panes in for `projectId`, from the pane maps a
 * reload keeps (sessionStorage). Boot uses it to guess the visible thread of
 * a remote workspace before its metadata answers.
 */
export function rememberedPaneTreeIds(projectId: string): string[] {
  if (typeof window === 'undefined') return [];
  const prefix = `${projectId}::`;
  const keys = [
    ...Object.keys(readPaneMap<Record<string, unknown>>(PANE_FOCUS_KEY, {})),
    ...Object.keys(readPaneMap<Record<string, unknown>>(PANE_OPEN_KEY, {})),
  ];
  return [...new Set(keys.filter((key) => key.startsWith(prefix) && key !== `${prefix}workspace`)
    .map((key) => key.slice(prefix.length)))];
}

/** The pane that takes the focus when the focused `closedId` closes: the one before it, else the first left. */
export function paneAfterClose(panes: readonly string[], closedId: string): string | null {
  return panes[panes.indexOf(closedId) - 1] ?? panes.find((id) => id !== closedId) ?? null;
}

/** paneAfterClose when `closedId` takes its bound Review with it: neither of the two takes the focus. */
function paneAfterPairClose(panes: readonly string[], closedId: string): string | null {
  const review = boundReviewPaneId(closedId);
  const closing = (id: string) => id === closedId || id === review;
  const at = panes.indexOf(closedId);
  for (let i = at - 1; i >= 0; i -= 1) if (!closing(panes[i])) return panes[i];
  return panes.find((id) => !closing(id)) ?? null;
}

function readPaneItems(): Record<string, PaneItem> {
  const parsed = readPaneMap<Record<string, unknown>>(PANE_ITEMS_KEY, {});
  const items: Record<string, PaneItem> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (isPaneItem(value) && value.id === id) items[id] = value;
  }
  return items;
}

/**
 * Remove a set of dead node ids from the pane maps across EVERY pane key
 * (every `projectId::treeId` slot), not just the active one. This is the core
 * of the "a node deleted in one view/tab still has an open pane in another"
 * fix: `deleteNode`/`trimNode` only clear the pane key they run in, so a node
 * that becomes `deletedAt` via sync (or a delete dispatched while a different
 * tree/tab is active) can linger in some other slot's `openPanes`.
 *
 * Identity-preserving: returns the SAME map references when nothing was dead,
 * and preserves each untouched pane-key array by reference, so a wiring effect
 * can bail out cheaply without forcing spurious re-renders. A focused pane that
 * pointed at a dead id falls back to the last remaining pane in that key (or
 * null when none remain).
 */
export function prunePaneMaps(
  openPanesMap: Record<string, string[]>,
  focusedPaneMap: Record<string, string | null>,
  deadIds: ReadonlySet<string>,
): { openPanesMap: Record<string, string[]>; focusedPaneMap: Record<string, string | null> } {
  if (deadIds.size === 0) return { openPanesMap, focusedPaneMap };

  let openChanged = false;
  const nextOpen: Record<string, string[]> = {};
  for (const [key, panes] of Object.entries(openPanesMap)) {
    if (!panes.some((id) => deadIds.has(id))) {
      nextOpen[key] = panes; // untouched key keeps its array reference
      continue;
    }
    openChanged = true;
    nextOpen[key] = panes.filter((id) => !deadIds.has(id));
  }
  if (!openChanged) return { openPanesMap, focusedPaneMap };

  let focusChanged = false;
  const nextFocused: Record<string, string | null> = {};
  for (const [key, focused] of Object.entries(focusedPaneMap)) {
    if (focused !== null && deadIds.has(focused)) {
      focusChanged = true;
      const remaining = nextOpen[key] ?? [];
      nextFocused[key] = remaining.length > 0 ? remaining[remaining.length - 1] : null;
    } else {
      nextFocused[key] = focused;
    }
  }

  return {
    openPanesMap: nextOpen,
    focusedPaneMap: focusChanged ? nextFocused : focusedPaneMap,
  };
}

/**
 * The pane a zoomed slot fills the strip with, or null. Zoom follows focus
 * across the strip's panes; while a browser item (which lives in the dock,
 * not the strip) has focus, the strip keeps the pane it zoomed last. A strip
 * with one pane is already full width, so nothing is zoomed.
 */
function resolveZoomedPane(
  target: string | null | undefined,
  panes: readonly string[],
  items: Record<string, PaneItem>,
  focused: string | null,
): string | null {
  if (!target) return null;
  const strip = panes.filter((id) => items[id]?.kind !== 'browser');
  if (strip.length < 2) return null;
  if (focused && strip.includes(focused)) return focused;
  return strip.includes(target) ? target : null;
}

/**
 * Single-page mode keeps every slot pane as a tab and shows one page: the
 * focused tab, else the last one. Browser items live in the dock, not in tabs.
 */
export function singlePageVisiblePanes(
  panes: string[],
  items: Record<string, PaneItem>,
  focused: string | null,
): string[] {
  const tabs = panes.filter((id) => items[id]?.kind !== 'browser');
  if (tabs.length <= 1) return panes;
  const page = focused && tabs.includes(focused) ? focused : tabs[tabs.length - 1];
  return panes.filter((id) => id === page || items[id]?.kind === 'browser');
}

/**
 * Motion scope for the pane strip. A new scope reads as a new view: panes swap
 * without enter/exit or width motion (thread switches). Single-page mode adds
 * the page pane so switching tabs moves like a thread switch, not open + close.
 */
export function paneScopeKey(
  project: Pick<Project, 'id' | 'activeTreeId'> | null | undefined,
  pagePane = '',
): string {
  const base = `${project?.id ?? ''}::${project?.activeTreeId ?? ''}`;
  return pagePane ? `${base}::${pagePane}` : base;
}

interface UsePaneStateArgs {
  projects: Project[];
  activeProjectId: string | null;
  singlePage?: boolean;
}

export function usePaneState({ projects, activeProjectId, singlePage = false }: UsePaneStateArgs) {
  const [openPanesMap, setOpenPanesMapState] = useState<Record<string, string[]>>(
    () => arrangeBoundPaneMap(readPaneMap<Record<string, string[]>>(PANE_OPEN_KEY, {})),
  );
  // Every write keeps a bound Review right after its chat and closes it with
  // its chat (boundReviewPanes.ts), whichever caller wrote the list.
  const setOpenPanesMap = useCallback((update: PaneUpdater<Record<string, string[]>>) => {
    setOpenPanesMapState((prev) => {
      const next = typeof update === 'function' ? (update as (p: Record<string, string[]>) => Record<string, string[]>)(prev) : update;
      return next === prev ? prev : arrangeBoundPaneMap(next);
    });
  }, []);
  const [focusedPaneMap, setFocusedPaneMap] = useState<Record<string, string | null>>(
    () => readPaneMap<Record<string, string | null>>(PANE_FOCUS_KEY, {}),
  );
  const [paneItems, setPaneItems] = useState<Record<string, PaneItem>>(readPaneItems);
  // Slot key -> the pane it zoomed last. Present only while the slot is zoomed.
  const [zoomMap, setZoomMap] = useState<Record<string, string>>(
    () => readPaneMap<Record<string, string>>(PANE_ZOOM_KEY, {}),
  );
  const [viewMode, setViewModeState] = useState<ViewMode>('two');

  const activeProjectForPane = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );
  const paneKey = activeProjectForPane
    ? paneSlotKey(activeProjectForPane.id, activeProjectForPane.activeTreeId)
    : null;

  // Stable callbacks below read the latest active tree slot through this ref.
  const paneKeyRef = useRef(paneKey);
  paneKeyRef.current = paneKey;

  const slotPanes = paneKey ? openPanesMap[paneKey] : undefined;
  const focusedPane = paneKey ? focusedPaneMap[paneKey] ?? null : null;
  const openPanes = useMemo(
    () => singlePage
      ? singlePageVisiblePanes(slotPanes ?? [], paneItems, focusedPane)
      : slotPanes ?? [],
    [singlePage, slotPanes, paneItems, focusedPane],
  );
  // Single-page mode only: every slot pane except browser items, in order.
  const tabPanes = useMemo(
    () => singlePage ? (slotPanes ?? []).filter((id) => paneItems[id]?.kind !== 'browser') : undefined,
    [singlePage, slotPanes, paneItems],
  );
  const pagePane = singlePage ? openPanes.find((id) => paneItems[id]?.kind !== 'browser') ?? '' : '';
  const zoomTarget = paneKey ? zoomMap[paneKey] ?? null : null;
  const zoomedPane = useMemo(
    () => resolveZoomedPane(zoomTarget, openPanes, paneItems, focusedPane),
    [zoomTarget, openPanes, paneItems, focusedPane],
  );

  const setOpenPanes = useCallback((updater: PaneUpdater<string[]>) => {
    const key = paneKeyRef.current;
    if (!key) return;
    setOpenPanesMap((prev) => {
      const cur = prev[key] ?? [];
      const next = typeof updater === 'function' ? (updater as (p: string[]) => string[])(cur) : updater;
      return { ...prev, [key]: next };
    });
  }, [setOpenPanesMap]);

  const setFocusedPane = useCallback((updater: PaneUpdater<string | null>) => {
    const key = paneKeyRef.current;
    if (!key) return;
    setFocusedPaneMap((prev) => {
      const cur = prev[key] ?? null;
      const next =
        typeof updater === 'function'
          ? (updater as (p: string | null) => string | null)(cur)
          : updater;
      return { ...prev, [key]: next };
    });
  }, []);

  const retainProjectPaneKeys = useCallback((projectId: string | null) => {
    setOpenPanesMap((prev) => {
      const next: typeof prev = {};
      for (const [key, value] of Object.entries(prev)) {
        if (projectId && key.startsWith(`${projectId}::`)) next[key] = value;
      }
      return next;
    });
    setFocusedPaneMap((prev) => {
      const next: typeof prev = {};
      for (const [key, value] of Object.entries(prev)) {
        if (projectId && key.startsWith(`${projectId}::`)) next[key] = value;
      }
      return next;
    });
    setZoomMap((prev) => {
      const next: typeof prev = {};
      for (const [key, value] of Object.entries(prev)) {
        if (projectId && key.startsWith(`${projectId}::`)) next[key] = value;
      }
      return next;
    });
  }, [setOpenPanesMap]);

  const setPaneSlot = useCallback(
    (projectId: string, treeId: string, panes: string[], focused: string | null) => {
      const key = `${projectId}::${treeId}`;
      setOpenPanesMap((prev) => ({ ...prev, [key]: panes }));
      setFocusedPaneMap((prev) => ({ ...prev, [key]: focused }));
    },
    [setOpenPanesMap],
  );

  /** Puts a closed pane back where it was in its slot (Undo of a close), focused when it was. */
  const restorePaneInSlot = useCallback(
    (slot: { projectId: string; treeId: string | null }, paneId: string, index: number, focused: boolean) => {
      const key = paneSlotKey(slot.projectId, slot.treeId);
      setOpenPanesMap((prev) => {
        const cur = prev[key] ?? [];
        if (cur.includes(paneId)) return prev;
        const at = Math.max(0, Math.min(index, cur.length));
        return { ...prev, [key]: [...cur.slice(0, at), paneId, ...cur.slice(at)] };
      });
      if (focused) setFocusedPaneMap((prev) => ({ ...prev, [key]: paneId }));
    },
    [setOpenPanesMap],
  );

  const ensurePaneSlot = useCallback((projectId: string, treeId: string, rootNodeId: string) => {
    const key = `${projectId}::${treeId}`;
    setOpenPanesMap((prev) => (prev[key]?.length ? prev : { ...prev, [key]: [rootNodeId] }));
    setFocusedPaneMap((prev) => (prev[key] ? prev : { ...prev, [key]: rootNodeId }));
  }, [setOpenPanesMap]);

  // Mirror both pane maps so prunePaneIds can compute the prune against the
  // latest values outside any setState updater (updaters must stay pure) while
  // keeping the callback stable for the wiring effect.
  const openPanesMapRef = useRef(openPanesMap);
  openPanesMapRef.current = openPanesMap;
  const focusedPaneMapRef = useRef(focusedPaneMap);
  focusedPaneMapRef.current = focusedPaneMap;
  const paneItemsRef = useRef(paneItems);
  paneItemsRef.current = paneItems;
  const zoomMapRef = useRef(zoomMap);
  zoomMapRef.current = zoomMap;

  const clearZoom = useCallback((keys: readonly string[]) => {
    setZoomMap((prev) => {
      if (!keys.some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  }, []);

  // Remember where zoom followed focus, and drop a zoom with nothing left to fill.
  useEffect(() => {
    if (!paneKey || !zoomTarget) return;
    if (zoomedPane === null) {
      const strip = (slotPanes ?? []).filter((id) => paneItems[id]?.kind !== 'browser');
      if (strip.length < 2 || !strip.includes(zoomTarget)) clearZoom([paneKey]);
      return;
    }
    if (zoomedPane !== zoomTarget) setZoomMap((prev) => ({ ...prev, [paneKey]: zoomedPane }));
  }, [paneKey, zoomTarget, zoomedPane, slotPanes, paneItems, clearZoom]);

  // Persist pane layout to sessionStorage so refresh restores it.
  useEffect(() => { writePaneMap(PANE_OPEN_KEY, openPanesMap); }, [openPanesMap]);
  useEffect(() => { writePaneMap(PANE_FOCUS_KEY, focusedPaneMap); }, [focusedPaneMap]);
  useEffect(() => { writePaneMap(PANE_ITEMS_KEY, paneItems); }, [paneItems]);
  useEffect(() => { writePaneMap(PANE_ZOOM_KEY, zoomMap); }, [zoomMap]);
  useEffect(() => {
    const flush = () => {
      writePaneMap(PANE_OPEN_KEY, openPanesMapRef.current);
      writePaneMap(PANE_FOCUS_KEY, focusedPaneMapRef.current);
      writePaneMap(PANE_ITEMS_KEY, paneItemsRef.current);
      writePaneMap(PANE_ZOOM_KEY, zoomMapRef.current);
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  /**
   * Remove `deadIds` from EVERY pane key. Used by the chatStore effect that
   * closes panes whose node became `deletedAt` — including panes in a tree/tab
   * that isn't currently active, which `deleteNode`/`trimNode` (scoped to the
   * active pane key) can't reach. No-op (no setState) when nothing was open for
   * those ids, so it's safe to call on every nodes change.
   */
  const prunePaneIds = useCallback((deadChatIds: ReadonlySet<string>) => {
    // A dead chat's Review goes with it.
    const deadIds = new Set(deadChatIds);
    for (const id of deadChatIds) deadIds.add(boundReviewPaneId(id));
    const { openPanesMap: nextOpen, focusedPaneMap: nextFocused } = prunePaneMaps(
      openPanesMapRef.current,
      focusedPaneMapRef.current,
      deadIds,
    );
    if (nextOpen !== openPanesMapRef.current) setOpenPanesMap(nextOpen);
    if (nextFocused !== focusedPaneMapRef.current) setFocusedPaneMap(nextFocused);
    // A zoomed pane that died ends its slot's zoom rather than passing it on.
    clearZoom(Object.entries(zoomMapRef.current)
      .filter(([key, target]) => deadIds.has(target) || deadIds.has(focusedPaneMapRef.current[key] ?? ''))
      .map(([key]) => key));
  }, [clearZoom, setOpenPanesMap]);

  const openPane = useCallback(
    (nodeId: string) => {
      setOpenPanes((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
      setFocusedPane(nodeId);
    },
    [setFocusedPane, setOpenPanes],
  );

  const registerPaneItem = useCallback((item: PaneItem) => {
    setPaneItems((prev) => prev[item.id] === item ? prev : { ...prev, [item.id]: item });
  }, []);

  const updatePaneItem = useCallback((id: string, patch: Partial<PaneItem>) => {
    setPaneItems((prev) => {
      const current = prev[id];
      if (!current) return prev;
      const next = { ...current, ...patch, id: current.id, kind: current.kind } as PaneItem;
      return { ...prev, [id]: next };
    });
  }, []);

  const replacePaneItem = useCallback((id: string, item: PaneItem) => {
    setPaneItems((prev) => {
      const current = prev[id];
      if (!current) return prev;
      const next = { ...item, id, width: item.width ?? current.width } as PaneItem;
      return { ...prev, [id]: next };
    });
  }, []);

  const removePaneItem = useCallback((id: string) => {
    setPaneItems((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const setPaneItemWidth = useCallback((id: string, width: number | undefined) => {
    setPaneItems((prev) => {
      const current = prev[id];
      if (!current || current.width === width) return prev;
      const next = { ...current } as PaneItem;
      if (width === undefined) delete next.width;
      else next.width = width;
      return { ...prev, [id]: next };
    });
  }, []);

  const openPaneInTree = useCallback(
    (projectId: string, treeId: string | null, nodeId: string) => {
      const key = paneSlotKey(projectId, treeId);
      setOpenPanesMap((prev) => {
        const cur = prev[key] ?? [];
        return cur.includes(nodeId) ? prev : { ...prev, [key]: [...cur, nodeId] };
      });
      setFocusedPaneMap((prev) => ({ ...prev, [key]: nodeId }));
    },
    [setOpenPanesMap],
  );

  /** Open a pane in an explicit tree slot without stealing that slot's focus.
   * Background stream events must not move the user between panes or trees. */
  const appendPaneInTree = useCallback(
    (projectId: string, treeId: string, nodeId: string) => {
      const key = `${projectId}::${treeId}`;
      setOpenPanesMap((prev) => {
        const cur = prev[key] ?? [];
        return cur.includes(nodeId) ? prev : { ...prev, [key]: [...cur, nodeId] };
      });
    },
    [setOpenPanesMap],
  );

  const closePane = useCallback(
    (nodeId: string) => {
      const key = paneKeyRef.current;
      // A chat's bound Review closes with it (the list's arrangement drops it too).
      const review = boundReviewPaneId(nodeId);
      const closing = (id: string) => id === nodeId || id === review;
      if (key && zoomMapRef.current[key]) {
        const panes = openPanesMapRef.current[key] ?? [];
        const items = paneItemsRef.current;
        const zoomed = resolveZoomedPane(zoomMapRef.current[key], panes, items, focusedPaneMapRef.current[key] ?? null);
        const strip = panes.filter((id) => !closing(id) && items[id]?.kind !== 'browser');
        // Closing the zoomed pane ends the zoom; focus moves on unzoomed.
        if ((zoomed !== null && closing(zoomed)) || strip.length < 2) clearZoom([key]);
      }
      setOpenPanes((prev) => {
        setFocusedPane((cur) => (cur !== null && closing(cur) ? paneAfterPairClose(prev, nodeId) : cur));
        return prev.filter((id) => !closing(id));
      });
    },
    [clearZoom, setFocusedPane, setOpenPanes],
  );

  const [focusNonce, setFocusNonce] = useState(0);

  const focusPane = useCallback(
    (nodeId: string) => {
      setOpenPanes((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
      setFocusedPane(nodeId);
      setFocusNonce((n) => n + 1);
    },
    [setFocusedPane, setOpenPanes],
  );

  /** Zoom `nodeId` (focusing it) so it fills the strip, or end the zoom with null. */
  const zoomPane = useCallback(
    (nodeId: string | null) => {
      const key = paneKeyRef.current;
      if (!key) return;
      if (nodeId === null) {
        clearZoom([key]);
        return;
      }
      focusPane(nodeId);
      setZoomMap((prev) => (prev[key] === nodeId ? prev : { ...prev, [key]: nodeId }));
    },
    [clearZoom, focusPane],
  );

  // Reorder an open pane: move `fromId` so it sits at the index currently
  // occupied by `toId`. No-op when either id isn't currently open or the two
  // are the same. Used by tab-strip and pane-header drag-and-drop. A chat and
  // its bound Review move as one (reorderBoundPanes).
  const reorderPane = useCallback(
    (fromId: string, toId: string) => {
      if (fromId === toId) return;
      setOpenPanes((prev) => reorderBoundPanes(prev, fromId, toId));
    },
    [setOpenPanes],
  );

  const setViewMode = useCallback((mode: ViewMode) => {
    setViewModeState(mode);
  }, []);

  return {
    openPanes,
    /** Every pane of the active slot; openPanes shows only some in single-page mode. */
    slotPanes,
    tabPanes,
    pagePane,
    focusedPane,
    zoomedPane,
    focusNonce,
    paneItems,
    viewMode,
    /** Every open-pane slot for EVERY project/tree, keyed by `${projectId}::${treeId ??
     *  'workspace'}` exactly as `paneSlotKey` produces it — not just the active project's
     *  currently-focused slot. Read-only: exposed for consumers (e.g. Pane Presence reporting)
     *  that need visibility into panes open in a background tree/tab, not for mutation — use the
     *  callbacks above (`setPaneSlot`, `openPaneInTree`, etc.) to change pane state. */
    openPanesMap,
    setOpenPanes,
    setFocusedPane,
    openPane,
    registerPaneItem,
    updatePaneItem,
    replacePaneItem,
    removePaneItem,
    setPaneItemWidth,
    openPaneInTree,
    appendPaneInTree,
    closePane,
    focusPane,
    zoomPane,
    reorderPane,
    setViewMode,
    retainProjectPaneKeys,
    setPaneSlot,
    restorePaneInSlot,
    ensurePaneSlot,
    prunePaneIds,
  };
}
