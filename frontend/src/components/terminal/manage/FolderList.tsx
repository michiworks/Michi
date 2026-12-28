import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { getElectron } from '../../../lib/electronBridge';
import { appendFolders, FOLDER_OVERLAP_MESSAGE, MAX_WORKSPACE_FOLDERS, pathBasename } from '../../../lib/workspaceFolders';
import type { FolderEntry } from '../../../state/chatTypes';
import { InlineRenameInput } from '../../ui/InlineRenameInput';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { displayPath } from '../pages/workspaceList';
import { CloseIcon, LockIcon, PlusIcon } from '../icons';
import './manage.css';

interface Props {
  folders: FolderEntry[];
  projectId: string;
  remote?: boolean;
  onAddFolder: (projectId: string, path: string, label?: string) => void;
  onRemoveFolder: (projectId: string, folderId: string) => void;
  onUpdateLabel: (projectId: string, folderId: string, label: string) => void;
}

export default function FolderList({
  folders,
  projectId,
  remote = false,
  onAddFolder,
  onRemoveFolder,
  onUpdateLabel,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [remotePath, setRemotePath] = useState('');
  const [enteringPath, setEnteringPath] = useState(false);
  const remoteField = useRef<HTMLInputElement>(null);
  const full = folders.length >= MAX_WORKSPACE_FOLDERS;

  const handleAdd = async () => {
    if (full) {
      toast.error(`Maximum ${MAX_WORKSPACE_FOLDERS} folders reached`);
      return;
    }
    if (remote) {
      const path = remotePath.trim();
      if (!path) {
        toast.error('Enter an absolute path on the remote server');
        return;
      }
      onAddFolder(projectId, path, pathBasename(path));
      setRemotePath('');
      setEnteringPath(false);
      return;
    }
    const electron = getElectron();

    // Prefer multi-select picker when available
    if (electron?.chooseFolders) {
      try {
        const result = await electron.chooseFolders();
        if (result.canceled || result.folders.length === 0) return;
        // The store's addFolder checks each one again.
        const { added, skipped, limitHit } = appendFolders(folders, result.folders);
        for (const picked of added) onAddFolder(projectId, picked.path, picked.name);
        for (const _skipped of skipped) toast.error(FOLDER_OVERLAP_MESSAGE);
        if (limitHit) toast.error(`Maximum ${MAX_WORKSPACE_FOLDERS} folders reached — some selections were skipped`);
      } catch (err) {
        toast.error(`Failed to add folder: ${(err as Error).message}`);
      }
      return;
    }

    // Fallback: single-select chooseFolder (older Electron builds)
    if (electron?.chooseFolder) {
      try {
        const result = await electron.chooseFolder();
        if (!result.canceled && result.path) {
          onAddFolder(projectId, result.path, result.name);
        }
      } catch (err) {
        toast.error(`Failed to add folder: ${(err as Error).message}`);
      }
      return;
    }

    // Browser fallback: showDirectoryPicker
    try {
      const handle = await (window as unknown as { showDirectoryPicker: () => Promise<{ name: string }> })
        .showDirectoryPicker();
      if (handle?.name) {
        toast.info('Browser mode: folder path may be incomplete. Use the desktop app for full path access.');
        onAddFolder(projectId, handle.name);
      }
    } catch {
      // User cancelled
    }
  };

  /** A remote folder is typed as a path on its machine; a local one is picked. */
  const onAddClick = () => {
    if (!remote) { void handleAdd(); return; }
    flushSync(() => setEnteringPath((open) => !open));
    remoteField.current?.focus();
  };

  return (
    <section className="wm-card" aria-labelledby="wm-folders">
      <div className="wm-card__head">
        <h2 id="wm-folders" className="wm-card__title">Folders</h2>
        <HoverTip label={full ? `Limit: ${MAX_WORKSPACE_FOLDERS} folders` : 'Add folder'}>
          {/* aria-disabled, so its tip can still say why. */}
          <button type="button" className="t-icon-btn wm-card__add" aria-label="Add folder" aria-disabled={full || undefined}
            aria-expanded={remote ? enteringPath : undefined} onClick={onAddClick}>
            <PlusIcon aria-hidden="true" />
          </button>
        </HoverTip>
      </div>
      {remote && enteringPath && (
        <form className="wm-folder-path" onSubmit={(event) => { event.preventDefault(); void handleAdd(); }}>
          <input
            ref={remoteField}
            className="wm-field"
            value={remotePath}
            onChange={(event) => setRemotePath(event.target.value)}
            placeholder="/remote/path"
            aria-label="Remote folder path"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <Button type="submit" size="sm">Add</Button>
        </form>
      )}
      {folders.length === 0 && <div className="wm-card__none">None</div>}
      {folders.map((f, idx) => (
        <div key={f.id} className="wm-folder t-reveal-host">
          <div className="wm-folder__text">
            {editingId === f.id ? (
              <InlineRenameInput
                autoFocus
                className="wm-field wm-folder__field"
                aria-label="Folder name"
                value={f.label || pathBasename(f.path)}
                onCommit={(label) => onUpdateLabel(projectId, f.id, label)}
                onEnd={() => setEditingId(null)}
              />
            ) : idx > 0 ? (
              <button type="button" className="wm-folder__name" title="Click to rename" onClick={() => setEditingId(f.id)}>
                {f.label || pathBasename(f.path)}
              </button>
            ) : (
              <div className="wm-folder__name">{f.label || pathBasename(f.path)}</div>
            )}
            <div className="wm-folder__path" title={f.path}>{displayPath(f.path)}</div>
          </div>
          {idx === 0 ? (
            <HoverTip label="Working directory">
              <span className="wm-folder__lock" role="img" aria-label="Working directory, locked"><LockIcon size="sm" aria-hidden="true" /></span>
            </HoverTip>
          ) : editingId !== f.id && (
            <HoverTip label="Remove folder">
              <button type="button" className="t-icon-btn t-reveal wm-folder__remove" onClick={() => onRemoveFolder(projectId, f.id)} aria-label="Remove folder">
                <CloseIcon aria-hidden="true" />
              </button>
            </HoverTip>
          )}
        </div>
      ))}
    </section>
  );
}
