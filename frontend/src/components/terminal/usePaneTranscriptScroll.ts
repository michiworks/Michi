import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent, type RefObject } from 'react';
import { toast } from 'sonner';
import { blurWithin } from '../../hooks/useDismissKeyboardOnDrag';
import { useHoldScrollOnKeyboard } from '../../hooks/useHoldScrollOnKeyboard';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { frameDeadline } from '../../lib/frameDeadline';
import { joinKeyboardMove, keyboardMoving } from '../../motion/keyboardSlide';
import { KEYBOARD_MOVE } from '../../motion/tokens';
import { onRerun, type ChildAnchor, type RerunReplacement } from '../../state/branchAnchors';
import type { ChatNodeState, useChatActions, useOptionalChatNodeReader } from '../../state/chatStore';
import type { ChatMessage } from '../../state/chatTypes';
import { isCountedReply } from '../../state/completionFacts';
import { isUnreadCandidate } from '../../state/sidebarSelectors';
import { interruptDisclosureReveal } from './agentBlockMotion';
import type { ComposerShellHandle } from './ComposerShell';
import { holdForDisclosure, keepDisclosureRoom, keepsDisclosureRow, trimDisclosureRoom } from './disclosureHold';
import { isLeftOutOfList, isPersonTranscriptMessage, messageRunPositions } from './messageRuns';
import { useProgressiveMount } from './progressiveMount';
import { quoteLandingTop, quoteMarksIn } from './quoteLanding';
import { readingBlockAt, readingBlockRedrawn, readingBlocks, readingPagesAdded, readReadingPosition, readingPositionShift, readingPositionStale, selectionIn, type ReadingPosition } from './readingPosition';
import { nextFollowScrollTop } from './scrollPinning';
import { glideToTail } from './sendScroll';
import { animationEndCallbacks, sidebarAnimatingRef } from './sidebarAnimating';
import { steerLayout } from './steerPlacement';

const PROGRAMMATIC_SCROLL_WINDOW_MS = 800;
const USER_SCROLL_INTENT_WINDOW_MS = 1200;
/** How close to the top of the loaded page, in viewport heights, the next older page loads. */
const OLDER_PREFETCH_VIEWPORTS = 1.5;
/** Older pages find reads each time it reads, up to about 1,000 messages. */
const FIND_HISTORY_PAGES = 20;
/** Older pages an opening pane reads to reach the first of its unread replies. */
const UNREAD_HISTORY_PAGES = 5;
/** A send's message lands within this of the send; a glide later than that is not the keyboard send's. */
const KEYBOARD_SEND_WINDOW_MS = 1000;
/** How long a click in the transcript may still turn out to open or close something. */
const USER_CLICK_LAYOUT_WINDOW_MS = 300;
/** How long tail-following outlasts a stream, while the finished answer settles. */
const TAIL_SETTLE_MS = 400;
// The floating composer card is pinned this far above the pane's bottom edge
// (ComposerShell's `bottom: 12` on the absolute position style).
export const COMPOSER_BOTTOM_INSET = 12;
// Breathing room between the last line of transcript content and the top edge
// of the composer card. The transcript reserves the card height plus the inset
// plus this gap, and tail-following uses the same sum, so
// the last line always comes to rest clear of the card instead of hugging it.
const COMPOSER_TAIL_GAP = 28;
export const COMPOSER_CLEARANCE = COMPOSER_BOTTOM_INSET + COMPOSER_TAIL_GAP;
/** The soft fade at the pane's top, where content scrolls under the title area (px). */
export const PANE_TOP_FADE = 30;
const NO_MESSAGES: ChatNodeState['messages'] = [];

/** The transcript, the clicked message and what the clicked control opens, as they were when a click landed. */
interface UserClickLayout {
  scrollHeight: number;
  block: HTMLElement | null;
  blockHeight: number;
  /** The clicked control's `aria-controls` target: Explore further sits in the answer's meta line, its rows after the answer. */
  controlled: HTMLElement | null;
  controlledHeight: number;
}

/**
 * A click changed the layout when the message it landed in changed height
 * (or it landed outside one), or what the clicked control opens did. Output
 * streaming into another message within the click's window is still output
 * to follow: a Copy during a reply keeps the pane tailing it.
 */
function clickChangedLayout(click: UserClickLayout): boolean {
  if (!click.block || !click.block.isConnected) return true;
  if (click.controlled && click.controlled.offsetHeight !== click.controlledHeight) return true;
  return click.block.offsetHeight !== click.blockHeight;
}

/** A sent message keeps its key when realign-assistant-id renames it. */
function sentMessageKey(message: { id: string; clientKey?: string }): string {
  return message.clientKey ?? message.id;
}
// Mount-time scroll restore: the target is re-derived from the anchor's live
// rect and re-applied every time the content's size changes — the container
// sets overflow-anchor:none, so nothing else compensates when
// progressive batches, composer measurement or image loads shift the content
// under the viewport. The restore holds the anchor until the layout has been
// quiet for QUIET_MS (hard cap MAX_MS), or the user scrolls.
const RESTORE_QUIET_MS = 350;
const RESTORE_MAX_MS = 3000;

// Persists per-pane scroll anchors across pane unmount/remount AND page
// refresh. Backed by localStorage with an LRU cap so it doesn't grow
// unbounded.
//
// Entries are message anchors, not pixel scrollTops: progressive mounting,
// media loads and a changed pane width can all shift a pixel offset to another
// message. An anchor id keeps the same reading position through those changes.
const SCROLL_CACHE_LS_KEY = 'michi:paneScrollAnchors';
const SCROLL_CACHE_MAX_ENTRIES = 200;

export interface PaneScrollEntry {
  /** data-msg-id of the topmost visible message when the pane was left. */
  anchorId: string | null;
  /** anchor top − viewport top at save time, px (≤ 0 when the viewport sat partway into the anchor message). */
  offset: number;
  /** Pane was left pinned within 24px of the bottom (and not mid-stream). */
  atBottom: boolean;
  /** The passage at the top edge, counted from its message's end (what is above it may change), and its top. */
  block?: { fromEnd: number; top: number };
  /** The "Worked for" folds left open. */
  folds?: string[];
  /** Newest timestamp at save, retained for older clients reading the cache. */
  lastSeen: number;
}

type OpenUnread = ChatNodeState['unreadOnOpen'];

export interface PaneRestoreTarget {
  kind: 'unseen' | 'anchor' | 'bottom';
  block?: PaneScrollEntry['block'];
  anchorId?: string;
  offset: number;
  unread?: { firstId: string; pastPage?: boolean };
  /** The saved place is on an older page: where to land once it is read. */
  past?: PaneRestoreTarget;
}

export interface UnreadTurn {
  /** The user message(s) just before the reply, else the reply itself. */
  openerId: string;
  replyId: string;
  /** The first unread reply is older than the loaded page, which opens on its first message. */
  pastPage?: true;
}

/**
 * Counts back `unread` replies of the kind the server counts as completions
 * (isCountedReply) and returns the first of them with its question. A page
 * holding fewer, with older history still to load, is unread all through: it
 * opens on its first message (pastPage). A full history holding fewer opens
 * on its oldest counted reply. Null when nothing is unread or no reply counts.
 */
export function firstUnreadTurn(
  messages: readonly ChatMessage[],
  unread: number,
  olderToLoad: boolean,
): UnreadTurn | null {
  if (unread <= 0 || messages.length === 0) return null;
  let reply = -1;
  let counted = 0;
  for (let i = messages.length - 1; i >= 0 && counted < unread; i--) {
    if (isCountedReply(messages, i)) {
      reply = i;
      counted += 1;
    }
  }
  if (counted < unread && olderToLoad) return { openerId: messages[0].id, replyId: messages[0].id, pastPage: true };
  if (reply < 0) return null;
  let opener = reply;
  while (opener > 0 && messages[opener - 1].role === 'user') opener -= 1;
  return { openerId: messages[opener].id, replyId: messages[reply].id };
}

/**
 * Restore the saved reading position when the opening has no unread boundary.
 * One older than the loaded page opens on that page's first message until it
 * is read (`past`).
 */
export function resolvePaneRestore(
  saved: PaneScrollEntry | undefined,
  messages: readonly Pick<ChatMessage, 'id' | 'createdAt'>[],
  olderToLoad = false,
): PaneRestoreTarget | null {
  if (messages.length === 0) return null;
  if (saved && !saved.atBottom && saved.anchorId) {
    const { anchorId, offset } = saved;
    const place: PaneRestoreTarget = { kind: 'anchor', anchorId, offset, ...(saved.block ? { block: saved.block } : {}) };
    if (messages.some((m) => m.id === anchorId)) return place;
    if (olderToLoad) return { kind: 'anchor', anchorId: messages[0].id, offset: PANE_TOP_FADE, past: place };
  }
  return { kind: 'bottom', offset: 0 };
}

