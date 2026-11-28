import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactEntry, Project } from '../../state/chatTypes';
import type { FilesPaneItem } from '../../state/paneItems';
import { useChatActions, useChatProjects } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { useSideColumn } from './useSideColumn';
import { readWorkspaceFile } from '../../services/workspaceFileReader';
import { getElectron, type FilePreviewResult, type FileTreeEntry } from '../../lib/electronBridge';
import { artifactHostPath, isAbsoluteFilePath } from '../../lib/workspaceFilePath';
import MarkdownContent from '../MarkdownContent';
import { DocIcon, ExternalLinkIcon, SearchIcon } from './icons';
import { DisclosureChevron } from './primitives';
import { isLocalProject } from '../../config/backendConnections';
import { FileHtmlPreview, FilePdfPreview } from './FileDocumentPreview';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { openUnpreviewableFile } from '../../services/openWorkspaceFile';
import { toast } from 'sonner';
import { LoadingNote } from '../ui/Loading';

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

type PreviewState =
  | { phase: 'empty' }
  | { phase: 'loading' }
  | { phase: 'loaded'; result: FilePreviewResult }
  | { phase: 'error'; message: string };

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
          {state?.phase === 'loading' ? <LoadingNote style={{ padding: `4px 8px 4px ${29 + depth * 14}px`, fontSize: 'var(--fs-xs)' }} label="Loading…" slowAfterMs={false} /> : null}
          {state?.phase === 'error' ? <div style={{ padding: `4px 8px 4px ${29 + depth * 14}px`, color: 'var(--term-danger-text)', fontSize: 'var(--fs-xs)' }}>{state.message}</div> : null}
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

function Preview({ selection, project }: { selection: FileSelection | null; project: Project | undefined }) {
  const [state, setState] = useState<PreviewState>({ phase: 'empty' });
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');

  useEffect(() => {
    if (!selection) {
      setState({ phase: 'empty' });
      return;
    }
    let active = true;
    setState({ phase: 'loading' });
    const load = async (): Promise<FilePreviewResult> => {
      // The host path also reaches a symlink artifact's target outside the workspace.
      const path = selection.absolutePath ?? selection.artifactPath;
      if (!path || !project) throw new Error('Failed to read file');
      return readWorkspaceFile({ workspaceId: project.id, local: isLocalProject(project), path });
    };
    void load()
      .then((result) => { if (active) setState({ phase: 'loaded', result }); })
      .catch((error) => { if (active) setState({ phase: 'error', message: error instanceof Error ? error.message : 'Failed to read file' }); });
    return () => { active = false; };
  }, [project, selection]);

  const extension = state.phase === 'loaded' ? state.result.extension.toLowerCase() : '';
  const previewKind = filePreviewKind(`file.${extension}`);
  const isMarkdown = previewKind === 'markdown';
  const isHtml = previewKind === 'html';

  return (
    <div style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ height: 36, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '0 12px', borderBottom: '1px solid var(--term-line)' }}>
        <span aria-hidden style={{ color: 'var(--term-muted)' }}>▱</span>
        <span title={selection?.absolutePath ?? selection?.artifactPath} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: selection ? 'var(--term-mid)' : 'var(--term-muted)', fontSize: 'var(--fs-sm)' }}>
          {selection ? selection.absolutePath ?? selection.artifactPath : '/'}
        </span>
        {state.phase === 'loaded' && state.result.kind === 'text' && (isMarkdown || isHtml) ? (
          <button type="button" className={`t-text-btn${viewMode === 'source' ? ' is-active' : ''}`} aria-pressed={viewMode === 'source'} onClick={() => setViewMode((value) => value === 'rendered' ? 'source' : 'rendered')}>
            Source
          </button>
        ) : null}
        {selection?.absolutePath && getElectron()?.openPath ? (
          <button type="button" className="t-icon-btn" aria-label="Open file externally" title="Open externally" onClick={() => { void getElectron()?.openPath?.(selection.absolutePath!); }}><ExternalLinkIcon /></button>
        ) : null}
      </div>
      <div className="term-scrollbar" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: state.phase === 'loaded' && (state.result.kind === 'pdf' || (isHtml && viewMode === 'rendered')) ? 0 : state.phase === 'loaded' && state.result.kind === 'image' ? 18 : '20px 22px 28px', color: 'var(--term-fg)' }}>
        {state.phase === 'empty' ? (
          <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', color: 'var(--term-muted)', textAlign: 'center' }}>
            <div>
              <DocIcon size={30} aria-hidden="true" className="t-empty-glyph" style={{ display: 'block', margin: '0 auto 12px' }} />
              <div style={{ color: 'var(--term-fg)', fontSize: 'var(--fs-lg)', fontWeight: 500 }}>Open file</div>
              <div style={{ marginTop: 5, fontSize: 'var(--fs-sm)' }}>Select a file from the workspace tree</div>
            </div>
          </div>
        ) : null}
        {state.phase === 'loading' ? <LoadingNote style={{ fontSize: 'var(--fs-sm)' }} label={`Loading ${selection?.label ?? 'file'}…`} resetKey={selection?.label} /> : null}
        {state.phase === 'error' ? <div style={{ color: 'var(--term-danger-text)', fontSize: 'var(--fs-sm)' }}>{state.message}</div> : null}
        {state.phase === 'loaded' && state.result.kind === 'pdf' && <FilePdfPreview title={selection?.label ?? 'PDF'} dataUrl={state.result.dataUrl} />}
        {state.phase === 'loaded' && state.result.kind === 'text' && isHtml && viewMode === 'rendered' && <FileHtmlPreview title={selection?.label ?? 'HTML'} content={state.result.content} />}
        {state.phase === 'loaded' && state.result.kind === 'image' ? (
          <img src={state.result.dataUrl} alt={selection?.label ?? 'Preview'} style={{ display: 'block', maxWidth: '100%', maxHeight: '100%', margin: '0 auto', objectFit: 'contain' }} />
        ) : null}
        {state.phase === 'loaded' && state.result.kind === 'text' && isMarkdown && viewMode === 'rendered' ? (
          <MarkdownContent text={state.result.content} className="prose prose-sm max-w-none wrap-break-word" />
        ) : null}
        {state.phase === 'loaded' && state.result.kind === 'text' && ((!isMarkdown && !isHtml) || viewMode === 'source') ? (
          <pre style={{ margin: 0, minWidth: 'max-content', whiteSpace: 'pre', fontFamily: 'var(--message-code-font, monospace)', fontSize: 'var(--fs-md)', lineHeight: 1.6, color: 'var(--term-mid)', tabSize: 2 }}>{state.result.content}</pre>
        ) : null}
      </div>
    </div>
  );
}

