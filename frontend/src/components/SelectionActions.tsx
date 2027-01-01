import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { AnimatePresence, motion, useIsPresent, type MotionStyle } from 'motion/react';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { lowerKeyboardFrom } from '../hooks/useDismissKeyboardOnDrag';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { DUR, EASE } from '../motion/tokens';
import { useOverlaySwap } from './ui/useOverlaySwap';
import { DOCK_ROOM_VAR } from './selectionDockRoom';
import { isImeComposing } from '../lib/ime';
import { ArrowUpIcon, BranchIcon, ChatIcon, CloseIcon, PlusIcon } from './terminal/icons';
import { focusPaneComposer } from './terminal/paneFocus';
import type { BranchModelSelection } from 'michi-shared';
import { SelectionBranchModel, type SelectionBranchModelSource } from './SelectionBranchModel';

interface ViewRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface Anchor {
  /** Bounding rect of the whole selection, viewport coords. */
  bounds: ViewRect;
  /** Per-line selection rects, clipped to the scroll container viewport. */
  highlightRects: ViewRect[];
  /** Selected plain text. */
  text: string;
  /** Cloned Range for scroll/resize; absent for a restored immutable draft. */
  range?: Range;
  /** Caller-owned snapshot captured when this native selection is established. */
  context?: unknown;
  hasContext: boolean;
  /** Made by touch, so the platform shows its own edit menu beside it. */
  touch?: boolean;
}

/**
 * Pointer type of the most recent pointerdown anywhere on the page. A
 * selection made by touch gets the platform's own edit menu (iOS Copy /
 * Look Up / Translate, Android's floating toolbar), which the bar must avoid.
 */
let lastPointerType = '';
/**
 * Whether a button is held anywhere on the page. While it is, a drag may be
 * extending the selection, so the bridge (SelectionBridge) lets the pointer
 * through to the text under it.
 */
let pointerHeld = false;
const pointerHeldListeners = new Set<() => void>();
function setPointerHeld(held: boolean) {
  if (pointerHeld === held) return;
  pointerHeld = held;
  for (const listener of pointerHeldListeners) listener();
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (event) => {
    lastPointerType = (event as PointerEvent).pointerType ?? '';
    setPointerHeld(true);
  }, { capture: true, passive: true });
  const release = () => setPointerHeld(false);
  document.addEventListener('pointerup', release, { capture: true, passive: true });
  document.addEventListener('pointercancel', release, { capture: true, passive: true });
  // A release outside the window can go unreported; the next move says so.
  document.addEventListener('pointermove', (event) => {
    if (pointerHeld && event.buttons === 0) release();
  }, { capture: true, passive: true });
}
const touchSelection = () => lastPointerType === 'touch';
const subscribePointerHeld = (listener: () => void) => {
  pointerHeldListeners.add(listener);
  return () => { pointerHeldListeners.delete(listener); };
};
const readPointerHeld = () => pointerHeld;

/** The selected text must hold still this long before the bar appears. */
const SELECTION_SETTLE_MS = 80;
/**
 * After a double click selects a word, a third click can still widen it to the
 * whole block. The bar waits until this long after the double click's press, so
 * a triple click shows it once, on the block, instead of on the word first.
 */
const TRIPLE_CLICK_WINDOW_MS = 300;
let lastMouseDown = { clicks: 0, at: 0 };
if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', (event) => {
    lastMouseDown = { clicks: event.detail, at: Date.now() };
  }, { capture: true, passive: true });
}
function selectionSettleDelay(): number {
  if (lastMouseDown.clicks !== 2) return SELECTION_SETTLE_MS;
  return Math.max(SELECTION_SETTLE_MS, lastMouseDown.at + TRIPLE_CLICK_WINDOW_MS - Date.now());
}

export interface SelectionActionsProps {
  containerRef: React.RefObject<HTMLElement | null>;
  /** Opt-in resource identity for serializable file drafts; callers must also key this component. */
  selectionDraftKey?: string;
  /** Branch: create a child thread seeded with the quote + a prompt. False retains the draft. */
  onBranch: (quoted: string, prompt: string, anchorMessageId?: string, range?: Range, context?: unknown, selection?: BranchModelSelection) => void | boolean;
  branchModel?: SelectionBranchModelSource | ((context: unknown) => SelectionBranchModelSource | undefined);
  /**
   * What the Branch action is to the user. 'new-chat' where the conversation
   * cannot branch (the Michi agent's): the same composer and `onBranch`,
   * worded as asking in a new chat. Defaults to 'branch'.
   */
  branchAs?: SelectionBranchAs;
  /**
   * Comment: queue a reply-to-selection on the current node. Unlike
   * Branch this does not send or branch anything - the comment
   * sits in the node's pendingComments until the next outgoing prompt
   * is submitted, at which point TPane flushes them all into a
   * prepended markdown block. Return false to retain the draft after validation fails.
   */
  onComment: (quoted: string, body: string, range?: Range, context?: unknown) => void | boolean;
  /** Capture source identity and destination once; return a new immutable token. */
  captureSelectionContext?: (text: string, range: Range) => unknown;
  /** Render current status / destination controls. Only explicit replacement changes the token. */
  renderSelectionContext?: (context: unknown, replaceContext: (context: unknown) => void) => React.ReactNode;
  /** Told when a passage is taken up (its bar, its composer, a draft put aside) and when nothing is: what it came from should hold still meanwhile. */
  onHoldChange?: (held: boolean) => void;
  /** Label for the captured source, shown with the quote only while composing. */
  getSelectionSourceLabel?: (context: unknown) => string | undefined;
}

type SelectionBranchAs = 'branch' | 'new-chat';

/** The Branch action's words: the bar button, the composer header, its submit, a resumable draft. */
const BRANCH_WORDS: Record<SelectionBranchAs, { button: string; header: string; submit: string; draft: string }> = {
  branch: { button: 'Branch', header: 'Branch from selection', submit: 'Branch', draft: 'branch' },
  'new-chat': { button: 'Ask in new chat', header: 'Ask in new chat', submit: 'Start chat', draft: 'new chat' },
};

type ComposerMode = 'closed' | 'branch' | 'comment';
interface SelectionDraft {
  text: string;
  context?: unknown;
  hasContext: boolean;
  mode: Exclude<ComposerMode, 'closed'>;
  prompt: string;
  branchSelection?: BranchModelSelection;
}

const DRAFT_STORAGE_KEY = 'michi:selection-drafts:v1';
const MAX_DRAFTS = 12;
const MAX_DRAFT_CHARS = 2_000_000;
// Serialized entries keep this fallback bounded even when browser storage is unavailable.
const selectionDrafts = new Map<string, string>();
let draftsHydrated = false;

function readDraft(key: string): SelectionDraft | null {
  try {
    const entries: unknown = draftsHydrated ? [] : JSON.parse(sessionStorage.getItem(DRAFT_STORAGE_KEY) || '[]');
    draftsHydrated = true;
    if (Array.isArray(entries)) {
      for (const entry of entries.slice(-MAX_DRAFTS)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
          && entry[0].length + entry[1].length <= MAX_DRAFT_CHARS) selectionDrafts.set(entry[0], entry[1]);
      }
    }
  } catch { /* Memory fallback covers unavailable / full sessionStorage. */ }
  trimDrafts();
  try {
    const draft = JSON.parse(selectionDrafts.get(key) || 'null') as SelectionDraft | null;
    return draft && typeof draft.text === 'string' && typeof draft.prompt === 'string'
      && (draft.mode === 'comment' || draft.mode === 'branch') && typeof draft.hasContext === 'boolean'
      ? draft : null;
  } catch { return null; }
}

function trimDrafts() {
  let total = [...selectionDrafts].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  while (selectionDrafts.size > MAX_DRAFTS || total > MAX_DRAFT_CHARS) {
    const oldest = selectionDrafts.entries().next().value;
    if (!oldest) break;
    total -= oldest[0].length + oldest[1].length;
    selectionDrafts.delete(oldest[0]);
  }
}

function writeDraft(key: string, draft: SelectionDraft | null) {
  try {
    if (draft) {
      const serialized = JSON.stringify(draft);
      selectionDrafts.delete(key);
      selectionDrafts.set(key, serialized);
    } else selectionDrafts.delete(key);
    trimDrafts();
    sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify([...selectionDrafts]));
  } catch { /* Opt-in contexts must be serializable; browser storage is best effort. */ }
}

function restoreDraftAnchor(draft: SelectionDraft, container: HTMLElement): Anchor {
  const rect = container.getBoundingClientRect();
  const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - COMPOSER_WIDTH - VIEWPORT_MARGIN));
  const top = Math.max(VIEWPORT_MARGIN, Math.min(rect.top, window.innerHeight - COMPOSER_MIN_HEIGHT - VIEWPORT_MARGIN));
  return { bounds: { left, top, right: left, bottom: top, width: 0, height: 0 },
    highlightRects: [], text: draft.text, context: draft.context, hasContext: draft.hasContext };
}

const POPUP_GAP = 16;
const BAR_APPROX_WIDTH = 280;
const FILE_BAR_WIDTH = 320;
const COMPOSER_WIDTH = 340;
const COMPOSER_MIN_HEIGHT = 44;
const VIEWPORT_MARGIN = 8;
/**
 * Room the platform edit menu takes beside a touch selection, handle included.
 * Measured on iOS: about 40px tall, its far edge about 53px from the line.
 */
