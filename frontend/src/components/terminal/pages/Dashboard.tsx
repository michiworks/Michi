import { lastInputWasKeyboard } from '../../../lib/inputModality';
import { useFresh } from '../../../motion/useFresh';
import { DUR } from '../../../motion/tokens';
import { PaneLoadNote, usePaneLoadArrival } from '../PaneLoadArrival';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { PageBesideContext } from '../../../state/pages/pageBeside';
import { createPaneShownStore, setPaneHidden, PaneShownContext, type PaneShownStore } from '../../../hooks/paneShown';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { paneTitle } from '../../../state/paneLabels';
import { useOptionalChatNodeReader, useChatActions, useChatPanes, useChatProjects, useStructuralSelector, shallowArrayEqual } from '../../../state/chatStore';
import { paneScopeKey } from '../../../state/paneState';
import type { ChatNodeState } from '../../../state/chatTypes';
import type { PagePaneItem } from '../../../state/paneItems';
import { agentResourceKey, identityOf } from '../../../state/agentIdentity';
import type { WorkflowRunPaneItem } from '../../../state/paneItems';
import { useOptionalWorkflowDomain, useWorkflowRunDetail } from '../../../state/workflowDomain';
import { useAgentDomain } from '../../../state/agentDomain';
import {
  createAgentRunNotificationTracker, isAgentRunNotificationCurrent, isAgentRunNotificationServerDecided, setAgentRunOpener,
} from '../../../state/agentRunNotifications';
import { isNodeShownInWindow } from '../../../state/attention/targetVisibility';
import { agentRunConversationId } from '../agentRuns/agentRunSubagent';
import { queuedRunPermission } from '../agentRuns/agentRunPermissionWaits';
import { useAgentRunOpener } from '../agentRuns/useAgentRunOpener';
import { usePrefs } from '../../../state/prefs';
import EmptyThreads from '../../EmptyThreads';
import ResizeHandle from '../../ResizeHandle';
import TPane from '../TPane';
import { setPaneDragWidth, usePaneDragWidth, withPaneDragWidth, type PaneDragWidth } from '../paneDragWidth';
import PaneErrorBoundary from '../PaneErrorBoundary';
import BrowserDock from '../BrowserDock';
import TerminalHome from './Home';
import { attentionTargetKey, presentAttention } from '../../../services/attention/policy';
import { toast } from 'sonner';
import { paneFileDropTarget } from '../paneFileDropTargets';
import { isFileDrag, useFileDropZone } from '../useFileDropZone';
import { FileDropOverlay } from '../PaneDragOverlays';
import { usePaneLayout } from '../usePaneLayout';
import { bindPaneCaptionScroll, captionCellPane, paneCaptionStrips } from '../paneCaptionScroll';
import { scrollStripTo } from '../paneReveal';
import { clearPaneEntrances, paneEntrance, PANE_EASE, PANE_REVEAL_MS, pendingPaneEntrances } from '../paneMotion';
import { isFreshBranch, playBranchPush } from '../branchMotion';
import { PaneArrivalTabs, usePaneArrivals } from '../PaneArrivals';
import { LoadingNote } from '../../ui/Loading';
import type { PaneItemKind, ReviewPaneItem } from '../../../state/paneItems';
import { boundChatOfPane, boundReviewPaneId } from '../../../state/boundReviewPanes';
import { reviewSheetIds, setReviewSheetIds, withoutCoveredWidths } from '../review/reviewSheets';
import { ReviewChatContext } from '../review/reviewChat';
import { useElementWidth } from '../review/useElementWidth';

const PANE_ZOOM_FADE_MS = DUR.enter * 1000;
const SCROLL_THUMB_LINGER_MS = 600;
/** How far a press travels before it counts as a drag and isolates its pane. */
const DRAG_SLOP = 4;
/** The narrowest either side of a chat and its Review goes when their seam moves. */
const PAIR_PANE_MIN = 280;
const NO_SHEETS: ReadonlySet<string> = new Set();

const FilePane = lazy(() => import('../FilePane'));
const TerminalPane = lazy(() => import('../TerminalPane'));
const PaneChooser = lazy(() => import('../PaneChooser'));
const FilesPane = lazy(() => import('../FilesPane'));
const ReviewPane = lazy(() => import('../ReviewPane'));
const PagePane = lazy(() => import('../spaces/PagePane'));

/** What a pane's lazy chunk says if it is slow to arrive. */
const PANE_CHUNK_LABEL: Record<PaneItemKind, string> = {
  launcher: 'Loading…', files: 'Loading files…', review: 'Loading changes…', file: 'Loading file…', diff: 'Loading changes…',
  terminal: 'Opening terminal…', browser: 'Loading…', page: 'Loading page…', 'workflow-run': 'Loading workflow run…',
};
const WorkflowRunPane = lazy(() => import('../workflows/WorkflowRunPane').then((module) => ({ default: module.WorkflowRunPane })));
const notificationTracker = createAgentRunNotificationTracker();

function WorkflowRunPaneSurface({ item }: { item: WorkflowRunPaneItem }) {
  const { closePane, openPane } = useChatActions();
  const workflows = useOptionalWorkflowDomain();
  const identity = useMemo(() => ({ backendConnectionId: item.backendConnectionId, id: item.runId }), [item.backendConnectionId, item.runId]);
  const { resource, pending, error, missing } = useWorkflowRunDetail(identity);
  const contentRef = useRef<HTMLElement>(null);
  const fresh = useFresh(item.createdAt);
  const seenLoader = usePaneLoadArrival(contentRef, !!(workflows && resource), fresh);
  if (!workflows || !resource) {
    if (!missing) return <PaneLoadNote seen={seenLoader} label="Loading workflow…" inset="pane" resetKey={item.runId} />;
    return <div style={{ padding: 16, color: 'var(--term-muted)', fontSize: 'var(--fs-sm)' }}>This workflow is no longer available.</div>;
  }
  const parentNodeId = resource.value.nodeId;
  return (
    <WorkflowRunPane
      contentRef={contentRef}
      run={resource.value}
      identity={identity}
      pending={pending}
      error={error}
      onClose={() => closePane(item.id)}
      onAction={(action) => { void workflows.act(identity, action); }}
      onAnswer={(approvalId, optionId) => { void workflows.answer(identity, approvalId, optionId); }}
      onOpenParent={parentNodeId ? () => openPane(parentNodeId) : undefined}
    />
  );
}

