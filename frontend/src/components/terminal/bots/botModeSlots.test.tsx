/**
 * Bot mode on the window's own Bots: which row and which page a click shows,
 * what each head says, and what a change sends. The conversation and the
 * task's page are stand-ins that say what they were given.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotProfile, BotRoutine, BotsSnapshot } from 'michi-shared';
import { HttpResponseError } from '../../../services/api/httpError';
import type { BotConversationProps } from './work/BotConversation';
import type { BotTaskViewProps } from './work/BotTaskView';
import { bot, fixtureSnapshot } from './work/workFixtures';

const api = vi.hoisted(() => ({
  fetchBotsSnapshot: vi.fn(), fetchWorkTree: vi.fn(), fetchBotRoutines: vi.fn(), createBotProfile: vi.fn(), updateBotProfile: vi.fn(),
  archiveBotProfile: vi.fn(), setBotRoutine: vi.fn(), runBotRoutine: vi.fn(),
}));
const env = vi.hoisted(() => ({
  phone: false, structureComplete: true,
  nodes: {} as Record<string, { title?: string; botId?: string; parentNodeId?: string; status?: string; messages: unknown[] }>,
}));
const shell = vi.hoisted(() => ({ confirmDialog: vi.fn(), recordUndo: vi.fn() }));

vi.mock('../../../services/api/botWork', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('../../../state/bots/botsChangedFeed', () => ({ subscribeBotsChanged: () => () => {} }));
vi.mock('./work/BotMadeView', () => ({ BotMadeView: ({ pageId }: { pageId: string }) => <div data-testid="made">{pageId}</div> }));
vi.mock('../../ui/ConfirmDialog', () => ({ confirmDialog: shell.confirmDialog }));
vi.mock('../../../state/undoStack', () => ({ recordUndo: shell.recordUndo }));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => env.phone, isPhoneLayout: () => env.phone }));
vi.mock('../../../state/structureCompleteness', () => ({ useStructureComplete: () => env.structureComplete }));
vi.mock('../../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: { reduceMotion: 'on', botsNeedsYouOnly: false }, setPref: vi.fn() }),
  usePanelWidth: () => null,
}));
vi.mock('../../../state/chatStore', async () => {
  const { BOT_AGENT_STATUS: agentStatus } = await import('./botTestFixtures');
  return {
    useNodesSelector: (selector: (nodes: typeof env.nodes) => unknown) => selector(env.nodes),
    useOptionalChatNodeReader: () => (nodeId: string) => env.nodes[nodeId],
    useOptionalChatProjects: () => ({
      agentStatus, agentStatusConnectionId: 'local',
      projects: [
        { id: 'w-michi', name: 'michi', cwd: '/code/michi', folders: [{ path: '/code/michi' }, { path: '/code/michi/docs' }, { path: '/elsewhere' }] },
        { id: 'w-far', name: 'far', backendConnectionId: 'remote-1' },
      ],
    }),
  };
});
vi.mock('../../../hooks/useRuntimeCatalog', async () => {
  const { botCatalog } = await import('./botTestFixtures');
  return { useRuntimeCatalog: (opts: { runtime?: string | null; provider?: string | null }) => ({ ...botCatalog(opts.runtime, opts.provider), loading: false, waiting: false, error: null, retry: vi.fn() }) };
});
vi.mock('../../../services/api/modelPicker', async () => (await import('../modelPickerTestUtils')).modelPickerApiMock());
vi.mock('./work/BotConversation', () => ({
  BotConversation: ({ nodeId, as, botId, onOpenTask, onOpenRoutines }: BotConversationProps) => (
    <div data-conversation={nodeId} data-as={as} data-bot={botId}>
      <button type="button" onClick={() => onOpenTask('drafts', 'show')}>{as} opens a task</button>
      <button type="button" onClick={onOpenRoutines}>{as} opens routines</button>
    </div>
  ),
}));
vi.mock('./work/BotTaskView', () => ({
  BotTaskView: ({ taskId, stepId, onOpenConversation, onBack, onClose }: BotTaskViewProps) => (
    <div data-task={taskId} data-step={stepId ?? ''}>
      <button type="button" onClick={() => onOpenConversation('n-show')}>Open conversation</button>
      {onBack && <button type="button" onClick={onBack}>Back</button>}
      <button type="button" onClick={onClose}>Close task</button>
    </div>
  ),
}));

const { default: BotModeContent, BotModeSidebar } = await import('./BotModeArea');
const { reloadWork, resetWorkStoreForTests } = await import('../../../state/bots/workStore');
const { BOT_ROUTE_STORAGE_KEY, dispatchBotRoute, forgetBotRouteForTests, getBotRoute } = await import('../../../state/bots/botRoute');
const { openBotConversation } = await import('../../../state/bots/botDestination');

const MICHI = bot('michi', 'Michi', 0, { builtin: true });
let snapshot: BotsSnapshot;
const serve = (patch: Partial<BotsSnapshot> = {}) => {
  snapshot = { ...snapshot, ...patch };
  api.fetchBotsSnapshot.mockResolvedValue(snapshot);
};
const patchBot = (id: string, patch: Partial<BotProfile>) => snapshot.bots.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));

/** The desktop's sidebar and main area, or a phone's pages. */
async function open() {
  const view = render(<>{!env.phone && <BotModeSidebar />}<BotModeContent /></>);
  await act(async () => {});
  return view;
}
const side = () => screen.queryByRole('complementary', { name: 'Details' });
const top = () => document.querySelector<HTMLElement>('[data-shown]')!;
const shownPage = () => top().dataset.botPage;
const conversation = (as: string) => document.querySelector<HTMLElement>(`[data-as="${as}"]`)!;
const taskPage = () => document.querySelector<HTMLElement>('[data-task][data-step]')!;
const currentRows = () => [...document.querySelectorAll('.work-side [aria-current="true"]')].map((row) => row.getAttribute('aria-label') ?? row.textContent);
const bots = () => within(screen.getByRole('region', { name: 'Bots' }));
const row = (name: string) => bots().getByText(name).closest<HTMLElement>('.bot-row')!;
const tasksButton = () => document.querySelector<HTMLElement>('.bot-mode__caption [aria-label$=" tasks"]')!;
const list = () => within(screen.getByRole('region', { name: 'Tasks' }));
const pick = (name: string) => fireEvent.click(list().getByText(name).closest('button')!);