const PLATFORM_MENU_ROOM = 64;
/** Quiet time after the last selection edit before scrolling for the dock. */
const DOCK_SETTLE_MS = 350;
/**
 * Selection-driven placement changes smaller than this (px, per axis) are
 * ignored and the popup keeps its current position. See `stickyPlacement`.
 */
const POSITION_DEADZONE = 8;


/**
 * Text-selection action bar + composer, rendered via portal so it can
 * escape pane clipping and overlap neighboring panes.
 *
 *   1. Select text inside containerRef → `[branch] [comment]`
 *      bar appears beside the selection. For a touch selection it leaves the
 *      platform edit menu's slot free on both sides (`placeTouchPopup`); on a
 *      phone it covers the pane's composer instead (`placeDock`).
 *      Where the conversation cannot branch, Branch reads "Ask in new chat"
 *      (`branchAs`); it is the same action.
 *   2. Branch / Comment → a composer replaces the bar at the same anchor:
 *      a compact quote preview and input. The textarea steals native selection
 *      focus, so we keep painting a lightweight highlight over the saved
 *      source range.
 *   3. Submit (Enter) → onBranch / onComment with (quoted, body). Esc /
 *      click away / selection cleared → close.
 */
export default function SelectionActions({
  containerRef,
  selectionDraftKey,
  onBranch,
  branchAs = 'branch',
  branchModel,
  onComment,
  captureSelectionContext,
  renderSelectionContext,
  onHoldChange,
  getSelectionSourceLabel,
}: SelectionActionsProps) {
  const branchWords = BRANCH_WORDS[branchAs];
  const BranchActionIcon = branchAs === 'new-chat' ? PlusIcon : BranchIcon;
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const branchModelSource = typeof branchModel === 'function' ? branchModel(anchor?.context) : branchModel;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const popupVisible = anchor !== null;
  const [composerMode, setComposerMode] = useState<ComposerMode>('closed');
  const [prompt, setPrompt] = useState('');
  const [branchSelection, setBranchSelection] = useState<BranchModelSelection>();
  const [hiddenDraft, setHiddenDraft] = useState<SelectionDraft | null>(null);
  const hiddenDraftRef = useRef(false);
  hiddenDraftRef.current = hiddenDraft !== null;
  const held = popupVisible || hiddenDraft !== null;
  useEffect(() => { onHoldChange?.(held); }, [held, onHoldChange]);
  const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number } | null>(null);
  const captureContextRef = useRef(captureSelectionContext);
  captureContextRef.current = captureSelectionContext;
  const popupRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  // Ref mirrors composerMode so the selectionchange handler always reads
  // the latest value, even if the event fires before useEffect swaps
  // listeners.
  const composerOpenRef = useRef(false);
  composerOpenRef.current = composerMode !== 'closed';

  // Track native selection while the composer is closed.
  // Uses content-stability detection: the bar only appears once the selected
  // text stops changing for SELECTION_SETTLE_MS (longer right after a double
  // click, see TRIPLE_CLICK_WINDOW_MS). This debounces double/triple-click
  // intermediate states without needing an isDragging state machine, and
  // doesn't conflict with scroll events.
  const stableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSelTextRef = useRef('');
  // Last placement actually rendered, tagged with the mode it was computed
  // for. Lets `stickyPlacement` suppress sub-perceptual selection-driven
  // repositioning, while a bar↔composer swap (different size, different
  // pinned edge) always starts from a freshly computed position.
  const stickyPlacementRef = useRef<
    { mode: ComposerMode; left: number; top: number; above: boolean } | null
  >(null);
  // A draft restored with the view that owns it is already there: it shows
  // settled instead of playing the entrance of a new selection.
  const settleNextRef = useRef(false);

  useEffect(() => {
    if (!selectionDraftKey || !containerRef.current) return;
    const draft = readDraft(selectionDraftKey);
    if (!draft) return;
    settleNextRef.current = true;
    setAnchor(restoreDraftAnchor(draft, containerRef.current));
    setComposerMode(draft.mode);
    setPrompt(draft.prompt);
    setBranchSelection(draft.branchSelection);
  }, [selectionDraftKey, containerRef]);

  useEffect(() => {
    if (!selectionDraftKey || !anchor || composerMode === 'closed') return;
    writeDraft(selectionDraftKey, { text: anchor.text, context: anchor.context,
      hasContext: anchor.hasContext, mode: composerMode, prompt, branchSelection });
    // Geometry changes during scrolling do not change the saved draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionDraftKey, anchor?.text, anchor?.context, anchor?.hasContext, composerMode, prompt, branchSelection]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frame: number | null = null;
    const resetSelection = () => {
      if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
      if (stableTimerRef.current) { clearTimeout(stableTimerRef.current); stableTimerRef.current = null; }
      lastSelTextRef.current = '';
      setAnchor(null);
    };

    const updateFromSelection = (measureNow = false) => {
      if (composerOpenRef.current || hiddenDraftRef.current) { return; }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        // Selection cleared → immediately hide, reset stability tracking
        resetSelection();
        return;
      }
      const range = rangeInside(sel.getRangeAt(0), container);
      if (!range) {
        resetSelection();
        return;
      }
      if (anchorRef.current && !measureNow) {
        if (frame === null) frame = requestAnimationFrame(() => {
          frame = null;
          updateFromSelection(true);
        });
        return;
      }
      const text = sel.toString().trim();
      if (!text || text.length < 2) {
        resetSelection();
        return;
      }

      const contentChanged = text !== lastSelTextRef.current;
      lastSelTextRef.current = text;

      const current = anchorRef.current;
      if (current) {
        const measured = measureRange(range, container);
        // A transient zero-size selection must not replace a good anchor.
        if (!measured) return;
        setAnchor({
          bounds: measured.bounds,
          highlightRects: measured.highlightRects,
          text,
          range: range.cloneRange(),
          touch: touchSelection(),
          // Native selectionchange also fires without a selection edit (for
          // example after focus changes). Do not recapture a different target.
          ...(sameSelection(current, text, range)
            ? { context: current.context, hasContext: current.hasContext }
            : { context: captureContextRef.current?.(text, range), hasContext: !!captureContextRef.current }),
        });
      } else {
        // Bar not yet visible → wait for content to stabilize.
        // Every time text changes, reset the timer.
        if (contentChanged || !stableTimerRef.current) {
          if (stableTimerRef.current) clearTimeout(stableTimerRef.current);
          stableTimerRef.current = setTimeout(() => {
            stableTimerRef.current = null;
            if (composerOpenRef.current || hiddenDraftRef.current || anchorRef.current) return;
            // Re-read selection at the time the timer fires — it may have
            // changed or disappeared during the wait.
            const freshSel = window.getSelection();
            if (!freshSel || freshSel.isCollapsed) return;
            const freshRange = rangeInside(freshSel.getRangeAt(0), container);
            if (!freshRange) return;
            const freshText = freshSel.toString().trim();
            if (!freshText || freshText.length < 2) return;
            const freshMeasured = measureRange(freshRange, container);
            if (!freshMeasured) return;
            setAnchor({
              bounds: freshMeasured.bounds,
              highlightRects: freshMeasured.highlightRects,
              text: freshText,
              range: freshRange.cloneRange(),
              touch: touchSelection(),
              context: captureContextRef.current?.(freshText, freshRange),
              hasContext: !!captureContextRef.current,
            });
          }, selectionSettleDelay());
        }
      }
    };

    const onSelectionChange = () => updateFromSelection();
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      if (frame !== null) cancelAnimationFrame(frame);
      if (stableTimerRef.current) { clearTimeout(stableTimerRef.current); stableTimerRef.current = null; }
    };
  }, [containerRef]);

  // Reposition on scroll / resize. Coalesce bursts through a single rAF: a
  // scroll generates many events per frame, and each recompute reads layout
  // (getBoundingClientRect) + setState. Without throttling that re-measures
  // and re-renders multiple times per frame while the user scrolls a pane
  // that happens to contain a selection. One measurement per frame is enough
  // to keep the highlight glued to the text.
  useEffect(() => {
    if (!popupVisible) return;
    let frame: number | null = null;
    const recompute = () => {
      const current = anchorRef.current;
      if (!current) return;
      try {
        if (!current.range) {
          const container = containerRef.current;
          if (container) {
            stickyPlacementRef.current = null;
            setAnchor((previous) => previous ? { ...previous, bounds: restoreDraftAnchor({
              text: previous.text, hasContext: previous.hasContext, mode: 'comment', prompt: '',
            }, container).bounds } : previous);
          }
          return;
        }
        if (!rangeLive(current.range, containerRef.current)) return;
        const measured = measureRange(current.range, containerRef.current);
        if (!measured) return;
        // Scroll / resize must track the text 1:1. The dead-zone exists for
        // selection edits only — applying it here would make the popup lag
        // behind a slow scroll and then jump once the delta crossed the
        // threshold, so drop the sticky position and let this frame win.
        stickyPlacementRef.current = null;
        setAnchor((prev) => (prev ? { ...prev, ...measured } : prev));
      } catch {
        /* range detached; next selection change rebuilds */
      }
    };
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        recompute();
      });
    };
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [containerRef, popupVisible]);

  const close = useCallback(() => {
    setBranchSelection(undefined);
    if (selectionDraftKey) writeDraft(selectionDraftKey, null);
    hiddenDraftRef.current = false;
    setHiddenDraft(null);
    setAnchor(null);
    setComposerMode('closed');
    setPrompt('');
    window.getSelection()?.removeAllRanges();
  }, [selectionDraftKey]);

  // Closed from inside (Esc, ×, sending), the popup hands the
  // keyboard to the pane composer, else to the transcript, in the commit that
  // takes it away (ST-10). An outside press leaves focus where it lands.
  const refocusRef = useRef(false);
  const closeFromPopup = useCallback(() => {
    refocusRef.current = !!popupRef.current?.contains(document.activeElement);
    close();
  }, [close]);
  useLayoutEffect(() => {
    if (anchor || !refocusRef.current) return;
    refocusRef.current = false;
    const active = document.activeElement;
    // What the action opened may have taken focus already.
    if (active && active !== document.body && !active.closest('[inert]') && !popupRef.current?.contains(active)) return;
    const container = containerRef.current;
    if (!container || focusPaneComposer(container)) return;
    if (!container.hasAttribute('tabindex')) container.tabIndex = -1;
    container.focus({ preventScroll: true });
  }, [anchor, containerRef]);

  // Close on outside mousedown (anywhere except the popup itself).
  useEffect(() => {
    if (!anchor) return;
    const onMouseDown = (e: MouseEvent) => {
      const popup = popupRef.current;
      if (popup && popup.contains(e.target as Node)) return;
      if (selectionDraftKey && composerMode !== 'closed') {
        const draft: SelectionDraft = { text: anchor.text, context: anchor.context,
          hasContext: anchor.hasContext, mode: composerMode, prompt, branchSelection };
        writeDraft(selectionDraftKey, draft);
        hiddenDraftRef.current = true;
        setHiddenDraft(draft);
        setAnchor(null);
        setComposerMode('closed');
        setPrompt('');
        window.getSelection()?.removeAllRanges();
      } else close();
    };
    // Use mousedown (not click) so the selection change that follows a
    // click outside doesn't race with the next selectionchange handler.
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [anchor, close, selectionDraftKey, composerMode, prompt, branchSelection]);

  // The textarea is focused in the tap that opens it: iOS raises the keyboard
  // only for a focus made while it handles the tap, not a frame later.
  const openComposer = useCallback(
    (mode: Exclude<ComposerMode, 'closed'>) => {
      if (!anchor) return;
      flushSync(() => {
        setBranchSelection(undefined);
        setComposerMode(mode);
        setPrompt('');
      });
      composerInputRef.current?.focus();
    },
    [anchor],
  );

  const submitComposer = useCallback(() => {
    if (!anchor) return;
    const p = prompt.trim();
    if (!p) return;
    let result: void | boolean;
    if (composerMode === 'branch') {
      const args: Parameters<typeof onBranch> = [anchor.text, p, anchor.range ? findMessageIdForRange(anchor.range) : undefined, anchor.range];
      if (anchor.hasContext) args.push(anchor.context);
      if (branchSelection) { args[4] = anchor.context; args[5] = branchSelection; }
      result = onBranch(...args);
    } else if (composerMode === 'comment') {
      const args: Parameters<typeof onComment> = [anchor.text, p, anchor.range];
      if (anchor.hasContext) args.push(anchor.context);
      result = onComment(...args);
    } else {
      return;
    }
    if (result === false) return;
    // A saved comment ends the typing: on a phone the keyboard goes down
    // instead of passing to the pane composer.
    if (composerMode === 'comment') lowerKeyboardFrom(popupRef.current);
    closeFromPopup();
  }, [anchor, prompt, composerMode, onBranch, onComment, closeFromPopup, branchSelection]);

  const replaceContext = useCallback((context: unknown) => {
    setAnchor((previous) => previous ? { ...previous, context, hasContext: true } : previous);
  }, []);

  // Global hotkeys while the bar / composer is active.
  useEffect(() => {
    if (!anchor) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        closeFromPopup();
        return;
      }
      if (composerMode !== 'closed') return; // In-composer keys handled on textarea.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        openComposer('branch');
      } else if (e.key === ';' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        openComposer('comment');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [anchor, composerMode, openComposer, closeFromPopup]);

  // Reset measured size whenever the popup mode/content changes so we can
  // re-measure with the new layout instead of carrying stale dimensions.
  useLayoutEffect(() => {
    setMeasuredSize(null);
  }, [composerMode, anchor?.text, anchor?.context, renderSelectionContext]);

  // Drop the sticky placement once the popup is dismissed so the next
  // appearance is positioned from scratch instead of inheriting a stale spot.
  // Deliberately keyed on visibility rather than `anchor` itself — `anchor`
  // gets a new identity on every selection edit, which would defeat the
  // dead-zone entirely. The `if` matters: without it this would also fire on
  // the render that first shows the popup, clearing the placement it just
  // committed and letting the next selection edit move freely.
  useLayoutEffect(() => {
    if (!popupVisible) stickyPlacementRef.current = null;
    // A restored popup has mounted settled, or has gone: the next one is new.
    settleNextRef.current = false;
  }, [popupVisible]);
  // A phone writes the prompt in a sheet along the bottom edge, which the
  // keyboard pushes up, instead of a floating box beside the selection.
  const phone = usePhoneLayout();
  const keyboardInset = useKeyboardInset(phone && popupVisible && composerMode !== 'closed');

  // A docked bar sits where the platform edit menu opens when it goes below a
  // selection on the transcript's last lines. Once the selection settles,
  // scroll it up clear of that slot, adding room under the transcript when
  // it is already at the end. The room goes when the selection does.
  const docking = phone && !!anchor?.touch && composerMode === 'closed' && !renderSelectionContext;
  const dockRange = docking ? anchor?.range : undefined;
  useEffect(() => {
    const scroller = containerRef.current;
    if (!dockRange || !scroller) return;
    const timer = setTimeout(() => {
      const composer = findComposer(scroller)?.getBoundingClientRect();
      const measured = measureRange(dockRange, scroller);
      if (!composer || composer.width === 0 || !measured) return;
      const view = scroller.getBoundingClientRect();
      const shift = dockClearance(measured.highlightRects, placeDock(composer).top, view.top);
      if (shift <= 0) return;
      const room = parseFloat(scroller.style.getPropertyValue(DOCK_ROOM_VAR)) || 0;
      const shortfall = scroller.scrollTop + shift - (scroller.scrollHeight - scroller.clientHeight);
      if (shortfall > 0) scroller.style.setProperty(DOCK_ROOM_VAR, `${Math.ceil(room + shortfall)}px`);
      const reduced = prefersReducedMotion();
      scroller.scrollBy?.({ top: shift, behavior: reduced ? 'auto' : 'smooth' });
    }, DOCK_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [dockRange, containerRef]);
  useEffect(() => {
    if (popupVisible) return;
    containerRef.current?.style.removeProperty(DOCK_ROOM_VAR);
  }, [popupVisible, containerRef]);
  useEffect(() => {
    const scroller = containerRef.current;
    return () => { scroller?.style.removeProperty(DOCK_ROOM_VAR); };
  }, [containerRef]);

  // Measure actual rendered popup size so placement uses real height/width
  // instead of the constant estimates — those underestimate the composer
  // and let it overlap the selection when placed above.
  //
  // Deps are scoped to the inputs that actually change the popup's *size*:
  // mode (bar↔composer), the selected text (bar width), and the composer
  // draft (textarea auto-grow). It must NOT depend on `anchor` itself — that
  // object gets a fresh reference on every scroll frame (its bounds update as
  // the selection moves), so depending on it would re-run this layout effect
  // every scroll tick and force a synchronous reflow per frame, dropping the
  // chat pane off the compositor thread and tanking scroll smoothness.
  useLayoutEffect(() => {
    if (!anchor) return;
    const el = popupRef.current;
    if (!el) return;
    // Use offsetWidth/offsetHeight instead of getBoundingClientRect() because
    // the latter reports the *transformed* size. While the entrance scales the
    // popup, or the bar → composer morph projects it from the bar's box,
    // getBoundingClientRect() returns a fraction of the true layout size; that
    // stale measurement then corrects on the next trigger (first keystroke),
    // causing a visible position jump.
    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w === 0 || h === 0) return;
      setMeasuredSize((prev) => {
        if (prev && Math.abs(prev.width - w) < 0.5 && Math.abs(prev.height - h) < 0.5) return prev;
        // Content growth must not retain a position measured for the smaller popup.
        stickyPlacementRef.current = null;
        return { width: w, height: h };
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor?.text, anchor?.context, composerMode, prompt, renderSelectionContext]);

  // The composer's input, on a phone sheet or the desktop line, starts as one
  // line and grows with the draft up to its CSS max-height, then scrolls.
  const swap = useOverlaySwap(composerMode);
  const phoneGeneration = useRef(0);
  if (phone && anchor) phoneGeneration.current = swap.generation;
  const sheetOpen = phone && composerMode !== 'closed';
  useLayoutEffect(() => {
    const el = composerInputRef.current;
    if (composerMode === 'closed' || !el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  }, [composerMode, sheetOpen, prompt, anchor?.text]);

  // One shape for every state, so the popup's presence (and its exit) lives
  // across the render that clears the selection.
  const layer = (notice: React.ReactNode, highlight: React.ReactNode, popup: React.ReactNode) => (
    <>
      {notice}
      {createPortal(<>{highlight}<AnimatePresence initial={phone && sheetOpen && !swap.animate ? false : undefined} key={phone ? phoneGeneration.current : 0}>{popup}</AnimatePresence></>, document.body)}
    </>
  );

  if (!anchor) return layer(hiddenDraft ? (
    <div className="flex items-center gap-2 px-3 py-2 text-xs text-fg-subtle">
      <button type="button" className="text-fg underline" onClick={() => {
        if (!containerRef.current) return;
        setAnchor(restoreDraftAnchor(hiddenDraft, containerRef.current));
        setComposerMode(hiddenDraft.mode);
        setPrompt(hiddenDraft.prompt);
        setBranchSelection(hiddenDraft.branchSelection);
        hiddenDraftRef.current = false;
        setHiddenDraft(null);
      }}>Resume selection {hiddenDraft.mode === 'branch' ? branchWords.draft : hiddenDraft.mode}</button>
      <button type="button" onClick={close}>Discard draft</button>
    </div>
  ) : null, null, null);

  const styles = getStyles();
  const composerOpen = composerMode !== 'closed';
  const submitDisabled = !prompt.trim();
  const fallbackWidth = composerOpen ? COMPOSER_WIDTH : renderSelectionContext ? FILE_BAR_WIDTH : BAR_APPROX_WIDTH;
  const fallbackHeight = composerOpen ? COMPOSER_MIN_HEIGHT : renderSelectionContext ? 68 : 36;
  const popupWidth = measuredSize?.width ?? fallbackWidth;
  const popupHeight = measuredSize?.height ?? fallbackHeight;
  const bottomBoundary = getComposerTopBoundary(containerRef.current);
  // A touch selection on a phone puts the bar over the pane's composer, far
  // from the platform edit menu beside the selection, whichever side that is.
  // A bar carrying selection context controls is taller than one row; it
  // keeps the floating placement.
  const dockRect = phone && anchor.touch && !composerOpen && !renderSelectionContext ? findComposer(containerRef.current)?.getBoundingClientRect() : undefined;
  const dock = dockRect && dockRect.width > 0 ? placeDock(dockRect) : null;
  // Elsewhere the bar for a touch selection stays clear of the platform edit
  // menu's slot on either side of the selection. The composer replaces that
  // menu (the textarea takes the focus), so it keeps its usual placement.
  const rawPlacement = anchor.touch && !composerOpen
    ? placeTouchPopup(
      containerRef.current ? toViewRect(containerRef.current.getBoundingClientRect()) : viewportRect(),
      anchor.highlightRects,
      bottomBoundary,
      popupWidth,
      popupHeight,
    )
    : placePopup(
      anchor.bounds,
      anchor.highlightRects,
      bottomBoundary,
      popupWidth,
      popupHeight,
    );
  // Suppress sub-perceptual twitching while the user is still adjusting the
  // selection. Writing the ref during render is safe because the write is
  // idempotent: a repeat render with the same inputs compares the fresh
  // placement against the value we just committed and reaches the same
  // decision, so a StrictMode double-invoke can't change the outcome.
  const sticky = stickyPlacementRef.current;
  const placement = stickyPlacement(rawPlacement, sticky?.mode === composerMode ? sticky : null);
  stickyPlacementRef.current = { mode: composerMode, ...placement };

  const composerHeaderLabel = composerMode === 'branch' ? branchWords.header : 'Comment';
  const sourceLabel = getSelectionSourceLabel?.(anchor.context);

  const sheet = sheetOpen;
  // Grows from the edge that faces the selection (a dock or sheet: the bottom).
  const originY = dock || sheet || placement.above ? 1 : 0;

  // The passage stays lit on the page while its composer is open, and the
  // desktop composer shows no quote then: the light is the quote. A draft
  // restored without its range, a passage re-rendered away, or one scrolled
  // out of view lights nothing, so the composer shows it instead.
  const passageLit = composerOpen && !!anchor.range && anchor.highlightRects.length > 0
    && rangeLive(anchor.range, containerRef.current);
  const highlight = passageLit && (
    <div className={styles.highlightLayer} data-tone={composerMode} aria-hidden="true">
      {anchor.highlightRects.map((rect, i) => (
        <span
          key={`${i}-${rect.left}-${rect.top}`}
          className={styles.highlightMark}
          style={{
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          }}
        />
      ))}
    </div>
  );

  // A floating popup beside a mouse selection gets a bridge to it. Touch has
  // no hover to guard against, and a bridge would swallow its taps.
  const bridgePoints = !anchor.touch && !dock && !sheet
    ? selectionBridge(
      { left: placement.left, top: placement.top, right: placement.left + popupWidth, bottom: placement.top + popupHeight },
      anchor.highlightRects,
      placement.above,
    )
    : null;
  const bridge = bridgePoints && <SelectionBridge points={bridgePoints} scrollerRef={containerRef} />;

  const preview = (
    <blockquote className="sel-actions-term-preview" aria-label="Selected passage">
      <div className="sel-actions-term-preview-text">{anchor.text}</div>
      {sourceLabel && <cite title={sourceLabel}>{sourceLabel}</cite>}
    </blockquote>
  );
  const input = (
    <textarea
      ref={composerInputRef}
      value={prompt}
      onChange={(e) => setPrompt(e.target.value)}
      aria-label={composerHeaderLabel}
      className={styles.textarea}
      rows={1}
      enterKeyHint="send"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !isImeComposing(e)) {
          e.preventDefault();
          submitComposer();
        }
      }}
    />
  );

  return layer(null, <>{highlight}{bridge}</>, (
      <SelectionPopup
        key={sheet ? 'selection-sheet' : 'selection-popup'}
        ref={(node) => {
          if (!node) return;
          popupRef.current = node;
          return () => { if (popupRef.current === node) popupRef.current = null; };
        }}
        contentKey={composerOpen ? `composer-${composerMode}` : 'bar'}
        sheetEntrance={sheet && swap.animate}
        morph={!phone}
        originY={originY}
        settled={settleNextRef.current || (sheet && !swap.animate)}
        className={`${composerOpen ? `${styles.composerWrap} is-${composerMode}` : styles.barWrap}${sheet ? ' is-sheet' : ''}${dock ? ' is-dock' : ''}${renderSelectionContext ? ' sel-actions-with-context' : ''} sel-actions-popup`}
        onWheel={(event) => forwardSelectionWheel(event, containerRef.current)}
        style={{
          position: 'fixed',
          left: sheet ? 0 : dock ? dock.left : placement.left,
          right: sheet ? 0 : undefined,
          top: sheet ? undefined : dock ? dock.top : placement.top,
          bottom: sheet ? keyboardInset : undefined,
          '--keyboard-inset': `${keyboardInset}px`,
          width: dock ? dock.width : sheet ? undefined : composerOpen ? COMPOSER_WIDTH : renderSelectionContext ? FILE_BAR_WIDTH : undefined,
          minHeight: dock ? dock.height : undefined,
          zIndex: 'var(--z-selection)',
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        {composerOpen ? sheet ? (
          // Phone: a reply strip over a one-line composer, sent like a message.
          <>
            <div className={styles.composerHeader}>
              {composerMode === 'branch' ? <BranchActionIcon /> : <ChatIcon />}
              <span>{composerHeaderLabel}</span>
              <button
                type="button"
                onClick={closeFromPopup}
                className={styles.closeBtn}
                aria-label="Close selection composer"
              >
                <CloseIcon size="lg" />
              </button>
            </div>
            {preview}
            <div className="sel-actions-sheet-input">
              {input}
              {composerMode === 'branch' && branchModelSource && <SelectionBranchModel source={branchModelSource} value={branchSelection} onChange={setBranchSelection} />}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={submitComposer}
                disabled={submitDisabled}
                className="t-action-btn is-primary"
                aria-label={composerMode === 'branch' ? branchWords.submit : 'Save comment'}
              >
                <ArrowUpIcon size="lg" />
              </button>
            </div>
            {renderSelectionContext && (
              <div className="sel-actions-context">{renderSelectionContext(anchor.context, replaceContext)}</div>
            )}
          </>
        ) : (
          // Desktop: one line under the lit passage, sent like a message.
          // Esc or a click outside closes it; Enter saves.
          <>
            {!passageLit && preview}
            <div className="sel-actions-term-row">
              {composerMode === 'branch' ? <BranchActionIcon /> : <ChatIcon />}
              {input}
              {composerMode === 'branch' && branchModelSource && <SelectionBranchModel source={branchModelSource} value={branchSelection} onChange={setBranchSelection} />}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={submitComposer}
                disabled={submitDisabled}
                className="sel-actions-term-send"
                aria-label={composerMode === 'branch' ? branchWords.submit : 'Save comment'}
              >
                <ArrowUpIcon />
              </button>
            </div>
            {renderSelectionContext && (
              <div className="sel-actions-context">{renderSelectionContext(anchor.context, replaceContext)}</div>
            )}
          </>
        ) : (
          <>
            <div className="sel-actions-term-toolbar" role="group" aria-label="Selection actions">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openComposer('branch')}
                className={styles.barBtn}
                aria-label={branchWords.button}
              >
                <BranchActionIcon size="sm" />
                {branchWords.button}
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openComposer('comment')}
                className={styles.barBtn}
                aria-label="Comment"
              >
                <ChatIcon size="sm" />
                Comment
              </button>
              {dock && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={closeFromPopup}
                  className={`${styles.barBtn} is-close`}
                  aria-label="Clear selection"
                >
                  <CloseIcon size="sm" />
                </button>
              )}
            </div>
            {renderSelectionContext && (
              <div className="sel-actions-term-routing">{renderSelectionContext(anchor.context, replaceContext)}</div>
            )}
          </>
        )}
      </SelectionPopup>
  ));
}