const paneScrollCache = (() => {
  const map = new Map<string, PaneScrollEntry>();

  // Hydrate from localStorage on startup
  try {
    // Drop the pre-anchor pixel cache from earlier builds.
    window.localStorage.removeItem('michi:paneScrollPositions');
    const raw = window.localStorage.getItem(SCROLL_CACHE_LS_KEY);
    if (raw) {
      const entries: [string, PaneScrollEntry][] = JSON.parse(raw);
      for (const [k, v] of entries) {
        if (v && typeof v === 'object' && typeof v.lastSeen === 'number') map.set(k, v);
      }
    }
  } catch { /* corrupt or missing — start fresh */ }

  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  function flush() {
    flushTimer = null;
    // Keep only the most recent entries (Map iteration = insertion order)
    const entries = [...map.entries()];
    const trimmed = entries.slice(-SCROLL_CACHE_MAX_ENTRIES);
    try {
      window.localStorage.setItem(SCROLL_CACHE_LS_KEY, JSON.stringify(trimmed));
    } catch { /* quota — non-critical */ }
  }

  function scheduleFlush() {
    if (flushTimer == null) flushTimer = setTimeout(flush, 1000);
  }

  // pagehide rather than beforeunload: panes write their final anchor on
  // beforeunload, which fires first — flushing here catches those writes.
  window.addEventListener('pagehide', () => {
    if (flushTimer != null) { clearTimeout(flushTimer); flush(); }
  });

  return {
    get(key: string) { return map.get(key); },
    set(key: string, value: PaneScrollEntry) {
      map.delete(key); // reinsert at end for LRU ordering
      map.set(key, value);
      scheduleFlush();
    },
  };
})();

/**
 * Replies a pane showing `node` now has to show: those marked seen as its
 * thread opened (unreadOnOpen) and those not marked yet.
 */
function unreadToShow(node: ChatNodeState): OpenUnread {
  if (!node.unreadOnOpen && !isUnreadCandidate(node)) return undefined;
  const unmarked = (node.completionSeq ?? 0) - (node.seenCompletionSeq ?? 0);
  return {
    viewedAt: node.unreadOnOpen ? node.unreadOnOpen.viewedAt : node.viewedAt,
    replies: (node.unreadOnOpen?.replies ?? 0) + Math.max(0, unmarked),
  };
}

/**
 * Where a pane opened on unread replies starts, on a message the list draws:
 * a boundary on one it leaves out (isLeftOutOfList: Michi's carry-on prompt
 * or an empty part it carried on, a steer shown inside its reply) moves to
 * the next it draws.
 */
export function unreadBoundary(node: ChatNodeState, unread: OpenUnread): PaneRestoreTarget['unread'] {
  if (!unread) return undefined;
  const { messages, historyBefore } = node;
  const steers = steerLayout(messages);
  const positions = messageRunPositions(messages);
  const drawnFrom = (at: number) => (at < 0 ? undefined : messages.find((message, k) => k >= at && !isLeftOutOfList(message, steers, positions[k])));
  // Without server counts a never-viewed thread starts with its first message.
  const since = unread.viewedAt ?? (unread.replies === 0 ? 0 : undefined);
  if (since !== undefined) {
    const newer = messages.filter(message => (message.createdAt ?? 0) > since);
    if (newer.length) {
      // A reply asked for before the visit and finished after it comes first.
      const counted = unread.replies > 0 ? firstUnreadTurn(messages, unread.replies, !!historyBefore) : null;
      const newerAt = messages.indexOf(newer[0]);
      const replyAt = counted ? messages.findIndex(message => message.id === counted.replyId) : -1;
      const first = drawnFrom(replyAt < 0 ? newerAt : Math.min(replyAt, newerAt));
      const pastPage = !!counted?.pastPage || (!!historyBefore && newer.length === messages.length);
      return first ? { firstId: first.id, pastPage } : undefined;
    }
  }
  // A reply can finish in a placeholder created before the reader left.
  // Older server rows can also carry completion counts without a view timestamp.
  const turn = firstUnreadTurn(messages, unread.replies || 1, !!historyBefore);
  if (!turn) return undefined;
  const firstId = since !== undefined && !turn.pastPage ? turn.replyId : turn.openerId;
  const first = drawnFrom(messages.findIndex(message => message.id === firstId));
  return first ? { firstId: first.id, pastPage: turn.pastPage } : undefined;
}

function paneRestoreFor(nodeId: string, node: ChatNodeState, unread: OpenUnread, live: boolean): PaneRestoreTarget | null {
  const boundary = unreadBoundary(node, unread);
  if (boundary) return { kind: 'unseen', anchorId: boundary.firstId, offset: PANE_TOP_FADE, unread: boundary };
  return live ? null : resolvePaneRestore(paneScrollCache.get(nodeId), node.messages, !!node.historyBefore);
}

/** The message list in the scrolling transcript, under the header where the pane has one (`transcriptHeader`). */
function transcriptList(scroller: HTMLElement): Element | null {
  const first = scroller.firstElementChild;
  return first?.hasAttribute('data-pane-transcript-header') ? first.nextElementSibling : first;
}

/** Watches what makes the transcript taller: its list, and its header. */
function observeTranscript(observer: ResizeObserver, scroller: HTMLElement): void {
  const list = transcriptList(scroller);
  if (list) observer.observe(list);
  if (list !== scroller.firstElementChild && scroller.firstElementChild) observer.observe(scroller.firstElementChild);
}

/**
 * A pane's scroll and reading position: the scroll refs, saving and restoring
 * the place, older pages, the unread landing and the transcript's DOM events.
 *
 * TPane calls the hooks below it in this file (usePaneComposerScroll,
 * usePaneTailFollow, usePaneFocusScroll, usePaneMessageJump, usePaneFindHistory)
 * further down, with `core`: their effects run after effects of TPane's own,
 * and need values it only has by then. Keep each call where it is.
 */
