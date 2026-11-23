import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewWorkspaceDialog from './NewWorkspaceDialog';
import { setKnownBackendConnections } from '../config/backendConnections';

let mockElectron: {
  chooseFolder: () => Promise<{ canceled: boolean; path?: string; name?: string }>;
} | null = null;

vi.mock('../lib/electronBridge', () => ({
  getElectron: () => mockElectron,
}));

vi.mock('../services/api', () => ({
  listBackendConnections: vi.fn().mockResolvedValue([]),
}));

const connectRemoteDesktop = vi.hoisted(() => vi.fn());
vi.mock('../services/api/backendConnections', () => ({ connectRemoteDesktop }));

/** Picks a machine from the machine row's menu. */
function pickMachine(label: string) {
  fireEvent.click(screen.getByRole('button', { name: /^machine / }));
  fireEvent.click(screen.getByText(label, { selector: '[role^="menuitem"]' }));
}

function renderDialog(overrides: Partial<React.ComponentProps<typeof NewWorkspaceDialog>> = {}) {
  const props: React.ComponentProps<typeof NewWorkspaceDialog> = {
    open: true,
    onClose: vi.fn(),
    onCreate: vi.fn(),
    ...overrides,
  };
  const view = render(<NewWorkspaceDialog {...props} />);
  return { ...props, rerender: (next: Partial<typeof props>) => view.rerender(<NewWorkspaceDialog {...props} {...next} />) };
}

describe('NewWorkspaceDialog closing', () => {
  afterEach(() => setKnownBackendConnections([]));

  it('drops a remote connection that finishes after the dialog closed', async () => {
    let finish!: (value: unknown) => void;
    connectRemoteDesktop.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const dialog = renderDialog();
    pickMachine('Connect SSH…');
    fireEvent.change(screen.getByLabelText('Remote SSH host'), { target: { value: 'dev-box' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(connectRemoteDesktop).toHaveBeenCalledTimes(1);

    // Closed mid-connect; the fading dialog still holds the form when it lands.
    dialog.rerender({ open: false });
    await act(async () => {
      finish({
        kind: 'connected', home: '/home/dev', runtimes: ['kiro'], runtimeWarnings: [],
        connection: { id: 'remote-9', name: 'dev-box', transport: 'ssh', apiUrl: 'http://127.0.0.1:1/api', hasToken: true, createdAt: 1, updatedAt: 1 },
      });
    });

    dialog.rerender({ open: true });
    expect(screen.getByRole('button', { name: 'machine This computer' })).toBeTruthy();
    expect(screen.queryByPlaceholderText('/home/you/project')).toBeNull();
  });
});

describe('NewWorkspaceDialog multi-folder', () => {
  afterEach(() => {
    mockElectron = null;
    setKnownBackendConnections([]);
    delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });

  it('rejects nested folders with an error message', async () => {
    let callCount = 0;
    mockElectron = {
      chooseFolder: vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount === 1) return { canceled: false, path: '/a', name: 'a' };
        return { canceled: false, path: '/a/sub', name: 'sub' };
      }),
    };
    renderDialog();

    await act(async () => {
      fireEvent.click(screen.getByText(/Add folders the agent can read and edit/i));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'add folder' }));
    });

    expect(screen.getByRole('alert').textContent).toMatch(/overlaps with an existing folder/i);
    // Second folder should NOT be added
    expect(screen.queryByText('sub')).toBeNull();
  });

  it('rejects a nested Windows folder and names the workspace after its folder', async () => {
    let callCount = 0;
    mockElectron = {
      chooseFolder: vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount === 1) return { canceled: false, path: 'C:\\Users\\me\\proj', name: 'proj' };
        return { canceled: false, path: 'C:\\Users\\me\\proj\\sub', name: 'sub' };
      }),
    };
    const props = renderDialog();

    await act(async () => {
      fireEvent.click(screen.getByText(/Add folders the agent can read and edit/i));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'add folder' }));
    });

    expect(screen.getByText(/overlaps with an existing folder/i)).toBeTruthy();
    expect(screen.queryByText('sub')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));
    expect(props.onCreate).toHaveBeenCalledWith('proj', 'C:\\Users\\me\\proj', [expect.objectContaining({ path: 'C:\\Users\\me\\proj' })]);
  });

  it('allows removing a non-primary folder', async () => {
    let callCount = 0;
    mockElectron = {
      chooseFolder: vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount === 1) return { canceled: false, path: '/a/first', name: 'first' };
        return { canceled: false, path: '/b/second', name: 'second' };
      }),
    };
    renderDialog();

    await act(async () => {
      fireEvent.click(screen.getByText(/Add folders the agent can read and edit/i));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'add folder' }));
    });

    expect(screen.getByText('second')).toBeTruthy();

    // Both folders have a × remove button
    const removeButtons = screen.getAllByTitle('Remove folder');
    removeButtons[1].focus();
    fireEvent.click(removeButtons[1]);

    expect(screen.queryByText('second')).toBeNull();
    expect(screen.getByText('first')).toBeTruthy();
    // The pressed × left with its row; the one before it takes the focus.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove folder' }));
  });

  it('lets the keyboard reach a folder\'s set cwd and remove, with no pointer over the row', async () => {
    let callCount = 0;
    mockElectron = {
      chooseFolder: vi.fn().mockImplementation(async () => {
        callCount++;
        return callCount === 1 ? { canceled: false, path: '/a/first', name: 'first' } : { canceled: false, path: '/b/second', name: 'second' };
      }),
    };
    renderDialog();
    await act(async () => {
      fireEvent.click(screen.getByText(/Add folders the agent can read and edit/i));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'add folder' }));
    });
    // Never hovered: set cwd is in the document, revealed by focus; × always shows.
    const setCwd = screen.getByRole('button', { name: 'set cwd' });
    const remove = screen.getAllByRole('button', { name: 'Remove folder' })[1];
    expect(setCwd.classList.contains('t-reveal')).toBe(true);
    expect(remove.classList.contains('t-reveal')).toBe(false);
    expect(setCwd.closest('.t-reveal-host')).toBe(remove.closest('.t-reveal-host'));
    fireEvent.click(setCwd);
    expect(screen.getByText('second').closest('.t-reveal-host')?.textContent).toContain('cwd');
    // The name follows the folder the agent starts in.
    expect(screen.getByPlaceholderText('second')).toBeTruthy();
  });

  it('creates without folders when none are added', () => {
    const props = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));
    expect(props.onCreate).toHaveBeenCalledWith(undefined, undefined, undefined);
  });

  it('creates a workspace against a remote backend path', async () => {
    setKnownBackendConnections([{
      id: 'remote-1',
      name: 'Build server',
      transport: 'direct',
      apiUrl: 'https://build.example.com/api',
      hasToken: true,
      createdAt: 1,
      updatedAt: 1,
    }]);
    const props = renderDialog();
    pickMachine('Build server');
    fireEvent.change(screen.getByPlaceholderText('/home/you/project'), { target: { value: '/srv/project' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));
    expect(props.onCreate).toHaveBeenCalledWith(
      'project',
      '/srv/project',
      [expect.objectContaining({ path: '/srv/project' })],
      'remote-1',
    );
  });

  it('shows browser fallback notice when using showDirectoryPicker', async () => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn().mockResolvedValue({ name: 'browser-project' }),
    });
    renderDialog();

    await act(async () => {
      fireEvent.click(screen.getByText(/Add folders the agent can read and edit/i));
    });

    expect(screen.getByRole('status').textContent).toContain('cannot link absolute local folders');
  });
});