/** New content fades in once the surface has begun to reshape around it. */
const CONTENT_MORPH_DWELL_MS = 40;
const CONTENT_FADE_IN = { duration: DUR.brief, delay: CONTENT_MORPH_DWELL_MS / 1000, ease: 'linear' } as const;
const CONTENT_FADE_OUT = { duration: DUR.dismiss, ease: 'linear' } as const;
const MORPH_TRANSITION = { duration: DUR.enter, ease: EASE.drawer };

/**
 * The surface the bar and the composer share. Appearing, it grows from the
 * edge facing the selection; opening the composer reshapes the same surface
 * (a layout morph, with the new content fading in) instead of replaying the
 * entrance; leaving, it fades out as a ghost that is no longer a layer: no Esc
 * routing, no focus, no hits.
 */
export function SelectionPopup({ ref, contentKey, morph, originY, settled, sheetEntrance = false, className, style, onWheel, children }: {
  ref: React.Ref<HTMLDivElement>;
  /** What the surface shows; a change morphs it to the new content's box. */
  contentKey: string;
  morph: boolean;
  originY: 0 | 1;
  /** Mount as already there (a restored draft). Read on mount only. */
  settled: boolean;
  sheetEntrance?: boolean;
  className: string;
  style: React.CSSProperties;
  onWheel?: React.WheelEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}) {
  const present = useIsPresent();
  const swap = useOverlaySwap(contentKey);
  // Transforms grow the scrollable overflow; nothing may scroll mid-morph.
  const [morphing, setMorphing] = useState(false);
  // The morph scales the surface; a corner radius it knows in pixels it keeps
  // round. Read every render from the Corner radius pref's inline token on
  // <html> (no style recalc), so a pref change is followed; a phone's dock and
  // sheet keep their own radii from CSS.
  const radius = morph ? uiRadiusPx() : undefined;
  const resize = morph && swap.animate;
  return (
    <motion.div
      ref={ref}
      // Closes on any Esc while up, over every surface ("over"): the ⌘J
      // panel's Esc always yields to it.
      data-escape-layer={present ? 'over' : undefined}
      aria-hidden={present ? undefined : true}
      inert={!present}
      data-morphing={morphing ? '' : undefined}
      className={className}
      style={{ ...style, borderRadius: radius, originX: 0.5, originY, pointerEvents: present ? undefined : 'none' } as MotionStyle}
      initial={settled ? false : sheetEntrance ? { opacity: 0, y: 4 } : { opacity: 0, scale: 0.96, y: originY === 1 ? 4 : -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: DUR.dismiss, ease: EASE.out } }}
      transition={{ duration: DUR.brief, ease: EASE.out, layout: resize ? MORPH_TRANSITION : { duration: 0 } }}
      // Measured only when the content changes: scroll-follow and selection
      // edits move it 1:1, and typing never animates it.
      layout={morph}
      layoutDependency={contentKey}
      onLayoutAnimationStart={() => setMorphing(true)}
      onLayoutAnimationComplete={() => setMorphing(false)}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={onWheel}
    >
      <AnimatePresence initial={false} mode="popLayout" key={swap.generation}>
        <SelectionContent key={contentKey} morph={morph} contentKey={contentKey}>
          {children}
        </SelectionContent>
      </AnimatePresence>
    </motion.div>
  );
}