beforeEach(() => {
  env.phone = false;
  env.structureComplete = true;
  env.nodes = { 'n-show': { title: 'Show it', botId: 'front', messages: [] }, branch: { title: 'Another way', botId: 'builder', parentNodeId: 'n-builder', messages: [] } };
  window.sessionStorage.removeItem(BOT_ROUTE_STORAGE_KEY);
  forgetBotRouteForTests();
  resetWorkStoreForTests();
  for (const fn of [...Object.values(api), ...Object.values(shell)]) fn.mockReset();
  api.fetchBotRoutines.mockResolvedValue([]);
  api.fetchWorkTree.mockRejectedValue(new HttpResponseError('gone', 404));
  snapshot = fixtureSnapshot();
  serve();
});
afterEach(cleanup);

describe('what a click in the sidebar shows', () => {
  it('lands on the first Bot with nothing on the right, then on the Bot clicked', async () => {
    await open();
    expect(conversation('main').dataset.conversation).toBe('n-travel');
    expect(side()).toBeNull();
    fireEvent.click(row('Builder'));
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(screen.getByRole('heading', { name: 'Builder' })).toBeTruthy();
    expect(currentRows()).toEqual([expect.stringContaining('Builder')]);
  });

  it('Tasks opens a Bot’s list beside its conversation; a task lies over it with Back, and another Bot brings its own list', async () => {
    await open();
    fireEvent.click(row('Builder'));
    fireEvent.click(tasksButton());
    expect(tasksButton().getAttribute('aria-pressed')).toBe('true');
    pick('Comment drafts survive a restart');
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(taskPage().dataset).toMatchObject({ task: 'drafts', step: '' });
    expect(currentRows()).toEqual([expect.stringContaining('Builder')]);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(list().getByText('Comment drafts survive a restart')).toBeTruthy();
    fireEvent.click(row('Travel'));
    expect(list().getByText('Norway, next summer')).toBeTruthy();
    expect(list().queryByText('Comment drafts survive a restart')).toBeNull();
    fireEvent.click(tasksButton());
    expect(side()).toBeNull();
  });

  it('zoomed, the list stands beside the task that needs its person, and Close of the task leaves the list', async () => {
    await open();
    fireEvent.click(tasksButton());
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' }));
    expect(taskPage().dataset.task).toBe('home');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(side()!.querySelectorAll('[data-shown]')).toHaveLength(2);
    pick('Norway, next summer');
    expect(taskPage().dataset.task).toBe('norway');
    expect(getBotRoute().side).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
    expect(getBotRoute()).toMatchObject({ side: [{ kind: 'tasks' }], zoomed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Exit zoom' }));
    expect(getBotRoute()).toMatchObject({ side: [{ kind: 'tasks' }] });
    expect(getBotRoute().zoomed).toBeUndefined();
  });

  it('a question opens in the conversation when a reply there has its task’s card, and nothing opens on the right', async () => {
    serve({ tasks: snapshot.tasks.map((task) => (task.id === 'home' ? { ...task, from: { nodeId: 'n-travel', messageId: 'm1' } } : task)) });
    await open();
    fireEvent.click(row('Builder'));
    fireEvent.click(screen.getByRole('button', { name: /^Which flight home/ }));
    expect(conversation('main').dataset.conversation).toBe('n-travel');
    expect(side()).toBeNull();
    expect(getBotRoute().decisionId).toBe('d-flight');
    expect(currentRows()).toEqual([expect.stringMatching(/^Which flight home/)]);
  });

  it('a question of a task with no card opens its task at the step that asks, and its own row is the current one', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Which flight home/ }));
    expect(taskPage().dataset).toMatchObject({ task: 'home', step: 'flights' });
    expect(currentRows()).toEqual([expect.stringMatching(/^Which flight home/)]);
    fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
    expect(side()).toBeNull();
    expect(currentRows()).toEqual([expect.stringContaining('Travel')]);
  });

  it('finds the card a later reply drew of a task another conversation opened', async () => {
    env.nodes['n-travel'] = { messages: [{ id: 'm9', role: 'assistant', text: '', toolCalls: [
      { id: 't1', title: 'mcp__michi_internal__say_to_task', status: 'completed', output: JSON.stringify({ taskId: 'home', title: 'Home for New Year' }) },
    ] }] };
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Which flight home/ }));
    expect(side()).toBeNull();
    expect(getBotRoute().decisionId).toBe('d-flight');
  });

  it('opens what a Bot made from its list, over it', async () => {
    serve({ made: [{ id: 'p-two', botId: 'travel', title: 'Two' }] as BotsSnapshot['made'] });
    await open();
    fireEvent.click(tasksButton());
    pick('Two');
    expect(within(side()!).getByTestId('made').textContent).toBe('p-two');
    expect(conversation('main').dataset.conversation).toBe('n-travel');
  });

  it('says it could not load, and Retry reads again', async () => {
    api.fetchBotsSnapshot.mockRejectedValue(new Error('offline'));
    await open();
    const note = screen.getByRole('status');
    expect(note.textContent).toContain('Couldn’t load Bots');
    serve();
    fireEvent.click(within(note).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(conversation('main').dataset.conversation).toBe('n-travel'));
  });

  it('offers New Bot with no Bot at all', async () => {
    serve({ bots: [], tasks: [], decisions: [] });
    await open();
    expect(screen.getAllByRole('button', { name: 'New Bot' })).toHaveLength(2);
    expect(conversation('main')).toBeNull();
  });
});

