import { describe, expect, it, vi } from 'vitest';
import type { ArtifactEntry } from '../../../state/chatTypes';
import { openArtifact, planArtifactOpen } from './artifactOpen';

function artifact(overrides: Partial<ArtifactEntry>): ArtifactEntry {
  return { id: 'a1', name: 'a', filePath: 'notes.md', source: 'user', createdAt: 1, updatedAt: 1, ...overrides };
}

const local = { id: 'p1', cwd: '/cwd' };
const remote = { id: 'p1', cwd: '/cwd', backendConnectionId: 'remote-1' };
const desktop = { project: local, missing: false, hasDesktop: true };

describe('planArtifactOpen', () => {
  it.each<[string, Partial<ArtifactEntry>, ReturnType<typeof planArtifactOpen>]>([
    ['a link opens its URL', { type: 'link', filePath: '', url: 'https://example.com' }, { kind: 'url', url: 'https://example.com' }],
    ['an embedded doc opens in a pane', { type: 'doc', filePath: '.artifacts/brief.md' },
      { kind: 'pane', path: '.artifacts/brief.md', external: '/cwd/.artifacts/brief.md', confirmLarge: false }],
    ['a legacy row without a type is a doc by its path', { filePath: 'notes.md' },
      { kind: 'pane', path: 'notes.md', external: '/cwd/notes.md', confirmLarge: false }],
    ['the stored type wins over the path', { type: 'doc', filePath: 'README' },
      { kind: 'pane', path: 'README', external: '/cwd/README', confirmLarge: false }],
    ['a symlink doc opens at its absolute path', { type: 'doc', kind: 'symlink', filePath: '.artifacts/x.md' },
      { kind: 'pane', path: '/cwd/.artifacts/x.md', external: '/cwd/.artifacts/x.md', confirmLarge: true }],
    ['a POSIX reference doc opens as stored', { type: 'doc', kind: 'reference', filePath: '/Users/me/a.md' },
      { kind: 'pane', path: '/Users/me/a.md', external: '/Users/me/a.md', confirmLarge: true }],
    ['a Windows reference doc opens as stored', { type: 'doc', kind: 'reference', filePath: 'C:\\Users\\me\\a.md' },
      { kind: 'pane', path: 'C:\\Users\\me\\a.md', external: 'C:\\Users\\me\\a.md', confirmLarge: true }],
    ['a UNC reference doc opens as stored', { type: 'doc', kind: 'reference', filePath: '\\\\srv\\share\\a.md' },
      { kind: 'pane', path: '\\\\srv\\share\\a.md', external: '\\\\srv\\share\\a.md', confirmLarge: true }],
    ['a reference image opens in a pane', { type: 'image', kind: 'reference', filePath: '/Users/me/a.png' },
      { kind: 'pane', path: '/Users/me/a.png', external: '/Users/me/a.png', confirmLarge: true }],
    ['an embedded image opens in the lightbox', { type: 'image', filePath: '.attachments/shot.png' }, { kind: 'lightbox', workspaceId: 'p1' }],
    ['an image without a preview format opens on its host', { type: 'image', filePath: '.attachments/shot.heic' }, { kind: 'os', path: '/cwd/.attachments/shot.heic' }],
    ['an HTML file opens in the drawer preview', { type: 'file', filePath: 'mocks/a.html' }, { kind: 'web-preview' }],
    ['a PDF opens in a pane', { type: 'file', filePath: 'out/report.pdf' }, { kind: 'pane', path: 'out/report.pdf', external: '/cwd/out/report.pdf', confirmLarge: false }],
  ])('%s', (_name, overrides, expected) => {
    expect(planArtifactOpen(artifact(overrides), desktop)).toEqual(expected);
  });

  it('opens the missing note for a file that is gone', () => {
    expect(planArtifactOpen(artifact({ type: 'file', filePath: 'mocks/a.html' }), { ...desktop, missing: true })).toEqual({ kind: 'missing' });
  });

  it('opens a reference doc in a pane without the desktop app', () => {
    expect(planArtifactOpen(artifact({ type: 'doc', kind: 'reference', filePath: '/Users/me/a.md' }), { ...desktop, hasDesktop: false }))
      .toEqual({ kind: 'pane', path: '/Users/me/a.md', external: '/Users/me/a.md', confirmLarge: true });
  });

  it('reads a remote workspace\'s symlink doc on its host', () => {
    expect(planArtifactOpen(artifact({ type: 'doc', kind: 'symlink', filePath: '.artifacts/x.md' }), { ...desktop, project: remote }))
      .toEqual({ kind: 'pane', path: '.artifacts/x.md', external: null, confirmLarge: true });
  });

  it.each([
    ['without the desktop app', { ...desktop, hasDesktop: false }],
    ['in a remote workspace', { ...desktop, project: remote }],
  ])('sends a reference file to its desktop host %s', (_name, context) => {
    expect(planArtifactOpen(artifact({ type: 'file', kind: 'reference', filePath: '/Users/me/a.zip' }), context))
      .toEqual({ kind: 'unavailable', message: 'Open this reference on its desktop host' });
  });
});