function SelectionContent({ ref, morph, contentKey, children }: {
  ref?: React.Ref<HTMLDivElement>; morph: boolean; contentKey: string; children: React.ReactNode;
}) {
  const present = useIsPresent();
  return <motion.div
    ref={ref}
    className="sel-actions-term-content"
    layout={morph}
    layoutDependency={contentKey}
    inert={!present}
    aria-hidden={!present || undefined}
    style={{ pointerEvents: present ? undefined : 'none' }}
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0, transition: CONTENT_FADE_OUT }}
    transition={{ opacity: CONTENT_FADE_IN, layout: MORPH_TRANSITION }}
  >{children}</motion.div>;
}

/** --ui-radius as prefs wrote it on <html>, in px; undefined leaves it to CSS. */
function uiRadiusPx(): number | undefined {
  const px = parseFloat(document.documentElement.style.getPropertyValue('--ui-radius'));
  return Number.isFinite(px) ? px : undefined;
}

/**
 * Whether a saved range still covers text in the container. A live Range
 * collapses when the nodes it spans are removed, so that is the test; its
 * text is not compared with the selection's, which Chromium serializes with a
 * line break between blocks where `Range.toString()` has none.
 */
function rangeLive(range: Range, container: HTMLElement | null): boolean {
  return !range.collapsed && !!container?.contains(range.commonAncestorContainer);
}

