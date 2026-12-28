import type { MenuItem, MenuSection } from '../components/ContextMenu';
import { confirmDialog } from '../components/ui/ConfirmDialog';
import type { ChatNodeState, Project } from '../state/chatTypes';
import { isSidebarListedThread } from '../state/conversationVisibility';
import { kbd } from './platform';

/** The ids of the menu's items, for surfaces that pick items by action (the
 *  phone page hides some for an archived workspace). */
export type WorkspaceRowActionId =
  | 'manage'
  | 'folder'
  | 'rename'
  | 'pin'
  | 'unpin'
  | 'archive'
  | 'unarchive'
  | 'move-up'
  | 'move-down'
  | 'delete';

type WorkspaceRowMenuItem = MenuItem & { id: WorkspaceRowActionId };

export interface WorkspaceRowActions {
  archiveProject: (projectId: string) => void;
  unarchiveProject: (projectId: string) => void;
  pinProject: (projectId: string) => void;
  unpinProject: (projectId: string) => void;
  deleteProject: (projectId: string) => void;
  /** Flip the workspace row into inline-rename mode. Implemented by the UI. */
  beginInlineRename: (projectId: string) => void;
  /** Open the Workspace Manage page for the given workspace id. */
  openManageWorkspace: (projectId: string) => void;
  /** Ask the desktop shell to bind a different absolute folder. */
  changeFolder?: (projectId: string) => void;
  /** Ask for confirmation in the caller's own UI; without it, Delete asks
   *  in the app's confirm dialog and deletes. */
  requestDelete?: (projectId: string) => void;
  /** Move the workspace one place up or down a list a drag orders, without
   *  dragging. Pass the ones it can take; with neither, the menu offers none. */
  moveUp?: () => void;
  moveDown?: () => void;
}

export interface BuildWorkspaceRowArgs {
  project: Project;
  actions: WorkspaceRowActions;
  /** Its threads, archived ones too: what deleting it puts in Trash. Left out, the question says no number. */
  threadCount?: number;
}

/** The threads a workspace takes to Trash when it is deleted: the ones its lists show, archived ones too. */
export function threadsToTrash(project: Project, nodes: Record<string, ChatNodeState>): number {
  return project.trees.filter((tree) => isSidebarListedThread({}, nodes[tree.rootNodeId])).length;
}

function deleteConsequence(threadCount: number | undefined): string {
  if (threadCount === undefined) return 'All its threads go to Trash. You can restore them.';
  if (threadCount === 0) return 'It goes to Trash. You can restore it.';
  return threadCount === 1 ? 'Its 1 thread goes to Trash. You can restore it.' : `Its ${threadCount} threads go to Trash. You can restore them.`;
}

export function buildWorkspaceRowContextMenu(
  args: BuildWorkspaceRowArgs,
): MenuSection[] {
  const { project, actions, threadCount } = args;
  const archived = !!project.archivedAt;
  const pinned = !!project.pinnedAt;
  const sections: Array<{ items: WorkspaceRowMenuItem[] }> = [
    {
      items: [
        {
          id: 'manage',
          label: 'Manage workspace',
          keys: 'M',
          run: () => actions.openManageWorkspace(project.id),
        },
        ...(actions.changeFolder ? [{
          id: 'folder' as const,
          label: project.cwd ? 'Change folder…' : 'Link folder…',
          run: () => actions.changeFolder!(project.id),
        }] : []),
      ],
    },
    {
      items: [
        {
          id: 'rename',
          label: 'Rename…',
          keys: 'R',
          run: () => actions.beginInlineRename(project.id),
        },
        pinned
          ? { id: 'unpin', label: 'Unpin', keys: 'P', run: () => actions.unpinProject(project.id) }
          : { id: 'pin', label: 'Pin', keys: 'P', run: () => actions.pinProject(project.id) },
        archived
          ? {
              id: 'unarchive',
              label: 'Unarchive',
              keys: 'A',
              run: () => actions.unarchiveProject(project.id),
            }
          : {
              id: 'archive',
              label: 'Archive',
              keys: 'A',
              run: () => actions.archiveProject(project.id),
            },
      ],
    },
    ...(actions.moveUp || actions.moveDown ? [{
      items: [
        { id: 'move-up' as const, label: 'Move up', keys: kbd('alt', '↑'), disabled: !actions.moveUp, run: () => actions.moveUp?.() },
        { id: 'move-down' as const, label: 'Move down', keys: kbd('alt', '↓'), disabled: !actions.moveDown, run: () => actions.moveDown?.() },
      ],
    }] : []),
    {
      items: [
        {
          id: 'delete',
          label: 'Delete workspace…',
          danger: true,
          keys: 'D',
          run: () => {
            if (actions.requestDelete) {
              actions.requestDelete(project.id);
              return;
            }
            void confirmDialog({
              title: `Delete “${project.name}”?`,
              message: deleteConsequence(threadCount),
              confirmLabel: 'Delete',
            }).then((ok) => { if (ok) actions.deleteProject(project.id); });
          },
        },
      ],
    },
  ];
  return sections;
}
