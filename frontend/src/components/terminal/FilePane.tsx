import React, { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FilePaneItem, SourceLocation } from '../../state/paneItems';
import { useChatActions, useChatProjects, useChatStore, ChatNodeStoreContext } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { readWorkspaceFile } from '../../services/workspaceFileReader';
import { getElectron } from '../../lib/electronBridge';
import { hostPathFor } from '../../lib/workspaceFilePath';
import { formatBytes } from '../../lib/formatBytes';
import FileMarkdownView from './FileMarkdownView';
import SelectionActions from '../SelectionActions';
import { formatQuotedMessage, QuoteSource } from '../../lib/quoteFormat';
import { computeTextSelector, rangeToOffsets, type TextSelector } from '../../lib/textSelector';
import { ChevronDownIcon, RetryIcon, ExternalLinkIcon } from './icons';
import PanePath from './PanePath';
import { Button } from '../ui/controls';
import { usePaneViewState } from './PaneViewState';
import { isLocalProject, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { createFileReadSnapshot, isFileFeedbackTargetValid, type FileFeedbackTarget, type FileReadSnapshot } from '../../state/fileFeedback';
import type { ChatNodeState } from '../../state/chatTypes';
import { findTreeIdForNode } from '../../state/tree';
import { requestComposerFocus } from '../../state/sourceNav/sourceNav';
import './FilePane.css';

import { FileHtmlPreview, FilePdfPreview } from './FileDocumentPreview';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { LoadingNote } from '../ui/Loading';

/** Larger files stay plain: one element per token would weigh on the pane. */
const HIGHLIGHT_MAX_CHARS = 256 * 1024;

/** On the pre itself as well as the view, where measuredLineHeight reads it.
 *  19.5px lines are whole layout units, so line N sits at exactly N - 1 line
 *  heights and the target band lands on it (1.6's 19.2px rounds each line). */
// eslint-disable-next-line no-restricted-syntax -- = --fs-md
const SOURCE_METRICS: React.CSSProperties = { fontSize: 12, lineHeight: 1.625 };

// Shiki loads only with the first file shown as source.
const FileSourceTokens = React.lazy(() => import('./FileSourceTokens'));

type LoadState =
  | { phase: 'loading' }
  | {
      phase: 'loaded';
      content: string;
      /** Binary previews keep their typed data URL in content. */
      format: 'text' | 'image' | 'pdf';
      size: number;
      modifiedAt: number;
      extension: string;
      resolvedFilePath: string;
      snapshot: FileReadSnapshot;
      sourceReferenceFallback?: boolean;
    }
  | { phase: 'error'; message: string };

interface CapturedFileSelection {
  source: QuoteSource;
  target: FileFeedbackTarget | null;
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
}

function countLines(text: string): number {
  let lineCount = 1;
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) {
    lineCount += 1;
  }
  return lineCount;
}

function measuredLineHeight(element: HTMLElement): number | null {
  const style = window.getComputedStyle(element);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const fontSize = Number.parseFloat(style.fontSize);
  if (Number.isFinite(lineHeight) && lineHeight > 0) {
    return style.lineHeight.trim().endsWith('px') ? lineHeight : lineHeight * fontSize;
  }
  return Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 1.2 : null;
}

function getSelectionSourceLabel(context: unknown): string | undefined {
  return (context as CapturedFileSelection | null)?.source.name;
}

