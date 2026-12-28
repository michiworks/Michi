import { artifactTypeForPath } from 'michi-shared';
import React from 'react';
import { flushSync } from 'react-dom';
import { Lightbox } from '../Lightbox';
import { toast } from 'sonner';
import type { PageId } from '../../../state/commands';
import { useChatStore, useChatNodesSnapshot, useStructuralSnapshot } from '../../../state/chatStore';
import { getElectron } from '../../../lib/electronBridge';
import { openArtifact, showArtifactInDrawer } from '../artifacts/artifactOpen';
import { importWorkspaceFileUpload, type UploadProgress } from '../../../services/api';
import { sanitizeContextName } from '../../../lib/sanitizeContextName';
import UploadProgressBar, { type UploadProgressViewState } from '../../UploadProgressBar';
import { deriveDigests, deriveTreeRows } from '../manage/derive';
import ManageHeader from '../manage/ManageHeader';
import ManageComposer from '../manage/ManageComposer';
import ManageTabs, { type ManageTab } from '../manage/ManageTabs';
import ChatTreeList from '../manage/ChatTreeList';
import ContextList from '../manage/ContextList';
import DigestList from '../manage/DigestList';
import ManageSidebar from '../manage/ManageSidebar';
import { SelectionBar } from '../manage/SelectionBar';
import { useLiveThreads } from '../manage/useLiveThreads';
import { createThreadLineStore } from '../manage/useThreadLines';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { exportPanelEvent } from '../../../state/appEvents';
import { isFileDrag, useFileDropZone } from '../useFileDropZone';
import { FileDropOverlay } from '../PaneDragOverlays';
import { isLocalProject } from '../../../config/backendConnections';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendIdentity';
import { useUnifiedPages } from '../../../state/unifiedPages';
import { useDigestEnabled } from '../../../state/prefs';
import ContextMenu, { MenuPresence, menuOpenKey, type MenuSection } from '../../ContextMenu';
import { buildWorkspaceRowContextMenu, threadsToTrash } from '../../../lib/workspaceRowContextMenu';
import { Button } from '../../ui/controls';
import { escapeIsForPage } from '../escapeLayers';
import { PHONE_HEAD_PX, useNoticeCornerBelow } from '../noticeCorner';
import { useChangeWorkspaceFolder } from './useChangeWorkspaceFolder';
import './WorkspaceTile.css';
import '../manage/manage.css';

interface Props {
  workspaceId: string | null;
  onNav: (p: PageId) => void;
}

/** The least width that holds the lists (420) and the settings (320) side by side, with the page's padding and gap. */
const TWO_COLUMNS_MIN = 852;

/** Whether the page has room for both columns. It measures itself, not the window: the sidebar and the Michi panel take their share. */
function useTwoColumns(): [React.RefCallback<HTMLElement>, boolean] {
  const [wide, setWide] = React.useState(true);
  const observer = React.useRef<ResizeObserver | null>(null);
  const measure = React.useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const update = () => {
      element.style.setProperty('--wm-height', `${element.clientHeight}px`);
      // Without layout (jsdom, a hidden page) there is no width to go by.
      if (element.clientWidth) setWide(element.clientWidth >= TWO_COLUMNS_MIN);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(update);
    observer.current.observe(element);
  }, []);
  return [measure, wide];
}

