import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactEntry, Project } from '../../state/chatTypes';
import type { FilesPaneItem } from '../../state/paneItems';
import { useChatActions, useChatProjects, useChatStore } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { useSideColumn } from './useSideColumn';
import { fileReadFailure, readWorkspaceFile } from '../../services/workspaceFileReader';
import { getElectron, type FilePreviewResult, type FileTreeEntry } from '../../lib/electronBridge';
import { artifactHostPath, isAbsoluteFilePath } from '../../lib/workspaceFilePath';
import ContextMenu from '../ContextMenu';
import FileFrame, { fileViewOf, hasTwoViews, type ShownFile } from './FileFrame';
import FileUnreadable from './FileUnreadable';
import { FileFolder, FileMenuFoot, FileSourceToggle } from './FileBarParts';
import { fileFacts, fileFolderOf, fileNameOf, useFileActions } from './useFileActions';
import { PaneKindIcon } from './paneKindIcon';
import { DocIcon, MoreIcon, SearchIcon } from './icons';
import { DisclosureChevron } from './primitives';
import { isLocalProject } from '../../config/backendConnections';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { openUnpreviewableFile } from '../../services/openWorkspaceFile';
import { toast } from 'sonner';
import { PaneLoadNote, usePaneLoadArrival } from './PaneLoadArrival';
import { useFirstAppearance } from './paneStatusMotion';
import { previewImageSize } from './previewImageSize';
import { LoadingNote } from '../ui/Loading';
import './FilesPane.css';

type DirectoryState =
  | { phase: 'loading'; entries: FileTreeEntry[] }
  | { phase: 'loaded'; entries: FileTreeEntry[] }
  | { phase: 'error'; entries: FileTreeEntry[]; message: string };

interface FileSelection {
  id: string;
  label: string;
  absolutePath?: string;
  artifactPath?: string;
}

type PreviewFile = ShownFile & { size: number; modifiedAt: number };

const FILES_PREVIEW = { 'data-files-preview': '' };

type PreviewState =
  | { phase: 'empty' }
  | { phase: 'loading' }
  /** `selection` is the file this is of: it stays on screen while another file's read runs (ST-14). */
  | { phase: 'loaded'; file: PreviewFile; selection: FileSelection }
  | { phase: 'error'; missing: boolean; message: string };

function basename(value: string): string {
  return value.split('/').filter(Boolean).pop() ?? value;
}

export function workspaceRoots(project: Project | undefined): string[] {
  if (!project || !isLocalProject(project)) return [];
  const candidates = project.folders?.length
    ? project.folders.map((folder) => folder.path)
    : project.cwd ? [project.cwd] : [];
  return [...new Set(candidates.map((root) => root.replace(/\/$/, '')).filter(Boolean))];
}

export function resolveArtifactSelection(artifact: ArtifactEntry, project: Project | undefined): FileSelection | null {
  if (!artifact.filePath || artifact.type === 'link') return null;
  const id = `artifact:${artifact.id}`;
  // folders[0] is the cwd; a project without a cwd keeps its first folder.
  const cwd = project?.cwd ?? project?.folders?.[0]?.path;
  const absolutePath = project && isLocalProject(project) ? artifactHostPath(artifact, { cwd }) ?? undefined : undefined;
  if (absolutePath && isAbsoluteFilePath(artifact.filePath)) return { id, label: artifact.name, absolutePath };
  return { id, label: artifact.name, absolutePath, artifactPath: artifact.filePath };
}

function isTreeMatch(entry: FileTreeEntry, filter: string, directories: Record<string, DirectoryState>): boolean {
  if (!filter) return true;
  if (entry.name.toLocaleLowerCase().includes(filter)) return true;
  if (entry.kind !== 'directory') return false;
  return directories[entry.path]?.entries.some((child) => isTreeMatch(child, filter, directories)) ?? false;
}

function DirectoryError({ state, padding }: { state?: DirectoryState; padding: string }) {
  const fade = useFirstAppearance(state?.phase === 'error');
  if (state?.phase !== 'error') return null;
  return <div role="alert" data-pane-notice-arrived={fade || undefined} style={{ padding, color: 'var(--term-danger-text)', fontSize: 'var(--fs-xs)' }}>{state.message}</div>;
}

