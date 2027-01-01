import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

declare const require: (id: string) => unknown;

const H = vi.hoisted(() => {
  const ReactMod = require('react') as typeof import('react');
  return {
    fetchArtifactContent: vi.fn(),
    updatePaneItem: vi.fn(),
    hold: (_held: boolean) => {},
    ChatNodeStoreContext: ReactMod.createContext<unknown>({ getNode: () => undefined }),
  };
});

const { webcrypto } = require('node:crypto') as { webcrypto: Crypto };

vi.mock('../../services/api', () => ({ fetchArtifactContent: H.fetchArtifactContent, ArtifactReadError: class extends Error { status = 404; } }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => null }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({}) }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));
vi.mock('../SelectionActions', () => ({ default: ({ onHoldChange }: { onHoldChange: (held: boolean) => void }) => { H.hold = onHoldChange; return null; } }));
vi.mock('../../state/chatStore', () => {
  const actions = {
    focusPane: vi.fn(), updatePaneItem: (...args: unknown[]) => H.updatePaneItem(...args), createChildChat: vi.fn(), addPendingComment: vi.fn(),
  };
  const projects = [{ id: 'p1', name: 'P1', cwd: '/repo' }];
  return {
    ChatNodeStoreContext: H.ChatNodeStoreContext,
    useChatStore: () => ({ focusedPane: null }),
    useChatProjects: () => ({ projects }),
    useChatActions: () => actions,
  };
});
vi.mock('../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../state/prefs')>(),
  usePrefs: () => ({ prefs: { terminalPalette: 'dark' } }),
}));

import FilePane from './FilePane';
import { FileBar } from '../../test/fileBar';
import type { FilePaneItem } from '../../state/paneItems';

const ITEM: FilePaneItem = { id: 'pane:file:1', kind: 'file', projectId: 'p1', treeId: 't1', title: 'notes.md', createdAt: 1, filePath: 'docs/notes.md', viewMode: 'rendered' };
const file = (content: string, modifiedAt = 1) => ({ content, size: content.length, modifiedAt, extension: 'md' });

/** The store's part: the pane's item takes the patches the pane and the disk watch give it. */
function Pane({ open = true }: { open?: boolean }) {
  const [item, setItem] = useState(ITEM);
  H.updatePaneItem.mockImplementation((_id: string, patch: Partial<FilePaneItem>) => setItem((now) => ({ ...now, ...patch })));
  return <><FileBar id={ITEM.id} />{open && <FilePane item={item} />}</>;
}
/** What the disk watch does when the file changes or goes (chatStore markArtifactPanes). */
const onDisk = (diskState: 'changed' | 'removed') => act(async () => { H.updatePaneItem(ITEM.id, { diskState }); });
const notice = () => screen.getByTestId('file-bar').dataset.notice;
const shown = () => screen.queryByTestId('markdown')?.textContent;

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  H.fetchArtifactContent.mockReset().mockResolvedValue(file('one'));
  H.updatePaneItem.mockReset();
});

async function openPane() {
  const view = render(<Pane />);
  await waitFor(() => expect(shown()).toBe('one'));
  return view;
}

describe('a file that changes on disk while it is open', () => {
  it('is read again by itself and says so for a moment', async () => {
    await openPane();
    expect(notice()).toBeUndefined();
    H.fetchArtifactContent.mockResolvedValue(file('two', 2));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await onDisk('changed');
      await vi.waitFor(() => expect(shown()).toBe('two'));
      expect(notice()).toBe('updated');
      await act(async () => { vi.advanceTimersByTime(2800); });
      expect(notice()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing when the new save holds the same text', async () => {
    await openPane();
    H.fetchArtifactContent.mockResolvedValue(file('one', 2));
    await onDisk('changed');
    await waitFor(() => expect(H.fetchArtifactContent).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(notice()).toBeUndefined();
  });

  it('waits while a passage is being answered, then shows the new text when that ends', async () => {
    await openPane();
    H.fetchArtifactContent.mockResolvedValue(file('two', 2));
    act(() => H.hold(true));
    await onDisk('changed');
    expect(notice()).toBe('waiting');
    expect(shown()).toBe('one');
    expect(H.fetchArtifactContent).toHaveBeenCalledTimes(1);
    act(() => H.hold(false));
    await waitFor(() => expect(shown()).toBe('two'));
    expect(notice()).toBe('updated');
  });

  it('shows the new text at once when asked while it waits', async () => {
    await openPane();
    H.fetchArtifactContent.mockResolvedValue(file('two', 2));
    act(() => H.hold(true));
    await onDisk('changed');
    fireEvent.click(screen.getByRole('button', { name: /Updated · Reload/ }));
    await waitFor(() => expect(shown()).toBe('two'));
    expect(notice()).toBe('updated');
  });

  it('reads once more when it changes again during the read', async () => {
    await openPane();
    let finish!: (value: ReturnType<typeof file>) => void;
    H.fetchArtifactContent.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(file('three', 3));
    await onDisk('changed');
    await waitFor(() => expect(H.fetchArtifactContent).toHaveBeenCalledTimes(2));
    await onDisk('changed');
    expect(H.fetchArtifactContent).toHaveBeenCalledTimes(2);
    await act(async () => { finish(file('two', 2)); });
    await waitFor(() => expect(shown()).toBe('three'));
    expect(H.fetchArtifactContent).toHaveBeenCalledTimes(3);
  });

  it('keeps what is on screen when the new version cannot be read, and offers Reload', async () => {
    await openPane();
    H.fetchArtifactContent.mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(file('two', 2));
    await onDisk('changed');
    await waitFor(() => expect(notice()).toBe('waiting'));
    expect(shown()).toBe('one');
    fireEvent.click(screen.getByRole('button', { name: /Updated · Reload/ }));
    await waitFor(() => expect(shown()).toBe('two'));
    expect(notice()).toBe('updated');
  });
});

describe('a file that is deleted while it is open', () => {
  it('stays on screen, marked, and comes back with the file', async () => {
    await openPane();
    await onDisk('removed');
    expect(notice()).toBe('removed');
    expect(screen.getByText('Deleted')).toBeTruthy();
    expect(shown()).toBe('one');
    H.fetchArtifactContent.mockResolvedValue(file('two', 2));
    await onDisk('changed');
    await waitFor(() => expect(shown()).toBe('two'));
    expect(notice()).toBe('updated');
  });
});

describe('a file that cannot be read', () => {
  it('says which one and where, retries on a press, and by itself once the file is there', async () => {
    const { ArtifactReadError } = await import('../../services/api') as unknown as { ArtifactReadError: new (message: string) => Error };
    H.fetchArtifactContent.mockRejectedValue(new ArtifactReadError('gone'));
    render(<Pane />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t find notes.md');
    expect(alert.textContent).toContain('docs');
    // Nothing to switch between, and nothing to find in.
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Find' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(H.fetchArtifactContent).toHaveBeenCalledTimes(2));
    await screen.findByRole('alert');
    H.fetchArtifactContent.mockResolvedValue(file('one'));
    await onDisk('changed');
    await waitFor(() => expect(shown()).toBe('one'));
  });
});

it('takes its bar with it when it closes', async () => {
  const view = await openPane();
  expect(screen.getByTestId('file-bar-place').textContent).toBe('notes.md|docs|docs/notes.md');
  view.rerender(<Pane open={false} />);
  expect(screen.queryByTestId('file-bar')).toBeNull();
});