export function usePaneTranscriptScroll({ nodeId, n, nLatestRef, quiet, composerHandle, actions: { loadOlderMessages, loadOlderUntil, dispatch } }: {
  nodeId: string;
  n: ChatNodeState | undefined;
  /** The node as last rendered, for callbacks that outlive their render. */
  nLatestRef: RefObject<ChatNodeState | undefined>;
  quiet: boolean;
  composerHandle: RefObject<ComposerShellHandle | null>;
  actions: Pick<ReturnType<typeof useChatActions>, 'loadOlderMessages' | 'loadOlderUntil' | 'dispatch'>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The first message's offset from the top of the content when Load older
  // started: the page prepended above it moves the view by its height alone.
  const olderAnchorRef = useRef<{ id: string; at: number } | null>(null);
  // Scroll events arrive faster than the loading state re-renders.
  const loadingOlderRef = useRef(false);
  // A fill (fillShortHistory) reads for a pane the reader cannot scroll, with
  // no restore under way: it leaves follow mode as it is.
  const loadOlder = useCallback(async (options?: { fill?: boolean }) => {
    if (loadingOlder || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    if (!options?.fill) {
      cancelScrollRestoreRef.current?.();
      followRef.current = false;
    }
    const el = scrollRef.current;
    const anchor = el?.querySelector<HTMLElement>('[data-msg-id]');
    if (el && anchor?.dataset.msgId) {
      olderAnchorRef.current = { id: anchor.dataset.msgId, at: anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop };
    }
    setLoadingOlder(true);
    try { await loadOlderMessages(nodeId); }
    catch (error) { olderAnchorRef.current = null; toast.error((error as Error).message); }
    finally { loadingOlderRef.current = false; setLoadingOlder(false); }
  }, [loadOlderMessages, loadingOlder, nodeId]);
  useLayoutEffect(() => {
    const anchor = olderAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el || loadingOlder) return;
    const target = [...el.querySelectorAll<HTMLElement>('[data-msg-id]')].find(item => item.dataset.msgId === anchor.id);
    if (!target) { olderAnchorRef.current = null; return; }
    // A prepended page and its media can settle over several paints, so one
    // scrollTop write would drift. Only what lands above the anchor is made
    // up for: the reading upward that started the load keeps going.
    let frame = 0;
    let done = false;
    let at = anchor.at;
    const started = performance.now();
    let lastMove = started;
    const finish = () => {
      done = true;
      cancelAnimationFrame(frame);
      if (olderAnchorRef.current === anchor) olderAnchorRef.current = null;
    };
    const apply = () => {
      if (done) return;
      const now = performance.now();
      const current = target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      if (Math.abs(current - at) > 1) {
        programmaticScrollUntilRef.current = now + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop += current - at;
        prevScrollTopRef.current = el.scrollTop;
        at = current;
        lastMove = now;
      }
      if (now - started >= RESTORE_MAX_MS || now - lastMove >= RESTORE_QUIET_MS) finish();
      else frame = requestAnimationFrame(apply);
    };
    apply();
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const event of events) el.addEventListener(event, finish, { passive: true });
    return () => {
      finish();
      for (const event of events) el.removeEventListener(event, finish);
    };
  }, [loadingOlder, nodeId]);
  // "Follow mode": while true and the agent is streaming, new content
  // pins the viewport to the bottom. Toggles on/off based on the user's
  // scroll direction (see onScroll handler below). Initial value is true
  // so a freshly-opened pane tails the conversation by default.
  const followRef = useRef<boolean>(true);
  // Previous scrollTop sample — used by onScroll to detect direction.
  const prevScrollTopRef = useRef<number>(0);
  // ID of the last user message we've already auto-scrolled for. Used to
  // detect a *new* user send (vs. a re-render of the same message) so we
  // only fire the send glide (sendScroll.ts) once per send.
  // Initialise to the current latest user message so a freshly-mounted
  // (reopened) pane doesn't mistake existing history for a new send.
  // Compared by sentMessageKey: realign-assistant-id renames a sent message
  // to the server's id, which is not a new send.
  const prevSentMsgIdRef = useRef<string | null>((() => {
    const msgs = n?.messages;
    if (!msgs) return null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') return sentMessageKey(msgs[i]);
    }
    return null;
  })());
  const rerunScrollRef = useRef<Pick<RerunReplacement, 'userMessageId' | 'previousUserKey'> | null>(null);
  useLayoutEffect(() => onRerun(replacement => {
    if (replacement.nodeId === nodeId) {
      const { userMessageId, previousUserKey } = replacement;
      rerunScrollRef.current = { userMessageId, previousUserKey };
    }
  }), [nodeId]);
  // performance.now() timestamp until which follow-mode auto-pinning is
  // suppressed. Set when a user message lands so the send glide owns the
  // scroll until it lands; it clears this itself when it ends.
  const userMsgPinUntilRef = useRef<number>(0);
  // Cancels the send glide in progress (sendScroll.ts), if any.
  const sendGlideRef = useRef<(() => void) | null>(null);
  useEffect(() => () => sendGlideRef.current?.(), []);
  // Until when the next send glide rides the keyboard (KEYBOARD_MOVE): the
  // composer's send lowered it. The message lands a commit or two later.
  const keyboardSendUntilRef = useRef<number>(0);
  // Programmatic smooth-scroll emits ordinary scroll events. Without this
  // guard, the first in-between frame can look like an upward user scroll and
  // incorrectly disable follow mode for the rest of the streaming turn.
  const programmaticScrollUntilRef = useRef<number>(0);
  const cancelScrollRestoreRef = useRef<(() => void) | null>(null);
  // Layout reflow during a long stream can move scrollTop upward by itself
  // (markdown blocks forming, browser scroll anchoring). Only
  // leave follow mode when that upward scroll is tied to recent user input.
  const userScrollIntentUntilRef = useRef<number>(0);
  // A click in the transcript that changes its height (Show more on a long
  // user message, opening a thinking or tool card) is the reader asking to
  // see that content, not new output to tail. Follow mode used to pin the
  // grown transcript to its tail, so expanding a message above the reply
  // threw the viewport to the bottom. The click records the transcript
  // height; the first pin that finds it changed by the clicked message
  // (clickChangedLayout) leaves follow mode. The record lasts
  // USER_CLICK_LAYOUT_WINDOW_MS, as an opening animates its height from a
  // frame or two later (motion), or after an outgoing part has faded.
  const userClickLayoutRef = useRef<UserClickLayout | null>(null);
  // A new branch is output to tail, even when its insertion follows a click
  // inside the transcript. Keep the existing follow mode instead of treating
  // the new anchor row as a reader expanding a message.
  const prepareBranchScroll = useCallback(() => {
    userClickLayoutRef.current = null;
  }, []);
  // Latest pin function — set inside the streaming-follow effect so the
  // ResizeObserver/animation-end pin can run the same anchor-vs-tail
  // logic without recapturing message state in its `[]` deps closure.
  const pinFnRef = useRef<(() => void) | null>(null);
  // Whether the last follow pass saw the node streaming, and until when the
  // answer that stream left may still settle (TAIL_SETTLE_MS).
  const followSawStreamingRef = useRef(false);
  const tailSettleUntilRef = useRef(0);

  // ── Scroll persistence ─────────────────────────────────────────────────
  // True while the mount-time restore below is still positioning the
  // viewport. Saves are suppressed during that window: a save would capture
  // the half-restored position AND advance the lastSeen horizon — under
  // StrictMode's dev double-mount the first cleanup fires exactly then, and
  // without the guard it poisons the entry the second mount restores from
  // (read chats snapped to the bottom, unread chats lost their horizon).
  const restoreInFlightRef = useRef(false);
  // The backfill of a pane too short to scroll waits for a restore, which
  // places the view and may be reading older pages itself; it checks again
  // when the restore ends (fillShortHistory below).
  const fillShortHistoryRef = useRef<() => void>(() => {});
  // Tracks whether the mount-time restore (or its lazy-load retry below)
  // successfully positioned the viewport. When mount fires with no messages
  // (lazy-loaded tree), this stays false so the retry effect can run.
  const didRestoreRef = useRef(false);
  // The unread replies this pane opened on (unreadToShow at mount), kept for
  // a history that only arrives after it; null before the pane has mounted.
  const openUnreadRef = useRef<OpenUnread>(undefined);
  const [unreadStart, setUnreadStart] = useState<PaneRestoreTarget['unread']>();
  // A long transcript mounts its newest messages first and the rest in idle
  // batches above them (progressiveMount): the first window reaches the
  // message the restore below lands on.
  const adjustMountScroll = useCallback((delta: number) => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    el.scrollTop += delta;
    prevScrollTopRef.current = el.scrollTop;
  }, []);
  const mount = useProgressiveMount({
    nodeId,
    messages: n?.messages ?? NO_MESSAGES,
    scrollRef,
    initialTarget: () => (n
      ? paneRestoreFor(nodeId, n, openUnreadRef.current ?? unreadToShow(n), n.status === 'streaming' || !!n.followUpsGenerating)?.anchorId
      : undefined),
    paused: () => restoreInFlightRef.current || loadingOlderRef.current || olderAnchorRef.current !== null,
    following: () => followRef.current,
    adjustScroll: adjustMountScroll,
  });
  // A conversation too short to scroll cannot be read upward, so nothing
  // would ask for its older pages: they come in on their own until it fills
  // the pane or runs out, the way a chat timeline backfills (Element's
  // ScrollPanel, checkFillState). One read per cursor: a failed or stalled
  // read leaves Load older to the reader.
  const fillTriedRef = useRef<string | null>(null);
  const mountFrom = mount.from;
  const mountMore = mount.mountMore;
  const fillShortHistory = useCallback(() => {
    const el = scrollRef.current;
    const before = nLatestRef.current?.historyBefore;
    if (!el || !before || loadingOlderRef.current || restoreInFlightRef.current || el.clientHeight === 0) return;
    if (el.scrollHeight - el.clientHeight > 1) return;
    if (mountFrom > 0) { mountMore(); return; }
    const cursor = `${before.id}:${before.seq}`;
    if (fillTriedRef.current === cursor) return;
    fillTriedRef.current = cursor;
    void loadOlder({ fill: true });
  }, [loadOlder, mountFrom, mountMore, nLatestRef]);
  useLayoutEffect(() => { fillShortHistoryRef.current = fillShortHistory; }, [fillShortHistory]);
  // After each commit that can change the content's height or the cursor.
  useLayoutEffect(() => { fillShortHistory(); }, [fillShortHistory, n?.historyBefore, n?.messages.length, loadingOlder]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // The pane's height and the content's, which settles after the first
    // commits (composer room, measured rows).
    const ro = new ResizeObserver(() => fillShortHistory());
    ro.observe(el);
    observeTranscript(ro, el);
    return () => ro.disconnect();
  }, [fillShortHistory]);
  // What the reader sees, taken as the view moves, so a change of the
  // transcript's width (a branch opening beside the pane) leaves it in place:
  // the selected text, else the top line, and the rest goes past the bottom.
  // Only a reply being followed keeps its end instead (readingPosition.ts).
  // A pass that owns the scroll keeps it instead.
  const readingPositionRef = useRef<ReadingPosition | null>(null);
  const paneReading = useMemo(() => ({
    openFolds: new Set(paneScrollCache.get(nodeId)?.folds),
    position: readingPositionRef,
  }), [nodeId]);
  const releaseMountHold = mount.release;
  const keepReadingPosition = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const position = readingPositionRef.current;
    // A click on a fold and the glide of a send move the view themselves. Pages that Find or a jump
    // reads land above the line; Load older makes up for its own.
    const redrawn = (readingBlockRedrawn(position) || readingPagesAdded(el, position)) && !userClickLayoutRef.current && performance.now() >= userMsgPinUntilRef.current;
    if (position && (redrawn || readingPositionStale(el, position))
      && !restoreInFlightRef.current && !loadingOlderRef.current && olderAnchorRef.current === null) {
      const stale = readingPositionStale(el, position);
      const node = nLatestRef.current;
      const live = node?.status === 'streaming' || !!node?.followUpsGenerating || quiet || performance.now() < tailSettleUntilRef.current;
      const following = live && followRef.current;
      const shift = readingPositionShift(el, position, position.atEnd && (following || !stale));
      if (Math.abs(shift) >= 0.5) {
        // A batch's hold would move the view again by the rewrap above it.
        releaseMountHold();
        programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop += shift;
        prevScrollTopRef.current = el.scrollTop;
      }
      if (stale && !following) followRef.current = !live && el.scrollHeight - el.clientHeight - el.scrollTop < 24;
      else if (position.atEnd) followRef.current = true;
    }
    readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE, position) ?? position;
  }, [nLatestRef, quiet, releaseMountHold]);
  // Text selected in the transcript is what stays in place. A press on a
  // button (the selection's own Branch, the zoom) also drops the selection,
  // before the panes change: only a press on this pane's text or composer
  // lets go of it, or the reader moving the view.
  useEffect(() => {
    let letsGo = false;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      letsGo = !!target && !!scrollRef.current?.closest('[data-node-id]')?.contains(target) && !target.closest('button, a, [role="button"]');
    };
    const onSelectionChange = () => {
      const el = scrollRef.current;
      const position = readingPositionRef.current;
      if (!el || !position || readingPositionStale(el, position)) return;
      if (selectionIn(el) || (position.selected && letsGo)) {
        readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE) ?? position;
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, []);
  const cancelDisclosureRef = useRef<(() => void) | null>(null);
  const stepReadingRoom = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => () => {
    if (stepReadingRoom.current) stepReadingRoom.current.style.minHeight = '';
    stepReadingRoom.current = null;
  }, [nodeId]);
  const beginDisclosure = useCallback((el: HTMLElement, toggle: Element, controlled: HTMLElement | null) => {
    // A message clips its paint to its frame. Keep the room there so the sliding
    // answer remains visible. Pane-level disclosures such as follow-ups use the column.
    const frame = controlled?.closest<HTMLElement>('.terminal-message-frame');
    const box = frame && el.contains(frame) ? frame : transcriptList(el);
    if (!(box instanceof HTMLElement)) return;
    // The tap changed the layout. A subsequent wheel or drag marks fresh scroll intent.
    userScrollIntentUntilRef.current = 0;
    const closing = toggle.getAttribute('aria-expanded') === 'true';
    if (keepsDisclosureRow(toggle)) {
      cancelDisclosureRef.current?.();
      cancelDisclosureRef.current = null;
      followRef.current = false;
      const list = transcriptList(el);
      if (closing && list instanceof HTMLElement) {
        keepDisclosureRoom(el, list);
        stepReadingRoom.current = list;
      }
      return;
    }
    const unshownRoom = closing ? interruptDisclosureReveal(toggle, controlled, el) : 0;
    const previous = cancelDisclosureRef.current;
    // Read the displayed height before cancelling a close interrupted by another tap.
    cancelDisclosureRef.current = !prefersReducedMotion() && typeof box.animate === 'function'
      ? holdForDisclosure(box, unshownRoom, () => {
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
          userClickLayoutRef.current = null;
          followRef.current = true;
        }
      })
      : null;
    previous?.();
  }, []);
  useEffect(() => () => cancelDisclosureRef.current?.(), []);
  // Capture where the user is in this pane as a message anchor plus the
  // newest message timestamp (see PaneScrollEntry). Runs on unmount,
  // debounced while scrolling, and on beforeunload so a refresh keeps it
  // fresh too.
  const savePaneScroll = useCallback(() => {
    if (restoreInFlightRef.current) return;
    const el = scrollRef.current;
    const node = nLatestRef.current;
    if (!el || !node || node.messages.length === 0) return;
    const lastSeen = node.messages.reduce((mx, m) => Math.max(mx, m.createdAt ?? 0), 0);
    // Mid-stream the tail keeps growing after the pane closes, so "at the
    // bottom now" is not "at the bottom on reopen" — save the anchor instead
    // and the user resumes at the point they stopped watching.
    const atBottom =
      node.status !== 'streaming' &&
      el.scrollTop >= el.scrollHeight - el.clientHeight - 24;
    let anchorId: string | null = null;
    let offset = 0;
    let block: PaneScrollEntry['block'];
    if (!atBottom) {
      const viewTop = el.getBoundingClientRect().top;
      for (const f of Array.from(el.querySelectorAll<HTMLElement>('[data-msg-id]'))) {
        const r = f.getBoundingClientRect();
        if (r.bottom > viewTop + 1) { // topmost message still (partly) visible
          anchorId = f.getAttribute('data-msg-id');
          offset = r.top - viewTop;
          const passage = readingBlockAt(f, viewTop + 1);
          if (passage) {
            const blocks = readingBlocks(f);
            block = { fromEnd: blocks.length - blocks.indexOf(passage), top: passage.getBoundingClientRect().top - viewTop };
          }
          break;
        }
      }
    }
    paneScrollCache.set(nodeId, { anchorId, offset, atBottom, lastSeen, block, folds: [...paneReading.openFolds] });
  }, [nLatestRef, nodeId, paneReading]);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedulePaneScrollSave = useCallback(() => {
    if (scrollSaveTimerRef.current != null) clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = setTimeout(() => {
      scrollSaveTimerRef.current = null;
      savePaneScroll();
    }, 250);
  }, [savePaneScroll]);

  // Put an idle pane's viewport on the target resolvePaneRestore() picked,
  // and hold it there. Progressive batches, media and composer measurements
  // can shift the anchor after mount. With overflow-anchor:none on the
  // container, nothing compensates for that drift, so the restore keeps
  // re-deriving the target from the anchor's live rect (ResizeObserver on
  // the content) until the layout goes quiet, the hard cap elapses, or the
  // user scrolls. The first pass runs synchronously, so a caller in a layout
  // effect positions the pre-paint frame. Only refs are read, so the mount
  // effect's first-render closure stays valid. While `until` (older pages
  // being read) is pending, a quiet layout does not end the hold: the pages
  // it prepends must not move the view.
  const holdPaneRestore = useCallback((el: HTMLDivElement, restore: PaneRestoreTarget, until?: Promise<unknown>) => {
    // Follow mode stays on only when we land at the bottom — otherwise the
    // streaming-follow / resize pins would yank the restored position back
    // down (this is what previously sent every followUps-bearing pane to
    // the bottom on open). The bottom case keeps follow ON, so the
    // existing follow pins take over once this restore finishes.
    followRef.current = restore.kind === 'bottom';
    const topOf = (id: string): number | null => {
      const msgEl = el.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
      return msgEl ? msgEl.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
    };
    const targetFor = (): number => {
      if (restore.kind !== 'bottom' && restore.anchorId) {
        // A first unread message inside a collapsed fold is not mounted: land on the fold.
        const fold = restore.kind === 'unseen' ? el.querySelector<HTMLElement>('[data-unread-from]') : null;
        const delta = fold && fold.dataset.unreadFrom === restore.anchorId ? fold.getBoundingClientRect().top - el.getBoundingClientRect().top : topOf(restore.anchorId);
        const frame = restore.block && el.querySelector<HTMLElement>(`[data-msg-id="${restore.anchorId}"]`);
        const passage = frame ? readingBlocks(frame).at(-restore.block!.fromEnd) : undefined;
        if (passage) return Math.max(0, el.scrollTop + passage.getBoundingClientRect().top - el.getBoundingClientRect().top - restore.block!.top);
        if (delta !== null) return Math.max(0, el.scrollTop + delta - restore.offset);
        // Anchor message gone (deleted/trimmed) — fall through to bottom.
      }
      return el.scrollHeight - el.clientHeight;
    };
    let done = false;
    let ro: ResizeObserver | null = null;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;
    let capTimer: ReturnType<typeof setTimeout> | null = null;
    restoreInFlightRef.current = true;
    const finish = () => {
      if (done) return;
      done = true;
      restoreInFlightRef.current = false;
      // A frame later: a pane that is unmounting has no transcript by then.
      requestAnimationFrame(() => fillShortHistoryRef.current());
      ro?.disconnect();
      if (quietTimer != null) clearTimeout(quietTimer);
      if (capTimer != null) clearTimeout(capTimer);
      el.removeEventListener('wheel', finish);
      el.removeEventListener('touchstart', finish);
      el.removeEventListener('pointerdown', finish);
    };
    cancelScrollRestoreRef.current = finish;
    let waiting = !!until;
    const armQuiet = () => {
      if (quietTimer != null) clearTimeout(quietTimer);
      // An image still loading above the place moves it once it shows.
      const loading = () => Array.from(el.querySelectorAll('img')).some((img) => !img.complete);
      quietTimer = waiting ? null : setTimeout(() => (loading() ? armQuiet() : finish()), RESTORE_QUIET_MS);
    };
    const settled = () => {
      waiting = false;
      if (!done) armQuiet();
    };
    void until?.then(settled, settled);
    const apply = () => {
      if (done) return;
      const target = targetFor();
      if (Math.abs(el.scrollTop - target) > 1) {
        // Our own writes emit scroll events; keep the follow-mode
        // direction detector from reading them as user intent.
        programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
        el.scrollTop = target;
        prevScrollTopRef.current = el.scrollTop;
        armQuiet();
      }
    };
    apply();
    armQuiet();
    capTimer = setTimeout(finish, RESTORE_MAX_MS);
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => apply());
      ro.observe(el);
      observeTranscript(ro, el);
    }
    el.addEventListener('wheel', finish, { passive: true });
    el.addEventListener('touchstart', finish, { passive: true });
    el.addEventListener('pointerdown', finish);
  }, []);

  // Land an opening pane on `restore`. When its unread replies reach past
  // the loaded page (pastPage), or the saved place is older than it (past),
  // the view holds on the oldest loaded message while older pages are read,
  // UNREAD_HISTORY_PAGES at most, until the first unread message or the place
  // is there, then it lands on its divider or that line. A place that is not
  // found (its message is gone, or further back) opens at the end.
  // Whatever else moves the view first ends the read and keeps its place:
  // the reader's input on the transcript, or anything that cancels the
  // restore (a jump, a scrub, Load older, another landing).
  const unreadReadRef = useRef<AbortController | null>(null);
  const ensureMountedFor = mount.ensure;
  const landPane = useCallback((el: HTMLDivElement, restore: PaneRestoreTarget, unread: OpenUnread) => {
    const node = nLatestRef.current;
    setUnreadStart(restore.unread);
    const { past } = restore;
    const pastPage = (current: ChatNodeState) => (past ? !current.messages.some((m) => m.id === past.anchorId) : unreadBoundary(current, unread)?.pastPage);
    if (!node || !(past || (restore.kind === 'unseen' && restore.unread?.pastPage))) {
      holdPaneRestore(el, restore);
      return;
    }
    unreadReadRef.current?.abort();
    const reading = new AbortController();
    unreadReadRef.current = reading;
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const stop = () => reading.abort();
    for (const input of inputs) el.addEventListener(input, stop, { passive: true });
    let frame = 0;
    reading.signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame);
      for (const input of inputs) el.removeEventListener(input, stop);
    }, { once: true });
    // The node as the read leaves it, which this pane renders a commit later.
    let latest = node;
    const read = loadOlderUntil(nodeId, (current) => { latest = current; return !pastPage(current); },
      { maxPages: UNREAD_HISTORY_PAGES, signal: reading.signal });
    holdPaneRestore(el, restore, read);
    const finishHold = cancelScrollRestoreRef.current;
    cancelScrollRestoreRef.current = () => { reading.abort(); finishHold?.(); };
    // `reading` is aborted however the landing ends, which detaches its listeners.
    read.then(({ pages }) => {
      if (past && !reading.signal.aborted && pastPage(latest)) {
        reading.abort();
        finishHold?.();
        holdPaneRestore(el, { kind: 'bottom', offset: 0 });
        return;
      }
      const next = past ?? (!reading.signal.aborted && pages > 0
        ? paneRestoreFor(nodeId, latest, unread, latest.status === 'streaming' || !!latest.followUpsGenerating)
        : null);
      if (reading.signal.aborted || !next?.anchorId || next.kind !== (past ? 'anchor' : 'unseen')) { reading.abort(); return; }
      const anchorId = next.anchorId;
      setUnreadStart(next.unread);
      ensureMountedFor(anchorId);
      const inTime = frameDeadline(1000);
      // What the read brought mounts with a later commit; a reply that never
      // does leaves the view where it is.
      const land = () => {
        if (reading.signal.aborted) return;
        if (!el.querySelector(`[data-msg-id="${anchorId.replace(/["\\]/g, '\\$&')}"]`)) {
          if (inTime()) frame = requestAnimationFrame(land);
          else reading.abort();
          return;
        }
        reading.abort();
        finishHold?.();
        releaseMountHold();
        holdPaneRestore(el, next);
      };
      land();
    }, () => reading.abort());
  }, [holdPaneRestore, loadOlderUntil, nLatestRef, nodeId, ensureMountedFor, releaseMountHold]);

  // Position the viewport on mount. Streaming panes are handled by follow
  // mode unless they have unread replies; idle panes land on the target
  // picked by paneRestoreFor() (unread divider → saved anchor → bottom),
  // held by holdPaneRestore.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let liveTrustRaf: number | null = null;
    const live = n?.status === 'streaming' || !!n?.followUpsGenerating;
    openUnreadRef.current = n ? unreadToShow(n) : undefined;
    if (n?.unreadOnOpen !== undefined) dispatch({ type: 'unread-on-open-shown', nodeId });
    const restore = n ? paneRestoreFor(nodeId, n, openUnreadRef.current, live) : null;
    if (restore) {
      didRestoreRef.current = true;
      landPane(el, restore, openUnreadRef.current);
    } else {
      // Live pane (streaming / follow-ups generating) or no messages yet:
      // there is no restore pass, but StrictMode's dev double-mount still
      // fires this effect's cleanup synchronously, before any frame — where
      // the mount layout is still unsettled. Guard that
      // window too so the cleanup save can't poison the entry; the flag
      // clears one frame after mount, once geometry is real.
      restoreInFlightRef.current = true;
      liveTrustRaf = requestAnimationFrame(() => {
        liveTrustRaf = null;
        restoreInFlightRef.current = false;
      });
    }
    window.addEventListener('beforeunload', savePaneScroll);
    return () => {
      // Unmounting mid-restore (StrictMode's dev double-mount, or an
      // open-and-close within RESTORE_QUIET_MS) skips the save: the
      // half-restored position would overwrite the entry this restore was
      // reading, and the stale entry is strictly better data.
      const restoreWasActive = restoreInFlightRef.current;
      cancelScrollRestoreRef.current?.();
      if (liveTrustRaf != null) {
        cancelAnimationFrame(liveTrustRaf);
        restoreInFlightRef.current = false;
      }
      window.removeEventListener('beforeunload', savePaneScroll);
      if (scrollSaveTimerRef.current != null) {
        clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
      if (!restoreWasActive) savePaneScroll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Lazy-load scroll restore retry ───────────────────────────────────
  // When a tree is lazy-loaded, the mount effect fires with messages === []
  // and resolvePaneRestore returns null — the pane stays at the top. Once
  // `messages-loaded` installs the real message bodies (messagesLoaded flips
  // to true and messages.length > 0), this effect runs the restore that the
  // mount effect couldn't. It only fires once (guarded by didRestoreRef) and
  // holds the same target the mount restore would have.
  const messagesLoaded = n?.messagesLoaded || !!n?.historyBefore;
  const messagesLen = n?.messages.length ?? 0;
  useLayoutEffect(() => {
    if (didRestoreRef.current) return;
    if (!n || messagesLoaded === false || messagesLen === 0) return;
    didRestoreRef.current = true;
    // The history that just arrived is not a send: its newest user message
    // would otherwise start the send glide (below), which runs after this
    // layout effect and carries the restored viewport to the bottom.
    for (let i = n.messages.length - 1; i >= 0; i--) {
      if (n.messages[i].role === 'user') { prevSentMsgIdRef.current = sentMessageKey(n.messages[i]); break; }
    }
    const el = scrollRef.current;
    if (!el) return;
    const live = n.status === 'streaming' || !!n.followUpsGenerating;
    const restore = paneRestoreFor(nodeId, n, openUnreadRef.current ?? unreadToShow(n), live);
    if (restore) landPane(el, restore, openUnreadRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messagesLoaded, messagesLen]);

  const markUserScrollIntent = useCallback(() => {
    userScrollIntentUntilRef.current = performance.now() + USER_SCROLL_INTENT_WINDOW_MS;
  }, []);
  // The phone scrubber moves the transcript for the reader: stop tailing the
  // reply and any glide or restore still running. Dragging back to the
  // bottom resumes following through the ordinary scroll handler. Like a
  // drag on the transcript, it lowers the keyboard.
  const handleScrub = useCallback((phase: 'start' | 'move') => {
    if (phase === 'start') {
      blurWithin(composerHandle.current?.el);
      cancelScrollRestoreRef.current?.();
      sendGlideRef.current?.();
      followRef.current = false;
    }
    markUserScrollIntent();
  }, [composerHandle, markUserScrollIntent]);
  const markUserScrollIntentFromKey = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (
      e.key === 'ArrowUp' ||
      e.key === 'PageUp' ||
      e.key === 'Home' ||
      (e.key === ' ' && e.shiftKey)
    ) {
      markUserScrollIntent();
    }
  }, [markUserScrollIntent]);
  // The composer sent; `loweredKeyboard` when that took a phone keyboard down.
  const noteKeyboardSend = useCallback((loweredKeyboard: boolean) => {
    keyboardSendUntilRef.current = loweredKeyboard ? performance.now() + KEYBOARD_SEND_WINDOW_MS : 0;
  }, []);
  const stopUnreadRead = useCallback(() => { unreadReadRef.current?.abort(); }, []);

  const handlers: Pick<HTMLAttributes<HTMLDivElement>, 'onWheel' | 'onTouchMove' | 'onPointerDown' | 'onClickCapture' | 'onKeyDown' | 'onScroll'> = {
    onWheel: (e) => {
      if (e.deltaY < 0) markUserScrollIntent();
    },
    onTouchMove: markUserScrollIntent,
    onPointerDown: markUserScrollIntent,
    onClickCapture: (e) => {
      // Capture runs before the toggle's own handler (which may stop
      // propagation), so this is the height before the click's change.
      const target = e.target instanceof Element ? e.target : null;
      const block = target?.closest<HTMLElement>('[data-msg-id]') ?? null;
      const controlsId = target?.closest('[aria-controls]')?.getAttribute('aria-controls');
      const controlled = controlsId ? document.getElementById(controlsId) : null;
      const record: UserClickLayout = {
        scrollHeight: e.currentTarget.scrollHeight,
        block,
        blockHeight: block?.offsetHeight ?? 0,
        controlled,
        controlledHeight: controlled?.offsetHeight ?? 0,
      };
      const disclosure = target?.closest('[aria-expanded]');
      if (disclosure && e.currentTarget.contains(disclosure)) beginDisclosure(e.currentTarget, disclosure, controlled);
      userClickLayoutRef.current = record;
      window.setTimeout(() => {
        if (userClickLayoutRef.current === record) userClickLayoutRef.current = null;
      }, USER_CLICK_LAYOUT_WINDOW_MS);
    },
    onKeyDown: markUserScrollIntentFromKey,
    onScroll: (e) => {
      // Keep the persisted anchor fresh so a refresh (which skips React
      // unmount) still restores to the latest position.
      schedulePaneScrollSave();
      const el = e.currentTarget;
      if (stepReadingRoom.current) trimDisclosureRoom(el, stepReadingRoom.current);
      // The width changed under the reader: the layout moved the view
      // (a clamp, a rewrap), not the reader, and the resize observer
      // puts it back (keepReadingPosition).
      if (readingPositionStale(el, readingPositionRef.current)) {
        prevScrollTopRef.current = el.scrollTop;
        return;
      }
      if (readingBlockRedrawn(readingPositionRef.current)) keepReadingPosition();
      else readingPositionRef.current = readReadingPosition(el, PANE_TOP_FADE, readingPositionRef.current) ?? readingPositionRef.current;
      const prev = prevScrollTopRef.current;
      const cur = el.scrollTop;
      const distFromBottom = el.scrollHeight - cur - el.clientHeight;
      const programmatic = performance.now() < programmaticScrollUntilRef.current;
      if (programmatic) {
        prevScrollTopRef.current = cur;
        return;
      }
      const userInitiated = performance.now() < userScrollIntentUntilRef.current;
      if (userInitiated && cur < prev - 4 && distFromBottom > 64) {
        followRef.current = false;
      } else if (distFromBottom < 24) {
        followRef.current = true;
      }
      // Reading upward toward the start of the loaded page fetches the
      // previous one before the reader reaches it. Only the reader's own
      // scrolling counts: mount positioning starts at the top for a frame.
      if (userInitiated && cur < prev && cur < el.clientHeight * OLDER_PREFETCH_VIEWPORTS) {
        // Messages already here but not mounted come first.
        if (mount.from > 0) mount.mountMore();
        else if (nLatestRef.current?.historyBefore) void loadOlder();
      }
      prevScrollTopRef.current = cur;
    },
  };

  const refs = useMemo(() => ({
    scrollRef, nLatestRef, followRef, prevScrollTopRef, prevSentMsgIdRef, rerunScrollRef, userMsgPinUntilRef, sendGlideRef, keyboardSendUntilRef,
    programmaticScrollUntilRef, cancelScrollRestoreRef, userClickLayoutRef, pinFnRef, followSawStreamingRef, tailSettleUntilRef, openUnreadRef, unreadReadRef,
  }), [nLatestRef]);
  return {
    scrollRef,
    /** The scroll container's DOM events. */
    handlers,
    /** What the message list draws from. */
    list: { mount, paneReading, unreadStart, loadingOlder, loadOlder },
    /** What TPane tells the scroll. */
    tell: { noteKeyboardSend, prepareBranchScroll, stopUnreadRead, handleScrub },
    /** For the hooks below only. */
    core: { refs, mount, unreadStart, setUnreadStart, landPane, keepReadingPosition },
  };
}