const TreeRow = memo(function TreeRow({
  entry,
  depth,
  directories,
  expanded,
  filter,
  selectedPath,
  onToggle,
  onSelect,
}: {
  entry: FileTreeEntry;
  depth: number;
  directories: Record<string, DirectoryState>;
  expanded: ReadonlySet<string>;
  filter: string;
  selectedPath?: string;
  onToggle: (path: string) => void;
  onSelect: (entry: FileTreeEntry) => void;
}) {
  if (!isTreeMatch(entry, filter, directories)) return null;
  const isDirectory = entry.kind === 'directory';
  const isExpanded = expanded.has(entry.path) || filter.length > 0;
  const state = directories[entry.path];
  return (
    <>
      <button
        type="button"
        onClick={() => isDirectory ? onToggle(entry.path) : onSelect(entry)}
        title={entry.path}
        className={selectedPath === entry.path ? 't-row-hover is-active' : 't-row-hover'}
        style={{
          width: '100%',
          minHeight: 27,
          display: 'grid',
          gridTemplateColumns: '16px minmax(0, 1fr)',
          alignItems: 'center',
          gap: 4,
          padding: `3px 7px 3px ${7 + depth * 14}px`,
          border: 0,
          background: selectedPath === entry.path ? 'var(--term-alt)' : 'transparent',
          color: selectedPath === entry.path ? 'var(--term-fg)' : 'var(--term-mid)',
          cursor: 'pointer',
          fontFamily: 'var(--ui-font)',
          fontSize: 'var(--fs-sm)',
          textAlign: 'left',
        }}
      >
        {isDirectory
          ? <DisclosureChevron open={isExpanded} style={{ color: 'var(--term-muted)', fontFamily: 'var(--font-mono)', textAlign: 'center' }} />
          : <span aria-hidden style={{ color: 'var(--term-muted)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>·</span>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
      </button>
      {isDirectory && isExpanded ? (
        <div>
          {state?.phase === 'loading' ? <LoadingNote style={{ padding: `4px 8px 4px ${29 + depth * 14}px`, fontSize: 'var(--fs-xs)' }} label="Loading…" delayed slowAfterMs={false} /> : null}
          <DirectoryError state={state} padding={`4px 8px 4px ${29 + depth * 14}px`} />
          {state?.entries.map((child) => (
            <TreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              directories={directories}
              expanded={expanded}
              filter={filter}
              selectedPath={selectedPath}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </>
  );
});

function Preview({ paneId, selection, project, surface }: {
  paneId: string;
  selection: FileSelection | null;
  project: Project | undefined;
  surface: string;
}) {
  const { focusedPane } = useChatStore();
  const [state, setState] = useState<PreviewState>({ phase: 'empty' });
  const contentRef = useRef<HTMLDivElement>(null);
  const seenLoader = usePaneLoadArrival(contentRef, state.phase === 'loaded', true);
  const errorFade = useFirstAppearance(state.phase === 'error');
  // The file whose read is in flight. While a loaded preview is on screen it stays, aria-busy, until this one lands.
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Source or rendered, per file: another file opens rendered.
  const [sourceView, setSourceView] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!selection) {
      setState({ phase: 'empty' });
      setPendingId(null);
      return;
    }
    let active = true;
    // Nothing loaded yet: the delayed note's place; otherwise the last preview holds (ST-14).
    setState((previous) => (previous.phase === 'loaded' ? previous : { phase: 'loading' }));
    setPendingId(selection.id);
    const load = async (): Promise<FilePreviewResult> => {
      // The host path also reaches a symlink artifact's target outside the workspace.
      const path = selection.absolutePath ?? selection.artifactPath;
      if (!path || !project) throw new Error('Couldn’t read the file.');
      return readWorkspaceFile({ workspaceId: project.id, local: isLocalProject(project), path });
    };
    void load()
      .then(async (result) => {
        const file: PreviewFile = {
          name: selection.label,
          extension: result.extension.toLowerCase(),
          format: result.kind,
          content: result.kind === 'text' ? result.content : result.dataUrl,
          imageSize: result.kind === 'image' ? await previewImageSize(result.dataUrl) : undefined,
          size: result.size,
          modifiedAt: result.modifiedAt,
        };
        if (!active) return;
        // One commit: the new content replaces the held one as the busy mark goes.
        setState({ phase: 'loaded', file, selection });
        setPendingId(null);
      })
      .catch((error) => {
        if (!active) return;
        setState({ phase: 'error', ...fileReadFailure(error) });
        setPendingId(null);
      });
    return () => { active = false; };
  }, [project, selection, reloadKey]);

  const shown = state.phase === 'loaded' ? state.selection : null;
  const headerFile = shown ?? selection;
  const path = headerFile?.absolutePath ?? headerFile?.artifactPath ?? '';
  const folder = fileFolderOf(path, project?.cwd);
  const viewMode: 'rendered' | 'source' = shown && sourceView === shown.id ? 'source' : 'rendered';
  const view = state.phase === 'loaded' ? fileViewOf(state.file, viewMode) : null;
  const actions = useFileActions({ paneId, path, hostPath: headerFile?.absolutePath ?? null, view, reload });
  const facts = useMemo(() => (state.phase === 'loaded' ? fileFacts(state.file) : ''), [state]);

  return (
    <div style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="files-preview__bar" onContextMenu={headerFile ? (event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); } : undefined}>
        {headerFile && <>
          <PaneKindIcon kind="file" fileName={fileNameOf(path) || headerFile.label} />
          <span className="files-preview__name" title={path}>{headerFile.label}</span>
          <FileFolder folder={folder} path={path} />
          <span className="files-preview__gap" />
          {state.phase === 'loaded' && hasTwoViews(state.file) && (
            <FileSourceToggle on="row" source={{ on: viewMode === 'source', toggle: () => setSourceView(viewMode === 'rendered' ? shown!.id : null) }} />
          )}
          <button type="button" className="t-icon-btn" aria-label={`Actions for ${headerFile.label}`} aria-haspopup="menu" aria-expanded={!!menu} onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu((open) => (open ? null : { x: box.left, y: box.bottom + 4 }));
          }}><MoreIcon /></button>
        </>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} sections={[{ items: actions }]} foot={<FileMenuFoot bar={{ folder, facts }} />} />}
      <FileFrame key={shown?.id} paneId={paneId} focused={focusedPane === paneId} file={state.phase === 'loaded' ? state.file : null} view={view} scrollRef={contentRef}
        busy={pendingId !== null && state.phase === 'loaded'} surface={surface} scrollProps={FILES_PREVIEW}>
        {state.phase === 'empty' ? (
          <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', color: 'var(--term-muted)', textAlign: 'center' }}>
            <div>
              <DocIcon size={30} aria-hidden="true" className="t-empty-glyph" style={{ display: 'block', margin: '0 auto 12px' }} />
              <div style={{ color: 'var(--term-fg)', fontSize: 'var(--fs-lg)', fontWeight: 500 }}>Open file</div>
              <div style={{ marginTop: 5, fontSize: 'var(--fs-sm)' }}>Select a file from the workspace tree</div>
            </div>
          </div>
        ) : null}
        {state.phase === 'loading' ? <PaneLoadNote seen={seenLoader} style={{ padding: '12px 24px', fontSize: 'var(--fs-sm)' }} label={`Loading ${selection?.label ?? 'file'}…`} resetKey={selection?.id} /> : null}
        {state.phase === 'error' && headerFile ? <FileUnreadable name={headerFile.label} folder={folder} path={path} failure={state} arrived={errorFade} onRetry={reload} /> : null}
      </FileFrame>
    </div>
  );
}

export default function FilesPane({ item }: { item: FilesPaneItem }) {
  const { projects } = useChatProjects();
  const { focusPane } = useChatActions();
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const roots = useMemo(() => workspaceRoots(project), [project]);
  const rootsKey = roots.join('\0');
  const { style: shellStyle, recede, surface } = usePaneShellStyle(item.id);
  const side = useSideColumn('files-tree', 'Resize file tree');
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const directoriesRef = useRef(directories);
  directoriesRef.current = directories;
  const loadingDirectoriesRef = useRef<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<FileSelection | null>(null);

  function selectFile(file: FileSelection) {
    const path = file.artifactPath ?? file.absolutePath;
    if (project && path && !filePreviewKind(path)) {
      void openUnpreviewableFile(path, project).catch(error => toast.error(error.message));
      return;
    }
    setSelection(file);
  }

  const loadDirectory = useCallback(async (directory: string) => {
    const current = directoriesRef.current[directory];
    if (current?.phase === 'loaded' || loadingDirectoriesRef.current.has(directory)) return;
    loadingDirectoriesRef.current.add(directory);
    setDirectories((previous) => ({ ...previous, [directory]: { phase: 'loading', entries: previous[directory]?.entries ?? [] } }));
    try {
      const electron = getElectron();
      if (!electron?.listDirectory) throw new Error('Desktop file browsing is unavailable');
      const entries = await electron.listDirectory(directory, roots);
      setDirectories((previous) => ({ ...previous, [directory]: { phase: 'loaded', entries } }));
    } catch (error) {
      setDirectories((previous) => ({
        ...previous,
        [directory]: { phase: 'error', entries: previous[directory]?.entries ?? [], message: error instanceof Error ? error.message : 'Unable to list directory' },
      }));
    } finally {
      loadingDirectoriesRef.current.delete(directory);
    }
  }, [rootsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadingDirectoriesRef.current.clear();
    setDirectories({});
    setExpanded(new Set(roots));
    setSelection(null);
    for (const root of roots) void loadDirectory(root);
  }, [loadDirectory, rootsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleDirectory = useCallback((directory: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(directory)) next.delete(directory);
      else next.add(directory);
      return next;
    });
    void loadDirectory(directory);
  }, [loadDirectory]);

  const artifactSelections = useMemo(
    () => (project?.artifacts ?? []).flatMap((artifact) => {
      const resolved = resolveArtifactSelection(artifact, project);
      return resolved ? [resolved] : [];
    }),
    [project],
  );
  const deferredFilter = useDeferredValue(filter);
  const normalizedFilter = deferredFilter.trim().toLocaleLowerCase();

  return (
    <div
      data-pane-id={item.id}
      data-pane-kind="files"
      className="terminal-pane"
      onMouseDown={() => focusPane(item.id)}
      style={shellStyle}
    >
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'grid', gridTemplateColumns: side.columns }}>
        <Preview paneId={item.id} selection={selection} project={project} surface={surface} />
        <aside ref={side.columnRef} style={{ position: 'relative', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--term-pane-line)' }}>
          <div style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 9px' }}>
            <label className="ui-search ui-search--compact">
              <SearchIcon size="sm" style={{ flexShrink: 0 }} />
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter files…" aria-label="Filter files" />
            </label>
          </div>
          <div className="term-scrollbar" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '5px 0 14px' }}>
            {roots.length === 0 ? <div style={{ padding: '10px 12px', color: 'var(--term-muted)', fontSize: 'var(--fs-sm)' }}>No workspace folders</div> : null}
            {roots.map((root) => (
              <section key={root} style={{ marginBottom: 7 }}>
                <button type="button" onClick={() => toggleDirectory(root)} title={root} className="t-row-hover" style={{ width: '100%', height: 28, display: 'grid', gridTemplateColumns: '17px minmax(0, 1fr)', alignItems: 'center', gap: 4, padding: '0 8px', border: 0, background: 'transparent', color: 'var(--term-fg)', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-sm)', fontWeight: 600, textAlign: 'left', cursor: 'pointer' }}>
                  <DisclosureChevron open={expanded.has(root)} style={{ justifySelf: 'start', color: 'var(--term-muted)' }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{basename(root) || root}</span>
                </button>
                {expanded.has(root) ? (
                  <div>
                    {directories[root]?.phase === 'loading' ? <LoadingNote style={{ padding: '5px 12px 5px 29px', fontSize: 'var(--fs-xs)' }} label="Loading…" delayed slowAfterMs={false} /> : null}
                    <DirectoryError state={directories[root]} padding="5px 12px 5px 29px" />
                    {directories[root]?.entries.map((entry) => (
                      <TreeRow key={entry.path} entry={entry} depth={0} directories={directories} expanded={expanded} filter={normalizedFilter} selectedPath={selection?.absolutePath} onToggle={toggleDirectory} onSelect={(chosen) => selectFile({ id: chosen.path, label: chosen.name, absolutePath: chosen.path })} />
                    ))}
                  </div>
                ) : null}
              </section>
            ))}
            {artifactSelections.length > 0 ? (
              <section style={{ marginTop: 16 }}>
                <div className="t-small-heading files-pane__section" style={{ height: 25, display: 'flex', alignItems: 'center', padding: '0 9px' }}>Artifacts</div>
                {artifactSelections.filter((artifact) => !normalizedFilter || artifact.label.toLocaleLowerCase().includes(normalizedFilter)).map((artifact) => (
                  <button key={artifact.id} type="button" onClick={() => selectFile(artifact)} title={artifact.absolutePath ?? artifact.artifactPath} className={selection?.id === artifact.id ? 't-row-hover is-active' : 't-row-hover'} style={{ width: '100%', minHeight: 28, display: 'grid', gridTemplateColumns: '20px minmax(0, 1fr)', alignItems: 'center', gap: 4, padding: '3px 9px', border: 0, background: selection?.id === artifact.id ? 'var(--term-alt)' : 'transparent', color: selection?.id === artifact.id ? 'var(--term-fg)' : 'var(--term-mid)', cursor: 'pointer', fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-sm)', textAlign: 'left' }}>
                    <span aria-hidden style={{ color: 'var(--term-accent)', textAlign: 'center' }}>▤</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{artifact.label}</span>
                  </button>
                ))}
              </section>
            ) : null}
          </div>
          {side.handle}
        </aside>
      </div>
      {recede}
    </div>
  );
}
