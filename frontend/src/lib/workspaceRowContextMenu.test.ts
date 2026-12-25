import { describe, it, expect, vi } from 'vitest';
import { buildWorkspaceRowContextMenu, threadsToTrash } from './workspaceRowContextMenu';
import type { ChatNodeState, Project } from '../state/chatTypes';

const confirmDialog = vi.hoisted(() => vi.fn(async (_opts: { title: string; message: string }) => true));
vi.mock('../components/ui/ConfirmDialog', () => ({ confirmDialog }));

const mkProject = (overrides: Partial<Project> = {}): Project => ({
  id: 'p1',
  name: 'p1',
  chatIds: [],
  edges: [],
  createdAt: 0,
  trees: [],
  activeTreeId: null,
  artifacts: [],
  ...overrides,
});

const mkActions = () => ({
  archiveProject: vi.fn(),
  unarchiveProject: vi.fn(),
  pinProject: vi.fn(),
  unpinProject: vi.fn(),
  deleteProject: vi.fn(),
  beginInlineRename: vi.fn(),
  openManageWorkspace: vi.fn(),
});

describe('buildWorkspaceRowContextMenu — item ids and delete confirmation', () => {
  it('names each action, following the workspace’s pinned and archived state', () => {
    const ids = (project: Project) => buildWorkspaceRowContextMenu({ project, actions: mkActions() })
      .flatMap((s) => s.items.map((i) => i.id));
    expect(ids(mkProject())).toEqual(['manage', 'rename', 'pin', 'archive', 'delete']);
    expect(ids(mkProject({ pinnedAt: 1, archivedAt: 2 }))).toEqual(['manage', 'rename', 'unpin', 'unarchive', 'delete']);
  });

  it('offers Move up and Move down where the list a drag orders lets it go', () => {
    const moveDown = vi.fn();
    const items = buildWorkspaceRowContextMenu({ project: mkProject(), actions: { ...mkActions(), moveDown } })
      .flatMap((s) => s.items);
    expect(items.map((i) => i.id)).toEqual(['manage', 'rename', 'pin', 'archive', 'move-up', 'move-down', 'delete']);
    expect(items.filter((i) => i.id.startsWith('move-')).map((i) => i.disabled)).toEqual([true, false]);
    items.find((i) => i.id === 'move-down')!.run();
    expect(moveDown).toHaveBeenCalledOnce();
  });

  it('asks in the app’s confirm dialog before deleting', async () => {
    const actions = mkActions();
    const del = buildWorkspaceRowContextMenu({ project: mkProject({ name: 'Research' }), actions })
      .flatMap((s) => s.items)
      .find((i) => i.id === 'delete')!;
    del.run();
    await vi.waitFor(() => expect(actions.deleteProject).toHaveBeenCalledWith('p1'));
    expect(confirmDialog.mock.calls[0][0]).toMatchObject({
      title: 'Delete “Research”?', message: 'All its threads go to Trash. You can restore them.',
    });
  });

  it('counts archived threads and leaves out deleted ones', () => {
    const tree = (id: string, extra = {}) => ({ id: `t-${id}`, rootNodeId: id, createdAt: 1, lastActiveAt: 1, ...extra });
    const node = (nodeId: string, extra = {}) => ({ nodeId, kind: 'chat', projectId: 'p1', title: nodeId, messages: [], ...extra });
    const project = mkProject({ trees: [tree('live'), tree('archived', { archivedAt: 2 }), tree('gone')] as Project['trees'] });
    const nodes = { live: node('live'), archived: node('archived'), gone: node('gone', { deletedAt: 3 }) } as unknown as Record<string, ChatNodeState>;
    expect(threadsToTrash(project, nodes)).toBe(2);
  });

  it.each([
    [0, 'It goes to Trash. You can restore it.'],
    [1, 'Its 1 thread goes to Trash. You can restore it.'],
    [465, 'Its 465 threads go to Trash. You can restore them.'],
  ])('says how many threads go when it knows: %i', (threadCount, message) => {
    confirmDialog.mockClear();
    buildWorkspaceRowContextMenu({ project: mkProject({ name: 'Research' }), actions: mkActions(), threadCount })
      .flatMap((s) => s.items).find((i) => i.id === 'delete')!.run();
    expect(confirmDialog.mock.calls[0][0]).toMatchObject({ title: 'Delete “Research”?', message });
  });

  it('lets the caller confirm deletion in its own UI', () => {
    const requestDelete = vi.fn();
    const actions = { ...mkActions(), requestDelete };
    const del = buildWorkspaceRowContextMenu({ project: mkProject(), actions })
      .flatMap((s) => s.items)
      .find((i) => i.id === 'delete')!;
    del.run();
    expect(requestDelete).toHaveBeenCalledWith('p1');
    expect(actions.deleteProject).not.toHaveBeenCalled();
  });
});

describe('buildWorkspaceRowContextMenu — Manage workspace item', () => {
  it('exposes a Manage workspace item that calls openManageWorkspace with the project id', () => {
    const actions = mkActions();
    const sections = buildWorkspaceRowContextMenu({ project: mkProject(), actions });
    const flat = sections.flatMap((s) => s.items);
    const manage = flat.find((i) => i.label.toLowerCase().includes('manage'));
    expect(manage).toBeDefined();
    manage!.run();
    expect(actions.openManageWorkspace).toHaveBeenCalledWith('p1');
  });

  it('offers Link/Change folder when the caller provides the desktop action', () => {
    const changeFolder = vi.fn();
    const actions = { ...mkActions(), changeFolder };
    const unlinked = buildWorkspaceRowContextMenu({ project: mkProject(), actions });
    const link = unlinked.flatMap((s) => s.items).find((i) => i.label === 'Link folder…');
    expect(link).toBeDefined();
    link!.run();
    expect(changeFolder).toHaveBeenCalledWith('p1');

    const linked = buildWorkspaceRowContextMenu({
      project: mkProject({ cwd: '/tmp/project' }),
      actions,
    });
    expect(linked.flatMap((s) => s.items).some((i) => i.label === 'Change folder…')).toBe(true);
  });
});