/** The pane wrapper (a direct child of the strip) holding `target`, by its id. */
function stripPaneId(strip: HTMLElement | null, target: EventTarget | null): string | null {
  let el = target instanceof Node ? (target instanceof HTMLElement ? target : target.parentElement) : null;
  while (el && el.parentElement !== strip) el = el.parentElement;
  return el?.dataset.nodeId ?? null;
}

// A chat pane takes a drop inside it itself (its root does not stop the
// event, so the strip's handlers see it too).
function insideChatPane(e: React.DragEvent): boolean {
  return !!(e.target as HTMLElement | null)?.closest?.('.terminal-pane');
}

export default function TerminalDashboard() {
  const { activeProject } = useChatProjects();
  const { openPanes: activePanes, pagePane, focusedPane, zoomedPane, paneItems = {} } = useChatPanes();
  const phone = usePhoneLayout();
  // A phone already shows one pane at a time.
  const zoomedId = phone ? null : zoomedPane ?? null;
  const visiblePhonePane = activePanes.includes(focusedPane ?? '') && paneItems[focusedPane ?? '']?.kind !== 'browser' ? focusedPane : activePanes.find(id => paneItems[id]?.kind !== 'browser');
  const paneScope = paneScopeKey(activeProject, pagePane);
  const stripPanes = useMemo(() => activePanes.filter(id => paneItems[id]?.kind !== 'browser'), [activePanes, paneItems]);
  const stripRef = useRef<HTMLDivElement>(null);
  // Too narrow for a chat and its Review side by side, the Review covers its
  // chat's slot as a sheet: no track of its own here or in the top bar's captions.
  const stripWidth = useElementWidth(stripRef, !!activeProject && stripPanes.length > 0);
  const sheetIds = useMemo(() => (phone ? NO_SHEETS : reviewSheetIds(stripPanes, stripWidth)), [phone, stripPanes, stripWidth]);
  useLayoutEffect(() => { setReviewSheetIds(sheetIds); }, [sheetIds]);
  useLayoutEffect(() => () => setReviewSheetIds(NO_SHEETS), []);
  const openPanes = useMemo(() => (sheetIds.size ? stripPanes.filter(id => !sheetIds.has(id)) : stripPanes), [stripPanes, sheetIds]);
  const sheetPanes = useMemo(() => stripPanes.filter(id => sheetIds.has(id)), [stripPanes, sheetIds]);
  const coveredChats = useMemo(() => new Set(sheetPanes.map(id => boundChatOfPane(id)!)), [sheetPanes]);
  const browserItems = activePanes.flatMap(id => { const item = paneItems[id]; return item?.kind === 'browser' ? [item] : []; });
  const { setPaneWidth, focusPane, openPagePane } = useChatActions();
  // A Run opens in its conversation, as that conversation's subagent: here, and for the chat store's server notices.
  const openAgentRun = useAgentRunOpener();
  useEffect(() => setAgentRunOpener(openAgentRun), [openAgentRun]);
  const agentDomain = useAgentDomain();
  const workflowDomain = useOptionalWorkflowDomain();
  const subscribeWorkflows = workflowDomain?.subscribeWorkspace;
  const { prefs } = usePrefs();

  const selectPaneWidths = useCallback(
    (nodesMap: Record<string, ChatNodeState>) =>
      openPanes.map((id) => paneItems[id]?.width ?? nodesMap[id]?.paneWidth),
    [openPanes, paneItems],
  );
  const savedWidths = useStructuralSelector(selectPaneWidths, shallowArrayEqual);
  // A drag lays out from its live width (shared with the topbar's caption
  // strip) and saves it once on release.
  const dragWidth = usePaneDragWidth();
  const dragWidthRef = useRef<PaneDragWidth>(null);
  const widths = useMemo(
    () => withPaneDragWidth(withoutCoveredWidths(savedWidths, openPanes, sheetIds), openPanes, dragWidth),
    [savedWidths, openPanes, dragWidth, sheetIds],
  );
  const pairTotalRef = useRef(0);
  const paneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // One stable store per pane wrapper (hooks/paneShown.ts), outside React
  // state, so hiding a pane or freezing one scrolled off the strip (MO-25)
  // renders nothing.
  const paneShownRef = useRef(new Map<string, PaneShownStore>());
  const paneShownFor = (id: string): PaneShownStore => {
    let store = paneShownRef.current.get(id);
    if (!store) paneShownRef.current.set(id, store = createPaneShownStore());
    return store;
  };
  const offStrip = useRef(new Set<string>());
  // While the strip scrolls to a pane over time (scrollStripTo), which writes the captions' offset with its own.
  const [revealing, setRevealing] = useState(false);
  const layout = usePaneLayout(stripRef, {
    paneIds: openPanes, customWidths: phone ? [] : widths, mode: phone ? 'fixed' : prefs.paneWidthMode,
    defaultPaneWidth: phone ? 100_000 : prefs.defaultPaneWidth,
    enabled: !!activeProject && openPanes.length > 0,
    zoomedId,
  });
  // A pane hidden in place (a phone pane that is not the visible one, one
  // behind a zoom) snaps its typewriter like a backgrounded window (MO-17).
  const zoomHiddenIds = layout.zoomHiddenIds;
  useLayoutEffect(() => {
    for (const [id, store] of paneShownRef.current) {
      // stripPanes: a Review shown as a sheet keeps its store too.
      if (!stripPanes.includes(id)) paneShownRef.current.delete(id);
      else setPaneHidden(store, (phone && id !== visiblePhonePane) || zoomHiddenIds.has(id),
        phone, !!paneRefs.current[id]?.contains(document.activeElement));
    }
  }, [stripPanes, phone, visiblePhonePane, zoomHiddenIds]);
  const paneOnScreen = useCallback((id: string) => {
    const strip = stripRef.current;
    const index = openPanes.indexOf(id);
    if (!strip || index < 0 || !layout.ready) return true;
    const left = layout.positions[index] - strip.scrollLeft;
    const width = layout.widths[index];
    // Hidden behind a zoomed pane.
    if (width <= 0) return false;
    return Math.min(left + width, strip.clientWidth) - Math.max(left, 0) >= width * 0.6;
  }, [layout, openPanes]);
  const { arrivals, recheck: recheckArrivals } = usePaneArrivals({
    scope: paneScope, panes: stripPanes, focusedPane, edges: activeProject?.edges, enabled: !phone, isOnScreen: paneOnScreen,
  });
  // Overlay scrollbar — native scrollbar is hidden via .hide-sb on the
  // strip; we render our own thumb as a sibling and reposition it from the
  // strip's onScroll. Idle thumb is opacity 0; we set opacity 1 while the
  // user is actively scrolling, then fade out SCROLL_THUMB_LINGER_MS after
  // the last event.
  const thumbRef = useRef<HTMLDivElement>(null);
  const scrollIdleTimerRef = useRef<number | null>(null);
  // Pane-scoped selection isolation. Once a press inside a pane turns into a
  // drag we mark every OTHER direct child of the strip `data-sel-blocked`;
  // CSS makes it `user-select: none` so a drag can't sweep the native
  // selection across DOM order into a neighbor pane / follow-up row (the
  // flash the user reported). The marks go through the DOM, never React state,
  // so they stay off the streaming render path.
  // A press that never moves marks NOTHING: `user-select` inherits, and the
  // typography plugin keys its .prose rules on `[class~=not-prose]`, so a mark
  // or class on the strip, or on the pane holding the selection, recosts every
  // message below it (600 messages: 14s of style recalc for one double click
  // at 4x CPU throttle, 2ms with nothing marked). See index.css
  // `[data-sel-blocked]`.
  const selectionBlockedRef = useRef<HTMLElement[]>([]);
  const endSelectionDragRef = useRef<(() => void) | null>(null);

  // Workflow runs are independent of custom agents: any Claude or Kiro chat
  // can launch one.
  useEffect(() => {
    if (!activeProject?.id || !subscribeWorkflows) return;
    return subscribeWorkflows(activeProject.id);
  }, [activeProject?.id, subscribeWorkflows]);

  // Read when a notification is due, after the attention policy's delay.
  const latestRunsRef = useRef(agentDomain.state.runs);
  latestRunsRef.current = agentDomain.state.runs;
  const latestInteractionsRef = useRef(agentDomain.state.interactionsByRun);
  latestInteractionsRef.current = agentDomain.state.interactionsByRun;
  const latestPanesRef = useRef(activePanes);
  latestPanesRef.current = activePanes;
  useEffect(() => {
    const runs = Object.values(agentDomain.state.runs).filter((resource) => resource.value.workspaceId === activeProject?.id);
    for (const item of notificationTracker.collect({ runs })) {
      // Its backend announces it to every window once (chatStore presents server notices).
      if (isAgentRunNotificationServerDecided(item)) continue;
      const identity = identityOf(item.run);
      const { workspaceId } = item.run.value;
      const target = { type: 'agent_run' as const, runId: identity.id, workspaceId, backendConnectionId: identity.backendConnectionId };
      presentAttention({
        key: attentionTargetKey(target),
        kind: item.attention,
        title: item.title,
        body: item.body,
        target,
        // Shown while the conversation that started it is.
        isTargetVisible: () => {
          const nodeId = agentRunConversationId(identity, latestRunsRef.current);
          return nodeId !== null && isNodeShownInWindow(nodeId, latestPanesRef.current);
        },
        isStillCurrent: () => isAgentRunNotificationCurrent(item, latestRunsRef.current),
        // The Needs you notice holds the request (AskUserNotice): no toast saying it again.
        ...(item.kind === 'permission' ? { showToast: () => {
          const current = latestRunsRef.current[agentResourceKey(identity)];
          return !current || !queuedRunPermission(current, latestInteractionsRef.current);
        } } : {}),
        onOpen: () => openAgentRun(identity, workspaceId),
      });
    }
  }, [activeProject?.id, agentDomain.state.runs, openAgentRun]);

  const clearPaneSelectionIsolation = useCallback(() => {
    for (const el of selectionBlockedRef.current) el.removeAttribute('data-sel-blocked');
    selectionBlockedRef.current = [];
  }, []);

  const handlePaneSelectionMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return; // primary button only — ignore right/middle
      const strip = stripRef.current;
      if (!strip) return;
      // Resolve the strip's DIRECT child — the pane wrapper the CSS `> *` rule
      // targets. NOT closest('[data-node-id]'): TPane's own root (TPane.tsx)
      // and mention-chip spans (MessageBlock.tsx) also carry data-node-id, so
      // closest matched a nested element. The real wrapper then stayed
      // un-exempted, its inherited user-select:none cascaded through the whole
      // pane, and selection died in every pane — the regression being fixed.
      let n = e.target as HTMLElement | null;
      while (n && n.parentElement !== strip) n = n.parentElement;
      const paneEl = n && n.parentElement === strip ? n : null;
      if (!paneEl || !paneEl.hasAttribute('data-node-id')) return;
      endSelectionDragRef.current?.(); // drop an unfinished press before this one
      const press = { x: e.clientX, y: e.clientY };
      // Only movement makes a drag: a click, double or triple click marks
      // nothing (the cost of marking is per message; see above).
      const onMove = (ev: PointerEvent) => {
        if (Math.abs(ev.clientX - press.x) < DRAG_SLOP && Math.abs(ev.clientY - press.y) < DRAG_SLOP) return;
        window.removeEventListener('pointermove', onMove);
        // A drag now: nothing outside the source pane may be a selection
        // endpoint. Only the strip's direct children can be endpoints in DOM
        // order, and the source pane stays selectable itself.
        for (const child of Array.from(strip.children)) {
          if (child === paneEl || !(child instanceof HTMLElement)) continue;
          child.setAttribute('data-sel-blocked', '');
          selectionBlockedRef.current.push(child);
        }
      };
      const release = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
        window.removeEventListener('mouseup', release, true);
        endSelectionDragRef.current = null;
        clearPaneSelectionIsolation();
      };
      endSelectionDragRef.current = release;
      window.addEventListener('pointermove', onMove, { passive: true });
      // Release on the next release anywhere (pointer may leave the pane).
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
      window.addEventListener('mouseup', release, true);
    },
    [clearPaneSelectionIsolation],
  );

  useEffect(
    () => () => {
      endSelectionDragRef.current?.();
      clearPaneSelectionIsolation();
    },
    [clearPaneSelectionIsolation],
  );

  const updateThumbGeometry = useCallback(() => {
    const strip = stripRef.current;
    const thumb = thumbRef.current;
    if (!strip || !thumb) return;
    const { clientWidth, scrollWidth, scrollLeft } = strip;
    if (scrollWidth <= clientWidth) {
      thumb.style.opacity = '0';
      return;
    }
    const trackInset = 8; // matches paddingLeft/Right of the thumb track region
    const trackSize = clientWidth - trackInset * 2;
    const thumbSize = Math.max(24, Math.floor((clientWidth / scrollWidth) * trackSize));
    const maxScroll = scrollWidth - clientWidth;
    const thumbPos = trackInset + (scrollLeft / maxScroll) * (trackSize - thumbSize);
    thumb.style.width = `${thumbSize}px`;
    thumb.style.transform = `translateX(${thumbPos}px)`;
  }, []);

  useEffect(() => {
    updateThumbGeometry();
    const onResize = () => updateThumbGeometry();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [updateThumbGeometry, openPanes.length, layout.gridTemplateColumns]);

  useEffect(() => () => {
    if (scrollIdleTimerRef.current !== null) {
      window.clearTimeout(scrollIdleTimerRef.current);
    }
  }, []);

  // One observer on the strip freezes each pane with no pixel inside it and
  // thaws it as it comes back, in its callback, never through React state.
  // A pane holding focus stays live: what is typed there meets its current
  // node. Hidden phone panes use the same store above; zoom-hidden panes
  // keep rendering. The same callback marks the pane, and its
  // top-bar caption, which scrolls off with it, data-offstrip: CSS pauses
  // the loops inside both (MO-13), as it does in inert phone and
  // zoom-hidden panes.
  const freezesOffStrip = !phone && !zoomedId;
  useEffect(() => {
    const strip = stripRef.current;
    const stores = paneShownRef.current;
    const off = offStrip.current;
    // Its title and its fill, each in a strip of its own.
    const captions = () => paneCaptionStrips(strip?.closest('.terminal-shell'));
    if (!freezesOffStrip || !strip || typeof IntersectionObserver === 'undefined') {
      off.clear();
      if (!phone) for (const shown of stores.values()) shown.setFrozen(false);
      for (const marked of [strip, ...captions()]) {
        marked?.querySelectorAll('[data-offstrip]').forEach((el) => el.removeAttribute('data-offstrip'));
      }
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const cells = captions().flatMap(caption => Array.from(caption.children));
      for (const entry of entries) {
        const pane = entry.target as HTMLElement;
        const id = pane.dataset.nodeId;
        if (!id) continue;
        if (entry.isIntersecting) off.delete(id);
        else off.add(id);
        pane.toggleAttribute('data-offstrip', !entry.isIntersecting);
        for (const cell of cells) {
          if (captionCellPane(cell) === id) cell.toggleAttribute('data-offstrip', !entry.isIntersecting);
        }
        stores.get(id)?.setFrozen(!entry.isIntersecting && !pane.contains(document.activeElement));
      }
    }, { root: strip, threshold: 0 });
    for (const id of openPanes) {
      const pane = paneRefs.current[id];
      if (pane) observer.observe(pane);
    }
    return () => observer.disconnect();
  }, [freezesOffStrip, openPanes, phone]);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    const captions = paneCaptionStrips(strip?.closest('.terminal-shell'));
    if (!strip || !captions.length) return;
    return bindPaneCaptionScroll(strip, captions, revealing);
  }, [openPanes, activeProject?.id, activeProject?.activeTreeId, layout.gridTemplateColumns, layout.paddingRight, revealing]);

  const {
    visible: dashDropzoneVisible,
    fileCount: dashDroppedFileCount,
    onDragEnter: handleDashDragEnter,
    onDragOver: handleDashDragOver,
    onDragLeave: handleDashDragLeave,
    endDrag: endDashDrag,
  } = useFileDropZone({ ignore: insideChatPane });

  const handleDashDrop = useCallback(async (e: React.DragEvent) => {
    if (!isFileDrag(e) || insideChatPane(e)) return;
    e.preventDefault();
    endDashDrag();

    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    // The chat pane under the cursor (its edge, outside its root), else the
    // focused one. The pane imports the files as its own drop would.
    const target = e.target as Node | null;
    const underCursor = Object.keys(paneRefs.current).find((id) => paneRefs.current[id]?.contains(target));
    const attach = paneFileDropTarget(underCursor) ?? paneFileDropTarget(focusedPane);
    if (!attach || !(await attach(files))) toast.error('Drop files on a chat pane to attach them');
  }, [endDashDrag, focusedPane]);

  const revealRef = useRef<(() => void) | null>(null);
  const lastReveal = useRef<{ scope: string; focused: string | null; zoomed: string | null; mode: string; ready: boolean; ids: string[]; width: number; room: number } | null>(null);
  useLayoutEffect(() => {
    const scope = paneScope;
    const previous = lastReveal.current;
    lastReveal.current = { scope, focused: focusedPane, zoomed: zoomedId, mode: phone ? 'phone' : prefs.paneWidthMode, ready: layout.ready, ids: activePanes, width: stripRef.current?.clientWidth ?? 0, room: layout.room };
    const strip = stripRef.current;
    const shownPane = phone ? visiblePhonePane : focusedPane;
    // A sheet shows in its chat's slot.
    const revealPane = shownPane && sheetIds.has(shownPane) ? boundChatOfPane(shownPane) : shownPane;
    const index = revealPane ? openPanes.indexOf(revealPane) : -1;
    const shell = strip?.closest('.terminal-shell');
    // The top bar's captions follow each offset written here in the same frame.
    let captions: HTMLElement[] | null = null;
    const mirror = (left: number) => {
      captions ??= paneCaptionStrips(shell);
      for (const caption of captions) caption.style.transform = `translateX(${-left}px)`;
    };
    // Layout lands in one frame; only these two scrolls take time, and not under reduced motion.
    const smooth = !phone && !prefersReducedMotion(prefs.reduceMotion);
    const scrollTo = (left: number) => {
      setRevealing(true);
      return scrollStripTo(strip!, left, PANE_REVEAL_MS, mirror, () => setRevealing(false));
    };
    // The docked ⌘J panel took or gave back its room. Two or more panes keep their widths
    // (resolvePaneLayout's sizingWidth). Opening, the strip scrolls just enough to show the
    // focused pane whole; closing, the browser has already pulled the scroll back into the
    // wider strip. Only as it opens: dragging its edge moves the panes with the edge.
    if (strip && layout.ready && !phone && previous?.scope === scope && previous.ready && previous.room !== layout.room) {
      revealRef.current?.();
      revealRef.current = null;
      if (layout.room < previous.room) {
        mirror(strip.scrollLeft);
        return;
      }
      let to = strip.scrollLeft;
      if (index >= 0) {
        const left = layout.positions[index];
        const right = left + layout.widths[index];
        if (right > to + strip.clientWidth) to = right - strip.clientWidth;
        if (left < to) to = left;
      }
      const total = layout.padding + layout.contentWidth + layout.paddingRight;
      to = Math.max(0, Math.min(to, total - strip.clientWidth));
      if (smooth && previous.room === 0 && Math.abs(to - strip.scrollLeft) > 0.5) {
        revealRef.current = scrollTo(to);
      } else {
        strip.scrollTo({ left: to, behavior: 'instant' });
        mirror(strip.scrollLeft);
      }
      return;
    }
    if (!strip || index < 0 || !layout.ready) return;
    // Leaving a zoom brings the pane that was zoomed back to the middle.
    const requested = !previous || previous.scope !== scope || previous.focused !== focusedPane
      || previous.zoomed !== zoomedId
      || previous.mode !== (phone ? 'phone' : prefs.paneWidthMode) || !previous.ready
      || (phone && previous.width !== strip.clientWidth);
    // Closing the focused pane reveals its predecessor. Background closes preserve the current view.
    const closing = previous?.scope === scope && previous.ids.some(id => !activePanes.includes(id));
    if (!requested && !closing) return;
    revealRef.current?.();
    revealRef.current = null;
    const focusOnly = previous?.scope === scope && previous.ready && previous.focused !== focusedPane
      && previous.zoomed === zoomedId && previous.mode === prefs.paneWidthMode
      && shallowArrayEqual(previous.ids, activePanes);
    if (!phone && focusOnly && !lastInputWasKeyboard() && revealPane && paneOnScreen(revealPane)) return;
    const left = layout.positions[index];
    const total = layout.padding + layout.contentWidth + layout.paddingRight;
    const keepPosition = closing && previous?.focused === focusedPane;
    const target = Math.max(0, Math.min(keepPosition ? strip.scrollLeft : left + layout.widths[index] / 2 - strip.clientWidth / 2, total - strip.clientWidth));
    // Only a pane that has just opened is scrolled to over time. Closing, a focus change, a
    // zoom, another scope, width mode or window width all land at once.
    const opened = previous?.scope === scope && previous.ready && !!revealPane && !previous.ids.includes(revealPane);
    if (smooth && opened && Math.abs(target - strip.scrollLeft) > 0.5) {
      const stop = scrollTo(target);
      const viewport = shell?.querySelector<HTMLElement>('[data-pane-caption-viewport]');
      viewport?.addEventListener('wheel', stop, { passive: true });
      revealRef.current = () => { stop(); viewport?.removeEventListener('wheel', stop); };
    } else {
      strip.scrollTo({ left: target, behavior: 'instant' });
      mirror(strip.scrollLeft);
    }
  }, [paneScope, focusedPane, zoomedId, openPanes, activePanes, prefs.paneWidthMode, prefs.reduceMotion, phone, visiblePhonePane, layout, sheetIds, paneOnScreen]);

  useLayoutEffect(() => () => { revealRef.current?.(); }, []);

  // Panes on screen when the Dashboard mounts render settled (TR-20), except
  // the ones the action that opened it made (Home's first send marks its
  // thread): they play their entrance once. Read here, cleared in an effect,
  // so StrictMode's second initializer call sees the same marks.
  const [entranceAtMount] = useState(() => {
    const made = pendingPaneEntrances();
    const fresh = openPanes.filter((id) => made.has(id));
    return fresh.length ? { scope: paneScope, ids: openPanes.filter((id) => !made.has(id)) } : { scope: '', ids: openPanes };
  });
  useLayoutEffect(() => { clearPaneEntrances(); }, []);
  const previousEntrance = useRef({ ...entranceAtMount, items: paneItems });
  const entrances = useRef(new Map<string, Animation>());
  // A new pane's wrapper is whole in its first frame; only what it holds fades in. Under reduced
  // motion it is simply there, with no fade. A phone pane arrives by its branch push instead.
  useLayoutEffect(() => {
    const scope = paneScope;
    const previous = previousEntrance.current;
    previousEntrance.current = { scope, ids: openPanes, items: paneItems };
    for (const [id, animation] of entrances.current) {
      if (!openPanes.includes(id) || previous.scope !== scope || phone) {
        animation.cancel(); entrances.current.delete(id);
      }
    }
    if (previous.scope !== scope || phone || prefersReducedMotion(prefs.reduceMotion)) return;
    for (const id of openPanes) {
      const picked = previous.items[id]?.kind === 'launcher' && paneItems[id]?.kind !== 'launcher'
        && !lastInputWasKeyboard();
      if (!picked && previous.ids.includes(id)) continue;
      const surface = paneRefs.current[id]?.querySelector<HTMLElement>('.pane-entry-surface');
      if (!surface || typeof surface.animate !== 'function') continue;
      const { frames, duration, easing } = paneEntrance();
      entrances.current.get(id)?.cancel();
      const animation = surface.animate(frames, { duration, easing });
      entrances.current.set(id, animation);
      animation.onfinish = () => {
        if (entrances.current.get(id) === animation) entrances.current.delete(id);
      };
    }
  }, [openPanes, paneItems, paneScope, phone, prefs.reduceMotion]);
  useLayoutEffect(() => {
    const running = entrances.current;
    return () => {
      for (const animation of running.values()) animation.cancel();
      running.clear();
      // A remount (StrictMode runs mount effects twice) starts from what was on
      // screen at mount again, so the entrance it just cancelled plays again.
      previousEntrance.current = { ...entranceAtMount, items: {} };
    };
  }, [entranceAtMount]);

  // Zooming in or out swaps the tracks at once; the panes that take the new
  // tracks fade up from the dim focus level instead of snapping.
  const previousZoom = useRef({ scope: paneScope, id: zoomedId });
  useLayoutEffect(() => {
    const previous = previousZoom.current;
    previousZoom.current = { scope: paneScope, id: zoomedId };
    if (previous.scope !== paneScope || previous.id === zoomedId) return;
    if (previous.id && zoomedId) {
      // The zoom moving to another pane is a tab switch: the pane shows in its
      // first frame as it will stay, as a tab in single-page mode does. The
      // focus that moved with it would otherwise lift its recede, surface and
      // composer over --t-soft; those transitions end before paint.
      for (const id of [previous.id, zoomedId]) {
        for (const animation of paneRefs.current[id]?.getAnimations?.({ subtree: true }) ?? []) {
          if ('transitionProperty' in animation) animation.finish();
        }
      }
      return;
    }
    if (phone || prefersReducedMotion(prefs.reduceMotion)) return;
    // A zoom starting or ending: every pane on screen is new.
    const shown = zoomedId ? [zoomedId] : openPanes;
    for (const id of shown) {
      const surface = paneRefs.current[id]?.querySelector<HTMLElement>('.pane-entry-surface');
      if (!surface || typeof surface.animate !== 'function' || entrances.current.has(id)) continue;
      surface.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: PANE_ZOOM_FADE_MS, easing: PANE_EASE });
    }
  }, [paneScope, zoomedId, openPanes, phone, prefs.reduceMotion]);

  // A new layout can bring an off-screen branch into view.
  useLayoutEffect(() => { recheckArrivals(); }, [layout.gridTemplateColumns, layout.paddingRight, recheckArrivals]);

  // Runs after the reveal above has scrolled the strip to the new pane.
  const previousPhonePane = useRef({ scope: paneScope, id: visiblePhonePane, ids: activePanes });
  const readNode = useOptionalChatNodeReader();
  const stopBranchPush = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const previous = previousPhonePane.current;
    previousPhonePane.current = { scope: paneScope, id: visiblePhonePane, ids: activePanes };
    if (phone && previous.scope === paneScope && previous.id === visiblePhonePane) return;
    stopBranchPush.current?.();
    stopBranchPush.current = null;
    if (!phone || !layout.ready || previous.scope !== paneScope || !previous.id || !visiblePhonePane) return;
    if (previous.ids.includes(visiblePhonePane) || !isFreshBranch(activeProject?.edges, visiblePhonePane)) return;
    // A launcher becomes the new chat in place; there is no parent to leave.
    if (paneItems[previous.id]?.kind === 'launcher') return;
    const incoming = paneRefs.current[visiblePhonePane];
    const outgoing = paneRefs.current[previous.id];
    if (!incoming || !outgoing) return;
    const title = incoming.closest('.terminal-shell')?.querySelector('.mobile-pane-title');
    stopBranchPush.current = playBranchPush(incoming, outgoing, title, paneTitle(readNode?.(previous.id), paneItems[previous.id]) || 'Michi');
  }, [paneScope, visiblePhonePane, activePanes, phone, layout.ready, activeProject?.edges, paneItems, readNode]);
  useLayoutEffect(() => () => { stopBranchPush.current?.(); }, []);

  if (!activeProject) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--term-muted)',
          fontSize: 'var(--fs-lg)',
        }}
      >
        No workspace
      </div>
    );
  }
  const empty = activePanes.length === 0;
  const effContentWidth =
    (layout.zoomed || activePanes.length - browserItems.length === 1) && prefs.singlePaneContentWidth !== null
      ? prefs.singlePaneContentWidth
      : null;
  const { overflow, gridTemplateColumns } = layout;
  return (
    <div style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
    <div
      style={{ flex: 1, position: 'relative', display: 'flex', minHeight: 0, minWidth: 0 }}
    >
    {empty && (activeProject.activeTreeId === null ? <EmptyThreads /> : <TerminalHome onSubmitted={() => {}} />)}
    {(openPanes.length > 0 || browserItems.length > 0) && <div
      inert={empty || undefined}
      aria-hidden={empty || undefined}
      ref={stripRef}
      // state/attention/targetVisibility.ts measures panes against this strip.
      data-pane-strip=""
      data-pane-width-mode={prefs.paneWidthMode}
      data-pane-zoomed={layout.zoomed ? zoomedId ?? '' : undefined}
      data-phone-panes={phone || undefined}
      className={['terminal-dashboard', 'hide-sb'].join(' ')}
      onScroll={() => {
        const thumb = thumbRef.current;
        updateThumbGeometry();
        if (thumb) thumb.style.opacity = '1';
        if (scrollIdleTimerRef.current !== null) {
          window.clearTimeout(scrollIdleTimerRef.current);
        }
        scrollIdleTimerRef.current = window.setTimeout(() => {
          if (thumb) thumb.style.opacity = '0';
          scrollIdleTimerRef.current = null;
        }, SCROLL_THUMB_LINGER_MS);
        // Notify native overlay surfaces (BrowserPane) that the strip
        // scrolled so they can re-sync their bounds. The DOM scroll event
        // on this container does not bubble to `window`.
        window.dispatchEvent(new Event('michi:dashboard-scroll'));
        recheckArrivals();
      }}
      onMouseDown={handlePaneSelectionMouseDown}
      onFocus={(e) => {
        const id = stripPaneId(stripRef.current, e.target);
        if (id) paneShownRef.current.get(id)?.setFrozen(false);
      }}
      onBlur={(e) => {
        const id = stripPaneId(stripRef.current, e.target);
        if (id && ((phone && id !== visiblePhonePane) || offStrip.current.has(id)) && stripPaneId(stripRef.current, e.relatedTarget) !== id) {
          paneShownRef.current.get(id)?.setFrozen(true);
        }
      }}
      onDragEnter={handleDashDragEnter}
      onDragOver={handleDashDragOver}
      onDragLeave={handleDashDragLeave}
      onDrop={(e) => { void handleDashDrop(e); }}
      style={{
        flex: 1,
        display: 'grid',
        gridTemplateColumns,
        gap: 'var(--term-dashboard-gap, 0px)',
        minWidth: 0,
        minHeight: 0,
        height: '100%',
        overflowX: !phone && overflow ? 'auto' : 'hidden',
        overflowY: 'hidden',
        position: empty ? 'absolute' : 'relative',
        inset: empty ? 0 : undefined,
        pointerEvents: empty ? 'none' : undefined,
        padding: 'var(--term-dashboard-padding, 0px)',
        boxSizing: 'border-box',
        // Extra right padding so the last pane can be scrolled to center
        // rather than stuck at the viewport's right edge.
        paddingRight: layout.paddingRight,
      }}
    >
      <PageBesideContext.Provider value={phone ? null : openPagePane}>
      {openPanes.map((id, i) => {
        const zoomHidden = layout.zoomHiddenIds.has(id);
        // Under its Review's sheet, a chat takes no focus or clicks until the sheet closes (TR-43).
        const covered = coveredChats.has(id);
        const pairedReview = openPanes[i + 1] === boundReviewPaneId(id) ? openPanes[i + 1] : null;
        const pairWidth = () => (paneRefs.current[id]?.getBoundingClientRect().width ?? 0)
          + (pairedReview ? paneRefs.current[pairedReview]?.getBoundingClientRect().width ?? 0 : 0);
        const wrapStyle: React.CSSProperties = {
          position: 'relative',
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          // Pane wrapper needs pane bg so TPane's opacity-dim composites against
          // the same color the caption cell composites against (Topbar zone 2
          // is also pane-bg). Without this, unfocused TPane shows through to
          // shell-bg while the caption shows through to pane-bg — same dim
          // formula yields visibly different colors.
          background: 'var(--term-pane-bg)',
          overflow: 'clip',
          ...layout.paneStyles[i],
          visibility: (phone && id !== visiblePhonePane) || zoomHidden ? 'hidden' : undefined,
        };
        return (
          <div
            key={id}
            ref={(el) => { paneRefs.current[id] = el; }}
            data-node-id={id}
            aria-hidden={(phone && id !== visiblePhonePane) || zoomHidden || covered || undefined}
            inert={(phone && id !== visiblePhonePane) || zoomHidden || covered}
            style={wrapStyle}
          >
            <div className="pane-entry-surface" style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
            <PaneShownContext.Provider value={paneShownFor(id)}>
            <PaneErrorBoundary paneId={id}>
              {paneItems[id] ? (
                <Suspense fallback={<LoadingNote label={PANE_CHUNK_LABEL[paneItems[id].kind]} inset="pane" delayed />}>
                  {paneItems[id].kind === 'launcher' ? <PaneChooser item={paneItems[id]} />
                    : paneItems[id].kind === 'files' ? <FilesPane item={paneItems[id]} />
                    : paneItems[id].kind === 'review' ? <ReviewPane item={paneItems[id]} presentation="track" />
                    : paneItems[id].kind === 'file' ? <FilePane item={paneItems[id]} contentMaxWidth={effContentWidth} />
                    : paneItems[id].kind === 'terminal' ? <TerminalPane item={paneItems[id]} />
                    : paneItems[id].kind === 'page' ? <PagePane item={paneItems[id] as PagePaneItem} />
                    : paneItems[id].kind === 'workflow-run' ? <WorkflowRunPaneSurface item={paneItems[id]} />
                    : null}
                </Suspense>
              ) : (
                <ReviewChatContext.Provider value={id}>
                  <TPane nodeId={id} contentMaxWidth={effContentWidth} />
                </ReviewChatContext.Provider>
              )}
            </PaneErrorBoundary>
            </PaneShownContext.Provider>
            </div>
            {/* A pane whose right side is the window's has no resize edge
                there; one dragged onto it keeps its edge until release. */}
            {/* The edge between a chat and its Review is their seam: it moves
                both, keeping the pair's width. */}
            {!phone && !layout.zoomed && pairedReview && <ResizeHandle
                paneRef={{ current: paneRefs.current[id] ?? null }}
                label={`Resize pane ${i + 1} and its Review`}
                max={() => Math.max(PAIR_PANE_MIN, pairWidth() - PAIR_PANE_MIN)}
                onResizeStart={() => { pairTotalRef.current = pairWidth(); }}
                onResize={(w) => {
                  const total = pairTotalRef.current || pairWidth();
                  const width = Math.max(PAIR_PANE_MIN, Math.min(w, total - PAIR_PANE_MIN));
                  dragWidthRef.current = { id, width, pair: { id: pairedReview, width: Math.round(total - width) } };
                  setPaneDragWidth(dragWidthRef.current);
                }}
                onResizeEnd={() => {
                  const committed = dragWidthRef.current;
                  dragWidthRef.current = null;
                  if (committed) {
                    setPaneWidth(committed.id, committed.width);
                    if (committed.pair) setPaneWidth(committed.pair.id, committed.pair.width);
                  }
                  setPaneDragWidth(null);
                }}
                onReset={() => { setPaneWidth(id, undefined); setPaneWidth(pairedReview, undefined); }}
              />}
            {!phone && !layout.zoomed && !pairedReview && (id !== layout.edgePaneId || dragWidth?.id === id) && <ResizeHandle
                paneRef={{ current: paneRefs.current[id] ?? null }}
                label={`Resize pane ${i + 1}`}
                onResize={(w) => {
                  // A split's seam stops where the right pane is narrowest; the width saved is the one shown.
                  const width = layout.splitMax === null ? w : Math.min(w, layout.splitMax);
                  dragWidthRef.current = { id, width };
                  setPaneDragWidth(dragWidthRef.current);
                }}
                onResizeEnd={() => {
                  const committed = dragWidthRef.current;
                  dragWidthRef.current = null;
                  // Save first, then drop the drag width: both land in one
                  // render, with no frame at the old width in between.
                  if (committed) setPaneWidth(committed.id, committed.width);
                  setPaneDragWidth(null);
                }}
                onReset={() => setPaneWidth(id, undefined)}
              />}
          </div>
        );
      })}
      {sheetPanes.map((id) => {
        const item = paneItems[id];
        const at = openPanes.indexOf(boundChatOfPane(id)!);
        if (item?.kind !== 'review' || at < 0) return null;
        const hidden = layout.zoomHiddenIds.has(openPanes[at]);
        return (
          // Over its chat's track, as wide; no data-node-id, so the strip's
          // track bookkeeping (usePaneLayout) never counts it.
          <div
            key={`sheet:${id}`}
            data-review-sheet={id}
            aria-hidden={hidden || undefined}
            inert={hidden}
            style={{
              position: 'absolute', left: layout.positions[at], width: layout.widths[at], top: layout.padding, bottom: layout.padding,
              zIndex: 3, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'clip',
              background: 'var(--term-pane-bg)', visibility: hidden ? 'hidden' : undefined,
            }}
          >
            <PaneShownContext.Provider value={paneShownFor(id)}>
              <PaneErrorBoundary paneId={id}>
                <Suspense fallback={<LoadingNote label={PANE_CHUNK_LABEL.review} inset="pane" delayed />}>
                  <ReviewPane item={item as ReviewPaneItem} presentation="sheet" />
                </Suspense>
              </PaneErrorBoundary>
            </PaneShownContext.Provider>
          </div>
        );
      })}
      </PageBesideContext.Provider>
      <FileDropOverlay visible={dashDropzoneVisible} fileCount={dashDroppedFileCount} />
    </div>}
      {!empty && !phone && <PaneArrivalTabs ids={arrivals} onOpen={focusPane} />}
      {!phone && overflow && (
        <div
          ref={thumbRef}
          className="dashboard-hscroll-thumb"
          style={{ opacity: 0 }}
          aria-hidden
        />
      )}
    </div>
    {browserItems.length > 0 && <BrowserDock key={`${activeProject.id}::${activeProject.activeTreeId ?? ''}`} items={browserItems} focusedPane={focusedPane} />}
    </div>
  );
}
