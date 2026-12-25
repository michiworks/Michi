import { useSyncExternalStore } from 'react';

/**
 * Where one window is in Bot mode: whose conversation the main column shows,
 * and the pages open on its right, of which the last one shows.
 *
 * One state serves both layouts, so a window that crosses the phone
 * breakpoint keeps its place and its way back. A desktop always shows the
 * main column; a phone shows one page: the last of `side`, else the Bot's
 * conversation while `inside`, else the sidebar's list.
 */
export type BotSidePage =
  /** Every task of the Bot, in one list. Zoomed, the page opened from it shows beside it. */
  | { kind: 'tasks' }
  /** A top task's page, open at one of its steps. */
  | { kind: 'task'; taskId: string; stepId: string | null; decisionId?: string }
  /** The Bot's own page. */
  | { kind: 'about' }
  /** What that Bot remembers, opened from its page. */
  | { kind: 'memory' }
  /** A page a Bot made. */
  | { kind: 'made'; pageId: string }
  /** Any conversation of a Bot but the one in the main column. */
  | { kind: 'conversation'; nodeId: string; decisionId?: string };

export interface BotRouteState {
  botId: string | null;
  inside: boolean;
  /** New Bot is open over all of it. */
  making: boolean;
  side: readonly BotSidePage[];
  /**
   * The question that is open: in the card of its task in the main column, or
   * on the page opened for it, which then names it too and takes it along when
   * it closes. Its row in Needs you is the current one.
   */
  decisionId: string | null;
  /** The page on the right fills the area, over the main column, until it is put back or closed (botRouteZoomed). */
  zoomed?: true;
}

export type BotRouteAction =
  /** `keepTasks`: the list of tasks stays open, now that Bot's. */
  | { type: 'bot'; botId: string; decisionId?: string; keepTasks?: boolean }
  /** Opens a question in the main column, or shuts the open one. What is on the right stays. */
  | { type: 'ask'; decisionId: string | null }
  /** `botId` is the one the top task belongs to: the main column turns to it. */
  | { type: 'task'; taskId: string; stepId?: string | null; botId: string; decisionId?: string }
  /** A conversation beside its Bot's own; `task` is the page it lies on, when it is a task's. */
  | { type: 'conversation'; nodeId: string; botId: string; task?: { taskId: string; stepId: string | null }; decisionId?: string }
  /** Over what is on the right, and Back returns to that. The main column stays. */
  | { type: 'over'; page: BotSidePage }
  /** The list of the Bot's tasks, back to it when a page lies over it. */
  | { type: 'tasks' }
  /** Opens a page from the list of tasks, in place of the one opened from it before. */
  | { type: 'pick'; page: BotSidePage }
  | { type: 'about'; botId: string }
  | { type: 'made'; pageId: string; botId: string }
  | { type: 'new' }
  /** Closes the right column; on a phone, returns to the Bot's conversation. Beside a zoomed list, only the page opened from it. */
  | { type: 'close' }
  | { type: 'back' }
  /** Fills the area with the page on the right, or puts it back beside the main column. */
  | { type: 'zoom'; on: boolean }
  /** What a page or the main column showed is not there any more: the page goes, with those opened from it. */
  | { type: 'gone'; botId: string }
  | { type: 'gone'; page: BotSidePage };

export const INITIAL_BOT_ROUTE: BotRouteState = { botId: null, inside: false, making: false, side: [], decisionId: null };

export const botPageKey = (page: BotSidePage): string =>
  (page.kind === 'task' ? `task:${page.taskId}` : page.kind === 'conversation' ? `conversation:${page.nodeId}`
    : page.kind === 'made' ? `made:${page.pageId}` : page.kind);

const pageAt = (side: readonly BotSidePage[], page: BotSidePage) => side.findIndex((entry) => botPageKey(entry) === botPageKey(page));

/** A page already open is returned to, not added twice, so Back never loops. */
function withPage(side: readonly BotSidePage[], page: BotSidePage): BotSidePage[] {
  const at = pageAt(side, page);
  return [...(at < 0 ? side : side.slice(0, at)), page];
}

const isFor = (side: readonly BotSidePage[], decisionId: string | null) =>
  side.some((page) => (page.kind === 'task' || page.kind === 'conversation') && page.decisionId === decisionId);

/** Pages leave the right. A question opened there leaves with its page; one open in the main column stays. */
const withSide = ({ zoomed, ...state }: BotRouteState, side: BotSidePage[]): BotRouteState =>
  ({ ...state, ...(zoomed && side.length ? { zoomed } : {}), side, decisionId: isFor(state.side, state.decisionId) && !isFor(side, state.decisionId) ? null : state.decisionId });

const fromTasks = (side: readonly BotSidePage[]) => side[0]?.kind === 'tasks';

/** What is on the right can fill the area: a page a Bot made, a conversation, or the list of tasks with the page opened from it. */
export const botRouteCanZoom = ({ side, making }: BotRouteState): boolean =>
  !making && (fromTasks(side) || ['made', 'conversation'].includes(side.at(-1)?.kind ?? ''));

/** It fills the area now. A task's page that Back returned to stands beside the main column again. */
export const botRouteZoomed = (state: BotRouteState): boolean => !!state.zoomed && botRouteCanZoom(state);

function zoom({ zoomed: _, ...state }: BotRouteState, on: boolean): BotRouteState {
  return on ? { ...state, zoomed: true } : state;
}

