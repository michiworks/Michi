/**
 * ChatProvider's revealNode, the open path notifications, Today, links and
 * search share: with Settings › Experimental › Bots on, a Bot's conversation,
 * a branch included, opens in the Bots area instead of as a pane, and a
 * branch made under one joins no pane (owner 2026-12-18).
 */
import React from 'react';
import { vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { BotConversationPlace } from 'michi-shared';
import { bot, fixtureSnapshot } from '../components/terminal/bots/work/workFixtures';

const api = vi.hoisted(() => {
  const node = (id: string, treeId: string, at: number, botId: string | null, parent: string | null = null) => ({
    id, workspace_id: 'ws-1', tree_id: treeId, parent_node_id: parent, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0,
    created_at: at, message_count: 0, bot_id: botId,
  });
  const tree = (id: string, root: string, at: number) => ({ id, workspace_id: 'ws-1', root_node_id: root, last_active_at: at, created_at: 1 });
  const edge = (source: string, target: string) => ({ id: `branch-${source}-${target}`, workspace_id: 'ws-1', source_node_id: source, target_node_id: target, kind: 'branch' });
  /** A person's thread, a Bot's task session with a branch under it, and the Bot's main chat with one too. */
  const raw = () => ({
    workspace: { id: 'ws-1', name: 'Workspace', created_at: 1, updated_at: 1, settings: null, active_tree_id: 't1', deleted_at: null, archived_at: null },
    trees: [tree('t1', 'n1', 10), tree('t-bot', 'n-session', 20), tree('t-main', 'n-main', 30)],
    nodes: [
      node('n1', 't1', 1, null), node('n-session', 't-bot', 2, 'bot-builder'), node('n-branch', 't-bot', 3, 'bot-builder', 'n-session'),
      node('n-main', 't-main', 4, 'bot-builder'), node('n-main-branch', 't-main', 5, 'bot-builder', 'n-main'),
    ],
    edges: [edge('n-session', 'n-branch'), edge('n-main', 'n-main-branch')],
    messages: [], contexts: [],
  });
  return {
    raw,
    fetchConversationPlace: vi.fn(),
    fetchBotsSnapshot: vi.fn(),
  };
});

vi.mock('../services/api', () => ({
  __esModule: true,
  allocateNodeIdsLocal: (() => { let i = 0; return (count = 1) => Array.from({ length: count }, () => `n-test-${++i}`); })(),
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeBackground: vi.fn(() => () => {}),
  fetchPersistenceCapabilities: () => Promise.resolve({
    protocolVersion: 2, authoritativeTurnPersistence: true, durableNodePrerequisite: true,
    explicitCommands: true, backgroundWorkspaceSync: false, legacySyncAccepted: true,
  }),
  fetchAllWorkspacesMeta: async () => [api.raw()],
  fetchTreeMessages: () => Promise.resolve([]),
  fetchTreeMessagePage: () => Promise.resolve({ messages: [] }),
  listBackendConnections: () => Promise.resolve([]),
  applyWorkspaceCommands: async () => {},
  fetchWorkspaceStructure: vi.fn(),
  takeHydrationStructureCursor: () => ({ epoch: 'e1', seq: 0 }),
}));
vi.mock('../services/api/botWork', async (importOriginal) => ({
  ...await importOriginal<object>(),
  fetchConversationPlace: api.fetchConversationPlace,
  fetchBotsSnapshot: api.fetchBotsSnapshot,
}));

import { navPageEvent } from './appEvents';
import { registerBotNodeParents } from './bots/botDestination';
import { dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from './bots/botRoute';
import { getWorkStore, openWork, resetWorkStoreForTests } from './bots/workStore';
import { ChatProvider, useChatNodeReader, useChatPanes, useChatStore } from './chatStore';
import { PREFS_KEY, PrefsProvider } from './prefs';
import { resetStructureCompletenessForTests } from './structureCompleteness';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

const TASK = { taskId: 'fix-keyboard', stepId: null };
const PLACES: Record<string, BotConversationPlace> = {
  'n-session': { botId: 'bot-builder', at: 'task', ...TASK },
  'n-branch': { botId: 'bot-builder', at: 'aside', ...TASK },
  'n-main': { botId: 'bot-builder', at: 'main', taskId: null, stepId: null },
  'n-main-branch': { botId: 'bot-builder', at: 'aside', taskId: null, stepId: null },
};

describe('revealNode and a Bot’s conversation', () => {
  let pages: string[] = [];
  let stopListening = () => {};

  async function mount(botMode: boolean) {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ enableBotMode: botMode }));
    const view = renderHook(() => ({ store: useChatStore(), panes: useChatPanes(), readNode: useChatNodeReader() }), { wrapper });
    await waitFor(() => expect(view.result.current.store.activeProject?.chatIds).toEqual(['n1', 'n-session', 'n-branch', 'n-main', 'n-main-branch']));
    expect(view.result.current.store.activeProject?.activeTreeId).toBe('t1');
    // The active thread's own pane opens a moment after the conversations are read.
    await waitFor(() => expect(view.result.current.panes.openPanes).toEqual(['n1']));
    pages = [];
    return view.result;
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetStructureCompletenessForTests();
    forgetBotRouteForTests();
    resetWorkStoreForTests();
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    api.fetchConversationPlace.mockReset().mockImplementation(async (nodeId: string) => PLACES[nodeId] ?? null);
    api.fetchBotsSnapshot.mockReset().mockResolvedValue({ ...fixtureSnapshot(), bots: [bot('bot-builder', 'Builder', 0, { nodeId: 'n-main' })], tasks: [], decisions: [] });
    stopListening = navPageEvent.subscribe(({ page }) => { pages.push(page); });
  });
  afterEach(() => stopListening());

  it('with Bots on, opens a task’s conversation in the Bots area: its page, and for a message the conversation over it; no pane, no thread switch, no Dashboard', async () => {
    const result = await mount(true);
    const panesBefore = result.current.panes.openPanes;
    let taken = false;
    act(() => { taken = result.current.store.revealNode('n-session'); });
    expect(taken).toBe(true);
    await waitFor(() => expect(pages).toEqual(['bots']));
    expect(getBotRoute()).toMatchObject({ botId: 'bot-builder', side: [{ kind: 'task', ...TASK }] });
    act(() => { result.current.store.revealNode('n-session', { messageId: 'm3' }); });
    await waitFor(() => expect(getBotRoute().side).toEqual([{ kind: 'task', ...TASK }, { kind: 'conversation', nodeId: 'n-session' }]));
    expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
    expect(result.current.panes.openPanes).toEqual(panesBefore);
    expect(result.current.panes.openPanes).not.toContain('n-session');
  });

  it('with Bots on, still opens a person’s conversation as a pane, without asking which Bot it is', async () => {
    const result = await mount(true);
    act(() => { result.current.store.revealNode('n1'); });
    expect(pages).toEqual(['dashboard']);
    expect(result.current.panes.focusedPane).toBe('n1');
    expect(api.fetchConversationPlace).not.toHaveBeenCalled();
  });

  it('with Bots on, opens a Bot’s branch in the Bots area, a task’s and a main chat’s alike: no pane, no thread switch, no Dashboard', async () => {
    const result = await mount(true);
    const panesBefore = result.current.panes.openPanes;
    for (const nodeId of ['n-branch', 'n-main-branch']) {
      pages = [];
      act(() => { result.current.store.revealNode(nodeId); });
      await waitFor(() => expect(pages).toEqual(['bots']));
      expect(getBotRoute()).toMatchObject({ botId: 'bot-builder', side: [{ kind: 'conversation', nodeId }] });
      expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
      expect(result.current.panes.openPanes).toEqual(panesBefore);
    }
  });

  it('with Bots on, a branch made under a Bot’s conversation is that Bot’s at once, joins no pane, opens in the Bots area right away, and again from its row before the backend knows it', async () => {
    const result = await mount(true);
    // Bot mode on screen: it answers from the Bots it has read and the conversations this window holds.
    const close = openWork();
    await waitFor(() => expect(getWorkStore().machines.local).toBe('ready'));
    const remove = registerBotNodeParents((nodeId) => result.current.readNode(nodeId)?.parentNodeId);
    try {
      const { openPanes: panesBefore, focusedPane: focusBefore } = result.current.panes;
      let branchId = '';
      await act(async () => { branchId = await result.current.store.createBlankChild('n-main'); });
      expect(result.current.readNode(branchId)).toMatchObject({ parentNodeId: 'n-main', botId: 'bot-builder' });
      expect(result.current.panes.openPanes).toEqual(panesBefore);
      expect(result.current.panes.focusedPane).toBe(focusBefore);
      // It opens on the right as it is made (spec UI16), the main chat staying.
      expect(pages).toEqual(['bots']);
      expect(getBotRoute()).toMatchObject({ botId: 'bot-builder', side: [{ kind: 'conversation', nodeId: branchId }] });

      // Its row under the reply it was made from opens it again (TPane's embedded panes go through revealNode).
      act(() => { dispatchBotRoute({ type: 'close' }); });
      pages = [];
      api.fetchConversationPlace.mockRejectedValue(new Error('Conversation not found'));
      act(() => { result.current.store.revealNode(branchId); });
      expect(pages).toEqual(['bots']);
      expect(getBotRoute()).toMatchObject({ botId: 'bot-builder', side: [{ kind: 'conversation', nodeId: branchId }] });
      expect(api.fetchConversationPlace).not.toHaveBeenCalled();
      expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
      expect(result.current.panes.openPanes).toEqual(panesBefore);
    } finally {
      remove();
      close();
    }
  });

  it('with Bots on, a run card’s Open branch under a Bot’s conversation opens that branch in the Bots area, not side by side as panes', async () => {
    const result = await mount(true);
    const panesBefore = result.current.panes.openPanes;
    act(() => { result.current.store.openPanesSideBySide('n-session', ['n-branch'], { focusNodeId: 'n-branch' }); });
    await waitFor(() => expect(pages).toEqual(['bots']));
    expect(getBotRoute()).toMatchObject({ botId: 'bot-builder', side: [{ kind: 'conversation', nodeId: 'n-branch' }] });
    expect(result.current.store.activeProject?.activeTreeId).toBe('t1');
    expect(result.current.panes.openPanes).toEqual(panesBefore);
  });

  it('with Bots off, a branch made under a Bot’s conversation opens as a pane, as before', async () => {
    const result = await mount(false);
    let branchId = '';
    await act(async () => { branchId = await result.current.store.createBlankChild('n-session'); });
    expect(result.current.panes.openPanes).toContain(branchId);
    expect(result.current.panes.focusedPane).toBe(branchId);
    expect(result.current.readNode(branchId)?.botId).toBe('bot-builder');
  });

  it('with Bots off, opens a Bot’s conversation as a pane, as before', async () => {
    const result = await mount(false);
    act(() => { result.current.store.revealNode('n-session'); });
    expect(pages).toEqual(['dashboard']);
    expect(result.current.store.activeProject?.activeTreeId).toBe('t-bot');
    expect(result.current.panes.openPanes).toContain('n-session');
    expect(api.fetchConversationPlace).not.toHaveBeenCalled();
    expect(getBotRoute().botId).toBeNull();
  });
});