function sameSelection(anchor: Anchor, text: string, range: Range): boolean {
  return anchor.text === text && !!anchor.range
    && anchor.range.startContainer === range.startContainer
    && anchor.range.startOffset === range.startOffset
    && anchor.range.endContainer === range.endContainer
    && anchor.range.endOffset === range.endOffset;
}

// ---------- Geometry helpers ----------

function toViewRect(r: DOMRect | ViewRect): ViewRect {
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

/**
 * Walk up from a Range's start container to nearest `[data-msg-id]` ancestor.
 * PaneMessageList.tsx:61 sets this attribute on every message wrapper, so the
 * walk always terminates at the enclosing message bubble.
 *
 * Returns the message id, or undefined if the range is outside any message
 * wrapper (shouldn't happen for selections inside the transcript, but the
 * caller treats undefined as "no anchor").
 */
export function findMessageIdForRange(range: Range): string | undefined {
  let node: Node | null = range.startContainer;
  while (node && node !== document.body) {
    if (node instanceof HTMLElement) {
      const id = node.dataset.msgId;
      if (id) return id;
    }
    node = node.parentNode;
  }
  return undefined;
}

/** Whether a selection over `element`'s text selects and paints it. */
function selectsText(element: Element): boolean {
  const style = getComputedStyle(element);
  return (style.userSelect || style.getPropertyValue('-webkit-user-select')) !== 'none';
}

function isSelectableText(node: Node): node is Text {
  if (node.nodeType !== Node.TEXT_NODE || !(node as Text).data.trim() || !node.parentElement) return false;
  return selectsText(node.parentElement);
}

/** The first (or last) text node in `range` that a selection can include. */
function edgeSelectableText(range: Range, fromEnd: boolean): Text | null {
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) return isSelectableText(root) ? root : null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => !range.intersectsNode(node) ? NodeFilter.FILTER_REJECT
      : node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  for (let node = fromEnd ? walker.lastChild() : walker.nextNode(); node; node = fromEnd ? walker.previousNode() : walker.nextNode()) {
    if (isSelectableText(node)) return node;
  }
  return null;
}

/**
 * The part of a native selection range inside `container`, or null when it
 * also selects text outside. Rows a selection skips (`user-select: none`,
 * like a running turn's tool lines after its last paragraph) let a triple
 * click or a drag past the end land the range's far edge outside the
 * transcript, though nothing out there is selected.
 */
function rangeInside(range: Range, container: Node): Range | null {
  const startIn = container.contains(range.startContainer);
  const endIn = container.contains(range.endContainer);
  if (startIn && endIn) return range;
  if (!startIn && !endIn) return null;
  const outside = document.createRange();
  const inside = document.createRange();
  inside.selectNodeContents(container);
  if (startIn) {
    outside.setStart(container, container.childNodes.length);
    outside.setEnd(range.endContainer, range.endOffset);
    inside.setStart(range.startContainer, range.startOffset);
  } else {
    outside.setStart(range.startContainer, range.startOffset);
    outside.setEnd(container, 0);
    inside.setEnd(range.endContainer, range.endOffset);
  }
  if (edgeSelectableText(outside, false)) return null;
  const edge = edgeSelectableText(inside, startIn);
  if (!edge) return null;
  if (startIn) inside.setEnd(edge, edge.length);
  else inside.setStart(edge, 0);
  return inside;
}

function afterSubtree(node: Node, root: Node): Node | null {
  for (let current: Node | null = node; current && current !== root; current = current.parentNode) {
    if (current.nextSibling) return current.nextSibling;
  }
  return null;
}

/** Start at the range boundary and stop before the first node beyond its end. */
function* textNodesInRange(range: Range): Generator<Text> {
  const root = range.commonAncestorContainer;
  const start = range.startContainer;
  const end = range.endContainer;
  const first = start.nodeType === Node.ELEMENT_NODE
    ? start.childNodes[range.startOffset] ?? afterSubtree(start, root)
    : start;
  const stop = end.nodeType === Node.ELEMENT_NODE
    ? end.childNodes[range.endOffset] ?? afterSubtree(end, root)
    : afterSubtree(end, root);
  if (!first) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
  walker.currentNode = first;
  for (let node: Node | null = first; node && node !== stop; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE && range.intersectsNode(node)) yield node as Text;
  }
}