describe('the conversation’s head', () => {
  it('names where the Bot works, and nothing when it works nowhere in particular', async () => {
    await open();
    expect(document.querySelector('.bot-mode__place')).toBeNull();
    fireEvent.click(row('Builder'));
    expect(document.querySelector('.bot-mode__place')?.textContent).toBe('michi');
  });

  it('opens the Bot’s own page beside it, and closes it again', async () => {
    await open();
    const settings = () => screen.getByRole('button', { name: 'Travel settings' });
    fireEvent.click(settings());
    expect(within(side()!).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(settings().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(settings());
    expect(side()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'main opens routines' }));
    expect(getBotRoute().side).toEqual([{ kind: 'about' }]);
  });
});

describe('a conversation on the right', () => {
  it('lies over the task’s page under the task’s name; Back returns to the same step, Close to the chat', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'main opens a task' }));
    expect(taskPage().dataset).toMatchObject({ task: 'drafts', step: 'show' });
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    // Another Bot's step: its own conversation, beside the Bot the whole task belongs to.
    expect(conversation('raw').dataset).toMatchObject({ conversation: 'n-show', bot: 'front' });
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(within(side()!).getByRole('heading', { name: 'Show the saved draft' })).toBeTruthy();
    fireEvent.click(within(side()!).getByRole('button', { name: 'Back' }));
    expect(conversation('raw')).toBeNull();
    expect(taskPage().dataset).toMatchObject({ task: 'drafts', step: 'show' });
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    fireEvent.click(within(side()!).getByRole('button', { name: 'Close' }));
    expect(side()).toBeNull();
  });

  it('opened from ⌘K, a branch stands beside its Bot under its own title, with no Back', async () => {
    await open();
    act(() => { expect(openBotConversation('branch')).toBe(true); });
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(within(side()!).getByRole('heading', { name: 'Another way' })).toBeTruthy();
    expect(within(side()!).queryByRole('button', { name: 'Back' })).toBeNull();
  });
});

