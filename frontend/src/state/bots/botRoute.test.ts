import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_ROUTE_STORAGE_KEY, INITIAL_BOT_ROUTE, botPageKey, botRouteCanBack, botRouteReducer, botRouteZoomed, dispatchBotRoute, forgetBotRouteForTests,
  getBotRoute, parseBotRoute, subscribeBotRoute, type BotRouteAction, type BotRouteState,
} from './botRoute';

const run = (actions: BotRouteAction[], from: BotRouteState = INITIAL_BOT_ROUTE) => actions.reduce(botRouteReducer, from);
const pages = (state: BotRouteState) => state.side.map(botPageKey);
const TRIP: BotRouteAction = { type: 'task', taskId: 'trip', stepId: 'flights', botId: 'travel' };
const over = (nodeId: string): BotRouteAction => ({ type: 'over', page: { kind: 'conversation', nodeId } });

describe('botRoute: where a click leads', () => {
  it('a Bot opens on its conversation, with nothing on the right', () => {
    const state = run([TRIP, { type: 'bot', botId: 'builder' }]);
    expect(state).toEqual({ botId: 'builder', inside: true, making: false, side: [], decisionId: null });
  });

  it('a task turns the main column to the Bot it belongs to, its page open at the step', () => {
    const state = run([{ type: 'bot', botId: 'builder' }, TRIP]);
    expect(state.botId).toBe('travel');
    expect(state.side).toEqual([{ kind: 'task', taskId: 'trip', stepId: 'flights' }]);
  });

  it('a question keeps its own row as the current one until the page it opened is left', () => {
    const asked = run([{ ...TRIP, decisionId: 'd1' } as BotRouteAction, over('n-flights')]);
    expect(asked.decisionId).toBe('d1');
    expect(run([{ type: 'back' }], asked).decisionId).toBe('d1');
    expect(run([{ type: 'back' }, { type: 'back' }], asked).decisionId).toBeNull();
    expect(run([{ type: 'close' }], asked).decisionId).toBeNull();
    expect(run([TRIP], asked).decisionId).toBeNull();
  });

  it('only a page to read fills the area, and what is in the main column brings that back', () => {
    const zoom: BotRouteAction = { type: 'zoom', on: true };
    expect(botRouteZoomed(run([TRIP, zoom]))).toBe(false);
    const zoomed = run([TRIP, over('n1'), zoom]);
    expect(botRouteZoomed(zoomed)).toBe(true);
    expect(parseBotRoute(JSON.parse(JSON.stringify(zoomed)))).toEqual(zoomed);
    expect(botRouteZoomed(run([over('n2')], zoomed))).toBe(true);
    for (const leave of [{ type: 'zoom', on: false }, { type: 'ask', decisionId: 'd1' }, { type: 'back' }, { type: 'close' }, TRIP] as BotRouteAction[]) {
      expect(botRouteZoomed(run([leave], zoomed)), leave.type).toBe(false);
    }
    // Closed is over: the next page opens beside the conversation.
    expect(botRouteZoomed(run([{ type: 'close' }, over('n1')], zoomed))).toBe(false);
  });

  it('the list of tasks keeps its place under what is opened from it, and zoomed stands beside it', () => {
    const task = { kind: 'task', taskId: 'a', stepId: null } as const, made = { kind: 'made', pageId: 'p' } as const;
    const listed = run([{ type: 'bot', botId: 'travel' }, { type: 'tasks' }]);
    expect(run([{ type: 'pick', page: task }, { type: 'pick', page: made }], listed).side).toEqual([{ kind: 'tasks' }, made]);
    expect(run([{ type: 'pick', page: task }], run([{ type: 'bot', botId: 'travel' }])).side).toEqual([]);
    expect(run([{ type: 'pick', page: task }, { type: 'close' }], listed).side).toEqual([]);
    const zoomed = run([{ type: 'zoom', on: true }, { type: 'pick', page: task }], listed);
    expect(botRouteZoomed(zoomed)).toBe(true);
    expect(parseBotRoute(JSON.parse(JSON.stringify(zoomed)))).toEqual(zoomed);
    expect(run([{ type: 'close' }], zoomed)).toMatchObject({ side: [{ kind: 'tasks' }], zoomed: true });
    expect(botRouteZoomed(run([{ type: 'ask', decisionId: 'd1' }], zoomed))).toBe(false);
    expect(run([{ type: 'bot', botId: 'builder', keepTasks: true }], zoomed)).toEqual({ botId: 'builder', inside: true, making: false, side: [{ kind: 'tasks' }], decisionId: null });
    expect(run([{ type: 'bot', botId: 'builder' }], zoomed).side).toEqual([]);
  });

  it('a question opened in the main column leaves the right as it is, and stays when the right closes', () => {
    const beside = run([TRIP, over('n1')]);
    const asked = run([{ type: 'ask', decisionId: 'd1' }], beside);
    expect(asked).toEqual({ ...beside, decisionId: 'd1' });
    expect(run([{ type: 'back' }], asked).decisionId).toBe('d1');
    expect(run([{ type: 'close' }], asked)).toMatchObject({ side: [], decisionId: 'd1' });
    expect(run([{ type: 'gone', page: { kind: 'task', taskId: 'trip', stepId: null } }], asked)).toMatchObject({ side: [], decisionId: 'd1' });
    expect(run([{ type: 'ask', decisionId: null }], asked)).toEqual(beside);
  });

  it('the page opened for a question still takes it along after a reload', () => {
    const asked = run([{ ...TRIP, decisionId: 'd1' } as BotRouteAction]);
    const back = parseBotRoute(JSON.parse(JSON.stringify(asked)));
    expect(back).toEqual(asked);
    expect(run([{ type: 'close' }], back).decisionId).toBeNull();
  });

  it('a conversation lies on its task’s page when it is a task’s, and alone otherwise', () => {
    const beside = { type: 'conversation', nodeId: 'n1', botId: 'travel' } as const;
    expect(pages(run([beside]))).toEqual(['conversation:n1']);
    expect(pages(run([{ ...beside, task: { taskId: 'trip', stepId: null } }]))).toEqual(['task:trip', 'conversation:n1']);
  });

  it('a page a Bot made lies beside that Bot, and comes back with the window', () => {
    const state = run([TRIP, { type: 'made', pageId: 'plan', botId: 'builder' }]);
    expect(state.botId).toBe('builder');
    expect(pages(state)).toEqual(['made:plan']);
    expect(parseBotRoute(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(pages(run([{ type: 'over', page: { kind: 'made', pageId: 'plan' } }], run([{ type: 'about', botId: 'builder' }])))).toEqual(['about', 'made:plan']);
  });

  it('what a Bot remembers lies over its page, and comes back with the window', () => {
    const state = run([{ type: 'about', botId: 'travel' }, { type: 'over', page: { kind: 'memory' } }]);
    expect(pages(state)).toEqual(['about', 'memory']);
    expect(parseBotRoute(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(pages(run([{ type: 'back' }], state))).toEqual(['about']);
  });

  it('New Bot lies over everything, and Back leaves it all as it was', () => {
    const before = run([TRIP]);
    const making = run([{ type: 'new' }], before);
    expect(making.making).toBe(true);
    expect(run([{ type: 'back' }], making)).toEqual(before);
  });
});

describe('botRoute: the pages on the right', () => {
  it('a conversation opens over the task’s page, and Back returns to the same step', () => {
    const task = run([TRIP]);
    const state = run([over('n-flights')], task);
    expect(state.botId).toBe('travel');
    expect(pages(state)).toEqual(['task:trip', 'conversation:n-flights']);
    expect(run([{ type: 'back' }], state)).toEqual(task);
  });

  it('returns to a page already open instead of adding it twice', () => {
    expect(pages(run([TRIP, over('n1'), over('n2'), over('n1')]))).toEqual(['task:trip', 'conversation:n1']);
  });

  it('opens nothing over no Bot', () => {
    expect(run([over('n1')])).toBe(INITIAL_BOT_ROUTE);
  });

  it('Close takes all of them and leaves the Bot', () => {
    const state = run([TRIP, over('n1'), { type: 'close' }]);
    expect(state).toMatchObject({ botId: 'travel', inside: true, side: [] });
  });

  it('returns the same state when nothing changes, so nothing renders or is written', () => {
    const state = run([TRIP]);
    expect(botRouteReducer(state, TRIP)).toBe(state);
  });
});

describe('botRoute: what is gone', () => {
  it('a page goes with those opened from it', () => {
    const state = run([TRIP, over('n1'), over('n2')]);
    expect(pages(run([{ type: 'gone', page: { kind: 'conversation', nodeId: 'n1' } }], state))).toEqual(['task:trip']);
    expect(pages(run([{ type: 'gone', page: { kind: 'task', taskId: 'trip', stepId: null } }], state))).toEqual([]);
    expect(run([{ type: 'gone', page: { kind: 'about' } }], state)).toBe(state);
  });

  it('a Bot goes with everything of its own; another Bot’s leaving changes nothing', () => {
    const state = run([TRIP]);
    expect(run([{ type: 'gone', botId: 'travel' }], state)).toEqual(INITIAL_BOT_ROUTE);
    expect(run([{ type: 'gone', botId: 'builder' }], state)).toBe(state);
  });
});

describe('botRoute: Back on a phone', () => {
  it('steps conversation, task, chat, list, one page at a time', () => {
    let state = run([TRIP, over('n1')]);
    const seen: string[] = [];
    while (botRouteCanBack(state)) {
      seen.push(state.side.length ? botPageKey(state.side[state.side.length - 1]) : 'chat');
      state = botRouteReducer(state, { type: 'back' });
    }
    expect(seen).toEqual(['conversation:n1', 'task:trip', 'chat']);
    // The list is left, and the Bot a wider window would show stays.
    expect(state).toMatchObject({ botId: 'travel', inside: false });
  });
});

describe('botRoute: kept per window (sessionStorage)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    forgetBotRouteForTests();
  });

  it('writes each change and reads it back after a reload', () => {
    dispatchBotRoute(TRIP);
    dispatchBotRoute(over('n1'));
    const before = getBotRoute();
    forgetBotRouteForTests();
    expect(getBotRoute()).toEqual(before);
    expect(getBotRoute()).not.toBe(before);
  });

  it('tells subscribers only when the route changed', () => {
    const listener = vi.fn();
    const stop = subscribeBotRoute(listener);
    dispatchBotRoute(TRIP);
    dispatchBotRoute(TRIP);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    dispatchBotRoute({ type: 'close' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('starts over from anything it cannot read, an earlier version’s route included', () => {
    for (const raw of ['not json', '7', 'null', '{"hostBotId":"builder","panel":{"kind":"tasks"},"stack":[{"kind":"chat"}]}']) {
      window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, raw);
      forgetBotRouteForTests();
      expect(getBotRoute()).toEqual(INITIAL_BOT_ROUTE);
    }
  });

  it('keeps a stored route up to the first page it cannot read, without a page twice', () => {
    const task = { kind: 'task', taskId: 'trip' };
    expect(parseBotRoute({ botId: 'travel', side: [task, { kind: 'ledger' }, { kind: 'about' }] }))
      .toEqual({ botId: 'travel', inside: true, making: false, side: [{ ...task, stepId: null }], decisionId: null });
    expect(pages(parseBotRoute({ botId: 'travel', side: [{ kind: 'about' }, task, { kind: 'about' }] }))).toEqual(['about']);
    expect(parseBotRoute({ making: true, inside: true, side: [task] })).toEqual({ ...INITIAL_BOT_ROUTE, making: true });
  });
});