export function measureRange(
  range: Range,
  clipElement?: HTMLElement | null,
): { bounds: ViewRect; highlightRects: ViewRect[] } | null {
  const bounds = toViewRect(range.getBoundingClientRect());
  if (bounds.width === 0 && bounds.height === 0) return null;

  const clipRect = clipElement ? toViewRect(clipElement.getBoundingClientRect()) : null;

  // Walk text nodes inside the range and collect per-text-node client rects.
  // This avoids the full-width block rects that range.getClientRects() returns
  // for block-level elements like <h2>, <li>, <p>. Text the selection skips
  // (`user-select: none`, such as a tool row and its screen-reader sentence,
  // whose glyphs overflow its clipped box) is not part of what the user sees
  // selected, so it neither widens the bar's centre nor gets highlighted.
  const rects: ViewRect[] = [];
  const selects = new Map<Element, boolean>();
  for (const node of textNodesInRange(range)) {
    const parent = node.parentElement;
    if (parent) {
      let painted = selects.get(parent);
      if (painted === undefined) selects.set(parent, painted = selectsText(parent));
      if (!painted) continue;
    }
    const sub = document.createRange();
    sub.selectNodeContents(node);
    // Clamp to the selection boundaries.
    if (node === range.startContainer) sub.setStart(node, range.startOffset);
    if (node === range.endContainer) sub.setEnd(node, range.endOffset);
    for (const r of Array.from(sub.getClientRects())) {
      const vr = toViewRect(r);
      if (vr.width === 0 && vr.height === 0) continue;
      const clipped = clipRect ? intersectRects(vr, clipRect) : vr;
      if (clipped && clipped.width > 0 && clipped.height > 0) rects.push(clipped);
    }
  }

  return {
    bounds,
    highlightRects: rects.length > 0 ? rects : [bounds],
  };
}

function intersectRects(a: ViewRect, b: ViewRect): ViewRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { left, top, right, bottom, width, height };
}

/**
 * Decide where to render the popup.
 *
 *   1. Prefer above the selection.
 *   2. If above doesn't fit on screen, try below.
 *   3. If below would overlap the composer, fall back to above (even cramped).
 *
 * For long selections that extend beyond the viewport, the bounding box is
 * useless as an anchor (top/bottom are off-screen). Use the first / last
 * *visible* line rect — those are clipped to the scroll container by
 * `measureRange` — so the popup hugs whatever the user actually sees.
 */
export function placePopup(
  sel: ViewRect,
  highlightRects: ViewRect[],
  bottomBoundary: number,
  width: number,
  height: number,
): { left: number; top: number; above: boolean } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const firstVisible = highlightRects[0] ?? sel;
  const lastVisible = highlightRects[highlightRects.length - 1] ?? sel;
  const needed = height + POPUP_GAP;
  const topRoom = firstVisible.top - VIEWPORT_MARGIN;
  const bottomRoom = bottomBoundary - lastVisible.bottom - VIEWPORT_MARGIN;

  // Above is the default. Only swap to below when above won't fit AND below
  // both fits and stays clear of the composer.
  const useBelow = topRoom < needed && bottomRoom >= needed;

  let top = useBelow
    ? lastVisible.bottom + POPUP_GAP
    : firstVisible.top - POPUP_GAP - height;

  // Horizontally center on the union bounding box of all highlight rects
  // so the popup sits over the visual center of the entire selection,
  // not just the first or last line.
  const unionLeft = Math.min(...highlightRects.map(r => r.left));
  const unionRight = Math.max(...highlightRects.map(r => r.right));
  const unionCenterX = (unionLeft + unionRight) / 2;

  let left = unionCenterX - width / 2;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - width - VIEWPORT_MARGIN));
  top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - height - VIEWPORT_MARGIN));

  return { left, top, above: !useBelow };
}

interface Point { x: number; y: number }

/**
 * The ground the pointer crosses from the selection to its popup: the convex
 * hull of the popup and the selection's edge that faces it, as wide as the
 * selection. Null when the two meet, with nothing between them to cross.
 */
export function selectionBridge(
  popup: Pick<ViewRect, 'left' | 'top' | 'right' | 'bottom'>,
  highlightRects: ViewRect[],
  above: boolean,
): Point[] | null {
  if (highlightRects.length === 0) return null;
  const y = above
    ? Math.min(...highlightRects.map(r => r.top))
    : Math.max(...highlightRects.map(r => r.bottom));
  if (above ? y <= popup.bottom : y >= popup.top) return null;
  const left = Math.min(...highlightRects.map(r => r.left));
  const right = Math.max(...highlightRects.map(r => r.right));
  return convexHull([
    { x: popup.left, y: popup.top }, { x: popup.right, y: popup.top },
    { x: popup.right, y: popup.bottom }, { x: popup.left, y: popup.bottom },
    { x: left, y }, { x: right, y },
  ]);
}

/** Andrew's monotone chain; the hull's corners in order, collinear ones dropped. */
function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const chain = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...chain(sorted), ...chain(sorted.reverse())];
}

/**
 * Clear to the eye, solid to the pointer. Lying over the lines between the
 * selection and its popup, it keeps the pointer on its way to the popup from
 * hovering them, so a comment or branch passage there doesn't open its card.
 * A press on it is a press outside the popup, a drag extending the selection
 * passes through it, and the wheel over it scrolls the text under it.
 */
function SelectionBridge({ points, scrollerRef }: {
  points: Point[];
  scrollerRef: React.RefObject<HTMLElement | null>;
}) {
  const held = useSyncExternalStore(subscribePointerHeld, readPointerHeld, readPointerHeld);
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const polygon = points.map(p => `${p.x - left}px ${p.y - top}px`).join(', ');
  return (
    <div
      className="sel-actions-term-bridge"
      aria-hidden="true"
      style={{
        left,
        top,
        width: Math.max(...xs) - left,
        height: Math.max(...ys) - top,
        clipPath: `polygon(${polygon})`,
        pointerEvents: held ? 'none' : undefined,
      }}
      onWheel={(event) => forwardSelectionWheel(event, scrollerRef.current)}
    />
  );
}

function forwardSelectionWheel(event: React.WheelEvent<HTMLElement>, scroller: HTMLElement | null) {
  if (!scroller) return;
  for (let element = event.target instanceof Element ? event.target : null;
    element; element = element === event.currentTarget ? null : element.parentElement) {
    const vertical = event.deltaY !== 0 && element.scrollHeight > element.clientHeight;
    const horizontal = event.deltaX !== 0 && element.scrollWidth > element.clientWidth;
    if (!vertical && !horizontal) continue;
    const style = getComputedStyle(element);
    if ((vertical && /^(auto|scroll)$/.test(style.overflowY))
      || (horizontal && /^(auto|scroll)$/.test(style.overflowX))) return;
  }
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
  scroller.scrollBy?.({ left: event.deltaX * unit, top: event.deltaY * unit });
}

function viewportRect(): ViewRect {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

/**
 * Placement of the bar for a selection made by touch.
 *
 * The platform draws its own edit menu next to such a selection, and a page
 * can neither move nor suppress it. On a phone that menu spans nearly the
 * full width, is about 40px tall and sits about 15px from the selection,
 * either directly above the first line or directly below the last one.
 * Which side cannot be predicted from the page: iOS documents "above unless
 * there is no room", yet on iOS 26 it also opens below a selection with
 * plenty of room above (IMG_3705, after dragging the end handle).
 *
 * So the bar leaves the menu's slot free on both sides of the selection:
 *
 *   1. Below the selection, beyond the menu's lower slot.
 *   2. Otherwise above the selection, beyond the menu's upper slot.
 *   3. Otherwise, a selection filling the pane: dock just above the composer.
 */
export function placeTouchPopup(
  pane: ViewRect,
  highlightRects: ViewRect[],
  bottomBoundary: number,
  width: number,
  height: number,
): { left: number; top: number; above: boolean } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rects = highlightRects.length > 0 ? highlightRects : [pane];
  const firstTop = Math.min(...rects.map(r => r.top));
  const lastBottom = Math.max(...rects.map(r => r.bottom));
  const floor = Math.min(bottomBoundary, pane.bottom, vh) - VIEWPORT_MARGIN;
  const ceiling = Math.max(pane.top, 0) + VIEWPORT_MARGIN;
  const below = lastBottom + PLATFORM_MENU_ROOM;
  const above = firstTop - PLATFORM_MENU_ROOM - height;
  let top: number;
  let isAbove = false;
  if (below + height <= floor) top = below;
  else if (above >= ceiling) { top = above; isAbove = true; }
  else top = floor - height;

  const unionCenterX = (Math.min(...rects.map(r => r.left)) + Math.max(...rects.map(r => r.right))) / 2;
  const minLeft = Math.max(pane.left, 0) + VIEWPORT_MARGIN;
  const maxLeft = Math.min(pane.right, vw) - width - VIEWPORT_MARGIN;
  const left = Math.max(minLeft, Math.min(unionCenterX - width / 2, maxLeft));
  top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - height - VIEWPORT_MARGIN));
  return { left, top, above: isAbove };
}