describe('a window that comes back', () => {
  const stored = (route: object) => window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, JSON.stringify({ inside: true, making: false, decisionId: null, ...route }));

  it('shows what it showed before', async () => {
    stored({ botId: 'builder', side: [{ kind: 'task', taskId: 'drafts', stepId: 'show' }, { kind: 'conversation', nodeId: 'n-show' }] });
    await open();
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(conversation('raw').dataset.conversation).toBe('n-show');
  });

  it('falls back to the first Bot when its own is gone, and when it was archived since', async () => {
    stored({ botId: 'nobody', side: [{ kind: 'about' }] });
    await open();
    expect(getBotRoute()).toMatchObject({ botId: 'travel', side: [] });
    fireEvent.click(row('Builder'));
    serve({ bots: patchBot('builder', { archivedAt: 1 }) });
    await act(() => reloadWork());
    expect(getBotRoute().botId).toBe('travel');
  });

  it('falls back to the Bot’s conversation when the task is gone', async () => {
    stored({ botId: 'builder', side: [{ kind: 'task', taskId: 'lost', stepId: null }, { kind: 'conversation', nodeId: 'n-show' }] });
    await open();
    await waitFor(() => expect(side()).toBeNull());
    expect(conversation('main').dataset.conversation).toBe('n-builder');
  });

  it('falls back to the task’s page when the conversation is gone, once every conversation is read', async () => {
    stored({ botId: 'builder', side: [{ kind: 'task', taskId: 'drafts', stepId: 'show' }, { kind: 'conversation', nodeId: 'lost' }] });
    env.structureComplete = false;
    const view = await open();
    expect(conversation('raw').dataset.conversation).toBe('lost');
    env.structureComplete = true;
    view.rerender(<><BotModeSidebar /><BotModeContent /></>);
    await waitFor(() => expect(conversation('raw')).toBeNull());
    expect(taskPage().dataset.task).toBe('drafts');
  });
});