type PaneScrollCore = ReturnType<typeof usePaneTranscriptScroll>['core'];

/** Keeps the view through what the composer's slot does: the banner's swap for the composer, and the card growing. */
export function usePaneComposerScroll({ refs }: PaneScrollCore, { composerMounted, composerHeight, composerLift }: {
  composerMounted: boolean;
  composerHeight: number;
  /** How far a phone keyboard lifts the card. */
  composerLift: number;
}) {
  const composerRoom = composerHeight + composerLift;
  // The commit that swaps the leaving banner for the composer still has the
  // banner's 12px clearance (composerMounted flips in the next, synchronous
  // render). Anything that reads layout in that commit (the phone composer
  // snapshots itself) makes the browser clamp scrollTop to the taller, less
  // padded transcript, and the clearance growing back does not undo it. So
  // the banner records how far the transcript sat from its end as it
  // leaves, and the composer's arrival puts it back there.
  const slotSwapFromEndRef = useRef<number | null>(null);
  const recordSlotSwap = useCallback(() => {
    const { scrollRef } = refs;
    const el = scrollRef.current;
    slotSwapFromEndRef.current = el ? el.scrollHeight - el.clientHeight - el.scrollTop : null;
  }, [refs]);
  useLayoutEffect(() => {
    const { scrollRef, programmaticScrollUntilRef, prevScrollTopRef } = refs;
    const fromEnd = slotSwapFromEndRef.current;
    slotSwapFromEndRef.current = null;
    const el = scrollRef.current;
    if (!composerMounted || fromEnd === null || !el) return;
    const top = Math.max(0, el.scrollHeight - el.clientHeight - fromEnd);
    if (Math.abs(top - el.scrollTop) < 1) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    el.scrollTop = top;
    prevScrollTopRef.current = el.scrollTop;
  }, [composerMounted, refs]);

  // The floating card covers the transcript's bottom, so when it grows (a
  // phone composer opening from its one-row rest, a quote bar, more lines,
  // the keyboard lifting it)
  // scroll by the growth to keep the last lines in view. Tail-follow only
  // pins while a reply is live; an idle transcript would otherwise lose its
  // last lines under the card. A transcript read above its bottom stays
  // where it is. Shrinking needs nothing: the browser clamps.
  // The first measurement replaces the initial 96px guess and is not growth.
  // The room changes at once. While a keyboard moves the card, the lines
  // slide with it from where they were (keyboardSlide).
  const prevComposerRoomRef = useRef<number | 'guess'>('guess');
  useLayoutEffect(() => {
    const { scrollRef, programmaticScrollUntilRef, prevScrollTopRef } = refs;
    const prev = prevComposerRoomRef.current;
    prevComposerRoomRef.current = composerHeight === 96 && prev === 'guess' ? 'guess' : composerRoom;
    if (prev === 'guess') return;
    const grew = composerRoom - prev;
    const el = scrollRef.current;
    if (!el || !grew || !composerMounted) return;
    const riding = keyboardMoving();
    if (grew < 0 && !riding) return;
    // A clamp has already moved the scroll: the last known place is where the lines were drawn.
    const from = grew > 0 ? el.scrollTop : prevScrollTopRef.current;
    if (grew > 0) {
      // The bottom padding has already grown by `grew`; measure against the old end.
      const fromOldBottom = el.scrollHeight - grew - el.clientHeight - from;
      if (fromOldBottom > 24) return;
      // An offset keeps whole pixels: at the end, go to the end, or it falls a little short.
      el.scrollTop = fromOldBottom < 2 ? el.scrollHeight - el.clientHeight : from + grew;
    }
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    const moved = el.scrollTop - from;
    prevScrollTopRef.current = el.scrollTop;
    if (!riding || !moved) return;
    for (const child of el.children) if (child instanceof HTMLElement) joinKeyboardMove(child, moved);
  }, [composerHeight, composerRoom, composerMounted, refs]);
  return recordSlotSwap;
}