/**
 * Dead-zone filter for popup placement.
 *
 * `placePopup` is recomputed from live selection geometry, and that geometry
 * wobbles for reasons the user never intended as movement:
 *
 *   - `getBoundingClientRect` returns fractional values, so the same visual
 *     line can measure 123.48 one frame and 123.51 the next;
 *   - the first highlight rect can change identity mid-selection (an inline
 *     `<code>` / `<strong>` run has a slightly different top than the plain
 *     text around it), shifting `top` by a pixel or two;
 *   - extending a selection by one short word moves `unionCenterX` — and
 *     therefore `left` — by only a few pixels.
 *
 * Individually those are sub-perceptual, but each one triggers a re-render
 * that re-pins `left`/`top`, which reads as the popup twitching around while
 * the user is still adjusting their selection. Holding the last rendered
 * position until the popup would move meaningfully removes the twitch.
 *
 * Both axes are gated together: the point is "the popup barely moved, so
 * leave it alone", not "freeze one axis while the other slides". Comparing
 * against the *rendered* position (not the previous computed one) means many
 * small steps still accumulate and eventually cross the threshold, so the
 * popup can't drift away from its selection.
 */
export function stickyPlacement(
  next: { left: number; top: number; above: boolean },
  prev: { left: number; top: number; above: boolean } | null,
): { left: number; top: number; above: boolean } {
  if (!prev) return next;
  // Flipping sides changes edge-pinning and transform-origin — never a jitter.
  if (prev.above !== next.above) return next;
  const settled =
    Math.abs(next.left - prev.left) < POSITION_DEADZONE &&
    Math.abs(next.top - prev.top) < POSITION_DEADZONE;
  return settled ? prev : next;
}

/**
 * Find the top of the nearest composer card so `placePopup` can avoid
 * dropping the popup behind it. Walks up from the scroll container looking
 * for a `.terminal-composer` sibling, which is how TPane and friends mark
 * the floating composer.
 */
function getComposerTopBoundary(container: HTMLElement | null): number {
  const composer = findComposer(container);
  if (composer) return composer.getBoundingClientRect().top;
  return typeof window !== 'undefined' ? window.innerHeight : 0;
}

function findComposer(container: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = container?.parentElement ?? null;
  while (node) {
    const composer = node.querySelector('.terminal-composer');
    if (composer instanceof HTMLElement) return composer;
    node = node.parentElement;
  }
  return null;
}

/** Docked bar height bounds: a touch target at least, one composer row at most. */
const DOCK_MIN_HEIGHT = 44;
const DOCK_MAX_HEIGHT = 56;

/**
 * How far to scroll a touch selection up so the platform edit menu, when it
 * opens below the last line, ends above the docked bar. Zero when it already
 * does, or when scrolling would push the first line out of the view.
 */
export function dockClearance(highlightRects: ViewRect[], dockTop: number, viewTop: number): number {
  if (highlightRects.length === 0) return 0;
  const firstTop = Math.min(...highlightRects.map(r => r.top));
  const lastBottom = Math.max(...highlightRects.map(r => r.bottom));
  const shift = Math.ceil(lastBottom + PLATFORM_MENU_ROOM - dockTop);
  if (shift <= 0 || firstTop - shift < viewTop) return 0;
  return shift;
}

/**
 * Bar docked over the composer for a touch selection on a phone: the
 * composer's width, along its bottom edge, one row tall. A composer grown by
 * a long draft keeps the top of that draft visible.
 */
export function placeDock(composer: Pick<ViewRect, 'left' | 'bottom' | 'width' | 'height'>): { left: number; top: number; width: number; height: number } {
  const height = Math.max(DOCK_MIN_HEIGHT, Math.min(composer.height, DOCK_MAX_HEIGHT));
  return { left: composer.left, top: composer.bottom - height, width: composer.width, height };
}

// ---------- Styles ----------

interface Styles {
  highlightLayer: string;
  highlightMark: string;
  barWrap: string;
  barBtn: string;
  composerWrap: string;
  composerHeader: string;
  closeBtn: string;
  textarea: string;
}

function getStyles(): Styles {
  return {
    highlightLayer: 'sel-actions-term-highlight-layer',
    highlightMark: 'sel-actions-term-highlight-mark',
    barWrap: 'sel-actions-term-bar',
    barBtn: 'sel-actions-term-btn',
    composerWrap: 'sel-actions-term-composer',
    composerHeader: 'sel-actions-term-composer-hdr',
    closeBtn: 'sel-actions-term-close',
    textarea: 'sel-actions-term-textarea',
  };
}

// ---------- Terminal stylesheet (injected once) ----------