// docs/features/unified-pages.md: on a backend that keeps Artifacts as pages, an Artifact with a page opens as it.
describe('planArtifactOpen with unified pages', () => {
  const pages = { ...desktop, unifiedPages: true };

  it.each<[string, Partial<ArtifactEntry>]>([
    ['an embedded doc', { type: 'doc', filePath: '.artifacts/brief.md' }],
    ['an HTML file', { type: 'file', filePath: 'mocks/a.html' }],
    ['an image', { type: 'image', filePath: '.attachments/shot.png' }],
    ['a PDF', { type: 'file', filePath: 'out/report.pdf' }],
    ['a link', { type: 'link', filePath: '', url: 'https://example.com' }],
  ])('opens %s as its page', (_name, overrides) => {
    expect(planArtifactOpen(artifact({ ...overrides, pageId: 'pg-ctx-a1' }), pages))
      .toEqual({ kind: 'page', pageId: 'pg-ctx-a1', workspaceId: 'p1', backendConnectionId: 'local' });
  });

  it('opens the page on the workspace\'s own backend, and even when its file is gone', () => {
    expect(planArtifactOpen(artifact({ type: 'doc', pageId: 'pg-ctx-a1' }), { ...pages, project: remote, missing: true }))
      .toEqual({ kind: 'page', pageId: 'pg-ctx-a1', workspaceId: 'p1', backendConnectionId: 'remote-1' });
  });

  it('keeps today\'s plans without the capability, without a page, or for a file outside the workspace', () => {
    const html = artifact({ type: 'file', filePath: 'mocks/a.html', pageId: 'pg-ctx-a1' });
    expect(planArtifactOpen(html, desktop)).toEqual({ kind: 'web-preview' });
    expect(planArtifactOpen(artifact({ type: 'file', filePath: 'mocks/a.html' }), pages)).toEqual({ kind: 'web-preview' });
    expect(planArtifactOpen(artifact({ type: 'doc', kind: 'symlink', filePath: '.artifacts/x.md', pageId: 'pg-ctx-a1' }), pages))
      .toEqual({ kind: 'pane', path: '/cwd/.artifacts/x.md', external: '/cwd/.artifacts/x.md', confirmLarge: true });
    expect(planArtifactOpen(artifact({ type: 'image', kind: 'reference', filePath: '/Users/me/a.png', pageId: 'pg-ctx-a1' }), pages))
      .toEqual({ kind: 'pane', path: '/Users/me/a.png', external: '/Users/me/a.png', confirmLarge: true });
  });
});

describe('openArtifact with unified pages', () => {
  const handlers = () => ({
    openArtifactPane: vi.fn(async () => 'pane'),
    onLightbox: vi.fn(),
    onPreview: vi.fn(),
    onError: vi.fn(),
    onOpened: vi.fn(),
  });

  it('opens the Artifact\'s page in a Page pane, titled by its name', async () => {
    const context = { ...handlers(), project: local, unifiedPages: true, openPagePane: vi.fn(() => 'page-pane') };
    await openArtifact(artifact({ name: 'landing', type: 'file', filePath: 'mocks/a.html', pageId: 'pg-ctx-a1' }), context);
    expect(context.openPagePane).toHaveBeenCalledWith({ pageId: 'pg-ctx-a1', workspaceId: 'p1', backendConnectionId: 'local', title: 'landing' });
    expect(context.onOpened).toHaveBeenCalledTimes(1);
    expect(context.onPreview).not.toHaveBeenCalled();
  });

  it('reports a Page pane that cannot open', async () => {
    const context = { ...handlers(), project: local, unifiedPages: true, openPagePane: vi.fn(() => { throw new Error('No active workspace for the Page pane'); }) };
    await openArtifact(artifact({ type: 'doc', pageId: 'pg-ctx-a1' }), context);
    expect(context.onError).toHaveBeenCalledWith('No active workspace for the Page pane');
    expect(context.onOpened).not.toHaveBeenCalled();
  });

  it('opens as before where the list offers no Page pane', async () => {
    const context = { ...handlers(), project: local, unifiedPages: true };
    await openArtifact(artifact({ type: 'file', filePath: 'mocks/a.html', pageId: 'pg-ctx-a1' }), context);
    expect(context.onPreview).toHaveBeenCalledTimes(1);
  });
});