export default function FilesPane({ item }: { item: FilesPaneItem }) {
  const { projects } = useChatProjects();
  const { focusPane } = useChatActions();
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const roots = useMemo(() => workspaceRoots(project), [project]);
  const rootsKey = roots.join('\0');
  const { style: shellStyle, recede } = usePaneShellStyle(item.id);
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
        <Preview key={selection?.id} selection={selection} project={project} />
        <aside ref={side.columnRef} style={{ position: 'relative', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--term-line)' }}>
          <div style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 9px', borderBottom: '1px solid var(--term-line)' }}>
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
                    {directories[root]?.phase === 'loading' ? <LoadingNote style={{ padding: '5px 12px 5px 29px', fontSize: 'var(--fs-xs)' }} label="Loading…" slowAfterMs={false} /> : null}
                    {directories[root]?.phase === 'error' ? <div style={{ padding: '5px 12px 5px 29px', color: 'var(--term-danger-text)', fontSize: 'var(--fs-xs)' }}>{(directories[root] as Extract<DirectoryState, { phase: 'error' }>).message}</div> : null}
                    {directories[root]?.entries.map((entry) => (
                      <TreeRow key={entry.path} entry={entry} depth={0} directories={directories} expanded={expanded} filter={normalizedFilter} selectedPath={selection?.absolutePath} onToggle={toggleDirectory} onSelect={(chosen) => selectFile({ id: chosen.path, label: chosen.name, absolutePath: chosen.path })} />
                    ))}
                  </div>
                ) : null}
              </section>
            ))}
            {artifactSelections.length > 0 ? (
              <section style={{ borderTop: '1px solid var(--term-line)', paddingTop: 6 }}>
                <div style={{ height: 25, display: 'flex', alignItems: 'center', padding: '0 9px', color: 'var(--term-muted)', fontSize: 'var(--fs-xs)', fontWeight: 600, letterSpacing: 'var(--ls-wide)' }}>ARTIFACTS</div>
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
