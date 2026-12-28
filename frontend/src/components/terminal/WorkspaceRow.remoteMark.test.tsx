/**
 * A remote workspace's sidebar row marks it with a faint cloud right after
 * its name (owner 2026-12-14 B1, cloud 2026-12-15), not a REMOTE text tag; the machine is in
 * the glyph's tip and in the row's name. A local workspace has no mark.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react';
import WorkspaceRow from './WorkspaceRow';
import { ChatProvider } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import { setKnownBackendConnections } from '../../config/backendConnections';
import type { Project } from '../../state/chatTypes';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

const ACTIONS = new Proxy({}, { get: () => vi.fn() }) as never;

function project(name: string, backendConnectionId?: string): Project {
  return {
    id: 'p1', name, cwd: '~/x', chatIds: [], edges: [], trees: [],
    activeTreeId: null as never, createdAt: 0, backendConnectionId,
  };
}

function mount(p: Project) {
  return render(
    <PrefsProvider>
      <ChatProvider>
        <WorkspaceRow
          project={p}
          workspaceExpanded={false}
          activeProjectId={p.id}
          activeTreeId={null as never}
          focusedNodeId={null}
          isThreadExpanded={() => false}
          isBranchExpanded={() => false}
          isBranchSelected={() => false}
          isNodeAlive={() => true}
          sortedTrees={[]}
          edges={[]}
          actions={ACTIONS}
        />
      </ChatProvider>
    </PrefsProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  setKnownBackendConnections([{ id: 'c1', name: 'devbox', transport: 'ssh', apiUrl: '', sshHost: 'dev-host', hasToken: false, createdAt: 0, updatedAt: 0 }]);
});

afterEach(() => {
  cleanup();
  setKnownBackendConnections([]);
  vi.useRealTimers();
});

describe('WorkspaceRow remote mark', () => {
  it('a remote workspace shows the cloud right after its name, with the machine in its tip and the row name', async () => {
    vi.useFakeTimers();
    mount(project('Gmail Archive', 'c1'));
    const row = screen.getByRole('button', { name: 'Gmail Archive, Remote · devbox' });
    expect(row.textContent).not.toContain('REMOTE');
    const mark = screen.getByTestId('workspace-remote-mark');
    expect(screen.getByText('Gmail Archive').nextElementSibling).toBe(mark);
    fireEvent.mouseEnter(mark);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(screen.getByText('Remote · devbox')).toBeTruthy();
  });

  it('a local workspace has no mark and its row is named by its name alone', () => {
    mount(project('Project Config'));
    expect(screen.getByRole('button', { name: 'Project Config' })).toBeTruthy();
    expect(screen.queryByTestId('workspace-remote-mark')).toBeNull();
  });
});
