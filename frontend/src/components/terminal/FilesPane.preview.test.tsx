import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ArtifactEntry, Project } from '../../state/chatTypes';

const H = vi.hoisted(() => ({
  fetchArtifactContent: vi.fn(),
  getElectron: vi.fn(),
  project: null as unknown as Project,
}));

vi.mock('../../services/api', () => ({ fetchArtifactContent: H.fetchArtifactContent, ArtifactReadError: class extends Error {} }));
vi.mock('../../lib/electronBridge', () => ({ getElectron: H.getElectron }));
vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({}) }));
vi.mock('./useSideColumn', () => ({ useSideColumn: () => ({ columns: '1fr 200px', columnRef: { current: null }, handle: null }) }));
vi.mock('../MarkdownContent', () => ({ default: ({ text, className, style }: { text: string; className?: string; style?: React.CSSProperties }) => <div data-testid="markdown" className={className} style={style}>{text}</div> }));
vi.mock('../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../state/prefs')>(),
  usePrefs: () => ({ prefs: { terminalPalette: 'monokai' } }),
}));
vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({ focusedPane: null }),
  useChatProjects: () => ({ projects: [H.project] }),
  useChatActions: () => ({ focusPane: vi.fn(), setFocusedNodeId: vi.fn() }),
}));

import FilesPane from './FilesPane';

function artifact(overrides: Partial<ArtifactEntry>): ArtifactEntry {
  return { id: 'a1', name: 'shot', filePath: '.attachments/shot.png', type: 'image', source: 'user', createdAt: 1, updatedAt: 1, ...overrides };
}

function renderWith(artifacts: ArtifactEntry[]) {
  H.project = { id: 'p1', name: 'P', cwd: '/repo', chatIds: [], edges: [], createdAt: 1, trees: [], activeTreeId: null, artifacts };
  render(<FilesPane item={{ id: 'pane:files:1', kind: 'files', projectId: 'p1', title: 'Files', createdAt: 1 } as never} />);
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  H.fetchArtifactContent.mockReset();
  H.getElectron.mockReset();
  H.getElectron.mockReturnValue(undefined);
});