export default function FilePane({ item }: { item: FilePaneItem }) {
  const { projects } = useChatProjects();
  const { focusPane, updatePaneItem, createChildChat, addPendingComment, setComposerDraft } = useChatActions();
  // Keep destination choices current when threads are deleted or archived.
  useChatStore();
  const nodeStore = useContext(ChatNodeStoreContext)!;
  const project = projects.find((candidate) => candidate.id === item.projectId);
  const { style: shellStyle, recede, surface } = usePaneShellStyle(item.id);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const loadRef = useRef<{ key: string; promise: Promise<LoadState> } | null>(null);
  const diskStateRef = useRef(item.diskState);
  diskStateRef.current = item.diskState;
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const viewState = usePaneViewState();
  const feedbackDraftKey = JSON.stringify([project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID, item.projectId, item.treeId, item.filePath, item.sourceReferencePath ?? null]);
  const viewIdentity = JSON.stringify([item.createdAt, item.projectId, item.treeId, project?.backendConnectionId ?? null, item.filePath, item.sourceReferencePath ?? null, item.viewMode]);
  const sourcePreRef = useRef<HTMLPreElement>(null);
  /** Track the exact source-location request already handled. A reopened link
   *  receives a new object even when it targets the same line. */
  const scrolledToRef = useRef<SourceLocation | undefined>(undefined);
  const resolvedFilePath = state.phase === 'loaded'
    ? state.resolvedFilePath
    : item.sourceReferencePath ?? item.filePath;
  const sourceLocation = item.sourceReferencePath
    ? state.phase === 'loaded' && state.sourceReferenceFallback ? item.sourceLocation : undefined
    : item.sourceLocation;
  const lineCount = useMemo(() => (state.phase === 'loaded' && state.format === 'text' ? countLines(state.content) : 0), [state]);
  const lineNumbers = useMemo(() => Array.from({ length: lineCount }, (_, index) => index + 1).join('\n'), [lineCount]);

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
      source: { type: 'artifact', name: basename(state.resolvedFilePath), filePath: state.resolvedFilePath, selector, snapshot: state.snapshot },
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

  const handleQuote = useCallback(
    (text: string, _range?: Range, context?: unknown) => {
      const selection = validatedSelection(context);
      if (!selection?.target) return false;
      const targetId = selection.target.nodeId;
      const target = nodeStore.getNode(targetId);
      setComposerDraft(targetId, {
        value: target?.composerDraft?.value ?? '',
        mentions: target?.composerDraft?.mentions ?? [],
        quotedText: text,
        quoteSource: selection.source,
      });
      // The quote waits in that thread's composer: show the thread and type there.
      focusPane(targetId);
      requestComposerFocus(targetId);
      return true;
    },
    [validatedSelection, nodeStore, setComposerDraft, focusPane],
  );

  const handleBranch = useCallback(
    (quoted: string, prompt: string, _anchorMessageId?: string, _range?: Range, context?: unknown) => {
      const selection = validatedSelection(context);
      if (!selection?.target) return false;
      void createChildChat(
        selection.target.nodeId,
        formatQuotedMessage(quoted, prompt, selection.source),
        { quotedText: quoted, displayText: prompt, quoteSource: selection.source },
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
    setState({ phase: 'loading' });
    const backendConnectionId = project?.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
    const key = JSON.stringify([backendConnectionId, item.projectId, item.treeId, item.filePath, item.sourceReferencePath, reloadKey]);
    const loadPath = async (targetPath: string): Promise<Extract<LoadState, { phase: 'loaded' }>> => {
      const result = await readWorkspaceFile({ workspaceId: item.projectId, local: isLocalProject({ id: item.projectId, backendConnectionId: project?.backendConnectionId }), path: targetPath });
      const content = result.kind === 'text' ? result.content : result.dataUrl;
      return {
        phase: 'loaded',
        content,
        format: result.kind,
        size: result.size,
        modifiedAt: result.modifiedAt,
        extension: result.extension,
        resolvedFilePath: targetPath,
        snapshot: await createFileReadSnapshot(content, {
          backendConnectionId, projectId: item.projectId, treeId: item.treeId, resolvedFilePath: targetPath, size: result.size, modifiedAt: result.modifiedAt,
        }),
      };
    };
    const load = async (): Promise<LoadState> => {
      try {
        if (item.sourceReferencePath) {
          try {
            return await loadPath(item.sourceReferencePath);
          } catch {
            return {
              ...await loadPath(item.filePath),
              sourceReferenceFallback: true,
            };
          }
        }
        return await loadPath(item.filePath);
      } catch (error) {
        return { phase: 'error', message: error instanceof Error ? error.message : 'Failed to read file' };
      }
    };
    if (loadRef.current?.key !== key) loadRef.current = { key, promise: load() };
    void loadRef.current.promise.then((next) => {
      if (!active) return;
      setState(next);
      if (next.phase === 'loaded' && diskStateRef.current) updatePaneItem(item.id, { diskState: undefined });
    });
    return () => { active = false; };
  }, [item.filePath, item.id, item.projectId, item.treeId, item.sourceReferencePath, project?.backendConnectionId, reloadKey, updatePaneItem]);

  // Dashboard navigation may unmount this view. Retain only the reading
  // position; reopen the file normally and restore after the same revision loads.
  useLayoutEffect(() => {
    if (state.phase !== 'loaded' || !viewState) return;
    const container = contentScrollRef.current;
    if (!container) return;
    const saved = viewState.read(item, viewIdentity);
    if (saved && saved.resolvedFilePath === state.resolvedFilePath
      && saved.modifiedAt === state.modifiedAt && saved.size === state.size
      && saved.sourceLocation === sourceLocation) {
      container.scrollTop = saved.scrollTop;
      container.scrollLeft = saved.scrollLeft;
      scrolledToRef.current = sourceLocation;
    }
    const save = () => viewState.write(item, viewIdentity, {
      scrollTop: container.scrollTop,
      scrollLeft: container.scrollLeft,
      resolvedFilePath: state.resolvedFilePath,
      modifiedAt: state.modifiedAt,
      size: state.size,
      sourceLocation,
    });
    container.addEventListener('scroll', save, { passive: true });
    return () => {
      save();
      container.removeEventListener('scroll', save);
    };
  }, [item, sourceLocation, state, viewIdentity, viewState]);

  // Scroll to the requested source line once per navigation request without
  // creating one DOM element per line.
  useEffect(() => {
    if (state.phase !== 'loaded' || item.viewMode !== 'source') {
      scrolledToRef.current = undefined;
      return;
    }
    const loc = sourceLocation;
    if (!loc) {
      scrolledToRef.current = undefined;
      return;
    }
    if (scrolledToRef.current === loc) return;

    const container = contentScrollRef.current;
    const pre = sourcePreRef.current;
    if (!container || !pre) return;

    const targetLine = Math.min(loc.line, lineCount);
    const lineHeight = measuredLineHeight(pre);
    if (!lineHeight) return;
    const preTop = pre.getBoundingClientRect().top
      - container.getBoundingClientRect().top
      + container.scrollTop;
    const targetTop = preTop + (targetLine - 1) * lineHeight;
    container.scrollTop = Math.max(0, targetTop - Math.max(0, (container.clientHeight - lineHeight) / 2));
    scrolledToRef.current = loc;
  }, [item.viewMode, lineCount, sourceLocation, state]);

  const extension = state.phase === 'loaded'
    ? state.extension
    : (basename(item.filePath).split('.').pop()?.toLowerCase() ?? '');
  const previewKind = filePreviewKind(`file.${extension}`);
  const isMarkdown = previewKind === 'markdown';
  const isHtml = previewKind === 'html';
  const renderedHtml = isHtml && item.viewMode === 'rendered';
  const showSource = state.phase === 'loaded' && state.format === 'text' && !renderedHtml && (!isMarkdown || item.viewMode === 'source');
  const targetLine = showSource && item.viewMode === 'source' && sourceLocation
    ? Math.max(1, Math.min(sourceLocation.line, lineCount))
    : null;
  const absolutePath = useMemo(() => project && isLocalProject(project) ? hostPathFor(resolvedFilePath, { cwd: project.cwd }) : null, [resolvedFilePath, project]);

  const openExternal = useCallback(() => {
    if (absolutePath) void getElectron()?.openPath?.(absolutePath);
  }, [absolutePath]);

  return (
    <div
      data-pane-id={item.id}
      data-pane-kind="file"
      className="terminal-pane"
      onMouseDown={() => focusPane(item.id)}
      style={shellStyle}
    >
      {/* The caption above already names the file and its kind; this row only
          says where it lives. Its left edge matches the body text. */}
      <div style={{ height: 36, padding: '0 8px 0 22px', display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--term-line)', flexShrink: 0, color: 'var(--term-muted)' }}>
        <PanePath
          path={resolvedFilePath}
          suffix={sourceLocation ? `:${sourceLocation.line}${sourceLocation.column != null ? `:${sourceLocation.column}` : ''}` : undefined}
        />
        {state.phase === 'loaded' && state.sourceReferenceFallback ? (
          <span title="The literal link path was unreadable; opened as a source reference" style={{ color: 'var(--term-muted)', fontSize: 'var(--fs-xs)', whiteSpace: 'nowrap' }}>
            source reference
          </span>
        ) : null}
        {item.diskState === 'changed' ? (
          <Button size="sm" onClick={() => setReloadKey((value) => value + 1)} style={{ whiteSpace: 'nowrap' }}>
            <span aria-hidden style={{ color: 'var(--term-accent)' }}>●</span> Changed on disk · refresh
          </Button>
        ) : null}
        {item.diskState === 'removed' ? <span style={{ color: 'var(--term-danger-text)', fontSize: 'var(--fs-xs)' }}>⚠ Deleted on disk</span> : null}
        {isMarkdown || isHtml ? (
          <button
            type="button"
            className={`t-text-btn${item.viewMode === 'source' ? ' is-active' : ''}`}
            aria-pressed={item.viewMode === 'source'}
            onClick={() => updatePaneItem(item.id, { viewMode: item.viewMode === 'rendered' ? 'source' : 'rendered' })}
          >
            Source
          </button>
        ) : null}
        <button type="button" className="t-icon-btn" onClick={() => setReloadKey((value) => value + 1)} aria-label="Reload file" title="Reload file"><RetryIcon /></button>
        {absolutePath && getElectron()?.openPath ? <button type="button" className="t-icon-btn" onClick={openExternal} aria-label="Open externally" title="Open externally"><ExternalLinkIcon /></button> : null}
      </div>
      {/* Source runs to the pane's sides, so the sticky gutter covers the code scrolled under it. */}
      <div ref={contentScrollRef} className="term-scrollbar" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: renderedHtml || (state.phase === 'loaded' && state.format === 'pdf') ? 0 : showSource ? '18px 0 28px' : '18px 22px 28px', color: 'var(--term-fg)' }}>
        <SelectionActions
          key={feedbackDraftKey}
          selectionDraftKey={feedbackDraftKey}
          containerRef={contentScrollRef}
          onQuote={handleQuote}
          onBranch={handleBranch}
          onComment={handleComment}
          captureSelectionContext={captureSelectionContext}
          renderSelectionContext={renderSelectionContext}
          getSelectionSourceLabel={getSelectionSourceLabel}
        />
        {state.phase === 'loading' ? <LoadingNote style={{ fontSize: 'var(--fs-sm)' }} label={`Loading ${basename(item.filePath)}…`} resetKey={item.filePath} /> : null}
        {state.phase === 'error' ? <div style={{ color: 'var(--term-danger-text)', fontSize: 'var(--fs-sm)' }}>⚠ {state.message}</div> : null}
        {state.phase === 'loaded' && isMarkdown && item.viewMode === 'rendered' ? (
          <FileMarkdownView text={state.content} />
        ) : null}
        {state.phase === 'loaded' && renderedHtml && <FileHtmlPreview title={basename(resolvedFilePath)} content={state.content} />}
        {state.phase === 'loaded' && state.format === 'pdf' && <FilePdfPreview title={basename(resolvedFilePath)} dataUrl={state.content} />}
        {state.phase === 'loaded' && state.format === 'image' ? (
          <img src={state.content} alt={basename(resolvedFilePath)} style={{ maxWidth: '100%', height: 'auto', objectFit: 'contain' }} />
        ) : null}
        {showSource ? (
          <div
            className="file-source"
            style={{ ...SOURCE_METRICS, '--file-source-surface': surface, '--file-source-digits': String(lineCount).length, '--file-source-target': targetLine ? targetLine - 1 : undefined } as React.CSSProperties}
          >
            {targetLine ? <div className="file-source-target" aria-hidden /> : null}
            <pre ref={sourcePreRef} className="file-source-code" style={SOURCE_METRICS}>
              {state.content.length <= HIGHLIGHT_MAX_CHARS ? (
                <Suspense fallback={state.content}>
                  <FileSourceTokens content={state.content} language={extension} />
                </Suspense>
              ) : state.content}
            </pre>
            {/* After the text in the DOM, so selection offsets count only the file. */}
            <div className="file-source-gutter" data-lines={lineNumbers} data-target={targetLine ?? undefined} aria-hidden />
          </div>
        ) : null}
      </div>
      {state.phase === 'loaded' ? (
        <div style={{ height: 24, padding: '0 22px', borderTop: '1px solid var(--term-line)', display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>
          <span>{formatBytes(state.size, { empty: '0 B' })}</span>
          <span>{new Date(state.modifiedAt).toLocaleTimeString()}</span>
        </div>
      ) : null}
      {recede}
    </div>
  );
}