/** The send glide, and following a reply's tail. */
export function usePaneTailFollow({ refs, unreadStart, setUnreadStart, keepReadingPosition }: PaneScrollCore, { shownNode, composerRoom, anchorsByMessage, quiet }: {
  shownNode: ChatNodeState | undefined;
  composerRoom: number;
  anchorsByMessage: Map<string, ChildAnchor[]>;
  quiet: boolean;
}) {
  const lastMsg = shownNode?.messages[shownNode ? shownNode.messages.length - 1 : 0];
  // Tool calls and thinking streams grow without touching `text`, so include
  // them in the deps — otherwise the viewport stays put while a tool chip or
  // reasoning chunk pushes content below the fold.
  const lastToolSig = lastMsg?.toolCalls
    .map((t) => `${t.id}:${t.status}:${t.title.length}:${t.kind?.length ?? 0}:${t.detail?.length ?? 0}`)
    .join('|');
  const lastPlanSig = lastMsg?.plan
    ?.map((p) => `${p.status}:${p.priority}:${p.content.length}`)
    .join('|');
  const subagentSig = shownNode?.subagents
    ?.map((s) => `${s.sessionId}:${s.status}:${s.currentTool?.length ?? 0}:${s.statusMessage?.length ?? 0}`)
    .join('|');
  // Streaming assistant content lands in `blocks` (via
  // projectAssistantStreamEvent), NOT in `m.text`. So the effect below has to
  // depend on a block-derived signature, not just text length, otherwise it
  // never re-runs while the agent is streaming.
  const lastBlockSig = lastMsg?.blocks
    ?.map((b) =>
      b.kind === 'tool'
        ? `t:${b.toolCallId}`
        : b.kind === 'image'
          ? `i:${b.path}`
          : b.kind === 'blocks'
            ? `k:${b.id}`
          : b.kind === 'user-input'
            ? `u:${b.requestId}`
            : `${b.kind[0]}:${b.rawText.length}`,
    )
    .join('|');
  useEffect(() => {
    const {
      scrollRef, followRef, prevScrollTopRef, prevSentMsgIdRef, rerunScrollRef, userMsgPinUntilRef, sendGlideRef, keyboardSendUntilRef,
      programmaticScrollUntilRef, cancelScrollRestoreRef, userClickLayoutRef, pinFnRef, followSawStreamingRef, tailSettleUntilRef, unreadReadRef,
    } = refs;
    const el = scrollRef.current;
    if (!el) return;
    // Two distinct behaviours:
    //   1. Just-sent user message → glide the thread up by what the send
    //      added, so the message and the reply's placeholder rest just above
    //      the composer (sendScroll.ts). Re-engages follow mode so streaming
    //      output that arrives next keeps tailing the bottom.
    //   2. Streaming assistant content → if follow mode is on, schedule a
    //      pinFollow via rAF. The ResizeObserver below handles keeping
    //      scroll pinned as content height grows (line breaks).
    // Find the most-recent user message — the reducer pairs every user
    // send with an empty assistant placeholder on the same tick, so
    // `lastMsg.role` is usually 'assistant' even right after a send.
    // Backward scan (no array copy): this effect re-runs on nearly every
    // stream chunk, so a full [...messages].reverse() per chunk is wasteful.
    let latestUser: ChatMessage | undefined;
    if (shownNode?.messages) {
      for (let i = shownNode.messages.length - 1; i >= 0; i--) {
        if (shownNode.messages[i].role === 'user') { latestUser = shownNode.messages[i]; break; }
      }
    }
    const latestKey = latestUser && sentMessageKey(latestUser);
    const newUser = latestKey !== prevSentMsgIdRef.current ? latestUser : undefined;
    if (latestKey) prevSentMsgIdRef.current = latestKey;
    // A delayed or abandoned replacement may expose the surviving tail.
    // Neither that row nor the replacement starts a send glide.
    const rerun = rerunScrollRef.current;
    const replacing = !!rerun && (latestKey === rerun.userMessageId || latestKey === rerun.previousUserKey);
    if (newUser && !replacing && isPersonTranscriptMessage(newUser)) {
      rerunScrollRef.current = null;
      followRef.current = true;
      sendGlideRef.current?.();
      // A send takes the reader to the tail; an unread landing still reading must not pull the view back up.
      unreadReadRef.current?.abort();
      if (unreadStart) {
        cancelScrollRestoreRef.current?.();
        setUnreadStart(undefined);
      }
      // Follow-pinning waits for the glide; the cap only matters if the glide
      // never ends (a background tab pauses its frames).
      userMsgPinUntilRef.current = performance.now() + 1500;
      const release = () => {
        sendGlideRef.current = null;
        userMsgPinUntilRef.current = 0;
      };
      // A phone send that lowered the keyboard: Safari carries the page down
      // as it leaves, so the thread rises on the keyboard's curve, not its own.
      const withKeyboard = performance.now() < keyboardSendUntilRef.current;
      keyboardSendUntilRef.current = 0;
      sendGlideRef.current = glideToTail(el, {
        target: () => Math.max(0, el.scrollHeight - el.clientHeight),
        reduce: prefersReducedMotion(),
        timing: withKeyboard ? KEYBOARD_MOVE : undefined,
        onFrame: () => {
          programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
          prevScrollTopRef.current = el.scrollTop;
        },
        onDone: () => {
          release();
          pinFnRef.current?.();
        },
        onInterrupt: () => {
          // The reader took the scroll mid-glide: leave it with them, and let
          // their next scroll events count as theirs.
          release();
          followRef.current = false;
          programmaticScrollUntilRef.current = 0;
        },
      });
      return;
    }
    // Follow: track the reply's tail so its bottom edge sits just above the
    // floating composer card, as the send glide left it.
    const pinFollow = () => {
      if (!followRef.current) return;
      const click = userClickLayoutRef.current;
      if (click && el.scrollHeight !== click.scrollHeight && clickChangedLayout(click)) {
        userClickLayoutRef.current = null;
        followRef.current = false;
        return;
      }
      if (performance.now() < userMsgPinUntilRef.current) return;
      // Tail anchor uses the bottom of the *last visible content child*
      // — not just the last assistant message — so newly-rendered
      // siblings (follow-ups placeholder, mcp errors, subagent banner)
      // get tracked too. Skip aria-hidden children so decoration doesn't
      // push the tail past the real content.
      const inner = transcriptList(el);
      let contentBottom = 0;
      if (inner) {
        for (const c of Array.from(inner.children) as HTMLElement[]) {
          if (c.getAttribute('aria-hidden') === 'true') continue;
          const b = c.offsetTop + c.offsetHeight;
          if (b > contentBottom) contentBottom = b;
        }
      }
      const composerClearance = composerRoom + COMPOSER_CLEARANCE;
      const tail = contentBottom > 0
        ? contentBottom - el.clientHeight + composerClearance
        : el.scrollHeight - el.clientHeight;
      const maxScroll = el.scrollHeight - el.clientHeight;
      // Streaming markdown can briefly shrink/reflow as blocks become lists,
      // code fences, or headings. While follow-mode is active, avoid chasing
      // those transient upward measurements; only advance toward the tail.
      const nextScrollTop = nextFollowScrollTop({
        currentScrollTop: el.scrollTop,
        maxScroll,
        tail,
      });
      if (nextScrollTop !== el.scrollTop) {
        el.scrollTop = nextScrollTop;
      }
      prevScrollTopRef.current = el.scrollTop;
    };
    // Keep tail-following active through the follow-up phase too. The
    // follow-up tool often lands after text streaming has already flipped
    // the node back to idle; if we stop pinning at that boundary, the final
    // question can render underneath the floating composer.
    const streaming = shownNode?.status === 'streaming';
    // The answer itself can reach its full height a frame or two after the
    // node goes idle (a stream whose last chunk and end arrive together), so
    // following outlasts the stream by TAIL_SETTLE_MS. Without it the end of
    // a long answer stays below the fold (send-scroll.spec.ts).
    if (followSawStreamingRef.current && !streaming) tailSettleUntilRef.current = performance.now() + TAIL_SETTLE_MS;
    followSawStreamingRef.current = streaming;
    // The cards of a Bot's talk (quiet) go on growing after its reply, as the tasks they show move.
    const pinsLive = streaming || !!shownNode?.followUpsGenerating || (shownNode?.followUps.length ?? 0) > 0 || quiet;
    const settling = !pinsLive && performance.now() < tailSettleUntilRef.current;
    const shouldPinTail = pinsLive || settling;
    // The settling pin checks its window when the ResizeObserver runs it, so it
    // lapses without this effect running again.
    pinFnRef.current = pinsLive
      ? pinFollow
      : settling
        ? () => { if (performance.now() < tailSettleUntilRef.current) pinFollow(); }
        : null;
    if (followRef.current && lastMsg?.role === 'assistant' && shouldPinTail) {
      if (performance.now() < userMsgPinUntilRef.current) return;
      requestAnimationFrame(pinFollow);
    }
  }, [
    unreadStart,
    shownNode?.messages.length,
    shownNode?.status,
    shownNode?.followUpsGenerating,
    shownNode?.followUps.length,
    !!shownNode?.mcpServerError,
    shownNode?.subagents?.length,
    subagentSig,
    lastMsg?.id,
    lastMsg?.role,
    lastMsg?.toolCalls.length,
    lastToolSig,
    lastPlanSig,
    lastBlockSig,
    composerRoom,
    anchorsByMessage,
    quiet,
    refs,
    setUnreadStart,
  ]);

  // When the pane's width changes (e.g. opening a sibling shrinks the grid
  // column), or streamed markdown grows/reflows between network chunks, the
  // scroll position no longer reads as "at bottom" even though the user was.
  // Re-pin if follow-mode is still active.
  //
  // ResizeObserver fires BEFORE paint in modern browsers (after layout, before
  // the next composite/paint step). By calling pinFnRef.current() synchronously
  // here (no rAF wrapper), the scrollTop adjustment lands in the same frame as
  // the height change — eliminating the 1-frame flash where new content appears
  // below the viewport before scroll catches up.
  useEffect(() => {
    const { scrollRef, pinFnRef } = refs;
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let frame: number | null = null;
    const pin = () => {
      // Synchronous pin — ResizeObserver already fires after layout/before paint,
      // so this scrollTop write takes effect within the same frame.
      keepReadingPosition();
      pinFnRef.current?.();
    };
    // Fallback rAF pin for animation-end callbacks (non-critical path)
    const pinDeferred = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        keepReadingPosition();
        pinFnRef.current?.();
      });
    };
    const ro = new ResizeObserver(() => {
      if (sidebarAnimatingRef.current) return;
      pin();
    });
    ro.observe(el);
    observeTranscript(ro, el);
    animationEndCallbacks.add(pinDeferred);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      ro.disconnect();
      animationEndCallbacks.delete(pinDeferred);
    };
  }, [keepReadingPosition, refs]);
}