function reduce(state: BotRouteState, action: BotRouteAction): BotRouteState {
  const show = (botId: string, side: BotSidePage[], decisionId: string | null = null): BotRouteState =>
    ({ botId, inside: true, making: false, side, decisionId });
  const asked = 'decisionId' in action && action.decisionId ? { decisionId: action.decisionId } : {};
  switch (action.type) {
    case 'bot':
      return show(action.botId, action.keepTasks && fromTasks(state.side) ? [{ kind: 'tasks' }] : [], action.decisionId);
    case 'tasks':
      return state.botId ? { ...withSide(state, [{ kind: 'tasks' }]), inside: true, making: false } : state;
    case 'pick':
      return fromTasks(state.side) ? withSide(state, [state.side[0], action.page]) : state;
    case 'ask':
      // The question is in the main column, so that has to be there to see.
      return { ...(action.decisionId ? zoom(state, false) : state), decisionId: action.decisionId };
    case 'task':
      return show(action.botId, [{ kind: 'task', taskId: action.taskId, stepId: action.stepId ?? null, ...asked }], action.decisionId);
    case 'conversation':
      return show(action.botId, [...(action.task ? [{ kind: 'task' as const, ...action.task }] : []), { kind: 'conversation', nodeId: action.nodeId, ...asked }], action.decisionId);
    case 'over':
      return state.botId ? { ...state, inside: true, making: false, side: withPage(state.side, action.page) } : state;
    case 'about':
      return show(action.botId, [{ kind: 'about' }]);
    case 'made':
      return show(action.botId, [{ kind: 'made', pageId: action.pageId }]);
    case 'new':
      return { ...state, making: true };
    case 'close':
      return withSide(state, botRouteZoomed(state) && fromTasks(state.side) && state.side.length > 1 ? [state.side[0]] : []);
    case 'zoom':
      return zoom(state, action.on && botRouteCanZoom(state));
    case 'back': {
      if (state.making) return { ...state, making: false };
      if (!state.side.length) return { ...state, inside: false, decisionId: null };
      return withSide(state, state.side.slice(0, -1));
    }
    case 'gone': {
      if ('botId' in action) return action.botId === state.botId ? { ...INITIAL_BOT_ROUTE, making: state.making } : state;
      const at = pageAt(state.side, action.page);
      return at < 0 ? state : withSide(state, state.side.slice(0, at));
    }
  }
}

/** The next state; the same object when the action changes nothing. */
export function botRouteReducer(state: BotRouteState, action: BotRouteAction): BotRouteState {
  const next = reduce(state, action);
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/** Whether a phone's Back has a page to return to; the sidebar's list is the last one. */
export const botRouteCanBack = (state: BotRouteState): boolean => state.making || (state.botId !== null && state.inside);

// ---------------------------------------------------------------- per window

/** Kept per window and across a reload, as the pane layout is (state/paneState.ts). */
export const BOT_ROUTE_STORAGE_KEY = 'michi:bots:route';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const idOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

function parsePage(value: unknown): BotSidePage | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'about' || value.kind === 'memory' || value.kind === 'tasks') return { kind: value.kind };
  const decisionId = idOf(value.decisionId);
  const asked = decisionId ? { decisionId } : {};
  const taskId = value.kind === 'task' ? idOf(value.taskId) : null;
  if (taskId) return { kind: 'task', taskId, stepId: idOf(value.stepId), ...asked };
  const pageId = value.kind === 'made' ? idOf(value.pageId) : null;
  if (pageId) return { kind: 'made', pageId };
  const nodeId = value.kind === 'conversation' ? idOf(value.nodeId) : null;
  return nodeId ? { kind: 'conversation', nodeId, ...asked } : null;
}

/** A stored route as a valid state: what cannot be read is left out, with the pages opened from it. */
export function parseBotRoute(value: unknown): BotRouteState {
  if (!isRecord(value)) return INITIAL_BOT_ROUTE;
  const making = value.making === true;
  const botId = idOf(value.botId);
  if (!botId) return { ...INITIAL_BOT_ROUTE, making };
  let side: BotSidePage[] = [];
  for (const entry of Array.isArray(value.side) ? value.side : []) {
    const page = parsePage(entry);
    if (!page) break;
    side = withPage(side, page);
  }
  return { botId, inside: value.inside === true || side.length > 0, making, side, decisionId: idOf(value.decisionId),
    ...(value.zoomed === true && side.length ? { zoomed: true as const } : {}) };
}

function readStored(): BotRouteState {
  try {
    const raw = window.sessionStorage.getItem(BOT_ROUTE_STORAGE_KEY);
    return raw ? parseBotRoute(JSON.parse(raw)) : INITIAL_BOT_ROUTE;
  } catch {
    return INITIAL_BOT_ROUTE;
  }
}

function writeStored(state: BotRouteState): void {
  try {
    window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, JSON.stringify(state));
  } catch { /* quota or disabled storage: the route lasts until the reload */ }
}

let current: BotRouteState | null = null;
const listeners = new Set<() => void>();

/** This window's route. */
export function getBotRoute(): BotRouteState {
  current ??= readStored();
  return current;
}

/** Applies one action to this window's route and keeps the result for a reload. */
export function dispatchBotRoute(action: BotRouteAction): void {
  const previous = getBotRoute();
  const next = botRouteReducer(previous, action);
  if (next === previous) return;
  current = next;
  writeStored(next);
  for (const listener of [...listeners]) listener();
}

export function subscribeBotRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBotRoute(): BotRouteState {
  return useSyncExternalStore(subscribeBotRoute, getBotRoute, getBotRoute);
}

/** @testonly Forgets the route held in memory, so the next read comes from storage, as after a reload. */
export function forgetBotRouteForTests(): void {
  current = null;
}
