import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotConversationPlace, BotsSnapshot } from 'michi-shared';
import { bot, decision, fixtureSnapshot } from '../../components/terminal/bots/work/workFixtures';
import { backendEntityId } from '../../config/backendIdentity';
import { navPageEvent } from '../appEvents';
import { knownBotPlace, openBotConversation, openBotTask, openDecision, openNewBotBranch, registerBotNodeParents, revealBotConversation, subscribeDecisionOpened } from './botDestination';
import { botPageKey, dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from './botRoute';
import { openWork, resetWorkStoreForTests, getWorkStore } from './workStore';

const jumps = vi.hoisted(() => ({ requestMessageJump: vi.fn() }));
vi.mock('../sourceNav/sourceNav', () => jumps);
const api = vi.hoisted(() => ({ fetchConversationPlace: vi.fn(), fetchBotsSnapshot: vi.fn() }));
vi.mock('../../services/api/botWork', async (importOriginal) => ({ ...await importOriginal<object>(), ...api }));

const PARENTS: Record<string, string> = {
  'main-branch': 'n-builder', 'main-branch-2': 'main-branch', 'task-branch': 'n-flights', 'task-branch-2': 'task-branch',
  'ordinary-branch': 'ordinary', loop: 'loop', 'retired-branch': 'n-retired',
};
const base = fixtureSnapshot();
const snapshot: BotsSnapshot = { ...base, bots: [...base.bots, bot('retired', 'Retired', 3, { archivedAt: 1 })] };
const pages = () => getBotRoute().side.map(botPageKey);

let release = () => {};
let unregister = () => {};
let areas: string[] = [];
const ordinary = vi.fn();
async function readWork() {
  release = openWork();
  await vi.waitFor(() => expect(getWorkStore().machines.local).toBe('ready'));
}
const onScreen = () => { unregister = registerBotNodeParents((nodeId) => PARENTS[nodeId]); };

let stopListening = () => {};
beforeEach(async () => {
  window.sessionStorage.clear();
  forgetBotRouteForTests();
  resetWorkStoreForTests();
  jumps.requestMessageJump.mockClear();
  ordinary.mockClear();
  api.fetchBotsSnapshot.mockReset().mockResolvedValue(snapshot);
  api.fetchConversationPlace.mockReset().mockResolvedValue(null);
  areas = [];
  stopListening = navPageEvent.subscribe(({ page }) => { areas.push(page); });
});
afterEach(() => { release(); unregister(); stopListening(); release = unregister = () => {}; });

describe('knownBotPlace: what this window has read', () => {
  beforeEach(onScreen);

  it('knows a Bot’s own conversation, a task’s, and a step’s by its top task', () => {
    expect(knownBotPlace(snapshot, 'n-builder')).toEqual({ botId: 'builder', at: 'main', taskId: null, stepId: null });
    expect(knownBotPlace(snapshot, 'n-home')).toEqual({ botId: 'travel', at: 'task', taskId: 'home', stepId: null });
    expect(knownBotPlace(snapshot, 'n-show')).toEqual({ botId: 'front', at: 'task', taskId: 'drafts', stepId: 'show' });
  });

  it('knows a branch by the conversation it hangs under, however deep', () => {
    for (const nodeId of ['main-branch', 'main-branch-2']) expect(knownBotPlace(snapshot, nodeId)).toMatchObject({ botId: 'builder', at: 'aside' });
    for (const nodeId of ['task-branch', 'task-branch-2']) expect(knownBotPlace(snapshot, nodeId)).toMatchObject({ botId: 'travel', at: 'aside' });
  });

  it('is no live Bot’s: an ordinary conversation, its branch, one that names itself its parent, an archived Bot’s', () => {
    for (const nodeId of ['ordinary', 'ordinary-branch', 'loop', 'n-retired', 'retired-branch']) expect(knownBotPlace(snapshot, nodeId)).toBeNull();
  });
});

describe('openBotConversation: while Bot mode is on screen', () => {
  beforeEach(async () => { await readWork(); onScreen(); dispatchBotRoute({ type: 'bot', botId: 'builder' }); });

  it('opens a Bot’s own conversation as that Bot', () => {
    expect(openBotConversation('n-travel')).toBe(true);
    expect(getBotRoute()).toMatchObject({ botId: 'travel', side: [] });
    expect(jumps.requestMessageJump).not.toHaveBeenCalled();
  });

  it('opens a step’s conversation as the task’s page at that step, beside the Bot the whole task belongs to', () => {
    dispatchBotRoute({ type: 'bot', botId: 'travel' });
    expect(openBotConversation('n-show')).toBe(true);
    expect(getBotRoute()).toMatchObject({ botId: 'builder', side: [{ kind: 'task', taskId: 'drafts', stepId: 'show' }] });
  });

  it('opens the conversation itself for a message in it, over the task’s page', () => {
    expect(openBotConversation('n-show', { messageId: 'm7' })).toBe(true);
    expect(pages()).toEqual(['task:drafts', 'conversation:n-show']);
    expect(getBotRoute().botId).toBe('builder');
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('n-show', 'm7');
  });

  it('opens a branch over what it was made from when that is on the right, and beside its Bot otherwise', () => {
    openBotTask('home', 'flights');
    expect(openBotConversation('task-branch')).toBe(true);
    expect(pages()).toEqual(['task:home', 'conversation:task-branch']);
    openBotConversation('task-branch-2');
    expect(pages()).toEqual(['task:home', 'conversation:task-branch', 'conversation:task-branch-2']);

    openBotConversation('main-branch', { messageId: 'm2' });
    expect(getBotRoute().botId).toBe('builder');
    expect(pages()).toEqual(['conversation:main-branch']);
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('main-branch', 'm2');
  });

  it('leaves every other conversation to its ordinary destination', () => {
    const before = getBotRoute();
    expect(openBotConversation('ordinary', { messageId: 'm1' })).toBe(false);
    expect(getBotRoute()).toBe(before);
    expect(jumps.requestMessageJump).not.toHaveBeenCalled();
  });

  it('answers only while Bot mode is on screen', () => {
    unregister();
    expect(openBotConversation('n-travel')).toBe(false);
  });
});

describe('revealBotConversation: from a notification, Today, a link or search', () => {
  /** The open is taken at once and lands after the backend answered. */
  const reveal = async (nodeId: string, place: BotConversationPlace | null, messageId?: string) => {
    api.fetchConversationPlace.mockResolvedValue(place);
    const taken = revealBotConversation(nodeId, { botId: 'travel', messageId, ordinary });
    await vi.waitFor(() => expect(areas.length + ordinary.mock.calls.length).toBeGreaterThan(0));
    return taken;
  };

  it('shows the Bots area at the place the backend names, though no Bot was read here yet', async () => {
    expect(await reveal('n-flights', { botId: 'travel', at: 'task', taskId: 'home', stepId: 'flights' })).toBe(true);
    expect(areas).toEqual(['bots']);
    expect(getBotRoute()).toMatchObject({ botId: 'travel', side: [{ kind: 'task', taskId: 'home', stepId: 'flights' }] });
    areas = [];
    await reveal('n-travel', { botId: 'travel', at: 'main', taskId: null, stepId: null });
    expect(getBotRoute()).toMatchObject({ botId: 'travel', side: [] });
    areas = [];
    await reveal('far-branch', { botId: 'travel', at: 'aside', taskId: null, stepId: null }, 'm4');
    expect(pages()).toEqual(['conversation:far-branch']);
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('far-branch', 'm4');
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('opens a message of a task’s conversation at the conversation', async () => {
    await reveal('n-flights', { botId: 'travel', at: 'task', taskId: 'home', stepId: 'flights' }, 'm7');
    expect(pages()).toEqual(['task:home', 'conversation:n-flights']);
    expect(jumps.requestMessageJump).toHaveBeenCalledWith('n-flights', 'm7');
  });

  it('answers from what Bot mode has read while it is on screen, so a branch made a moment ago opens before the backend knows it', async () => {
    await readWork();
    onScreen();
    expect(revealBotConversation('main-branch', { botId: 'builder', ordinary })).toBe(true);
    expect(areas).toEqual(['bots']);
    expect(pages()).toEqual(['conversation:main-branch']);
    expect(api.fetchConversationPlace).not.toHaveBeenCalled();
  });

  it('opens a remote Bot’s conversation in the Bots area as well', async () => {
    const remote = (id: string) => backendEntityId('remote-1', id);
    expect(await reveal(remote('n-flights'), { botId: remote('travel'), at: 'task', taskId: remote('home'), stepId: remote('flights') })).toBe(true);
    expect(api.fetchConversationPlace).toHaveBeenCalledWith(remote('n-flights'));
    expect(getBotRoute()).toMatchObject({ botId: remote('travel'), side: [{ kind: 'task', taskId: remote('home'), stepId: remote('flights') }] });
    expect(ordinary).not.toHaveBeenCalled();
  });

  it('leaves a conversation with no Bot to the caller without asking the backend', () => {
    expect(revealBotConversation('ordinary', { botId: null, ordinary })).toBe(false);
    expect(api.fetchConversationPlace).not.toHaveBeenCalled();
    expect(ordinary).not.toHaveBeenCalled();
    expect(areas).toEqual([]);
  });

  it('opens what Bot mode has no place for the ordinary way: an archived Bot’s conversation, a failed read', async () => {
    const before = getBotRoute();
    await reveal('n-retired', null);
    expect(ordinary).toHaveBeenCalledTimes(1);
    api.fetchConversationPlace.mockRejectedValue(new Error('offline'));
    revealBotConversation('n-flights', { botId: 'travel', ordinary });
    await vi.waitFor(() => expect(ordinary).toHaveBeenCalledTimes(2));
    expect(areas).toEqual([]);
    expect(getBotRoute()).toBe(before);
  });
});

describe('openNewBotBranch, openDecision', () => {
  beforeEach(async () => { await readWork(); onScreen(); });

  it('a branch just made opens in the Bots area over what it was made from', () => {
    openBotTask('home');
    openNewBotBranch('task-branch', 'travel');
    expect(areas).toEqual(['bots']);
    expect(pages()).toEqual(['task:home', 'conversation:task-branch']);
  });

  /** The reply of `nodeId` that opened "Comment drafts survive a restart". */
  const openedIn = async (nodeId: string) => {
    release();
    resetWorkStoreForTests();
    api.fetchBotsSnapshot.mockResolvedValue({ ...snapshot, tasks: snapshot.tasks.map((task) => (task.id === 'drafts' ? { ...task, from: { nodeId, messageId: 'm1' } } : task)) });
    await readWork();
  };
  const which = decision('d1', 'front', 'Which?', { taskId: 'show' });

  it('a question opens in the conversation that has its task’s card, with nothing on the right', async () => {
    await openedIn('n-builder');
    const heard = vi.fn();
    const stop = subscribeDecisionOpened(heard);
    openDecision(which);
    expect(getBotRoute()).toMatchObject({ botId: 'builder', decisionId: 'd1', side: [] });
    // Again while it is open: the route is the same, and it still comes into view.
    openDecision(which);
    stop();
    expect(heard.mock.calls).toEqual([['d1'], ['d1']]);
  });

  it('a task another conversation opened has no card here, unless a later reply drew one', async () => {
    await openedIn('n-travel');
    openDecision(which);
    expect(getBotRoute()).toMatchObject({ botId: 'builder', side: [{ kind: 'task', taskId: 'drafts', stepId: 'show' }] });
    openDecision(which, (nodeId) => nodeId === 'n-builder');
    expect(getBotRoute()).toMatchObject({ botId: 'builder', decisionId: 'd1', side: [] });
  });

  it('a question of a task with no card opens its top task at the step that asks, beside that task’s Bot', () => {
    openDecision(decision('d1', 'front', 'Which?', { taskId: 'show' }));
    expect(getBotRoute()).toMatchObject({ botId: 'builder', decisionId: 'd1', side: [{ kind: 'task', taskId: 'drafts', stepId: 'show' }] });
  });

  it('a question with no task opens the conversation it was asked in: the Bot’s own, or one beside it', () => {
    openDecision(decision('d2', 'travel', 'Which?'));
    expect(getBotRoute()).toMatchObject({ botId: 'travel', decisionId: 'd2', side: [] });
    openDecision(decision('d3', 'travel', 'Which?', { nodeId: 'run-1' }));
    expect(getBotRoute()).toMatchObject({ botId: 'travel', decisionId: 'd3', side: [{ kind: 'conversation', nodeId: 'run-1' }] });
  });
});
