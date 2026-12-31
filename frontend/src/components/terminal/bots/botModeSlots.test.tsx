/**
 * Bot mode on the window's own Bots: which row and which page a click shows,
 * what each head says, and what a change sends. The conversation and the
 * task's page are stand-ins that say what they were given.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotProfile, BotRoutine, BotsSnapshot } from 'michi-shared';
import { setKnownBackendConnections } from '../../../config/backendConnections';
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
  issues: [] as Array<{ connectionId: string; retrying: boolean }>, pastGrace: false,
  nodes: {} as Record<string, { title?: string; botId?: string; parentNodeId?: string; status?: string; messages: unknown[] }>,
}));
const shell = vi.hoisted(() => ({ confirmDialog: vi.fn(), recordUndo: vi.fn(), retryRemoteConnection: vi.fn() }));

vi.mock('../../../services/api/botWork', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('../../../state/bots/botsChangedFeed', () => ({ subscribeBotsChanged: () => () => {} }));
vi.mock('../../../state/remoteRecovery', async (original) => ({
  ...(await original<object>()), retryRemoteConnection: shell.retryRemoteConnection,
  useRemoteRecoveryIssues: () => env.issues, useVisibleRemoteRecoveryIssues: () => (env.pastGrace ? env.issues : []),
}));
vi.mock('./work/BotMadeView', () => ({ BotMadeView: ({ pageId }: { pageId: string }) => <div data-testid="made">{pageId}</div> }));
vi.mock('../../ui/ConfirmDialog', () => ({ confirmDialog: shell.confirmDialog }));
vi.mock('../../../state/undoStack', () => ({ recordUndo: shell.recordUndo }));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => env.phone, isPhoneLayout: () => env.phone }));
vi.mock('../../../state/structureCompleteness', () => ({ useStructureComplete: () => env.structureComplete }));
vi.mock('../../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: { reduceMotion: 'on', botsNeedsYouOnly: false }, setPref: vi.fn() }),
  usePanelWidth: () => null,
}));
vi.mock('../../../state/chatStore', async (original) => {
  const { shallowArrayEqual } = await original<typeof import('../../../state/chatStore')>();
  const { BOT_AGENT_STATUS: agentStatus } = await import('./botTestFixtures');
  return {
    shallowArrayEqual,
    useNodesSelector: (selector: (nodes: typeof env.nodes) => unknown) => selector(env.nodes),
    useStructuralSelector: (selector: (nodes: typeof env.nodes) => unknown) => selector(env.nodes),
    useOptionalChatNodeReader: () => (nodeId: string) => env.nodes[nodeId],
    useOptionalChatProjects: () => ({
      agentStatus, agentStatusConnectionId: 'local',
      projects: [
        { id: 'w-michi', name: 'michi', cwd: '/code/michi', folders: [{ path: '/code/michi' }, { path: '/code/michi/docs' }, { path: '/elsewhere' }] },
        { id: 'remote:remote-1:w-far', name: 'far', backendConnectionId: 'remote-1' },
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

/** remote-1's own Bot, as this window names it. */
const far = (id: string) => `remote:remote-1:${id}`;
const DOT = bot(far('dot'), 'Dot', 5, { nodeId: far('n-dot'), scope: [{ workspaceId: far('w-far') }] });
const MICHI = bot('michi', 'Michi', 0, { builtin: true });
let snapshot: BotsSnapshot;
/** What remote-1 answers; null for a Michi from before Bots. */
let remote: BotsSnapshot | Error | null;
const serve = (patch: Partial<BotsSnapshot> = {}) => {
  snapshot = { ...snapshot, ...patch };
  api.fetchBotsSnapshot.mockImplementation(async (connectionId: string) => {
    if (connectionId === 'local') return snapshot;
    if (remote instanceof Error) throw remote;
    if (!remote) throw new HttpResponseError('Not found', 404);
    return remote;
  });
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
const detailsButton = () => document.querySelector<HTMLElement>('.bot-mode__caption [aria-label$=" details"]')!;
const tab = (name: string) => screen.getByRole('tab', { name });
const list = () => within(screen.getByRole('tabpanel'));
const pick = (name: string) => fireEvent.click(list().getByText(name).closest('button')!);

beforeEach(() => {
  env.phone = false;
  env.structureComplete = true;
  env.issues = [];
  env.pastGrace = false;
  remote = null;
  setKnownBackendConnections([{ id: 'remote-1', name: 'Build box', transport: 'direct', createdAt: 1, updatedAt: 1 }] as unknown as Parameters<typeof setKnownBackendConnections>[0]);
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

describe('a Bot’s row in the sidebar', () => {
  it('says that it replies while it answers in its own conversation', async () => {
    env.nodes['n-tester'] = { status: 'streaming', botId: 'tester', messages: [] };
    await open();
    expect(row('Tester').textContent).toContain('Replying');
    expect(row('Travel').textContent).not.toContain('Replying');
  });
});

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

  it('Details opens a Bot’s tasks beside its conversation; a task lies over it with Back, and another Bot brings its own list', async () => {
    await open();
    fireEvent.click(row('Builder'));
    fireEvent.click(detailsButton());
    expect(detailsButton().getAttribute('aria-pressed')).toBe('true');
    pick('Comment drafts survive a restart');
    expect(conversation('main').dataset.conversation).toBe('n-builder');
    expect(taskPage().dataset).toMatchObject({ task: 'drafts', step: '' });
    expect(currentRows()).toEqual([expect.stringContaining('Builder')]);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(list().getByText('Comment drafts survive a restart')).toBeTruthy();
    fireEvent.click(row('Travel'));
    expect(list().getByText('Norway, next summer')).toBeTruthy();
    expect(list().queryByText('Comment drafts survive a restart')).toBeNull();
    fireEvent.click(detailsButton());
    expect(side()).toBeNull();
  });

  it('zoomed, the list stands beside the task that needs its person, and Close of the task leaves the list', async () => {
    await open();
    fireEvent.click(detailsButton());
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' }));
    expect(taskPage().dataset.task).toBe('home');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(side()!.querySelectorAll('[data-shown]')).toHaveLength(2);
    pick('Norway, next summer');
    expect(taskPage().dataset.task).toBe('norway');
    expect(getBotRoute().side).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
    expect(getBotRoute()).toMatchObject({ side: [{ kind: 'details', tab: 'tasks' }], zoomed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Exit zoom' }));
    expect(getBotRoute()).toMatchObject({ side: [{ kind: 'details', tab: 'tasks' }] });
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

  it('lists what a Bot made under Artifacts, opens it over the list, and comes back to that tab', async () => {
    const made = (id: string, botId: string, title: string) => ({ id, botId, title, workspaceId: 'w-michi', nodeId: `n-${botId}`, file: null, updatedAt: 1 });
    serve({ made: [made('p-two', 'travel', 'Two'), made('p-far', 'builder', 'Far')] });
    await open();
    fireEvent.click(detailsButton());
    fireEvent.keyDown(tab('Tasks'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tab('Artifacts'));
    expect(list().queryByText('Far')).toBeNull();
    pick('Two');
    expect(within(side()!).getByTestId('made').textContent).toBe('p-two');
    expect(conversation('main').dataset.conversation).toBe('n-travel');
    // The button shuts all of it, and opens it where it was.
    fireEvent.click(detailsButton());
    expect(side()).toBeNull();
    fireEvent.click(detailsButton());
    expect(tab('Artifacts').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' }));
    expect(within(side()!).getByTestId('made').textContent).toBe('p-two');
    // Both lists keep the choice of whose they show.
    fireEvent.click(screen.getByRole('button', { name: 'Every Bot' }));
    expect(list().getByText('Far')).toBeTruthy();
    fireEvent.click(tab('Tasks'));
    expect(screen.getByRole('button', { name: 'Every Bot' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('says it could not load, and Retry reads again', async () => {
    api.fetchBotsSnapshot.mockImplementation(async (connectionId: string) => { throw connectionId === 'local' ? new Error('offline') : new HttpResponseError('Not found', 404); });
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

  it('has the Bot’s settings in its details, with no Zoom; its routines are with its tasks', async () => {
    await open();
    fireEvent.click(detailsButton());
    fireEvent.click(tab('Settings'));
    expect(within(side()!).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(within(side()!).queryByRole('button', { name: 'Zoom' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'main opens routines' }));
    expect(getBotRoute().side).toEqual([{ kind: 'details', tab: 'tasks' }]);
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
    stored({ botId: 'nobody', side: [{ kind: 'details', tab: 'settings' }] });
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

describe('a Bot’s settings', () => {
  const settings = async (botId: string) => {
    await open();
    act(() => dispatchBotRoute({ type: 'details', botId, tab: 'settings' }));
    await act(async () => {});
  };

  it('sends only what changed, on the revision this window has, and says why it was not saved', async () => {
    await settings('travel');
    api.updateBotProfile.mockRejectedValue(new HttpResponseError('taken', 409, undefined, 'Another Bot has that name.'));
    const name = screen.getByRole('textbox', { name: 'Name' });
    act(() => name.focus());
    fireEvent.change(name, { target: { value: 'Trips' } });
    await act(async () => name.blur());
    expect(api.updateBotProfile.mock.calls).toEqual([['travel', { name: 'Trips', expectRevision: 1 }]]);
    expect((await screen.findByRole('alert')).textContent).toMatch(/\.$/);
  });

  it('asks before it archives, says how much stops, and offers Undo', async () => {
    await settings('travel');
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
    await settings('michi');
    expect(within(side()!).queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(within(side()!).queryByRole('button', { name: 'Change its face' })).toBeNull();
    expect(within(side()!).queryByRole('button', { name: /^Archive/ })).toBeNull();
  });

  it('leaves the routines to the tasks, which read them only when they open', async () => {
    const routine = { jobId: 'j1', name: 'Morning fares', schedule: 'Every day at 8', enabled: true, runs: [] } as unknown as BotRoutine;
    api.fetchBotRoutines.mockResolvedValue([routine]);
    await open();
    expect(api.fetchBotRoutines).not.toHaveBeenCalled();
    act(() => dispatchBotRoute({ type: 'details', botId: 'travel' }));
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
    api.createBotProfile.mockImplementation(async (_connectionId: string, input: { name: string }) => {
      const made = bot('scout', input.name, 2);
      serve({ bots: [...snapshot.bots, made] });
      return made;
    });
    await act(async () => { fireEvent.click(within(surface).getByRole('button', { name: /^(Create|Make)/ })); });
    expect(api.createBotProfile.mock.calls[0]).toEqual(['local', expect.objectContaining({ name: 'Scout' })]);
    expect(getBotRoute()).toMatchObject({ botId: 'scout', making: false, side: [] });
  });
});

describe('with a remote machine', () => {
  const empty: BotsSnapshot = { bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] };
  const group = (name: string) => screen.queryByRole('region', { name: `Bots on ${name}` });
  const down = (retrying = false) => { env.issues = [{ connectionId: 'remote-1', retrying }]; };
  beforeEach(() => { remote = { ...empty, bots: [DOT] }; });

  it('lists each machine’s Bots under its name, and says in the head of a remote one where it is', async () => {
    await open();
    expect(within(group('This computer') ?? group('Mac')!).getByText('Travel')).toBeTruthy();
    expect(within(group('Build box')!).queryByText('Travel')).toBeNull();
    expect(within(group('Build box')!).queryByRole('button', { name: 'New Bot' })).toBeNull();
    expect(document.querySelector('.bot-mode__machine')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dot, on Build box' }));
    expect(conversation('main').dataset).toMatchObject({ conversation: far('n-dot'), bot: far('dot') });
    expect(document.querySelector('.bot-mode__machine')?.textContent).toContain('Build box');
    expect(document.querySelector('.bot-mode__place')?.textContent).toBe('far');
  });

  it('stays one list called Bots when the remote has none, or runs a Michi from before them', async () => {
    remote = empty;
    await open();
    expect(screen.getByRole('region', { name: 'Bots' })).toBeTruthy();
    remote = null;
    await act(() => reloadWork());
    expect(screen.getByRole('region', { name: 'Bots' })).toBeTruthy();
    expect(row('Travel')).toBeTruthy();
  });

  it('says so when a remote’s Bots cannot be read, with this machine’s as they were, and Retry reads only it', async () => {
    remote = new Error('boom');
    await open();
    expect(screen.getByRole('button', { name: 'Travel' })).toBeTruthy();
    const reads = api.fetchBotsSnapshot.mock.calls.length;
    remote = { ...empty, bots: [DOT] };
    await act(async () => { fireEvent.click(within(group('Build box')!).getByRole('button', { name: 'Retry' })); });
    expect(within(group('Build box')!).getByText('Dot')).toBeTruthy();
    expect(api.fetchBotsSnapshot.mock.calls.slice(reads).map(([connectionId]) => connectionId)).toEqual(['remote-1']);
  });

  it('keeps an offline machine’s Bots, asleep, and says once that it is offline; a short drop says nothing', async () => {
    down();
    const { unmount } = await open();
    expect(within(group('Build box')!).queryByText('Offline')).toBeNull();
    unmount();
    env.pastGrace = true;
    await open();
    expect(within(group('Build box')!).getAllByText('Offline')).toHaveLength(1);
    const dot = screen.getByRole('button', { name: 'Dot, on Build box, offline' });
    expect(dot.querySelector('[data-mood]')?.getAttribute('data-mood')).toBe('asleep');
    fireEvent.click(dot);
    expect(document.querySelector('.bot-mode__caption [data-mood]')?.getAttribute('data-mood')).toBe('asleep');
  });

  it('a window that comes back on a remote Bot waits for its machine, and offers Reconnect when it is offline', async () => {
    window.sessionStorage.setItem(BOT_ROUTE_STORAGE_KEY, JSON.stringify({ botId: far('dot'), side: [] }));
    forgetBotRouteForTests();
    remote = new Error('unavailable');
    down();
    await open();
    expect(getBotRoute().botId).toBe(far('dot'));
    expect(screen.getByText('Build box is offline')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(shell.retryRemoteConnection).toHaveBeenCalledWith('remote-1');
  });

  it('falls back to this machine’s first Bot when the remote one is gone', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Dot, on Build box' }));
    remote = empty;
    await act(() => reloadWork('remote-1'));
    expect(getBotRoute().botId).toBe('travel');
  });

  it('makes a Bot on the machine that was picked, with that machine’s projects', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'New Bot' }));
    const surface = within(screen.getByRole('region', { name: 'New Bot' }));
    expect(surface.getByRole('button', { name: 'michi' })).toBeTruthy();
    fireEvent.click(surface.getByRole('button', { name: 'michi' }));
    fireEvent.click(within(surface.getByRole('group', { name: 'Runs on' })).getByRole('button', { name: 'Build box' }));
    expect(surface.queryByRole('button', { name: 'michi' })).toBeNull();
    expect(surface.getByRole('button', { name: 'far' }).getAttribute('aria-pressed')).toBe('false');
    // This machine has a Travel; that one does not.
    fireEvent.change(surface.getByRole('textbox', { name: 'Name' }), { target: { value: 'Travel' } });
    // Its machine lists it from then on: the read that follows would otherwise say that it is gone.
    api.createBotProfile.mockImplementation(async () => {
      const made = bot(far('travel'), 'Travel', 2);
      remote = { ...empty, bots: [DOT, made] };
      return made;
    });
    await act(async () => { fireEvent.click(surface.getByRole('button', { name: /^Create/ })); });
    expect(api.createBotProfile.mock.calls[0]).toEqual(['remote-1', expect.not.objectContaining({ scope: expect.anything() })]);
    expect(getBotRoute().botId).toBe(far('travel'));
  });
});

describe('on a phone', () => {
  beforeEach(() => { env.phone = true; });

  it('starts on the list with no current row, and shows one page at a time without a Back or Close of its own', async () => {
    await open();
    expect(shownPage()).toBe('list');
    expect(currentRows()).toEqual([]);
    fireEvent.click(row('Builder'));
    fireEvent.click(detailsButton());
    expect(shownPage()).toBe('details');
    expect(within(top()).queryByRole('button', { name: /^(Back|Close|Zoom)$/ })).toBeNull();
    pick('Comment drafts survive a restart');
    expect(shownPage()).toBe('task');
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    expect(shownPage()).toBe('conversation');
    expect(within(top()).getByRole('heading', { name: 'Show the saved draft' })).toBeTruthy();
    expect(within(top()).queryByRole('button', { name: /^(Back|Close)$/ })).toBeNull();
    act(() => dispatchBotRoute({ type: 'details', botId: 'builder', tab: 'settings' }));
    expect(shownPage()).toBe('details');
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