/** Holds the view as a phone keyboard moves, and lands on unread replies when the pane takes focus again. */
export function usePaneFocusScroll({ refs, mount, setUnreadStart, landPane }: PaneScrollCore, { nodeId, n, readNode, isFocused, phone }: {
  nodeId: string;
  n: ChatNodeState | undefined;
  readNode: ReturnType<typeof useOptionalChatNodeReader>;
  isFocused: boolean;
  phone: boolean;
}) {
  useHoldScrollOnKeyboard(refs.scrollRef, phone, () => {
    refs.programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
  });
  const wasFocusedRef = useRef(isFocused);
  const ensureMountedForUnread = mount.ensure;
  useLayoutEffect(() => {
    const { scrollRef, nLatestRef, openUnreadRef, cancelScrollRestoreRef } = refs;
    const was = wasFocusedRef.current;
    const node = nLatestRef.current;
    // A hidden phone pane's node held still (useChatNode): what finished out of
    // sight comes with the next render, and the pane lands with it.
    if (isFocused && !was && readNode && readNode(nodeId) !== node) return;
    wasFocusedRef.current = isFocused;
    const el = scrollRef.current;
    if (!isFocused || was || !el || !node) return;
    const live = node.status === 'streaming' || !!node.followUpsGenerating;
    const unread = unreadToShow(node);
    const restore = paneRestoreFor(nodeId, node, unread, live);
    openUnreadRef.current = unread;
    if (restore?.kind !== 'unseen' || !restore.anchorId) {
      setUnreadStart(undefined);
      return;
    }
    ensureMountedForUnread(restore.anchorId);
    cancelScrollRestoreRef.current?.();
    landPane(el, restore, unread);
  }, [isFocused, n, nodeId, readNode, landPane, ensureMountedForUnread, refs, setUnreadStart]);
  return wasFocusedRef;
}

