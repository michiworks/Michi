import { DisclosureChevron, timeDisclosureTurn } from './terminal/primitives';
import type { RemoteConnectionDiagnostic } from 'michi-shared';
import { RemoteDiagnostics } from './RemoteDiagnostics';
import React, { useEffect, useId, useRef, useState } from 'react';
import { getElectron } from '../lib/electronBridge';
import { appendFolders, FOLDER_OVERLAP_MESSAGE, folderConflict, MAX_WORKSPACE_FOLDERS, pathBasename } from '../lib/workspaceFolders';
import type { FolderEntry } from '../state/chatTypes';
import { ModalShell } from './ui/ModalShell';
import { CloseIcon, FolderPlusIcon, PlusIcon } from './terminal/icons';
import { Button } from './ui/controls';
import { FormRow, MenuField } from './ui/FormRows';
import { remoteRuntimeNames, RemoteRuntimeSummary } from './RemoteRuntimeSummary';
import { RemoteDesktopConnect } from './RemoteDesktopConnect';
import { RemoteFolderPicker } from './RemoteFolderPicker';
import { RemoteUpdateNotice } from './RemoteUpdateNotice';
import { listBackendConnections } from '../services/api';
import {
  getKnownBackendConnections,
  LOCAL_BACKEND_CONNECTION_ID,
  setKnownBackendConnections,
  type BackendConnectionSummary,
} from '../config/backendConnections';
import { isImeComposing } from '../lib/ime';
import './NewWorkspaceDialog.css';

interface NewWorkspaceDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate: (workspaceName: string | undefined, cwd: string | undefined, folders?: FolderEntry[], backendConnectionId?: string) => void;
}

// showDirectoryPicker is not in the default TS lib; narrow type.
type DirectoryPicker = (opts?: { mode?: 'read' | 'readwrite' }) => Promise<{ name: string }>;

const ADD_REMOTE = '__add_remote__';

