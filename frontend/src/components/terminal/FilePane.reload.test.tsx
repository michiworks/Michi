import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

declare const require: (id: string) => unknown;

const H = vi.hoisted(() => {
  const ReactMod = require('react') as typeof import('react');
  return {
    fetchArtifactContent: vi.fn(),
    getElectron: vi.fn(),
    updatePaneItem: vi.fn(),
    ChatNodeStoreContext: ReactMod.createContext<unknown>({ getNode: () => undefined }),
  };
});

const { webcrypto } = require('node:crypto') as { webcrypto: Crypto };

vi.mock('../../services/api', () => ({ fetchArtifactContent: H.fetchArtifactContent, ArtifactReadError: class extends Error {} }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: H.getElectron }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({}) }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('../../state/chatStore', () => ({
  ChatNodeStoreContext: H.ChatNodeStoreContext,
  useChatStore: () => ({ focusedNodeId: null }),
  useChatProjects: () => ({ projects: [{ id: 'p1', name: 'P1', cwd: '/repo' }] }),
  useChatActions: () => ({
    focusPane: vi.fn(), setFocusedNodeId: vi.fn(), updatePaneItem: H.updatePaneItem,
    createChildChat: vi.fn(), addPendingComment: vi.fn(), setComposerDraft: vi.fn(),
  }),
}));
vi.mock('../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../state/prefs')>(),
  usePrefs: () => ({ prefs: { terminalPalette: 'dark' } }),
}));

import FilePane from './FilePane';
import { FileBar } from '../../test/fileBar';
import type { FilePaneItem } from '../../state/paneItems';

const ITEM: FilePaneItem = { id: 'pane:file:1', kind: 'file', projectId: 'p1', treeId: 't1', title: 'notes.md', createdAt: 1, filePath: '/repo/notes.md', viewMode: 'rendered' };

const answer = (content: string, modifiedAt: number) => ({ content, size: content.length, modifiedAt, extension: 'md' });

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  H.fetchArtifactContent.mockReset();
  H.getElectron.mockReset();
  H.getElectron.mockReturnValue(null);
  H.updatePaneItem.mockReset();
});

describe('FilePane while a read runs', () => {
  it('keeps the loaded content and its facts, busy, through a Reload until the new read lands in one commit', async () => {
    let finish!: (value: ReturnType<typeof answer>) => void;
    H.fetchArtifactContent
      .mockResolvedValueOnce(answer('# Version ONE', 1))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<><FileBar id={ITEM.id} /><FilePane item={ITEM} /></>);
    expect(await screen.findByText('# Version ONE')).toBeTruthy();
    const body = view.container.querySelector<HTMLElement>('[data-file-body]')!;
    expect(body.getAttribute('aria-busy')).toBeNull();
    const facts = () => screen.getByTestId('file-bar-facts').textContent;
    expect(facts()).toContain('1 line · 13 B');

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(H.fetchArtifactContent).toHaveBeenCalledTimes(2));
    // The click's commit: the old content and its facts stay, the region is busy, no Loading line.
    expect(screen.getByText('# Version ONE')).toBeTruthy();
    expect(body.getAttribute('aria-busy')).toBe('true');
    expect(facts()).toContain('1 line · 13 B');
    expect(view.container.querySelector('.ui-loading-note')).toBeNull();

    await act(async () => { finish(answer('# Version TWO', 2)); });
    expect(screen.getByText('# Version TWO')).toBeTruthy();
    expect(screen.queryByText('# Version ONE')).toBeNull();
    expect(body.getAttribute('aria-busy')).toBeNull();
  });

  it('fades the first read when the delayed label was visible', async () => {
    let finish!: (value: ReturnType<typeof answer>) => void;
    H.fetchArtifactContent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<FilePane item={{ ...ITEM, createdAt: Date.now() }} />);
    await screen.findByText('Loading notes.md…');
    await act(async () => finish(answer('# First', 1)));
    await screen.findByText('# First');
    expect(view.container.querySelector('[data-file-body]')?.classList.contains('pane-content-arrived')).toBe(true);
  });

  it('with nothing loaded yet shows the delayed note, not a busy region', async () => {
    H.fetchArtifactContent.mockImplementationOnce(() => new Promise(() => {}));
    const view = render(<><FileBar id={ITEM.id} /><FilePane item={ITEM} /></>);
    const body = view.container.querySelector<HTMLElement>('[data-file-body]')!;
    expect(body.getAttribute('aria-busy')).toBeNull();
    const note = view.container.querySelector<HTMLElement>('.ui-loading-note')!;
    expect(note).not.toBeNull();
    expect(note.hasAttribute('data-delayed')).toBe(true);
    // The bar names the file before it is read.
    expect(screen.getByTestId('file-bar-place').textContent).toBe('notes.md||/repo/notes.md');
    expect(screen.getByTestId('file-bar-facts').textContent).toBe('');
  });
});
