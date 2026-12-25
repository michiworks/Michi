import { TIME_BEAT_INTERVAL_MS, TIME_IDLE_MS } from 'michi-shared';
import { WINDOW_ID } from '../../config/windowIdentity';
import { postTimeBeat, TimeRoutesMissing } from '../../services/api/timeSpent';
import { getCompanionPanelState, subscribeCompanionPanel } from '../companion/companionPanel';
import { sameTrackedItem, TODAY_ITEM, type TrackedItem } from './timeItem';

/**
 * Counts the time the user spends on each item (Profile › time). It beats
 * for the item in front of the user every TIME_BEAT_INTERVAL_MS while the
 * window is focused and visible and the user acted in the last TIME_IDLE_MS.
 * Leaving the item ends its span: on a switch or a lost focus now, on idling
 * at the last input (ActivityWatch's AFK rule), so walking away adds nothing.
 */

const PANEL_SELECTOR = '[data-companion-panel], [data-companion-caption]';
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

let users = 0;
let shown: TrackedItem | null = null;
let tracking: TrackedItem | null = null;
let lastInputAt = 0;
/** The last click, tap or focus landed in the Companion panel: Today is in front. */
let inPanel = false;
let timer: ReturnType<typeof setInterval> | null = null;
let unsubscribePanel: (() => void) | null = null;
/** Backends without the time routes: they hear no more beats. */
const refused = new Set<string>();
/** Each backend hears this window's beats in the order they were sent, so an item's end comes before the next item's start. */
const queues = new Map<string, Promise<void>>();
const fallbackWindowId = `w-${Math.random().toString(36).slice(2, 10)}`;

function send(target: TrackedItem, end?: { idleMs: number }): void {
  const { connectionId } = target;
  if (refused.has(connectionId)) return;
  const input = { windowId: WINDOW_ID || fallbackWindowId, item: target.item, ...(end ? { end } : {}) };
  const next = (queues.get(connectionId) ?? Promise.resolve())
    .then(() => (refused.has(connectionId) ? undefined : postTimeBeat(connectionId, input)))
    .catch((error: unknown) => {
      if (error instanceof TimeRoutesMissing) refused.add(connectionId);
    });
  queues.set(connectionId, next);
}

function attended(): boolean {
  return document.visibilityState !== 'hidden' && document.hasFocus();
}

function wanted(): TrackedItem | null {
  return inPanel && getCompanionPanelState().open ? TODAY_ITEM : shown;
}

/** Brings the beats in line with what is in front of the user now; `tick` repeats the beat for an unchanged item. */
function evaluate(tick = false): void {
  const now = Date.now();
  const idleFor = now - lastInputAt;
  const present = attended();
  const want = present && idleFor < TIME_IDLE_MS ? wanted() : null;
  if (tracking && !sameTrackedItem(want, tracking)) {
    // Idle: the span ends at the last input. Switched or looked away: it ends now.
    send(tracking, { idleMs: present && idleFor >= TIME_IDLE_MS ? idleFor : 0 });
    tracking = null;
  }
  if (!want) return;
  if (!tracking) {
    tracking = want;
    send(want);
  } else if (tick || want.item.title !== tracking.item.title) {
    tracking = want;
    send(want);
  }
}

const onTick = () => evaluate(true);
const onChange = () => evaluate();
const onInput = (event: Event) => {
  lastInputAt = Date.now();
  if (event.type === 'pointerdown' || event.type === 'touchstart') {
    inPanel = event.target instanceof Element && !!event.target.closest(PANEL_SELECTOR);
    evaluate();
  } else if (!tracking) {
    evaluate();
  }
};
const onFocusIn = (event: FocusEvent) => {
  if (event.target instanceof Element && event.target !== document.body) inPanel = !!event.target.closest(PANEL_SELECTOR);
  evaluate();
};

/** The item the shell shows (null: nothing that counts, such as Home or Settings). */
export function setTimeItem(item: TrackedItem | null): void {
  if (sameTrackedItem(item, shown) && item?.item.title === shown?.item.title) return;
  shown = item;
  if (users > 0) evaluate();
}

/** Counts while the caller is mounted (the shell). Returns release. */
export function startTimeTracker(): () => void {
  users += 1;
  if (users === 1) {
    if (document.hasFocus()) lastInputAt = Date.now();
    window.addEventListener('focus', onChange);
    window.addEventListener('blur', onChange);
    document.addEventListener('visibilitychange', onChange);
    document.addEventListener('focusin', onFocusIn);
    for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
    unsubscribePanel = subscribeCompanionPanel(onChange);
    timer = setInterval(onTick, TIME_BEAT_INTERVAL_MS);
    evaluate();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users -= 1;
    if (users === 0) detach();
  };
}

function detach(): void {
  if (tracking) send(tracking, { idleMs: 0 });
  tracking = null;
  window.removeEventListener('focus', onChange);
  window.removeEventListener('blur', onChange);
  document.removeEventListener('visibilitychange', onChange);
  document.removeEventListener('focusin', onFocusIn);
  for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true });
  unsubscribePanel?.();
  unsubscribePanel = null;
  if (timer !== null) clearInterval(timer);
  timer = null;
}

/**
 * Forget the tracker between test cases.
 * @testonly
 */
export function resetTimeTrackerForTests(): void {
  if (typeof window !== 'undefined' && users > 0) {
    tracking = null;
    detach();
  }
  users = 0;
  shown = null;
  tracking = null;
  lastInputAt = 0;
  inPanel = false;
  refused.clear();
  queues.clear();
}
