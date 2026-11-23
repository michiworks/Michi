/**
 * @page mentions at send time (docs/features/unified-pages.md): the prompt
 * carries a reference block per page (never the file), the bubble shows the
 * page by its title, and a resend puts the tokens back.
 */
import React from 'react';
import { vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('../services/api', () => ({
  __esModule: true,
  allocateNodeIdsLocal: (() => { let i = 0; return (count = 1) => Array.from({ length: count }, () => `n-pm-${++i}`); })(),
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  deleteWorkspace: () => Promise.resolve({ ok: true }),
  setChatMode: () => Promise.resolve('fake-chat'),
  respondToPermission: () => Promise.resolve({ ok: true }),
  cancelPermission: () => Promise.resolve({ ok: true }),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeChats: vi.fn(() => () => {}),
  subscribeBackground: vi.fn(() => () => {}),
  reattachTurnReplay: vi.fn(() => () => {}),
  cancelChat: () => Promise.resolve(),
  cancelChatAndObserve: vi.fn(() => () => {}),
  getSavedTurn: vi.fn(async () => null),
  postArtifactWatchPaths: async () => ({ ok: true }),
  fetchAllWorkspacesMeta: vi.fn(async () => []),
  fetchWorkspace: vi.fn(),
  fetchWorkspaceStructure: vi.fn(async () => null),
  fetchTreeMessagePage: vi.fn(async () => ({ messages: [] })),
  fetchTreeMessageSnapshot: vi.fn(async () => { throw new Error('No tree snapshot in this test'); }),
  fetchNodeWorkspace: vi.fn(async () => null),
  fetchTreeMessages: vi.fn(async () => []),
  listBackendConnections: async () => [],
  bindPendingPrimaryAgent: vi.fn(),
  ensureSession: vi.fn(),
  streamMessage: vi.fn(),
  steerChat: vi.fn(),
}));
vi.mock('../services/attention/policy', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/attention/policy')>(),
  presentAttention: vi.fn(),
  dismissAttention: vi.fn(),
}));
const pagesApi = vi.hoisted(() => ({ fetchPage: vi.fn(), listPageDirectory: vi.fn() }));
vi.mock('../services/api/pages', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api/pages')>(),
  fetchPage: pagesApi.fetchPage,
  listPageDirectory: pagesApi.listPageDirectory,
}));

import * as api from '../services/api';
import { ChatProvider, useChatNodesSnapshot, useChatStore } from './chatStore';
import { PrefsProvider } from './prefs';
import { encodePageMentionToken } from '../lib/pageMentionTokens';
import { PAGE_NOTES_INLINE_CHARS } from './contextBudget';
import { resetPageDirectoryForTests } from './pages/pageDirectory';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

const mockEnsureSession = api.ensureSession as ReturnType<typeof vi.fn>;
const mockStreamMessage = api.streamMessage as ReturnType<typeof vi.fn>;

function wrapper({ children }: { children: React.ReactNode }) {
  return <PrefsProvider><ChatProvider>{children}</ChatProvider></PrefsProvider>;
}

const LONG_NOTE = 'n'.repeat(PAGE_NOTES_INLINE_CHARS + 500);
const savedPage = {
  id: 'pg-ctx-c1', workspaceId: 'ws', parentId: null, position: 0, title: 'Launch review', color: null, updatedAt: 1, updatedBy: 'agent',
  pendingProposals: 0, helperNodeId: null, collection: 'saved', revision: 2, viewVersion: 2,
  blocks: [
    { id: 'saved-source', rev: 1, type: 'file', path: 'reports/q4.html', title: 'q4.html' },
    { id: 'b1', rev: 1, type: 'markdown', text: 'Ship on Friday' },
    { id: 'b2', rev: 1, type: 'markdown', text: LONG_NOTE },
  ],
};

beforeEach(() => {
  mockEnsureSession.mockReset().mockImplementation(() => Promise.resolve({ chatId: 'fake-chat', currentModeId: null, resumeStrategy: 'fresh' }));
  mockStreamMessage.mockReset().mockImplementation(() => () => {});
  pagesApi.fetchPage.mockReset().mockResolvedValue(savedPage);
  pagesApi.listPageDirectory.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  localStorage.clear();
});
afterEach(() => { resetPageDirectoryForTests(); });

async function thread() {
  const { result } = renderHook(() => ({ store: useChatStore(), nodes: useChatNodesSnapshot() }), { wrapper });
  await act(async () => { await result.current.store.createProject('pages'); });
  let nodeId = '';
  await act(async () => { nodeId = result.current.store.createThread()!; });
  return { result, nodeId };
}

describe('sending a message that mentions a page', () => {
  it('tells the agent what the page is and to read it with read_page, its notes within the budget, never its file', async () => {
    const { result, nodeId } = await thread();
    const wire = `summarize ${encodePageMentionToken('pg-ctx-c1')} for me`;
    await act(async () => {
      result.current.store.sendMessage(nodeId, wire, { displayText: wire, mentions: [{ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' }] });
    });
    await waitFor(() => expect(mockStreamMessage).toHaveBeenCalledTimes(1));
    const [, text, , options] = mockStreamMessage.mock.calls[0];
    expect(text).toMatch(/^The user referenced the following pages\./);
    expect(text).toContain('=== Referenced page: Launch review (pageId "pg-ctx-c1") ===');
    expect(text).toContain('Kind: HTML page · Path: reports/q4.html');
    expect(text).toContain('- Ship on Friday');
    expect(text).toContain('call read_page with pageId "pg-ctx-c1"');
    expect(text).not.toContain(LONG_NOTE);
    expect(text.length).toBeLessThan(PAGE_NOTES_INLINE_CHARS + 1_000);
    expect(text.endsWith('\n\n---\n\nsummarize @Launch review for me')).toBe(true);
    expect(text).not.toContain('@page:');
    expect(options.userMetadata.mentions).toEqual([{ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' }]);
    expect(options.displayText).toBe('summarize @Launch review for me');
  });

  it('shows the page by its title in the sent bubble, and resends with the page attached again', async () => {
    const { result, nodeId } = await thread();
    const wire = `see ${encodePageMentionToken('pg-ctx-c1')}`;
    await act(async () => {
      result.current.store.sendMessage(nodeId, wire, { displayText: wire, mentions: [{ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' }] });
    });
    await waitFor(() => expect(mockStreamMessage).toHaveBeenCalledTimes(1));
    expect(result.current.nodes[nodeId]!.messages.find((message) => message.role === 'user')).toMatchObject({
      text: 'see @Launch review', mentions: [{ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' }],
    });
    act(() => { mockStreamMessage.mock.calls[0][2].onDone?.(); });
    await act(async () => { await result.current.store.editAndResend(nodeId, 0, 'look again at @Launch review'); });
    await waitFor(() => expect(mockStreamMessage).toHaveBeenCalledTimes(2));
    const [, text, , options] = mockStreamMessage.mock.calls[1];
    expect(text).toContain('=== Referenced page: Launch review');
    expect(text.endsWith('look again at @Launch review')).toBe(true);
    expect(options.userMetadata.mentions).toEqual([{ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' }]);
  });
});