const TERMINAL_CSS = `
/* The popup's content box (SelectionPopup): the bar keeps its column. */
.sel-actions-term-bar > .sel-actions-term-content {
  display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0;
}
.sel-actions-popup[data-morphing] { overflow: hidden; }
.sel-actions-term-highlight-layer {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-selection) - 1);
  pointer-events: none;
}
/* Under the popup, which comes after it. */
.sel-actions-term-bridge {
  position: fixed;
  z-index: var(--z-selection);
}
.sel-actions-term-highlight-mark {
  position: absolute;
  border-radius: var(--ui-radius-sm);
  background: color-mix(in srgb, var(--term-accent) 30%, transparent);
}
/* While composing, the passage is lit in the tone its reply will leave. */
.sel-actions-term-highlight-layer[data-tone="comment"] .sel-actions-term-highlight-mark {
  background: color-mix(in srgb, var(--term-select) 26%, transparent);
}
.sel-actions-term-highlight-layer[data-tone="branch"] .sel-actions-term-highlight-mark {
  background: color-mix(in srgb, var(--term-mauve) 28%, transparent);
}
/* Every selection surface uses the same raised palette, including chat,
   files and the expanded composer. No per-caller color overrides. The phone
   sheet (.is-sheet, below) is the one exception: it takes the page palette. */
.sel-actions-term-bar, .sel-actions-term-composer {
  background: var(--sel-bar-bg);
  color: var(--sel-bar-fg);
  border: 1px solid var(--sel-bar-line);
  border-radius: var(--ui-radius);
  box-shadow: var(--sel-bar-shadow);
  font-family: var(--ui-font);
  font-size: var(--fs-md);
  font-weight: 450;
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow: auto;
  color-scheme: var(--sel-bar-color-scheme);
}
.sel-actions-term-bar { display: flex; flex-direction: column; }
.sel-actions-term-toolbar { display: flex; align-items: center; padding: 3px; }
.sel-actions-term-btn {
  position: relative;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  /* Size each button to its label so every label sits the same distance from
     its dividers; a wider bar (the file routing row) shares the extra evenly.
     A 0 basis made equal cells and squeezed the longest label (Comment). */
  flex: 1 1 auto; min-width: 0;
  padding: 5px 10px; background: transparent; border: 0;
  border-radius: var(--ui-radius-sm);
  color: inherit; font: inherit; cursor: pointer; white-space: nowrap;
  transition: background var(--t-quick) ease, color var(--t-quick) ease;
}
.sel-actions-term-btn + .sel-actions-term-btn::before {
  content: ''; position: absolute;
  left: 0; top: 5px; bottom: 5px; width: 1px;
  background: var(--sel-bar-line);
}
.sel-actions-term-btn:hover { background: var(--sel-bar-hover); }
.sel-actions-term-btn:active { background: color-mix(in srgb, var(--sel-bar-fg) 12%, transparent); }
.sel-actions-term-btn svg { width: 12px; height: 12px; flex-shrink: 0; color: var(--sel-bar-mid); }
.sel-actions-term-routing { border-top: 1px solid var(--sel-bar-line); padding: 3px 9px; }
.file-selection-context { display: grid; gap: 4px; min-width: 0; font-size: var(--fs-sm); line-height: 1.5; }
.file-selection-target { display: flex; gap: 4px; align-items: center; min-width: 0; }
.file-selection-target > span:first-child { flex-shrink: 0; color: var(--sel-bar-muted); }
.file-selection-picker { position: relative; display: flex; min-width: 0; max-width: 100%; }
.file-selection-picker select {
  appearance: none; min-width: 0; max-width: 100%;
  padding: 4px 20px 4px 6px;
  background: transparent; color: var(--sel-bar-fg);
  border: 0; border-radius: var(--ui-radius-sm);
  font: inherit; text-overflow: ellipsis; cursor: pointer;
}
.file-selection-picker select:hover { background: var(--sel-bar-hover); }
.file-selection-picker option { background: var(--sel-bar-bg); color: var(--sel-bar-fg); }
.file-selection-picker svg {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
  width: 12px; height: 12px; pointer-events: none; color: var(--sel-bar-mid);
}
.file-selection-context [role="status"] { color: var(--sel-bar-mid); overflow-wrap: anywhere; }
.sel-actions-context { flex: 1; min-width: 0; }
.sel-actions-term-composer-hdr {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 12px 8px;
  font-size: var(--fs-md); font-weight: 500; color: var(--sel-bar-fg);
}
.sel-actions-term-close {
  display: grid; place-items: center; width: 24px; height: 24px;
  cursor: pointer; padding: 0; border: 0; border-radius: var(--ui-radius-sm);
  background: transparent; color: var(--sel-bar-muted); font-size: var(--fs-2xl);
}
.sel-actions-term-close:hover { background: var(--sel-bar-hover); color: var(--sel-bar-fg); }
.sel-actions-term-preview {
  margin: 0 12px 10px; padding: 7px 9px;
  border-left: 2px solid var(--sel-bar-muted);
  background: var(--sel-bar-quote-bg);
  color: var(--sel-bar-mid); font-size: var(--fs-sm); line-height: 1.65;
}
.sel-actions-term-preview-text { max-height: 80px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.sel-actions-term-preview cite {
  display: block; margin-top: 4px; font-style: normal; font-size: var(--fs-xs);
  color: var(--sel-bar-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sel-actions-term-textarea {
  display: block; width: calc(100% - 24px);
  min-height: 76px; margin: 10px 12px; padding: 0;
  background: transparent; border: 0; outline: 2px solid transparent; resize: none;
  font-family: var(--ui-font); font-size: var(--fs-lg);
  color: var(--sel-bar-fg); line-height: 1.5;
}
.sel-actions-term-bar button:focus-visible, .sel-actions-term-composer button:focus-visible, .file-selection-picker select:focus-visible {
  outline: 2px solid var(--sel-bar-fg); outline-offset: -2px;
}
/* Desktop composer: one line under the lit passage, which stands for the
   quote. Its tone is the mode's (a comment's amber, a branch's mauve), and its
   edge lights in that tone while the field has focus: the field takes focus
   as the composer opens, so the lit edge is the focus mark and nothing is
   added inside. Buttons keep their own ring. */
.sel-actions-term-composer { --sel-tone: var(--sel-bar-comment); }
.sel-actions-term-composer.is-branch { --sel-tone: var(--sel-bar-branch); }
.sel-actions-term-composer:not(.is-sheet):has(.sel-actions-term-textarea:focus-visible) { border-color: var(--sel-tone); }
.sel-actions-term-row { display: flex; align-items: flex-end; gap: 8px; padding: 5px 5px 5px 11px; }
.sel-actions-term-row > svg { width: 14px; height: 14px; flex-shrink: 0; margin-bottom: 7px; color: var(--sel-tone); }
.sel-actions-term-composer:not(.is-sheet) .sel-actions-term-textarea {
  flex: 1; min-width: 0; width: auto; min-height: 0; max-height: 144px;
  margin: 0; padding: 3px 0 4px; overflow-y: auto;
}
.sel-actions-term-send {
  display: grid; place-items: center; flex-shrink: 0; width: 26px; height: 26px;
  padding: 0; border: 0; border-radius: var(--ui-radius); cursor: pointer;
  /* The mode's tone, as its edge and the lit passage: one colour for the
     whole composer. Its ground is the ink, at the tone's 3:1 on the bar. */
  background: var(--sel-tone); color: var(--sel-bar-bg);
  transition: background var(--t-quick) ease, color var(--t-quick) ease, opacity var(--t-quick) ease;
}
@media (hover: hover) {
  .sel-actions-term-send:hover:not(:disabled) { background: color-mix(in srgb, var(--sel-tone) 88%, var(--sel-bar-fg)); }
}
.sel-actions-term-send:disabled { background: transparent; color: var(--sel-bar-muted); opacity: 0.5; cursor: not-allowed; }
.sel-actions-model {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  flex-shrink: 0; width: 24px; height: 24px; padding: 0; margin-bottom: 1px;
  border: 0; border-radius: var(--ui-radius); background: transparent; color: var(--sel-bar-mid);
  font: inherit; font-size: var(--fs-md); cursor: pointer;
}
.sel-actions-model.is-changed { width: auto; max-width: 140px; padding: 0 4px; color: var(--term-mauve); }
.sel-actions-model svg { flex-shrink: 0; }
.sel-actions-model .composer-picker-mark { color: inherit; }
.sel-actions-model span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sel-actions-model:active { background: var(--sel-bar-hover); }
@media (hover: hover) {
  .sel-actions-model:hover { background: var(--sel-bar-hover); }
}
.sel-actions-term-composer.is-sheet .sel-actions-model { width: 40px; height: 40px; margin-bottom: 0; }
.sel-actions-term-composer.is-sheet .sel-actions-model.is-changed { width: auto; min-width: 40px; }
/* Nothing lit to point at (a draft restored without its range, a passage
   whose text changed or that has scrolled away): one line of it above the
   field, under the dotted line its reply will leave. 33px = the row's 11px
   inset + the 14px glyph + its 8px gap, so it starts where the field does. */
.sel-actions-term-composer:not(.is-sheet) .sel-actions-term-preview {
  display: flex; align-items: baseline; gap: 6px; min-width: 0;
  margin: 0; padding: 7px 11px 0 33px; border: 0; background: none;
  font-size: var(--fs-sm); line-height: 1.6;
}
.sel-actions-term-composer:not(.is-sheet) .sel-actions-term-preview-text {
  flex: 1; min-width: 0; max-height: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  text-decoration: underline dotted var(--sel-tone) 1.5px; text-underline-offset: 4px;
}
.sel-actions-term-composer:not(.is-sheet) .sel-actions-term-preview cite { flex: 0 1 auto; max-width: 40%; margin: 0; }
.sel-actions-term-composer:not(.is-sheet) .sel-actions-context {
  padding: 6px 11px 8px 33px; border-top: 1px solid var(--sel-bar-line);
}
/* Phone composer: a keyboard-aware sheet. It stands in for the pane composer,
   so it wears the page palette rather than the raised selection one: the
   --sel-bar-* remap carries the file thread picker and focus rings with it.
   A reply strip (title, two-line quote) sits over a one-line composer that
   grows with the draft and sends with the composer's own Send button. */
.sel-actions-term-composer.is-sheet {
  --sel-bar-bg: var(--term-bg);
  --sel-bar-fg: var(--term-fg);
  --sel-bar-mid: var(--term-mid);
  --sel-bar-muted: var(--term-muted);
  --sel-bar-line: color-mix(in srgb, var(--term-line) 65%, transparent);
  --sel-bar-hover: var(--term-hover-bg);
  --sel-bar-color-scheme: var(--term-color-scheme);
  --composer-chip-height: 40px;
  --composer-send-inset: 4px;
  max-width: 100%; max-height: calc(100dvh - var(--keyboard-inset, 0px) - 16px);
  padding: 12px 10px calc(12px + env(safe-area-inset-bottom, 0px));
  border-width: 1px 0 0;
  border-radius: 0;
  box-shadow: 0 -12px 28px -16px rgba(0, 0, 0, 0.3);
}
.sel-actions-term-composer.is-sheet .sel-actions-term-composer-hdr {
  justify-content: flex-start; gap: 7px;
  padding: 0 0 0 6px;
  font-size: var(--fs-md); font-weight: 500;
}
.sel-actions-term-composer.is-sheet .sel-actions-term-composer-hdr > svg { width: 14px; height: 14px; flex-shrink: 0; color: var(--term-accent); }
.sel-actions-term-composer.is-sheet .sel-actions-term-composer-hdr > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sel-actions-term-composer.is-sheet .sel-actions-term-close { margin: -8px 0; }
.sel-actions-term-composer.is-sheet .sel-actions-term-preview {
  margin: 8px 6px 12px; padding: 1px 0 1px 10px;
  border-left-color: var(--term-accent); background: none;
  font-size: var(--fs-lg); line-height: 1.5;
}
.sel-actions-term-composer.is-sheet .sel-actions-term-preview-text {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  max-height: none; overflow: hidden; white-space: normal;
}
.sel-actions-sheet-input {
  display: flex; align-items: flex-end; gap: 6px;
  padding: 4px 4px 4px 14px;
  background: var(--term-composer-bg, var(--term-bg));
  border: 1px solid color-mix(in srgb, var(--term-line) 65%, transparent);
  border-radius: calc(var(--ui-radius) * 2);
  transition: background var(--t-soft) ease-out, border-color var(--t-soft) ease-out, box-shadow var(--t-soft) ease-out;
}
.sel-actions-sheet-input:focus-within {
  background: var(--term-composer-bg-focus, var(--term-surface));
  border-color: color-mix(in srgb, var(--term-accent) 48%, var(--term-line));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--term-accent) 7%, transparent);
}
.sel-actions-term-composer.is-sheet .sel-actions-term-textarea {
  flex: 1; min-width: 0; width: auto; min-height: 0; max-height: 144px;
  margin: 0 0 8px; overflow-y: auto;
  font-size: var(--fs-2xl); line-height: 1.5;
}
.sel-actions-term-composer.is-sheet .sel-actions-context { margin: 8px 6px 0; }
@media (hover: none) and (pointer: coarse) {
  .sel-actions-term-btn { min-height: 40px; padding: 0 12px; }
  .file-selection-picker select { min-height: 40px; }
  .sel-actions-term-close { width: 40px; height: 40px; }
}
/* Phone touch selection: the bar covers the composer, buttons share its width. */
.sel-actions-term-bar.is-dock {
  border-radius: var(--term-composer-radius, 0px);
  overflow: hidden;
}
.sel-actions-term-bar.is-dock .sel-actions-term-toolbar {
  flex: 1;
  align-items: stretch;
  padding: 0;
}
.sel-actions-term-bar.is-dock .sel-actions-term-btn {
  flex: 1 1 0;
  justify-content: center;
  gap: 7px;
  min-height: 0;
  padding: 0 8px;
  border-radius: 0;
  font-size: var(--fs-xl);
}
.sel-actions-term-bar.is-dock .sel-actions-term-btn.is-close {
  flex: 0 0 48px;
  color: var(--sel-bar-muted);
}

`;

if (typeof document !== 'undefined') {
  let el = document.getElementById('sel-actions-term-css') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'sel-actions-term-css';
    document.head.appendChild(el);
  }
  if (el.textContent !== TERMINAL_CSS) el.textContent = TERMINAL_CSS;
}
