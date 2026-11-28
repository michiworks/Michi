import { describe, expect, it } from 'vitest';
import { isPaneItem, normalizeBrowserUrl, pagePaneId, reviewPaneSource, reviewPaneSourceKey, type ReviewPaneItem } from './paneItems';
import { boundReviewPaneId } from './boundReviewPanes';

describe('pane items', () => {
  it('accepts only complete serializable descriptors', () => {
    expect(isPaneItem({
      id: 'pane:launcher:1', kind: 'launcher', projectId: 'p1', treeId: 't1', title: 'New pane', createdAt: 1,
      anchorNodeId: 'n1',
    })).toBe(true);
    expect(isPaneItem({
      id: 'pane:files:1', kind: 'files', projectId: 'p1', treeId: 't1', title: 'Files', createdAt: 1,
    })).toBe(true);
    expect(isPaneItem({
      id: 'pane:review:1', kind: 'review', projectId: 'p1', treeId: 't1', title: 'Review', createdAt: 1,
    })).toBe(true);
    expect(isPaneItem({
      id: 'pane:file:1', kind: 'file', projectId: 'p1', treeId: 't1', title: 'a.md', createdAt: 1,
      filePath: 'a.md', viewMode: 'rendered',
    })).toBe(true);
    expect(isPaneItem({ id: 'pane:terminal:1', kind: 'terminal', projectId: 'p1', treeId: 't1', title: 'Terminal', createdAt: 1 })).toBe(false);
    const terminal = { id: 'pane:terminal:1', kind: 'terminal', projectId: 'p1', treeId: null, title: 'Terminal', createdAt: 1, surfaceId: 's1', cwd: '/w' };
    expect(isPaneItem(terminal)).toBe(true);
    expect(isPaneItem({ ...terminal, transport: 'backend', backendConnectionId: 'box' })).toBe(true);
    expect(isPaneItem({ ...terminal, transport: 'ssh' })).toBe(false);
    expect(isPaneItem({ ...terminal, transport: 'backend', backendConnectionId: 7 })).toBe(false);
    expect(isPaneItem({ id: 'pane:launcher:1', kind: 'launcher', projectId: 'p1', treeId: 't1', title: 'New pane', createdAt: 1, anchorNodeId: 42 })).toBe(false);
    expect(isPaneItem({ id: 'pane:file:1', kind: 'unknown', projectId: 'p1', treeId: 't1', title: '', createdAt: 1 })).toBe(false);
  });

  it('normalizes host-like input and rejects privileged protocols', () => {
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com/');
    expect(normalizeBrowserUrl('http://localhost:3000/a')).toBe('http://localhost:3000/a');
    expect(normalizeBrowserUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeNull();
  });

  it('validates page owner identity separately from the required host slot and scopes stable identity', () => {
    const item = {
      id: pagePaneId('backend-a', 'owner-ws', 'page-1'), kind: 'page',
      projectId: 'host-ws', treeId: 'host-tree', title: 'Roadmap', createdAt: 1,
      backendConnectionId: 'backend-a', workspaceId: 'owner-ws', pageId: 'page-1',
    } as const;
    expect(isPaneItem(item)).toBe(true);
    expect(isPaneItem({ ...item, projectId: undefined })).toBe(false);
    expect(isPaneItem({ ...item, workspaceId: undefined })).toBe(false);
    expect(isPaneItem({ ...item, id: 'pane:page:other' })).toBe(false);
    expect(pagePaneId('backend-a', 'owner-ws', 'page-1')).not.toBe(pagePaneId('backend-b', 'owner-ws', 'page-1'));
    expect(pagePaneId('backend-a', 'owner-ws', 'page-1')).not.toBe(pagePaneId('backend-a', 'other-ws', 'page-1'));
    expect(pagePaneId('backend-a', 'owner-ws', 'page-1')).not.toBe(pagePaneId('backend-a', 'owner-ws', 'page-2'));
  });
});

it('restores legacy file descriptors and validates optional origin chats', () => {
  const item = { id: 'file', kind: 'file', projectId: 'p', treeId: 't', title: 'a', createdAt: 1, filePath: 'a', viewMode: 'source' };
  expect(isPaneItem(item)).toBe(true);
  expect(isPaneItem({ ...item, originChatNodeId: 'n' })).toBe(true);
  expect(isPaneItem({ ...item, originChatNodeId: 3 })).toBe(false);
});

describe('Review pane items', () => {
  const base = { kind: 'review', projectId: 'p1', treeId: 't1', title: 'Review', createdAt: 1 } as const;
  const view = { order: 'guide', widened: false } as const;

  it('binds to a chat only under that chat’s id', () => {
    const bound = { ...base, id: boundReviewPaneId('n1'), boundNodeId: 'n1' };
    expect(isPaneItem(bound)).toBe(true);
    expect(isPaneItem({ ...bound, boundNodeId: 'n2' })).toBe(false);
    expect(isPaneItem({ ...base, id: 'pane:review:1', boundNodeId: 'n1' })).toBe(false);
    expect(isPaneItem({ ...bound, boundNodeId: 7 })).toBe(false);
  });

  it('accepts each source kind, and a CR whose revisions are not known yet', () => {
    const item = { ...base, id: 'pane:review:1' };
    for (const source of [
      { kind: 'cr', crId: 'CR-123', pair: { from: 'base', to: 3 } },
      { kind: 'cr', crId: 'CR-123', pair: { from: 2, to: 3 } },
      { kind: 'cr', crId: 'CR-123' },
      { kind: 'worktree', workspaceId: 'p1', against: 'HEAD' },
      { kind: 'commit', workspaceId: 'p1', sha: 'abc123' },
      { kind: 'branch', workspaceId: 'p1', base: 'dev', head: 'feat' },
      { kind: 'turn', workspaceId: 'p1', nodeId: 'n1', turnId: 'm1' },
    ]) expect(isPaneItem({ ...item, source })).toBe(true);
    for (const source of [
      { kind: 'cr', crId: '123' },
      { kind: 'cr', crId: 'CR-123', pair: { from: 'base', to: 0 } },
      { kind: 'worktree', workspaceId: 'p1', against: 'index' },
      { kind: 'turn', workspaceId: 'p1', nodeId: 'n1' },
      { kind: 'gist' },
      null,
    ]) expect(isPaneItem({ ...item, source })).toBe(false);
  });

  it('validates its view state', () => {
    const item = { ...base, id: 'pane:review:1' };
    expect(isPaneItem({ ...item, view })).toBe(true);
    expect(isPaneItem({ ...item, view: { ...view, file: 'src/a.ts', widened: true, restoreWidths: { chat: 480 } } })).toBe(true);
    expect(isPaneItem({ ...item, view: { ...view, order: 'size' } })).toBe(false);
    expect(isPaneItem({ ...item, view: { ...view, widened: 'yes' } })).toBe(false);
    expect(isPaneItem({ ...item, view: { ...view, file: '' } })).toBe(false);
    expect(isPaneItem({ ...item, view: { ...view, restoreWidths: { chat: -1 } } })).toBe(false);
    expect(isPaneItem({ ...item, view: { order: 'guide' } })).toBe(false);
  });

  it('reads a launcher’s Review as the working tree, and keys a CR with no pair as its latest', () => {
    const item = { ...base, id: 'pane:review:1' } as ReviewPaneItem;
    expect(reviewPaneSource(item)).toEqual({ kind: 'worktree', workspaceId: 'p1', against: 'HEAD' });
    expect(reviewPaneSourceKey({ kind: 'cr', crId: 'CR-9' })).toBe('cr:CR-9:latest');
    expect(reviewPaneSourceKey({ kind: 'cr', crId: 'CR-9', pair: { from: 'base', to: 2 } })).toBe('cr:CR-9:base..2');
  });
});
