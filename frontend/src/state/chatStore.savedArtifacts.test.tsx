/**
 * Unified pages (docs/features/unified-pages.md): trashing a saved page deletes
 * its Artifact and restoring it registers the Artifact again on the backend;
 * the store applies both to its workspace, so @ and the Artifacts list follow.
 */
import React from 'react';
import { vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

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

import { ChatProvider, useChatStore } from './chatStore';
import { PrefsProvider } from './prefs';
import { notifySavedArtifactChanges } from './pages/savedArtifactChanges';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

function wrapper({ children }: { children: React.ReactNode }) {
  return <PrefsProvider><ChatProvider>{children}</ChatProvider></PrefsProvider>;
}

beforeEach(() => { localStorage.clear(); });

describe('Artifacts a page trash or restore changed', () => {
  it('adds a restored Artifact with its page and pin, drops a trashed one, and leaves other connections alone', async () => {
    const { result } = renderHook(() => useChatStore(), { wrapper });
    await act(async () => { await result.current.createProject('pages'); });
    const projectId = result.current.activeProject!.id;
    const row = { id: 'ctx-r', workspace_id: projectId, name: 'release-notes', file_path: '.contexts/release.md', type: 'doc', kind: 'embedded',
      source: 'agent', page_id: 'pg-ctx-ctx-r', pinned_at: 42, created_at: 1, updated_at: 2 };

    act(() => { notifySavedArtifactChanges({ backendConnectionId: 'other-host', rows: [row], removedIds: [] }); });
    expect(result.current.activeProject!.artifacts ?? []).toHaveLength(0);

    act(() => { notifySavedArtifactChanges({ backendConnectionId: 'local', rows: [row], removedIds: [] }); });
    const restored = result.current.activeProject!.artifacts!.find((artifact) => artifact.id === 'ctx-r');
    expect(restored).toMatchObject({ name: 'release-notes', filePath: '.contexts/release.md', pageId: 'pg-ctx-ctx-r', pinnedAt: 42 });

    act(() => { notifySavedArtifactChanges({ backendConnectionId: 'local', rows: [], removedIds: ['ctx-r'] }); });
    expect(result.current.activeProject!.artifacts!.find((artifact) => artifact.id === 'ctx-r')).toBeUndefined();
  });
});