export default function NewWorkspaceDialog({ open, onClose, onCreate }: NewWorkspaceDialogProps) {
  const [name, setName] = useState<string>('');
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [folderNotice, setFolderNotice] = useState<string | null>(null);
  const [connections, setConnections] = useState<BackendConnectionSummary[]>(getKnownBackendConnections());
  const [connectionId, setConnectionId] = useState(LOCAL_BACKEND_CONNECTION_ID);
  const [remoteCwd, setRemoteCwd] = useState('');
  const [addingRemote, setAddingRemote] = useState(false);
  const [browsingRemote, setBrowsingRemote] = useState(false);
  const [remoteDiagnostic, setRemoteDiagnostic] = useState<RemoteConnectionDiagnostic | undefined>();
  const [remoteRuntimes, setRemoteRuntimes] = useState<string[] | null>(null);
  const [remoteWarnings, setRemoteWarnings] = useState<string[]>([]);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const remoteCwdRef = useRef<HTMLInputElement>(null);
  const folderListRef = useRef<HTMLDivElement>(null);
  const addFoldersRef = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const nameId = useId();
  const fromFolderId = useId();
  const machineLabelId = useId();
  const remoteCwdId = useId();
  const foldersLabelId = useId();
  // Connect, Use this folder and a folder's × unmount while focused. The next
  // render hands focus on: to the remote folder field, or to the neighbouring
  // folder's × (the add button once none is left).
  const [refocus, setRefocus] = useState<{ to: 'remote-folder' } | { to: 'folder'; index: number } | null>(null);
  useEffect(() => {
    if (!refocus) return;
    setRefocus(null);
    if (document.activeElement !== document.body) return;
    if (refocus.to === 'remote-folder') { remoteCwdRef.current?.focus(); return; }
    const removes = folderListRef.current?.querySelectorAll<HTMLElement>('button[aria-label="Remove folder"]');
    (removes?.[Math.min(refocus.index, removes.length - 1)] ?? addFoldersRef.current)?.focus();
  }, [refocus]);
  // Counts closings. The closed dialog keeps what it showed alive while it
  // fades out, so a remote connection finishing then must not land in the
  // next opening.
  const closings = useRef(0);

  useEffect(() => {
    if (!open) {
      closings.current += 1;
      setName('');
      setFolders([]);
      setError(null);
      setFolderNotice(null);
      setConnectionId(LOCAL_BACKEND_CONNECTION_ID);
      setRemoteCwd('');
      setAddingRemote(false);
      setBrowsingRemote(false);
      setRemoteWarnings([]); setRemoteRuntimes(null); setRemoteDiagnostic(undefined);
    } else {
      void listBackendConnections().then((remote) => {
        setKnownBackendConnections(remote);
        setConnections(getKnownBackendConnections());
      }).catch(() => {});
    }
  }, [open]);

  // Closed, the shell stays mounted so it can fade out what it last showed
  // (ModalShell holds that); there is nothing new to build.
  if (!open) return <ModalShell open={false} onClose={onClose}>{null}</ModalShell>;

  const addFolder = async () => {
    if (folders.length >= MAX_WORKSPACE_FOLDERS) {
      setError(`Maximum ${MAX_WORKSPACE_FOLDERS} folders reached`);
      return;
    }
    setError(null);
    setFolderNotice(null);

    const electron = getElectron();
    if (electron?.chooseFolders) {
      const r = await electron.chooseFolders();
      if (r.canceled || r.folders.length === 0) return;
      const { added, skipped, limitHit } = appendFolders(folders, r.folders);
      for (const { pick, reason } of skipped) {
        if (reason === 'overlap') setError(`"${pick.name}" overlaps with an existing folder (nested or parent) — skipped`);
      }
      if (limitHit) setError(`Maximum ${MAX_WORKSPACE_FOLDERS} folders reached — some selections were skipped`);
      const newEntries: FolderEntry[] = added.map((picked) => ({
        id: Math.random().toString(36).slice(2, 10),
        path: picked.path,
        label: picked.name,
        addedAt: Date.now(),
      }));
      if (newEntries.length > 0) {
        setFolders((prev) => [...prev, ...newEntries]);
      }
      return;
    }

    // Fallback: single-select chooseFolder (older Electron builds)
    if (electron?.chooseFolder) {
      const r = await electron.chooseFolder();
      if (r.canceled || !r.path) return;
      if (folderConflict(r.path, folders)) {
        setError(FOLDER_OVERLAP_MESSAGE);
        return;
      }
      const entry: FolderEntry = {
        id: Math.random().toString(36).slice(2, 10),
        path: r.path,
        label: r.name,
        addedAt: Date.now(),
      };
      setFolders((prev) => [...prev, entry]);
      return;
    }

    // Browser fallback: showDirectoryPicker
    const pick = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    if (pick) {
      try {
        const handle = await pick();
        const entry: FolderEntry = {
          id: Math.random().toString(36).slice(2, 10),
          path: handle.name, // Browser can only get the name
          label: handle.name,
          addedAt: Date.now(),
        };
        setFolders((prev) => [...prev, entry]);
        setFolderNotice(
          'Browsers cannot link absolute local folders. Use the desktop app for full filesystem access.',
        );
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setError('Could not read that folder.');
        return;
      }
    }
    fallbackInputRef.current?.click();
  };

  const removeFolder = (id: string) => {
    if (folderListRef.current?.contains(document.activeElement)) {
      setRefocus({ to: 'folder', index: folders.findIndex((f) => f.id === id) });
    }
    setFolders((prev) => prev.filter((f) => f.id !== id));
  };

  const makePrimary = (id: string) => {
    setFolders((prev) => {
      const idx = prev.findIndex((f) => f.id === id);
      if (idx <= 0) return prev;
      const target = prev[idx];
      const rest = prev.filter((_, i) => i !== idx);
      return [target, ...rest];
    });
  };

  const onFallbackChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const relPath = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (relPath) {
      const first = relPath.split('/')[0];
      if (first) {
        const entry: FolderEntry = {
          id: Math.random().toString(36).slice(2, 10),
          path: first,
          label: first,
          addedAt: Date.now(),
        };
        setFolders((prev) => [...prev, entry]);
        setFolderNotice(
          'Browsers cannot link absolute local folders. Use the desktop app for full filesystem access.',
        );
      }
    }
    e.target.value = '';
  };

  const opening = closings.current;
  const stillOpen = () => closings.current === opening;

  const trimmedName = name.trim();
  const isRemote = connectionId !== LOCAL_BACKEND_CONNECTION_ID;
  const remotePath = remoteCwd.trim();
  const primaryFolder = isRemote && remotePath
    ? { id: `remote-${connectionId.slice(0, 8)}`, path: remotePath, label: pathBasename(remotePath), addedAt: Date.now() }
    : folders[0];
  const finalName = trimmedName || (primaryFolder ? pathBasename(primaryFolder.path) : undefined);

  const handleCreate = () => {
    if (addingRemote) return;
    if (isRemote && (!remotePath || !remotePath.startsWith('/'))) {
      setError('Enter an absolute working directory on the remote server');
      return;
    }
    const cwd = primaryFolder?.path ?? undefined;
    const finalFolders = isRemote
      ? (primaryFolder ? [primaryFolder] : undefined)
      : (folders.length > 0 ? folders : undefined);
    if (isRemote) onCreate(finalName, cwd, finalFolders, connectionId);
    else onCreate(finalName, cwd, finalFolders);
  };

  const machineName = (connection: BackendConnectionSummary) =>
    connection.id === LOCAL_BACKEND_CONNECTION_ID ? 'This computer' : connection.name;
  const current = connections.find((c) => c.id === connectionId);
  const currentMachine = addingRemote ? 'Connect SSH…' : current ? machineName(current) : 'This computer';
  const pickMachine = (value: string) => {
    if (value === ADD_REMOTE) { setAddingRemote(true); setBrowsingRemote(false); return; }
    setAddingRemote(false);
    setConnectionId(value);
    setRemoteCwd('');
    setBrowsingRemote(false);
    setRemoteWarnings([]); setRemoteRuntimes(null); setRemoteDiagnostic(undefined);
    setError(null);
    setFolderNotice(null);
  };
  // Detected runtimes read as the machine's status on its row; none found
  // stays a sentence below, since it asks for setup.
  const runtimeNames = !addingRemote && remoteRuntimes?.length ? remoteRuntimeNames(remoteRuntimes).join(', ') : null;
  const createOnEnter = (e: React.KeyboardEvent) => {
    if (isImeComposing(e) || e.key !== 'Enter') return;
    e.preventDefault();
    handleCreate();
  };

  // A window, so its machine menu opens over it.
  return (
    <ModalShell open={open} onClose={onClose} title="New workspace" width={480} layer="window">
      <div className="ui-form new-workspace-body term-scrollbar">
      <FormRow label="Name" htmlFor={nameId}>
        <div className="ui-form-field ui-form-frame">
          <input
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={primaryFolder ? pathBasename(primaryFolder.path) : 'Untitled workspace'}
            aria-describedby={!trimmedName && primaryFolder ? fromFolderId : undefined}
            autoFocus
            onKeyDown={createOnEnter}
          />
          {!trimmedName && primaryFolder && <span id={fromFolderId} className="new-workspace-tag">from folder</span>}
        </div>
      </FormRow>

      <FormRow label="Machine" labelId={machineLabelId}>
        <MenuField label="Machine" labelId={machineLabelId} value={addingRemote ? ADD_REMOTE : connectionId} current={currentMachine}
          options={connections.map((connection) => ({ value: connection.id, label: machineName(connection) }))} onChange={pickMachine}
          extra={[{ id: ADD_REMOTE, label: 'Connect SSH…', icon: <PlusIcon aria-hidden className="ui-form-menu-mark" />,
            dividerBefore: true, onSelect: () => pickMachine(ADD_REMOTE) }]}>
          {runtimeNames && <span className="new-workspace-tag" role="status" title={runtimeNames}>
            <span className="new-workspace-dot" aria-hidden />{runtimeNames}
          </span>}
        </MenuField>
      </FormRow>

      {addingRemote && <RemoteDesktopConnect onConnected={(connection, _home, warnings, runtimes, diagnostic) => {
        // Closed while connecting: dropped, as when closing unmounted the form
        // and aborted the request.
        if (!stillOpen()) return;
        const remotes = [...getKnownBackendConnections().filter(c => c.id !== LOCAL_BACKEND_CONNECTION_ID && c.id !== connection.id), connection];
        setKnownBackendConnections(remotes);
        setConnections(getKnownBackendConnections());
        setConnectionId(connection.id); setAddingRemote(false); setBrowsingRemote(true); setRemoteCwd('');
        setRemoteWarnings(warnings); setRemoteRuntimes(runtimes); setRemoteDiagnostic(diagnostic);
        setRefocus({ to: 'remote-folder' });
        window.dispatchEvent(new CustomEvent('michi:backend-connections-changed'));
      }} />}
      {!addingRemote && remoteRuntimes?.length === 0 && <RemoteRuntimeSummary runtimes={remoteRuntimes} />}
      {!addingRemote && remoteWarnings.map(warning => <p key={warning} role="status" className="ui-form-message">{warning}</p>)}

      {!addingRemote && remoteDiagnostic && <div className="remote-workspace-diagnostic"><RemoteDiagnostics key={remoteDiagnostic.id} report={remoteDiagnostic} /></div>}

      {!addingRemote && isRemote && <RemoteUpdateNotice key={connectionId} connectionId={connectionId}
        name={connections.find(connection => connection.id === connectionId)?.name ?? connectionId} />}

      {/* Folders section */}
      {!addingRemote && (isRemote ? (<>
        <FormRow label="Folder" htmlFor={remoteCwdId}>
          <div className="ui-form-field ui-form-frame" data-mono>
            <input
              id={remoteCwdId}
              ref={remoteCwdRef}
              type="text"
              value={remoteCwd}
              onChange={(e) => { setRemoteCwd(e.target.value); setError(null); }}
              onKeyDown={createOnEnter}
              placeholder="/home/you/project"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
            {current?.transport === 'ssh' && <Button variant="ghost" size="sm" className="new-workspace-browse"
              aria-expanded={browsingRemote} onClickCapture={timeDisclosureTurn} onClick={() => setBrowsingRemote(value => !value)}><DisclosureChevron open={browsingRemote} />Browse</Button>}
          </div>
        </FormRow>
        {browsingRemote && <RemoteFolderPicker key={connectionId} connectionId={connectionId}
          onSelect={path => { if (!stillOpen()) return; setRemoteCwd(path); setBrowsingRemote(false); setError(null); setRefocus({ to: 'remote-folder' }); }} />}
      </>) : <FormRow label="Folders" labelId={foldersLabelId} top>
        <div className="new-workspace-folders">
          {folders.length > 0 && <div ref={folderListRef} className="new-workspace-folders" role="list" aria-labelledby={foldersLabelId}>
            {folders.map((f, idx) => (
              <FolderRow
                key={f.id}
                folder={f}
                isPrimary={idx === 0}
                onRemove={() => removeFolder(f.id)}
                onMakePrimary={() => makePrimary(f.id)}
              />
            ))}
          </div>}
          {folders.length < MAX_WORKSPACE_FOLDERS && (
            <Button ref={addFoldersRef} variant="ghost" className="new-workspace-add" onClick={() => { void addFolder(); }}>
              <FolderPlusIcon aria-hidden /> Add folder
            </Button>
          )}
        </div>
      </FormRow>)}

      {error && <FormRow><div id={errorId} role="alert" className="ui-form-message">{error}</div></FormRow>}

      {folderNotice && <FormRow><div role="status" className="ui-form-message">{folderNotice}</div></FormRow>}

      <input
        ref={fallbackInputRef}
        type="file"
        /* @ts-expect-error non-standard but widely supported */
        webkitdirectory=""
        directory=""
        multiple
        hidden
        onChange={onFallbackChange}
      />
      </div>

      <div className="ui-dialog-footer">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={addingRemote} onClick={handleCreate}>Create</Button>
      </div>
    </ModalShell>
  );
}

/* ---------- Folder row ---------- */

interface FolderRowProps {
  folder: FolderEntry;
  isPrimary: boolean;
  onRemove: () => void;
  onMakePrimary: () => void;
}

/** One line: name, path, the cwd mark (or set cwd), ×. set cwd is a hover
 *  reveal, shown on the row's hover or focus too, so the keyboard reaches it. */
function FolderRow({ folder, isPrimary, onRemove, onMakePrimary }: FolderRowProps) {
  return (
    <div className="t-reveal-host new-workspace-folder" role="listitem">
      <span className="new-workspace-folder__name">{folder.label || pathBasename(folder.path)}</span>
      <span className="new-workspace-folder__path" title={folder.path}>{folder.path}</span>
      {isPrimary
        ? <span className="new-workspace-cwd" title="The agent starts here">cwd</span>
        : <button type="button" className="t-reveal new-workspace-set-cwd" onClick={onMakePrimary}
          title="Make this the working directory">set cwd</button>}
      <button type="button" className="t-icon-btn new-workspace-remove" onClick={onRemove}
        title="Remove folder" aria-label="Remove folder">
        <CloseIcon aria-hidden="true" />
      </button>
    </div>
  );
}