describe('FilesPane preview in a browser session', () => {
  it('shows an image artifact as an image', async () => {
    vi.stubGlobal('Image', class {
      naturalWidth = 192;
      naturalHeight = 128;
      async decode() {}
    });
    H.fetchArtifactContent.mockResolvedValue({
      content: 'data:image/png;base64,iVBORw0KGgo=', imageMime: 'image/png', path: '.attachments/shot.png',
      basename: 'shot.png', extension: 'png', size: 8, modifiedAt: 1,
    });
    renderWith([artifact({})]);
    fireEvent.click(screen.getByRole('button', { name: 'shot' }));
    const image = await screen.findByRole('img', { name: 'shot' });
    expect(image.getAttribute('width')).toBe('192');
    expect(image.getAttribute('height')).toBe('128');
    expect(image.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(H.fetchArtifactContent).toHaveBeenCalledWith('p1', '/repo/.attachments/shot.png', true);
  });

  it('reads a reference outside the workspace through the backend preview', async () => {
    H.fetchArtifactContent.mockResolvedValue({
      content: '# Notes', path: '/Users/me/notes.md', basename: 'notes.md', extension: 'md', size: 7, modifiedAt: 1,
    });
    renderWith([artifact({ name: 'notes', filePath: '/Users/me/notes.md', type: 'doc', kind: 'reference' })]);
    fireEvent.click(screen.getByRole('button', { name: 'notes' }));
    expect(await screen.findByText('# Notes')).toBeTruthy();
    expect(H.fetchArtifactContent).toHaveBeenCalledWith('p1', '/Users/me/notes.md', true);
    // Rendered as a File pane renders it.
    expect(screen.getByTestId('markdown').closest('.file-markdown')).not.toBeNull();
  });
  it('resets scroll only when a different file is displayed', async () => {
    H.getElectron.mockReturnValue({ listDirectory: async () => ['a.txt', 'b.txt'].map(name => ({ name, path: `/repo/${name}`, kind: 'file' })) });
    let finish!: (result: unknown) => void;
    const text = (content: string) => ({ content, extension: 'txt', size: content.length, modifiedAt: 1 });
    H.fetchArtifactContent.mockResolvedValueOnce(text('first')).mockResolvedValueOnce(text('updated'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderWith([]);
    const a = await screen.findByRole('button', { name: 'a.txt' });
    fireEvent.click(a);
    await screen.findByText('first');
    const body = () => document.querySelector<HTMLElement>('[data-files-preview]')!;
    body().scrollTop = 250;
    fireEvent.click(a);
    await screen.findByText('updated');
    expect(body().scrollTop).toBe(250);
    fireEvent.click(screen.getByRole('button', { name: 'b.txt' }));
    expect(body().scrollTop).toBe(250);
    await act(async () => finish(text('second')));
    expect(body().scrollTop).toBe(0);
  });

  it('keeps the last preview on screen, busy, while another file is read, then swaps in one commit; the first pick waits silently', async () => {
    const openPath = vi.fn();
    H.getElectron.mockReturnValue({ openPath });
    let finish!: (value: unknown) => void;
    H.fetchArtifactContent
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ content: '# Notes', path: '/Users/me/notes.md', basename: 'notes.md', extension: 'md', size: 7, modifiedAt: 1 })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderWith([
      artifact({ id: 'a-slow', name: 'slow', filePath: '/Users/me/slow.md', type: 'doc', kind: 'reference' }),
      artifact({ id: 'a-notes', name: 'notes', filePath: '/Users/me/notes.md', type: 'doc', kind: 'reference' }),
      artifact({ id: 'a-plan', name: 'plan', filePath: '/Users/me/plan.md', type: 'doc', kind: 'reference' }),
    ]);
    const body = () => document.querySelector<HTMLElement>('[data-files-preview]')!;
    // The first pick has nothing to hold: the note's box, silent until the delay, and no busy mark.
    fireEvent.click(screen.getByRole('button', { name: 'slow' }));
    expect(body().querySelector('.ui-loading-note')?.hasAttribute('data-delayed')).toBe(true);
    expect(body().getAttribute('aria-busy')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'notes' }));
    expect(await screen.findByText('# Notes')).toBeTruthy();
    expect(body().getAttribute('aria-busy')).toBeNull();

    // The header, actions and body stay with the displayed file until the next read finishes.
    fireEvent.click(screen.getByRole('button', { name: 'plan' }));
    await act(async () => {});
    expect(screen.getByText('# Notes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for notes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open externally' }));
    await waitFor(() => expect(openPath).toHaveBeenLastCalledWith('/Users/me/notes.md'));
    expect(screen.getAllByTitle('/Users/me/notes.md')[0].textContent).toBe('notes');
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(screen.getByText('# Notes').closest('pre')).not.toBeNull();
    expect(body().getAttribute('aria-busy')).toBe('true');
    expect(body().querySelector('.ui-loading-note')).toBeNull();

    await act(async () => { finish({ content: '# Plan', path: '/Users/me/plan.md', basename: 'plan.md', extension: 'md', size: 6, modifiedAt: 1 }); });
    expect(screen.getAllByTitle('/Users/me/plan.md')[0].textContent).toBe('plan');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for plan' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open externally' }));
    await waitFor(() => expect(openPath).toHaveBeenLastCalledWith('/Users/me/plan.md'));
    expect(screen.getByText('# Plan').closest('pre')).toBeNull();
    expect(screen.queryByText('# Notes')).toBeNull();
    expect(body().getAttribute('aria-busy')).toBeNull();
  });
});

describe('FilesPane filter', () => {
  it('is the shared search field, so keyboard focus shows its ring', () => {
    renderWith([]);
    const input = screen.getByRole('textbox', { name: 'Filter files' });
    expect(input.closest('label')?.className).toBe('ui-search ui-search--compact');
    expect(input.getAttribute('style')).toBeNull();
  });
});

it('opens HTML as an isolated page and can switch to its source', async () => {
  H.fetchArtifactContent.mockResolvedValue({ content: '<h1>Report</h1>', extension: 'html', size: 15, modifiedAt: 1 });
  renderWith([artifact({ name: 'report', filePath: 'report.html', type: 'file' })]);
  fireEvent.click(screen.getByRole('button', { name: 'report' }));
  const frame = await screen.findByTitle('report');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(screen.getByText('<h1>Report</h1>').closest('pre')).not.toBeNull();
});