export default function WorkspaceManage({ workspaceId, onNav }: Props) {
  const store = useChatStore();
  const { activeProjectId, selectProject } = store;
  // Titles, times and structure: a turn that streams leaves it the same object, so the lists rest.
  const nodes = useStructuralSnapshot(useChatNodesSnapshot());
  const project = workspaceId
    ? store.projects.find((p) => p.id === workspaceId && !p.deletedAt) ?? null
    : null;

  // On a backend that keeps Artifacts as pages, one with a page opens as it (artifactOpen.ts).
  const unifiedPages = useUnifiedPages(project ? project.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID : null);
  const [lightbox, setLightbox] = React.useState<{ src: string; name: string } | null>(null);
  const [selectedTab, setTab] = React.useState<ManageTab>('threads');
  // Settings › Digest off hides the Digests tab; one left open falls back to Threads.
  const digestEnabled = useDigestEnabled();
  const phone = usePhoneLayout();
  useNoticeCornerBelow(phone ? PHONE_HEAD_PX : 0);
  const [measurePage, roomForTwo] = useTwoColumns();
  const twoColumns = roomForTwo && !phone;
  const tab: ManageTab = (selectedTab === 'digests' && !digestEnabled) || (selectedTab === 'settings' && twoColumns) ? 'threads' : selectedTab;
  const [filter, setFilter] = React.useState('');
  const searchRef = React.useRef<HTMLInputElement>(null);
  const clearFilter = React.useCallback(() => {
    setFilter('');
    searchRef.current?.focus();
  }, []);
  const [selectedContextId, setSelectedContextId] = React.useState<string | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<UploadProgressViewState | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const {
    visible: dropzoneVisible,
    fileCount: droppedFileCount,
    onDragEnter: handleDragEnter,
    onDragOver: handleDragOver,
    onDragLeave: handleDragLeave,
    endDrag,
  } = useFileDropZone();
  const [manageMode, setManageMode] = React.useState(false);
  const managedProjectId = project?.id ?? null;
  const live = useLiveThreads(project);
  const lineStore = React.useMemo(() => createThreadLineStore(managedProjectId ?? ''), [managedProjectId]);
  const [renaming, setRenaming] = React.useState(false);
  const renameRef = React.useRef<HTMLInputElement>(null);
  const [menu, setMenu] = React.useState<{ trigger: HTMLElement; x: number; y: number } | null>(null);
  const changeFolder = useChangeWorkspaceFolder(store.projects, store.setProjectCwd);

  const { clearTreeSelection } = store;
  const stopSelecting = React.useCallback(() => {
    clearTreeSelection();
    setManageMode(false);
  }, [clearTreeSelection]);
  // Esc on the page leaves the mode, not only its selection (which the shell clears).
  React.useEffect(() => {
    if (!manageMode) return;
    const onKey = (event: KeyboardEvent) => {
      // A field has its own Esc: the search clears first.
      if (event.target instanceof Element && event.target.closest('input:not([type="checkbox"]), textarea, [contenteditable="true"]')) return;
      if (escapeIsForPage(event, 'all')) stopSelecting();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [manageMode, stopSelecting]);
  // Another workspace opens at rest.
  React.useEffect(() => { setManageMode(false); setRenaming(false); setFilter(''); }, [managedProjectId]);
  // One selection with the sidebar's rows: one begun there shows here, where its bar is.
  const anySelected = store.treeSelection.size > 0;
  React.useEffect(() => {
    if (!anySelected) return;
    setTab('threads');
    setManageMode(true);
  }, [anySelected]);

  // ManageComposer creates a thread through the active-workspace action. The
  // manager can be opened from the all-workspaces page without activating its
  // project first, so align the active workspace on entry before the user can
  // submit into the wrong project.
  // An archived workspace cannot be the active one: archiving it here hands
  // that to another, and the page is on its way to the list.
  const archived = !!project?.archivedAt;
  React.useEffect(() => {
    if (managedProjectId && !archived && activeProjectId !== managedProjectId) {
      selectProject(managedProjectId);
    }
  }, [activeProjectId, managedProjectId, archived, selectProject]);

  const handleAddContext = React.useCallback(async () => {
    if (importing || !project) return;
    const electron = getElectron();
    if (electron?.chooseFiles && isLocalProject(project)) {
      setImporting(true);
      try {
        const r = await electron.chooseFiles();
        if (!r.canceled && r.paths) {
          const existing = (project.artifacts ?? []).map((c) => c.name);
          for (const p of r.paths) {
            const base = p.split('/').pop() ?? p;
            const name = sanitizeContextName(base, existing);
            existing.push(name);
            store.createContext(name, p, { kind: 'reference', type: artifactTypeForPath(p) });
          }
        }
      } catch (err) {
        toast.error(`Add source failed: ${(err as Error).message}`);
      } finally {
        setImporting(false);
      }
      return;
    }
    fileInputRef.current?.click();
  }, [importing, project, store]);

  const progressForFile = React.useCallback(
    (fileName: string, fileIndex: number, fileCount: number) =>
      (progress: UploadProgress) => {
        setUploadProgress({
          fileName,
          fileIndex,
          fileCount,
          phase: progress.phase,
          percent: progress.percent,
        });
      },
    [],
  );

  const handleImportFiles = React.useCallback(async (files: File[]) => {
    if (files.length === 0 || !project) return;
    const electron = getElectron();
    setImporting(true);
    try {
      const existing = (project.artifacts ?? []).map((c) => c.name);
      for (const [fileIndex, file] of files.entries()) {
        const electronPath = electron?.getPathForFile?.(file) ?? null;
        if (electronPath && isLocalProject(project)) {
          const base = electronPath.split('/').pop() ?? electronPath;
          const name = sanitizeContextName(base, existing);
          existing.push(name);
          store.createContext(name, electronPath, { kind: 'reference', type: artifactTypeForPath(electronPath) });
          continue;
        }
        const cwd = project.cwd;
        if (!cwd) {
          toast.error('Workspace has no folder set');
          return;
        }
        const result = await importWorkspaceFileUpload(project.id, cwd, file, {
          onProgress: progressForFile(file.name, fileIndex, files.length),
        });
        store.createContext(result.name, result.filePath, { size: result.size, type: artifactTypeForPath(result.filePath) });
      }
    } catch (err) {
      toast.error(`Add source failed: ${(err as Error).message}`);
    } finally {
      setImporting(false);
      setUploadProgress(null);
    }
  }, [progressForFile, project, store]);

  const handleWebFiles = React.useCallback(async (files: FileList | null) => {
    try {
      await handleImportFiles(files ? Array.from(files) : []);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [handleImportFiles]);

  const handleDrop = React.useCallback(async (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    endDrag();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    // Auto-switch to artifacts tab so the user sees the new entries.
    setTab('artifacts');
    await handleImportFiles(files);
  }, [endDrag, handleImportFiles]);

  if (!project) {
    return (
      <div className="wm-gone ws-surface">
        <span>Workspace not found</span>
        <Button className="ws-fill-btn" onClick={() => onNav('workspaces')}>Workspaces</Button>
      </div>
    );
  }

  const digests = deriveDigests(project, nodes);
  // Select all takes the threads the list shows, under its filter.
  const listedTreeIds = (query: string) => deriveTreeRows(project, nodes, query).flatMap((row) => (row.kind === 'root' ? [row.treeId] : []));
  const changeTab = (next: ManageTab) => {
    if (manageMode && next !== 'threads') stopSelecting();
    setTab(next);
    setFilter('');
  };
  const tabs = [
    { id: 'threads' as const, label: 'Threads', count: listedTreeIds('').length },
    { id: 'artifacts' as const, label: unifiedPages ? 'Pages' : 'Artifacts', count: project.artifacts?.length ?? 0 },
    ...(digestEnabled ? [{ id: 'digests' as const, label: 'Digests', count: digests.length }] : []),
    ...(twoColumns ? [] : [{ id: 'settings' as const, label: 'Settings' }]),
  ];

  const handleOpenNode = (nodeId: string) => {
    store.revealNode(nodeId, { workspaceId: project.id });
    onNav('dashboard');
  };

  const beginRename = () => {
    // On a phone in the same tap, so iOS raises the keyboard for the field;
    // with a pointer once the menu that asked has closed and given focus back.
    const focus = () => { renameRef.current?.focus(); renameRef.current?.select(); };
    flushSync(() => setRenaming(true));
    if (phone) focus();
    else requestAnimationFrame(focus);
  };
  const local = isLocalProject(project);
  // The Workspaces list's own row menu, so both say and do the same. An
  // archived or deleted workspace has no page: those go back to the list.
  const sections = buildWorkspaceRowContextMenu({
    project,
    threadCount: threadsToTrash(project, nodes),
    actions: {
      archiveProject: (id) => { store.archiveProject(id); onNav('workspaces'); },
      unarchiveProject: store.unarchiveProject,
      pinProject: store.pinProject,
      unpinProject: store.unpinProject,
      deleteProject: (id) => { store.deleteProject(id); onNav('workspaces'); },
      beginInlineRename: beginRename,
      openManageWorkspace: () => {},
      // A remote workspace's folders are paths, in the Folders card; a phone has no folder picker.
      changeFolder: local && (!phone || getElectron()) ? (id) => { void changeFolder(id); } : undefined,
    },
  }).map((section) => ({ ...section, items: section.items.filter((item) => item.id !== 'manage') })).filter((section) => section.items.length > 0);
  const runAction = (...ids: string[]) => sections.flatMap((section) => section.items).find((item) => ids.includes(item.id))?.run?.();
  const menuSections: MenuSection[] = [
    { items: [{ id: 'select-threads', label: 'Select threads', run: () => { setTab('threads'); setManageMode(true); } }] },
    ...sections,
  ];

  const settings = (
    <ManageSidebar
      workspace={project}
      onSaveInstructions={(text) => store.setProjectInstructions(project.id, text)}
      onAddFolder={store.addFolder}
      onRemoveFolder={store.removeFolder}
      onUpdateFolderLabel={store.updateFolderLabel}
      onRename={() => runAction('rename')}
      onArchive={() => runAction('archive', 'unarchive')}
      onDelete={() => runAction('delete')}
    />
  );

  return (
    <div
      className="wm-frame ws-surface"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => { void handleDrop(e); }}
    >
      <div ref={measurePage} data-testid="workspace-manage" className="wm term-scrollbar" data-wide={twoColumns || undefined}>
        <div className="wm__grid">
          <main className="wm__main">
            <ManageHeader
              id={project.id}
              name={project.name}
              cwd={project.cwd}
              backendConnectionId={project.backendConnectionId}
              renaming={renaming}
              renameRef={renameRef}
              onRename={(name) => store.renameProject(project.id, name)}
              onRenameEnd={() => setRenaming(false)}
              menuOpen={!!menu}
              onMenu={(trigger) => {
                const box = trigger.getBoundingClientRect();
                setMenu((open) => (open ? null : { trigger, x: box.right, y: box.bottom + 4 }));
              }}
            />
            <ManageComposer
              workspaceId={project.id}
              workspaceName={project.name}
              onSubmitted={() => onNav('dashboard')}
            />
            <ManageTabs tabs={tabs} activeTab={tab} onChange={changeTab} filter={filter} onFilterChange={setFilter} searchRef={searchRef} />
            {tab === 'threads' && (
              <ChatTreeList
                key={project.id}
                workspace={project}
                nodes={nodes}
                filter={filter}
                onClearFilter={clearFilter}
                manageMode={manageMode}
                live={live}
                lineStore={lineStore}
                onOpen={handleOpenNode}
                menuActions={{
                  activateTree: store.activateTree,
                  archiveTree: store.archiveTree,
                  unarchiveTree: store.unarchiveTree,
                  pinTree: store.pinTree,
                  unpinTree: store.unpinTree,
                  renameTree: store.renameTree,
                  deleteTree: store.deleteTree,
                  exportTree: (treeId) => exportPanelEvent.dispatch({ projectId: project.id, treeId }),
                }}
                bulkActions={{
                  treeSelection: store.treeSelection,
                  toggleTreeSelection: store.toggleTreeSelection,
                  clearTreeSelection: store.clearTreeSelection,
                }}
              />
            )}
            {tab === 'artifacts' && (
              <>
                {lightbox && <Lightbox src={lightbox.src} filename={lightbox.name} onClose={() => setLightbox(null)} />}
                <UploadProgressBar progress={uploadProgress} compact />
                <ContextList key={project.id}
                  artifacts={project.artifacts ?? []}
                  empty={unifiedPages ? 'No pages yet' : 'No artifacts yet'}
                  filter={filter}
                  onClearFilter={clearFilter}
                  selectedContextId={selectedContextId}
                  onSelect={setSelectedContextId}
                  onAdd={handleAddContext}
                  onPin={(id) => store.pinContext?.(id)}
                  onDelete={(id) => store.deleteContext?.(id)}
                  onOpen={(artifact) => void openArtifact(artifact, {
                    project,
                    unifiedPages,
                    openPagePane: store.openPagePane,
                    openArtifactPane: store.openArtifactPane,
                    onLightbox: (src) => setLightbox({ src, name: artifact.name }),
                    onPreview: () => showArtifactInDrawer(artifact.id),
                    onError: (message) => toast.error(`Could not open ${artifact.name}: ${message}`),
                  })}
                />
              </>
            )}
            {tab === 'digests' && (
              <DigestList
                digests={digests}
                filter={filter}
                onClearFilter={clearFilter}
                onOpen={handleOpenNode}
                onRebuild={(id) => { void store.refreshDigest(id); }}
                onExport={(id) => exportPanelEvent.dispatch({ projectId: project.id, digestNodeId: id })}
              />
            )}
            {tab === 'settings' && <div className="wm__settings">{settings}</div>}
            {manageMode && tab === 'threads' && (
              <SelectionBar
                count={store.treeSelection.size}
                archived={project.trees.some((tree) => !!tree.archivedAt && store.treeSelection.has(tree.id))}
                onAll={() => store.selectTrees(listedTreeIds(filter))}
                onArchive={store.bulkArchiveTrees}
                onUnarchive={store.bulkUnarchiveTrees}
                onDelete={store.bulkDeleteTrees}
                onDone={stopSelecting}
              />
            )}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={(e) => handleWebFiles(e.target.files)}
              style={{ display: 'none' }}
            />
          </main>
          {twoColumns && <aside className="wm__side term-scrollbar" aria-label="Workspace settings">{settings}</aside>}
        </div>
      </div>
      <FileDropOverlay visible={dropzoneVisible} fileCount={droppedFileCount} label="add as context" />
      <MenuPresence>
        {menu && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            trigger={menu.trigger}
            anchor={menu.trigger.closest('header')}
            sections={menuSections}
            onClose={() => setMenu(null)}
          />
        )}
      </MenuPresence>
    </div>
  );
}