/** Scrolling to a message, and a jump inside its Markdown. */
export function usePaneMessageJump({ refs, mount }: PaneScrollCore, nodeId: string) {
  const ensureMounted = mount.ensure;
  const releaseMount = mount.release;
  // The pane's one way to scroll to a message. The message may still be
  // loading, so it is looked for over a few seconds. The mount restore and
  // follow mode stand down, or they would pull the view back to the tail.
  // Frames above it render at their real height as they come into view; hold
  // the message (or the matched text) in the middle until its position settles.
  const jumpToMessage = useCallback((messageId: string | null, options: {
    /**
     * What to land on: 'message'; a passage's mark key ({ quote }), which
     * lands on the passage when it is marked there; or the find bar's match:
     * PaneFind's own Range, so it lands on what the counter counts. Nothing
     * flashes: the jump is the scroll.
     */
    flash?: 'message' | { quote: string; held?: boolean } | { range: Range };
    onDone?: () => void;
  } = {}): (() => void) => {
    const { scrollRef, followRef, programmaticScrollUntilRef, cancelScrollRestoreRef } = refs;
    let frame = 0;
    // A message still mounting gets five seconds to appear.
    const inTime = frameDeadline(5000);
    const done = () => options.onDone?.();
    if (messageId) ensureMounted(messageId);
    const step = () => {
      const target = messageId ? scrollRef.current?.querySelector<HTMLElement>(`[data-msg-id="${messageId.replace(/["\\]/g, '\\$&')}"]`) : null;
      if (messageId && !target && inTime()) { frame = requestAnimationFrame(step); return; }
      if (!target) { frame = requestAnimationFrame(() => { frame = requestAnimationFrame(done); }); return; }
      cancelScrollRestoreRef.current?.();
      releaseMount();
      followRef.current = false;
      let anchor = target;
      const flash = options.flash;
      const quote = typeof flash === 'object' && 'quote' in flash ? flash : null;
      const passage = quote ? quoteMarksIn(target, quote.quote) : [];
      if (quote && passage.length > 0) {
        anchor = passage[0];
      } else if (typeof flash === 'object' && 'range' in flash) {
        // Find lands on its match.
        anchor = flash.range.startContainer.parentElement ?? target;
      }
      // A passage lands by its whole extent (quoteLandingTop); anything else is centred.
      const place = () => {
        const scroller = scrollRef.current;
        if (passage.length === 0 || !scroller) { anchor.scrollIntoView({ block: 'center' }); return; }
        const pane = scroller.getBoundingClientRect();
        const top = passage[0].getBoundingClientRect().top;
        const height = passage[passage.length - 1].getBoundingClientRect().bottom - top;
        scroller.scrollTop += top - pane.top - quoteLandingTop(height, pane.height);
      };
      let last = Number.NaN;
      let stable = 0;
      // Held until the anchor keeps still three frames, or for a second at most.
      const holding = frameDeadline(1000);
      const hold = () => {
        programmaticScrollUntilRef.current = performance.now() + 200;
        place();
        const top = anchor.getBoundingClientRect().top;
        stable = Math.abs(top - last) < 1 ? stable + 1 : 0;
        last = top;
        frame = requestAnimationFrame(stable < 3 && holding() ? hold : done);
      };
      hold();
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); };
  }, [ensureMounted, refs, releaseMount]);

  useEffect(() => {
    const { scrollRef, followRef, programmaticScrollUntilRef, cancelScrollRestoreRef } = refs;
    const scroller = scrollRef.current;
    const onMarkdownJump = () => {
      cancelScrollRestoreRef.current?.();
      releaseMount();
      followRef.current = false;
      programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_WINDOW_MS;
    };
    scroller?.addEventListener('michi:markdown-jump', onMarkdownJump);
    return () => scroller?.removeEventListener('michi:markdown-jump', onMarkdownJump);
  }, [refs, releaseMount, nodeId]);
  return jumpToMessage;
}

