/**
 * Bot mode in the shell: the Bots area exists only while Settings ›
 * Experimental › Bots is on, its Bot list takes the sidebar's area slot (the
 * conversation lists and their view pref stay as they are), turning the
 * setting off returns to Conversations, and on a phone the page's one Back
 * steps through the Bot route before it leaves the area.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TerminalShell from './TerminalShell';
import { PrefsProvider, usePrefs, type Prefs } from '../../state/prefs';
import { backTarget } from '../../lib/backStack';
import { dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from '../../state/bots/botRoute';
import { isDashboardUncovered, isPageUncovered } from '../../state/panePresenceVisibility';
import { resetWorkStoreForTests } from '../../state/bots/workStore';
import type { BotModeSlots } from './bots/BotMode';
import { bot, fixtureSnapshot } from './bots/work/workFixtures';

const topbar = vi.hoisted(() => ({ page: '', phoneBack: undefined as (() => void) | undefined }));
vi.mock('./Topbar', () => ({
  default: ({ page, phoneBack, onToggleSidebar }: { page: string; phoneBack?: () => void; onToggleSidebar: () => void }) => {
    topbar.page = page;
    topbar.phoneBack = phoneBack;
    return <button type="button" onClick={onToggleSidebar}>toggle sidebar</button>;
  },
}));
vi.mock('./bots/botModeSlots', () => {
  const slots: BotModeSlots = {
    list: <div>Bot list</div>,
    main: (botId) => <div>Main chat of {botId}</div>,
    side: (page) => <div>{page.kind === 'task' ? `Task ${page.taskId}` : page.kind === 'conversation' ? `Conversation ${page.nodeId}` : 'About'}</div>,
    newBot: <div>New Bot form</div>,
    empty: 'No Bots yet',
  };
  return { BOT_MODE_SLOTS: slots, BotSidebar: () => <div>Bot list</div> };
});
const work = vi.hoisted(() => ({ fetchBotsSnapshot: vi.fn() }));
vi.mock('../../services/api/botWork', async (original) => ({ ...(await original<object>()), ...work }));
vi.mock('../../state/bots/botsChangedFeed', () => ({ subscribeBotsChanged: () => () => {} }));
vi.mock('./companion/CompanionPanel', () => ({ CompanionPanelHost: () => null }));
vi.mock('./pages/Home', () => ({ default: () => <div>Conversation home</div> }));
vi.mock('../NewWorkspaceDialog', () => ({ default: () => null }));
vi.mock('./pages/Dashboard', () => ({ default: () => <div>Conversation dashboard</div> }));
vi.mock('./pages/Scheduled', () => ({ default: () => <div>Scheduled page</div> }));
vi.mock('../../state/pages/useSpaces', () => ({ useSpaces: () => ({ spaces: [], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  return {
    ...actual,
    useChatProjects: () => ({
      activeProject: null, activeProjectId: null, projects: [], order: [], edges: [], theme: 'light', availableModes: [],
      agentStatus: null, warmFailedError: null, focusedNodeId: null, selection: new Set<string>(), hydrated: true,
      treeSelection: new Set<string>(),
    }),
    useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }),
    useChatActions: () => ({
      createProject: vi.fn(), enterChatsWorkspace: () => Promise.resolve('chats-default'), focusPane: () => {}, closePane: () => {},
      openPane: () => {}, createBlankChild: vi.fn(), restoreLastDeletion: vi.fn(), clearSelection: () => {}, clearTreeSelection: () => {},
      selectAllTrees: () => {}, selectProject: () => {},
    }),
    useStructuralSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNodesSnapshot: () => ({}),
    useNodesSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNodeReader: () => () => undefined,
    useChatNode: () => null,
    chatLabel: () => '',
  };
});

const wideWidth = window.innerWidth;
const rail = (name: string) => screen.getByRole('navigation', { name: 'Areas' }).querySelector<HTMLButtonElement>(`[data-area="${name}"]`);
const sidebar = () => document.querySelector<HTMLElement>('aside.terminal-sidebar')!;
const goTo = (page: string) => act(() => { window.dispatchEvent(new CustomEvent('michi:nav-page', { detail: { page } })); });

let setPref: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void = () => {};
function PrefHandle() {
  setPref = usePrefs().setPref;
  return null;
}
const BOTS = { ...fixtureSnapshot(), bots: [bot('builder', 'Builder', 0)] };
const shell = () => render(<PrefsProvider><PrefHandle /><TerminalShell /></PrefsProvider>);
const savedPrefs = (prefs: Record<string, unknown>) =>
  localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, reduceMotion: true, ...prefs }));

beforeEach(() => {
  sessionStorage.clear();
  forgetBotRouteForTests();
  topbar.page = '';
  topbar.phoneBack = undefined;
  resetWorkStoreForTests();
  work.fetchBotsSnapshot.mockReset().mockResolvedValue({ bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] });
});

describe('TerminalShell: the Bots area', () => {
  it('does not exist while Settings › Experimental › Bots is off: no rail item, and a request for it goes nowhere', async () => {
    savedPrefs({});
    shell();
    expect(await screen.findByText('Conversation home')).toBeTruthy();
    expect(rail('bots')).toBeNull();
    goTo('bots');
    expect(screen.getByText('Conversation home')).toBeTruthy();
    expect(topbar.page).toBe('home');
    expect(screen.queryByText('No Bots yet')).toBeNull();
  });

  it('reads the Bots ahead of the area’s first visit only while it is on', async () => {
    vi.useFakeTimers();
    try {
      savedPrefs({});
      const off = shell();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(work.fetchBotsSnapshot).not.toHaveBeenCalled();
      off.unmount();
      savedPrefs({ enableBotMode: true });
      shell();
      await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
      expect(work.fetchBotsSnapshot).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(work.fetchBotsSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens from the rail: Bot mode in the main column, the Bot list in the sidebar’s place, Conversations untouched', async () => {
    savedPrefs({ enableBotMode: true, sidebarView: 'activity' });
    work.fetchBotsSnapshot.mockResolvedValue(BOTS);
    shell();
    await screen.findByText('Conversation home');
    expect(screen.getByRole('tablist', { name: 'Sidebar view' })).toBeTruthy();

    fireEvent.click(rail('bots')!);
    expect(await screen.findByText('Main chat of builder')).toBeTruthy();
    expect(topbar.page).toBe('bots');
    expect(rail('bots')!.getAttribute('aria-current')).toBe('page');
    expect(within(sidebar()).getByText('Bot list')).toBeTruthy();
    // No By workspace / Recent in Bot mode (D12): the Bot list takes their place.
    expect(screen.queryByRole('tablist', { name: 'Sidebar view' })).toBeNull();
    expect(screen.queryByText('Conversation home')).toBeNull();

    act(() => { dispatchBotRoute({ type: 'task', taskId: 'a', botId: 'builder' }); });
    expect(screen.getByText('Main chat of builder')).toBeTruthy();
    expect(screen.getByText('Task a')).toBeTruthy();

    // Ordinary Michi is as it was: the conversation lists, on the view the user had.
    fireEvent.click(rail('conversations')!);
    expect(await screen.findByText('Conversation home')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Recent/ }).getAttribute('aria-selected')).toBe('true');
    expect(JSON.parse(localStorage.getItem('michi:v1:prefs')!).sidebarView).toBe('activity');
    expect(screen.queryByText('Bot list')).toBeNull();
  });

  it('leaves for Conversations when the setting is turned off while Bot mode is open', async () => {
    savedPrefs({ enableBotMode: true });
    shell();
    await screen.findByText('Conversation home');
    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    expect(await screen.findByText('Conversation dashboard')).toBeTruthy();
    fireEvent.click(rail('bots')!);
    expect(await screen.findByText('No Bots yet')).toBeTruthy();

    act(() => setPref('enableBotMode', false));
    // Back on the conversation page that was open before, not just any page.
    expect(await screen.findByText('Conversation dashboard')).toBeTruthy();
    expect(screen.queryByText('No Bots yet')).toBeNull();
    expect(screen.queryByText('Bot list')).toBeNull();
    expect(rail('bots')).toBeNull();
    expect(rail('conversations')!.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('tablist', { name: 'Sidebar view' })).toBeTruthy();
  });
});

describe('TerminalShell: the count beside Bots', () => {
  it('says how many questions wait, from any area, once the Bots were read ahead', async () => {
    vi.useFakeTimers();
    try {
      savedPrefs({ enableBotMode: true });
      work.fetchBotsSnapshot.mockResolvedValue(fixtureSnapshot());
      shell();
      await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
      expect(topbar.page).toBe('home');
      expect(rail('bots')!.getAttribute('aria-label')).toBe('Bots, 3 need you');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TerminalShell: Bot mode on a phone', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    work.fetchBotsSnapshot.mockResolvedValue(BOTS);
  });
  afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: wideWidth }); });

  const shownPage = () => document.querySelector<HTMLElement>('[data-bot-page][data-shown]')?.dataset.botPage;

  it('steps Back through the Bot route with the page’s one Back, then leaves the area', async () => {
    savedPrefs({ enableBotMode: true });
    dispatchBotRoute({ type: 'bot', botId: 'builder' });
    shell();
    await screen.findByText('Conversation home');
    expect(topbar.phoneBack).toBeUndefined();

    goTo('bots');
    expect(await screen.findByText('Main chat of builder')).toBeTruthy();
    act(() => {
      dispatchBotRoute({ type: 'task', taskId: 'a', botId: 'builder' });
      dispatchBotRoute({ type: 'over', page: { kind: 'conversation', nodeId: 'n1' } });
    });
    expect(await screen.findByText('Conversation n1')).toBeTruthy();
    expect(shownPage()).toBe('conversation');
    // The topbar's Back and the back stack's page layer are the same step.
    expect(topbar.phoneBack).toBeTypeOf('function');
    act(() => backTarget()?.back());
    expect(shownPage()).toBe('task');
    act(() => topbar.phoneBack?.());
    expect(shownPage()).toBe('chat');
    act(() => backTarget()?.back());
    expect(shownPage()).toBe('list');
    expect(getBotRoute().botId).toBe('builder');

    // From the Bot list, Back is the shell's: to the page Bot mode was opened from.
    act(() => backTarget()?.back());
    expect(await screen.findByText('Conversation home')).toBeTruthy();
    expect(topbar.page).toBe('home');
  });

  it('says the Bots area is covered while the drawer lies over it, for what counts as seen there', async () => {
    savedPrefs({ enableBotMode: true });
    dispatchBotRoute({ type: 'bot', botId: 'builder' });
    shell();
    await screen.findByText('Conversation home');
    goTo('bots');
    expect(await screen.findByText('Main chat of builder')).toBeTruthy();
    expect(isPageUncovered()).toBe(true);
    expect(isDashboardUncovered(), 'the Dashboard is another page').toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'toggle sidebar' }));
    expect(screen.getByRole('navigation', { name: 'Areas' })).toBeTruthy();
    // Covered once the drawer has slid in, uncovered once it has slid out (TerminalShell's drawerCovers).
    await waitFor(() => expect(isPageUncovered(), 'under the drawer').toBe(false));
    act(() => backTarget()?.back());
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Areas' })).toBeNull());
    await waitFor(() => expect(isPageUncovered()).toBe(true));
  });

  it('offers Bots among the drawer’s areas and closes the drawer on a choice in Bot mode', async () => {
    savedPrefs({ enableBotMode: true });
    shell();
    await screen.findByText('Conversation home');
    fireEvent.click(screen.getByRole('button', { name: 'toggle sidebar' }));
    fireEvent.click(rail('bots')!);
    await waitFor(() => expect(topbar.page).toBe('bots'));
    // The drawer stays for the Bot list, as it does for Pages' and Scheduled's lists.
    expect(within(sidebar()).getByText('Bot list')).toBeTruthy();
    act(() => { dispatchBotRoute({ type: 'bot', botId: 'builder' }); });
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Areas' })).toBeNull());
    expect(shownPage()).toBe('chat');
    expect(screen.getByText('Main chat of builder')).toBeTruthy();
  });
});