describe('a Bot’s own page', () => {
  const about = async (botId: string) => {
    await open();
    act(() => dispatchBotRoute({ type: 'about', botId }));
    await act(async () => {});
  };

  it('sends only what changed, on the revision this window has, and says why it was not saved', async () => {
    await about('travel');
    api.updateBotProfile.mockRejectedValue(new HttpResponseError('taken', 409, undefined, 'Another Bot has that name.'));
    const name = screen.getByRole('textbox', { name: 'Name' });
    act(() => name.focus());
    fireEvent.change(name, { target: { value: 'Trips' } });
    await act(async () => name.blur());
    expect(api.updateBotProfile.mock.calls).toEqual([['travel', { name: 'Trips', expectRevision: 1 }]]);
    expect((await screen.findByRole('alert')).textContent).toMatch(/\.$/);
  });

  it('asks before it archives, says how much stops, and offers Undo', async () => {
    await about('travel');
    shell.confirmDialog.mockResolvedValue(false);
    const archive = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Archive/ })); });
    await archive();
    expect(shell.confirmDialog.mock.calls[0][0]).toMatchObject({ title: 'Archive Travel?', message: '2 open tasks stop with it.' });
    expect(api.archiveBotProfile).not.toHaveBeenCalled();

    shell.confirmDialog.mockResolvedValue(true);
    api.archiveBotProfile.mockImplementation(async (id: string, archived: boolean) => ({ ...snapshot.bots.find((entry) => entry.id === id)!, archivedAt: archived ? 1 : null, revision: 2 }));
    await archive();
    expect(api.archiveBotProfile).toHaveBeenLastCalledWith('travel', true);
    await waitFor(() => expect(getBotRoute().botId).toBe('builder'));
    const [{ label, undo }] = shell.recordUndo.mock.calls[0];
    expect(label).toBe('Archived “Travel”');
    await act(async () => { await undo(); });
    expect(api.archiveBotProfile).toHaveBeenLastCalledWith('travel', false);
  });

  it('Michi keeps its name and face, and is not archived', async () => {
    serve({ bots: [MICHI, ...snapshot.bots] });
    await about('michi');
    expect(within(side()!).queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(within(side()!).queryByRole('button', { name: 'Change its face' })).toBeNull();
    expect(within(side()!).queryByRole('button', { name: /^Archive/ })).toBeNull();
  });

  it('reads the routines only when it opens', async () => {
    const routine = { jobId: 'j1', name: 'Morning fares', schedule: 'Every day at 8', enabled: true, runs: [] } as unknown as BotRoutine;
    api.fetchBotRoutines.mockResolvedValue([routine]);
    await open();
    expect(api.fetchBotRoutines).not.toHaveBeenCalled();
    act(() => dispatchBotRoute({ type: 'about', botId: 'travel' }));
    expect(await screen.findByText('Morning fares')).toBeTruthy();
    expect(api.fetchBotRoutines).toHaveBeenCalledWith('travel');
  });
});

describe('New Bot', () => {
  it('opens the Bot it made on its conversation', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot' }));
    expect(currentRows()).toEqual([]);
    const surface = screen.getByRole('region', { name: 'New Bot' });
    fireEvent.change(within(surface).getByRole('textbox', { name: 'Name' }), { target: { value: 'Scout' } });
    api.createBotProfile.mockImplementation(async (input: { name: string }) => {
      const made = bot('scout', input.name, 2);
      serve({ bots: [...snapshot.bots, made] });
      return made;
    });
    await act(async () => { fireEvent.click(within(surface).getByRole('button', { name: /^(Create|Make)/ })); });
    expect(api.createBotProfile.mock.calls[0][0]).toMatchObject({ name: 'Scout' });
    expect(getBotRoute()).toMatchObject({ botId: 'scout', making: false, side: [] });
  });
});

describe('on a phone', () => {
  beforeEach(() => { env.phone = true; });

  it('starts on the list with no current row, and shows one page at a time without a Back or Close of its own', async () => {
    await open();
    expect(shownPage()).toBe('list');
    expect(currentRows()).toEqual([]);
    fireEvent.click(row('Builder'));
    fireEvent.click(tasksButton());
    expect(shownPage()).toBe('tasks');
    expect(within(top()).queryByRole('button', { name: /^(Back|Close|Zoom)$/ })).toBeNull();
    pick('Comment drafts survive a restart');
    expect(shownPage()).toBe('task');
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    expect(shownPage()).toBe('conversation');
    expect(within(top()).getByRole('heading', { name: 'Show the saved draft' })).toBeTruthy();
    expect(within(top()).queryByRole('button', { name: /^(Back|Close)$/ })).toBeNull();
    act(() => dispatchBotRoute({ type: 'about', botId: 'builder' }));
    expect(shownPage()).toBe('about');
    expect(within(top()).queryByRole('button', { name: /^(Back|Close)$/ })).toBeNull();
  });

  it('stays on the list when the Bot it showed is gone', async () => {
    window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, JSON.stringify({ botId: 'nobody', inside: true, side: [] }));
    await open();
    expect(shownPage()).toBe('list');
  });
});

it('a task’s page leaves its Bot the current row', async () => {
  await open();
  act(() => dispatchBotRoute({ type: 'task', taskId: 'passports', botId: 'travel' }));
  expect(currentRows()).toEqual([expect.stringContaining('Travel')]);
});