/** The older pages the find bar reads. */
export function usePaneFindHistory({ nodeId, loadOlderUntil, findOpen, hasOlderHistory, phone }: {
  nodeId: string;
  loadOlderUntil: ReturnType<typeof useChatActions>['loadOlderUntil'];
  findOpen: boolean;
  hasOlderHistory: boolean;
  phone: boolean;
}) {
  // Find searches what is loaded. Where older pages are unread it reads them
  // as it opens (on a phone, when asked), FIND_HISTORY_PAGES at a time.
  const [findOlder, setFindOlder] = useState<'reading' | 'more' | 'failed' | undefined>();
  const findReadRef = useRef<AbortController | null>(null);
  const readOlderForFind = useCallback(() => {
    findReadRef.current?.abort();
    const reading = new AbortController();
    findReadRef.current = reading;
    setFindOlder('reading');
    loadOlderUntil(nodeId, () => false, { maxPages: FIND_HISTORY_PAGES, signal: reading.signal }).then(
      ({ more }) => { if (!reading.signal.aborted) setFindOlder(more ? 'more' : undefined); },
      () => { if (!reading.signal.aborted) setFindOlder('failed'); },
    );
  }, [loadOlderUntil, nodeId]);
  useEffect(() => {
    if (!findOpen || !hasOlderHistory) return;
    if (phone) setFindOlder('more');
    else readOlderForFind();
    return () => {
      findReadRef.current?.abort();
      findReadRef.current = null;
      setFindOlder(undefined);
    };
  }, [findOpen, hasOlderHistory, phone, readOlderForFind]);
  return { findOlder, readOlderForFind };
}
