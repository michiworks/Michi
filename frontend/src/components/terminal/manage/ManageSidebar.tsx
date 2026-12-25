import { InstructionsCard } from './InstructionsCard';
import FolderList from './FolderList';
import type { Project } from '../../../state/chatTypes';
import { isLocalProject } from '../../../config/backendConnections';
import './manage.css';

interface Props {
  workspace: Project;
  onSaveInstructions: (text: string) => void;
  onAddFolder: (projectId: string, path: string, label?: string) => void;
  onRemoveFolder: (projectId: string, folderId: string) => void;
  onUpdateFolderLabel: (projectId: string, folderId: string, label: string) => void;
  onRename: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

/** A workspace's settings as three cards: beside its lists, or in their own tab where the page is narrow. */
export default function ManageSidebar({
  workspace, onSaveInstructions, onAddFolder, onRemoveFolder, onUpdateFolderLabel, onRename, onArchive, onDelete,
}: Props) {
  return (
    <>
      <InstructionsCard key={workspace.id} workspaceId={workspace.id} saved={workspace.instructions ?? ''} onSave={onSaveInstructions} />
      <FolderList
        key={`folders-${workspace.id}`}
        folders={workspace.folders ?? []}
        projectId={workspace.id}
        remote={!isLocalProject(workspace)}
        onAddFolder={onAddFolder}
        onRemoveFolder={onRemoveFolder}
        onUpdateLabel={onUpdateFolderLabel}
      />
      <section className="wm-card" aria-labelledby="wm-workspace">
        <div className="wm-card__head"><h2 id="wm-workspace" className="wm-card__title">Workspace</h2></div>
        <div className="wm-card__actions">
          <button type="button" className="t-text-btn" onClick={onRename}>Rename</button>
          <button type="button" className="t-text-btn" onClick={onArchive}>{workspace.archivedAt ? 'Unarchive' : 'Archive'}</button>
          <button type="button" className="t-text-btn" data-danger="" onClick={onDelete}>Delete</button>
        </div>
      </section>
    </>
  );
}
