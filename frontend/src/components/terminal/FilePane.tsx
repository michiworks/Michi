import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FilePaneItem, SourceLocation } from '../../state/paneItems';
import { useChatActions, useChatProjects, useChatStore, ChatNodeStoreContext } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { fileReadFailure, readWorkspaceFile } from '../../services/workspaceFileReader';
import { hostPathFor } from '../../lib/workspaceFilePath';
import SelectionActions from '../SelectionActions';
import { formatQuotedMessage, QuoteSource } from '../../lib/quoteFormat';
import { computeTextSelector, rangeToOffsets, type TextSelector } from '../../lib/textSelector';
import { ChevronDownIcon } from './icons';
import { usePaneViewState } from './PaneViewState';
import { isLocalProject, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { createFileReadSnapshot, isFileFeedbackTargetValid, type FileFeedbackTarget, type FileReadSnapshot } from '../../state/fileFeedback';
import type { ChatNodeState } from '../../state/chatTypes';
import type { BranchModelSelection } from 'michi-shared';
import { resolveNodeBinding } from '../../state/nodeBindingResolution';
import { findTreeIdForNode } from '../../state/tree';
import { PaneLoadNote, usePaneLoadArrival } from './PaneLoadArrival';
import { useFirstAppearance } from './paneStatusMotion';
import { useFresh } from '../../motion/useFresh';
import { previewImageSize } from './previewImageSize';
import FileFrame, { fileViewOf, hasTwoViews, type ShownFile } from './FileFrame';
import FileUnreadable from './FileUnreadable';
import { usePublishFilePaneBar, type FilePaneBar } from './filePaneBar';
import { centreLine, readBefore, readingPart, returnToPart, settleNewVersion, type FileBefore, type ReadingPart } from './filePlace';
import { countLines, fileFacts, fileFolderOf, fileNameOf, useFileActions } from './useFileActions';

const FILE_BODY = { 'data-file-body': '' };
/** How long the bar says "Updated". */
const UPDATED_MS = 2800;

type FileReadRequest = Pick<FilePaneItem, 'filePath' | 'projectId' | 'treeId' | 'sourceReferencePath'> & {
  backendConnectionId: string;
  reloadKey: number;
};

type LoadedFile = ShownFile & {
  phase: 'loaded';
  request: FileReadRequest;
  size: number;
  modifiedAt: number;
  resolvedFilePath: string;
  snapshot: FileReadSnapshot;
  sourceReferenceFallback?: boolean;
};

type LoadState =
  | { phase: 'loading' }
  | LoadedFile
  | { phase: 'error'; missing: boolean; message: string };

interface CapturedFileSelection {
  source: QuoteSource;
  target: FileFeedbackTarget | null;
}

function getSelectionSourceLabel(context: unknown): string | undefined {
  return (context as CapturedFileSelection | null)?.source.name;
}

export default function FilePane({ item, contentMaxWidth = null }: {
  item: FilePaneItem;
  /** The reading width of a pane alone in the strip or zoomed (Dashboard), as a chat's. */
  contentMaxWidth?: number | null;
}) {
  const { projects } = useChatProjects();
  const { focusPane, updatePaneItem, createChildChat, addPendingComment } = useChatActions();
  // Keep destination choices current when threads are deleted or archived.
  const { agentStatus, agentStatusConnectionId, focusedPane } = useChatStore();
  const nodeStore = useContext(ChatNodeStoreContext)!;
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const { style: shellStyle, recede, surface } = usePaneShellStyle(item.id);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  // A read in flight while loaded content stays on screen (ST-14).
  const [pending, setPending] = useState(false);
  const errorFade = useFirstAppearance(state.phase === 'error');
  // `auto`: asked for by a change on disk, not by the reader.
  const [{ reloadKey, auto }, setReload] = useState({ reloadKey: 0, auto: false });
  const reload = useCallback(() => setReload((last) => ({ reloadKey: last.reloadKey + 1, auto: false })), []);
  // A passage of the file is being answered: a new version waits for that to end, or for a press.
  const [held, setHeld] = useState(false);
  // A change on disk that could not be read yet: what is on screen stays, and the bar offers Reload.
  const [missed, setMissed] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const backendConnectionId = project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
  const { projectId, treeId, filePath, sourceReferencePath } = item;
  const request = useMemo<FileReadRequest>(() => ({ backendConnectionId, projectId, treeId, filePath, sourceReferencePath, reloadKey }),
    [backendConnectionId, projectId, treeId, filePath, sourceReferencePath, reloadKey]);
  const loadRef = useRef<{ request: FileReadRequest; promise: Promise<LoadState> } | null>(null);
  const diskStateRef = useRef(item.diskState);
  diskStateRef.current = item.diskState;
  const loaded = state.phase === 'loaded';
  const shownRef = useRef<LoadedFile | null>(null);
  shownRef.current = loaded ? state : null;
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const fresh = useFresh(item.createdAt);
  const seenLoader = usePaneLoadArrival(contentScrollRef, state.phase === 'loaded', fresh);
  const viewState = usePaneViewState();
  const feedbackDraftKey = JSON.stringify([project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID, item.projectId, item.treeId, item.filePath, item.sourceReferencePath ?? null]);
  const viewIdentity = JSON.stringify([item.createdAt, item.projectId, item.treeId, project?.backendConnectionId ?? null, item.filePath, item.sourceReferencePath ?? null, item.viewMode]);
  /** What was on screen when a new version landed, until it is settled in its place. */
  const beforeRef = useRef<FileBefore | null>(null);
  /** Track the exact source-location request already handled. A reopened link
   *  receives a new object even when it targets the same line. */
  const scrolledToRef = useRef<SourceLocation | undefined>(undefined);
  const resolvedFilePath = state.phase === 'loaded'
    ? state.resolvedFilePath
    : item.sourceReferencePath ?? item.filePath;
  const currentRead = state.phase === 'loaded' && state.request === request;
  const sourceLocation = currentRead && (!sourceReferencePath || state.sourceReferenceFallback) ? item.sourceLocation : undefined;
  const lineCount = useMemo(() => (state.phase === 'loaded' && state.format === 'text' ? countLines(state.content) : 0), [state]);

  const getTargetNodes = useCallback(() => {
    const nodes: Record<string, ChatNodeState> = {};
    for (const candidate of projects) {
      for (const id of candidate.chatIds) {
        const node = nodeStore.getNode(id);
        if (node) nodes[id] = node;
      }
    }
    return nodes;
  }, [projects, nodeStore]);

  const captureSelectionContext = useCallback((text: string, range: Range): CapturedFileSelection | null => {
    if (state.phase !== 'loaded') return null;
    const offsets = contentScrollRef.current
      ? rangeToOffsets(range, contentScrollRef.current, state.content) : null;
    // A rendered Markdown selection may not map back to raw Markdown. Keep
    // the exact passage and version without inventing positions in that case.
    const selector: TextSelector = offsets
      ? computeTextSelector(state.content, offsets.startOffset, offsets.endOffset)
      : { exact: text };
    const target: FileFeedbackTarget | null = item.originChatNodeId && state.snapshot.treeId ? {
      backendConnectionId: state.snapshot.backendConnectionId,
      projectId: state.snapshot.projectId,
      treeId: state.snapshot.treeId,
      nodeId: item.originChatNodeId,
    } : null;
    setFeedbackError(null);
    return {
      source: { type: 'artifact', name: state.name, filePath: state.resolvedFilePath, selector, snapshot: state.snapshot },
      target: target && isFileFeedbackTargetValid(target, projects, getTargetNodes()) ? target : null,
    };
  }, [state, item.originChatNodeId, item.projectId, item.treeId, projects, getTargetNodes]);

  const validatedSelection = useCallback((context: unknown): CapturedFileSelection | null => {
    const selection = context as CapturedFileSelection | null;
    if (!selection?.source.snapshot || !selection.target
      || selection.source.snapshot.projectId !== selection.target.projectId
      || selection.source.snapshot.backendConnectionId !== selection.target.backendConnectionId
      || (selection.source.snapshot.treeId != null && selection.source.snapshot.treeId !== selection.target.treeId)
      || !isFileFeedbackTargetValid(selection.target, projects, getTargetNodes())) {
      setFeedbackError('Choose an available thread in this tree. Your text is kept.');
      return null;
    }
    setFeedbackError(null);
    return selection;
  }, [projects, getTargetNodes]);

  const handleBranch = useCallback(
    (quoted: string, prompt: string, _anchorMessageId?: string, _range?: Range, context?: unknown, branchSelection?: BranchModelSelection) => {
      const selection = validatedSelection(context);
      if (!selection?.target) return false;
      void createChildChat(
        selection.target.nodeId,
        formatQuotedMessage(quoted, prompt, selection.source),
        { quotedText: quoted, displayText: prompt, quoteSource: selection.source, ...(branchSelection ? { branchSelection } : {}) },
      ).catch(() => {});
      return true;
    },
    [validatedSelection, createChildChat],
  );

  const handleComment = useCallback(
    (quoted: string, body: string, _range?: Range, context?: unknown) => {
      const selection = validatedSelection(context);
      if (!selection?.target) return false;
      const accepted = addPendingComment(selection.target.nodeId, quoted, body, selection.source, selection.target);
      if (accepted === false) setFeedbackError('That thread is no longer available. Your text is kept. Choose another thread.');
      return accepted;
    },
    [validatedSelection, addPendingComment],
  );

  const renderSelectionContext = useCallback((context: unknown, replace: (next: unknown) => void) => {
    const selection = context as CapturedFileSelection | null;
    if (!selection?.source.snapshot) return <div role="status">Select text after the file finishes loading.</div>;
    const snapshot = selection.source.snapshot;
    const nodes = getTargetNodes();
    const sourceProject = projects.find(candidate => candidate.id === snapshot.projectId);
    const options = Object.values(nodes).flatMap(node => {
      const treeId = snapshot.treeId ?? (sourceProject ? findTreeIdForNode(node.nodeId, sourceProject) : null);
      const target = treeId ? {
        backendConnectionId: snapshot.backendConnectionId, projectId: snapshot.projectId, treeId, nodeId: node.nodeId,
      } : null;
      return target && isFileFeedbackTargetValid(target, projects, nodes) ? [{ node, target }] : [];
    });
    const selectedAvailable = options.some(({ node }) => node.nodeId === selection.target?.nodeId);
    const previousVersion = state.phase !== 'loaded' || state.snapshot.contentHash !== snapshot.contentHash
      || state.snapshot.backendConnectionId !== snapshot.backendConnectionId;
    return (
      <div className="file-selection-context">
        <label className="file-selection-target">
          <span>Send to</span>
          <span className="file-selection-picker">
            <select aria-label="File feedback thread" value={selectedAvailable ? selection.target!.nodeId : ''}
              title={selectedAvailable ? nodes[selection.target!.nodeId].title || 'Untitled thread' : 'Choose a thread'}
              onChange={(event) => {
                const nodeId = event.target.value;
                setFeedbackError(null);
                replace({ ...selection, target: options.find(option => option.node.nodeId === nodeId)?.target ?? null });
              }}>
              <option value="">Choose a thread</option>
              {options.map(({node}) => <option key={node.nodeId} value={node.nodeId}>{node.title || 'Untitled thread'}</option>)}
            </select>
            <ChevronDownIcon size="sm" />
          </span>
        </label>
        {previousVersion && <span role="status">File changed since this selection.</span>}
        {feedbackError ? <span role="status">{feedbackError}</span> : null}
      </div>
    );
  }, [feedbackError, getTargetNodes, projects, state]);

  useEffect(() => {
    let active = true;
    // A reload can reuse DOM text nodes. Remove the native range before
    // replacing their text, while SelectionActions keeps an open comment's
    // captured passage and version independently.
    const nativeSelection = window.getSelection();
    if (nativeSelection?.rangeCount && contentScrollRef.current?.contains(nativeSelection.getRangeAt(0).commonAncestorContainer)) {
      nativeSelection.removeAllRanges();
    }
    // Content already shown holds, aria-busy, until the new read lands; a first read shows the delayed note.
    setState((previous) => (previous.phase === 'loaded' ? previous : { phase: 'loading' }));
    setPending(true);
    // This read answers the change. Another one while it runs marks the pane again and is read after it.
    const wasRemoved = diskStateRef.current === 'removed';
    if (diskStateRef.current === 'changed') updatePaneItem(item.id, { diskState: undefined });
    const loadPath = async (targetPath: string): Promise<LoadedFile> => {
      const result = await readWorkspaceFile({ workspaceId: request.projectId, local: isLocalProject({ id: request.projectId, backendConnectionId: request.backendConnectionId }), path: targetPath });
      const content = result.kind === 'text' ? result.content : result.dataUrl;
      return {
        phase: 'loaded',
        request,
        name: fileNameOf(targetPath),
        content,
        format: result.kind,
        imageSize: result.kind === 'image' ? await previewImageSize(result.dataUrl) : undefined,
        size: result.size,
        modifiedAt: result.modifiedAt,
        extension: result.extension,
        resolvedFilePath: targetPath,
        snapshot: await createFileReadSnapshot(content, {
          backendConnectionId: request.backendConnectionId, projectId: request.projectId, treeId: request.treeId, resolvedFilePath: targetPath, size: result.size, modifiedAt: result.modifiedAt,
        }),
      };
    };
    const load = async (): Promise<LoadState> => {
      try {
        if (request.sourceReferencePath) {
          try {
            return await loadPath(request.sourceReferencePath);
          } catch {
            return {
              ...await loadPath(request.filePath),
              sourceReferenceFallback: true,
            };
          }
        }
        return await loadPath(request.filePath);
      } catch (error) {
        return { phase: 'error', ...fileReadFailure(error) };
      }
    };
    if (loadRef.current?.request !== request) loadRef.current = { request, promise: load() };
    void loadRef.current.promise.then((next) => {
      if (!active) return;
      // One commit: the new content replaces the held one as the busy mark goes.
      setPending(false);
      const shown = shownRef.current;
      if (next.phase === 'error' && shown && auto) {
        setMissed(true);
        return;
      }
      setMissed(false);
      if (next.phase === 'loaded' && wasRemoved && diskStateRef.current === 'removed') updatePaneItem(item.id, { diskState: undefined });
      if (next.phase === 'loaded' && shown?.resolvedFilePath === next.resolvedFilePath && shown.snapshot.contentHash !== next.snapshot.contentHash) {
        beforeRef.current = contentScrollRef.current && readBefore(contentScrollRef.current);
        setUpdatedAt(Date.now());
      }
      setState(next);
    });
    return () => { active = false; };
  }, [request, auto, item.id, updatePaneItem]);

  useLayoutEffect(() => {
    const before = beforeRef.current;
    beforeRef.current = null;
    return before && contentScrollRef.current ? settleNewVersion(contentScrollRef.current, before) : undefined;
  }, [state]);

  // The file changed on disk: read it again, unless a comment on it is being written.
  const stale = item.diskState === 'changed';
  const settled = state.phase !== 'loading';
  useEffect(() => {
    if (stale && settled && !pending && !held) setReload((last) => ({ reloadKey: last.reloadKey + 1, auto: true }));
  }, [stale, settled, pending, held]);

  useEffect(() => {
    if (updatedAt === null) return undefined;
    const timer = setTimeout(() => setUpdatedAt(null), UPDATED_MS);
    return () => clearTimeout(timer);
  }, [updatedAt]);

  // Dashboard navigation may unmount this view. Retain only the reading
  // position; reopen the file normally and restore after the same revision loads.
  useLayoutEffect(() => {
    if (!currentRead || !viewState) return;
    const container = contentScrollRef.current;
    if (!container) return;
    let settle = () => {};
    const saved = viewState.read(item, viewIdentity);
    if (saved && saved.resolvedFilePath === state.resolvedFilePath
      && saved.modifiedAt === state.modifiedAt && saved.size === state.size
      && saved.sourceLocation === sourceLocation) {
      // Not when it is there already: the effect also runs again under a reader who is scrolling.
      const away = container.scrollTop !== saved.scrollTop;
      container.scrollTop = saved.scrollTop;
      container.scrollLeft = saved.scrollLeft;
      if (away && saved.reading) settle = returnToPart(container, saved.reading);
      scrolledToRef.current = sourceLocation;
    }
    const save = (reading?: ReadingPart) => viewState.write(item, viewIdentity, {
      scrollTop: container.scrollTop,
      scrollLeft: container.scrollLeft,
      reading,
      resolvedFilePath: state.resolvedFilePath,
      modifiedAt: state.modifiedAt,
      size: state.size,
      sourceLocation,
    });
    const onScroll = () => save();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      settle();
      // Measured once, as the view goes.
      save(readingPart(container));
      container.removeEventListener('scroll', onScroll);
    };
  }, [currentRead, item, sourceLocation, state, viewIdentity, viewState]);

  // Scroll to the requested source line once per navigation request.
  useEffect(() => {
    if (!currentRead) return undefined;
    if (item.viewMode !== 'source' || !sourceLocation) {
      scrolledToRef.current = undefined;
      return undefined;
    }
    if (scrolledToRef.current === sourceLocation || !contentScrollRef.current) return undefined;
    const settle = centreLine(contentScrollRef.current, Math.min(sourceLocation.line, lineCount));
    if (!settle) return undefined;
    scrolledToRef.current = sourceLocation;
    return settle;
  }, [currentRead, item.viewMode, lineCount, sourceLocation, state]);

  const view = loaded ? fileViewOf(state, item.viewMode) : null;
  const targetLine = view === 'source' && item.viewMode === 'source' && sourceLocation
    ? Math.max(1, Math.min(sourceLocation.line, lineCount))
    : null;
  const hostPath = useMemo(() => project && isLocalProject(project) ? hostPathFor(resolvedFilePath, { cwd: project.cwd }) : null, [resolvedFilePath, project]);
  const name = fileNameOf(resolvedFilePath);
  const folder = fileFolderOf(resolvedFilePath, project?.cwd);

  const actions = useFileActions({ paneId: item.id, path: resolvedFilePath, hostPath, view, reload });
  const twoViews = loaded && hasTwoViews(state);
  const notice = !loaded ? undefined
    : item.diskState === 'removed' ? 'removed'
    : missed || (stale && held) ? 'waiting'
    : updatedAt !== null ? 'updated'
    : undefined;
  const facts = useMemo(() => (loaded ? fileFacts(state) : ''), [loaded, state]);
  const line = sourceLocation ? `:${sourceLocation.line}${sourceLocation.column != null ? `:${sourceLocation.column}` : ''}` : '';
  usePublishFilePaneBar(item.id, useMemo<FilePaneBar>(() => ({
    name,
    folder,
    path: resolvedFilePath + line,
    source: twoViews ? {
      on: item.viewMode === 'source',
      toggle: () => updatePaneItem(item.id, { viewMode: item.viewMode === 'rendered' ? 'source' : 'rendered' }),
    } : undefined,
    notice,
    reload,
    actions,
    facts,
  }), [name, folder, resolvedFilePath, line, twoViews, item.id, item.viewMode, updatePaneItem, notice, reload, actions, facts]));

  return (
    <div
      data-pane-id={item.id}
      data-pane-kind="file"
      className="terminal-pane"
      onMouseDown={() => focusPane(item.id)}
      style={shellStyle}
    >
      <FileFrame paneId={item.id} focused={focusedPane === item.id} file={loaded ? state : null} view={view} scrollRef={contentScrollRef}
        busy={pending && loaded} surface={surface} targetLine={targetLine} contentMaxWidth={contentMaxWidth} scrollProps={FILE_BODY}>
        <SelectionActions
          key={feedbackDraftKey}
          selectionDraftKey={feedbackDraftKey}
          containerRef={contentScrollRef}
          onBranch={handleBranch}
          branchModel={(context) => {
            const target = (context as CapturedFileSelection | null)?.target;
            const node = target && nodeStore.getNode(target.nodeId);
            if (!node || !target) return undefined;
            const status = target.backendConnectionId === agentStatusConnectionId ? agentStatus : null;
            return { binding: resolveNodeBinding(node, status), agentStatus: status, connectionId: target.backendConnectionId };
          }}
          onComment={handleComment}
          captureSelectionContext={captureSelectionContext}
          renderSelectionContext={renderSelectionContext}
          onHoldChange={setHeld}
          getSelectionSourceLabel={getSelectionSourceLabel}
        />
        {state.phase === 'loading' ? <PaneLoadNote seen={seenLoader} style={{ padding: '12px 24px', fontSize: 'var(--fs-sm)' }} label={`Loading ${name}…`} resetKey={request} /> : null}
        {state.phase === 'error' ? <FileUnreadable name={name} folder={folder} path={hostPath ?? resolvedFilePath} failure={state} arrived={errorFade} onRetry={reload} /> : null}
      </FileFrame>
      {recede}
    </div>
  );
}
