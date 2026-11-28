import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reviewSourceKey, type ReviewFile, type ReviewSource, type ReviewThread } from 'michi-shared';
import {
  reviewPaneSource, reviewPaneSourceKey, reviewPaneView,
  type ReviewFileOrder, type ReviewPaneItem, type ReviewPaneSource, type ReviewPaneView,
} from '../../state/paneItems';
import { useChatActions, useChatNodeReader, useStructuralSelector } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { useDiffViewPrefs } from '../../state/prefs';
import { HoverTip } from '../ui/Popover';
import { Button } from '../ui/controls';
import { LoadingNote } from '../ui/Loading';
import { Segmented } from '../ui/Segmented';
import MarkdownContent from '../MarkdownContent';
import { UNTRUSTED_MARKDOWN } from '../markdownProse';
import { resultProseVars } from './resultProseVars';
import { ChevronDownIcon, CloseIcon, ColumnsIcon, KeyboardIcon, LinkIcon, MaximizeIcon, MinimizeIcon, PilcrowIcon, WrapTextIcon } from './icons';
import { useReviewDataPort, useReviewFileDiff, useReviewSource, type ReviewLoad } from './review/reviewDataPort';
import { ReviewCrHeader } from './review/ReviewCrHeader';
import { ReviewFileTree, ViewedCheck } from './review/ReviewFileTree';
import { ReviewFileView } from './review/ReviewFileView';
import { ReviewThreadCard, reviewThreadElementId } from './review/ReviewThreadCard';
import { baseName, dirName, isWaitingThread, matchReviewFile, orderReviewFiles, threadsByPath } from './review/reviewModel';
import { useReadingOrder, useReviewPaneSlots, type ReviewLineComposerProps } from './review/reviewSlots';
import { viewedScope, viewedState, useViewedMarks } from './review/reviewViewed';
import { setReviewFileCount } from './review/reviewChat';
import { useElementWidth } from './review/useElementWidth';
import './review/review.css';

/** Below this the file list folds behind the current-file chip. */
const COMPACT_BELOW = 640;
/** ⤢ narrows the chat to this; its composer stays usable. */
export const WIDENED_CHAT_WIDTH = 320;

const SHORTCUTS = 'j k files · n p changes · v viewed · ] next open thread · s split';

const LAYOUT_OPTIONS = [
  { value: 'unified' as const, label: 'Unified' },
  { value: 'split' as const, label: 'Split' },
];

function sourceLabel(source: ReviewPaneSource): string {
  switch (source.kind) {
    case 'cr': return source.pair ? `${source.crId} · ${source.pair.from === 'base' ? 'base' : `r${source.pair.from}`}..r${source.pair.to}` : source.crId;
    case 'worktree': return 'Working tree';
    case 'commit': return source.sha.slice(0, 8);
    case 'branch': return `${source.base}..${source.head}`;
    case 'turn': return 'Turn';
  }
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

function failedLabel(load: Extract<ReviewLoad<unknown>, { phase: 'failed' }>, what: string): string {
  if (load.code === 'auth_expired') return 'Authentication session expired';
  return load.status === 404 ? `No ${what} here` : `Couldn’t load the ${what}`;
}

function LoadProblem({ load, what }: { load: Extract<ReviewLoad<unknown>, { phase: 'unavailable' | 'failed' }>; what: string }) {
  return (
    <div className="review-state" role={load.phase === 'failed' ? 'alert' : undefined}>
      {load.phase === 'failed' && load.code === 'auth_expired' ? (
        <HoverTip label="Refresh your credentials, then Retry">
          <span className="review-state__failed" tabIndex={0}>{failedLabel(load, what)}</span>
        </HoverTip>
      ) : load.phase === 'failed'
        ? <span className="review-state__failed">{failedLabel(load, what)}</span>
        : <span>Not loaded</span>}
      <Button variant="ghost" size="sm" onClick={load.retry}>Retry</Button>
    </div>
  );
}

export interface ReviewPaneProps {
  item: ReviewPaneItem;
  /** `sheet`: the window is too narrow for the pair, so the Review covers its chat's slot. */
  presentation?: 'track' | 'sheet';
}

/**
 * A Review of one source: its files (Overview first, then reading or path
 * order, each with its viewed mark), one file's diff with the threads on its
 * lines, and the controls a reader needs. Bound to a chat, it sits beside it;
 * the drafts its cards make go out through that chat's Send.
 */
export default function ReviewPane({ item, presentation = 'track' }: ReviewPaneProps) {
  const { focusPane, closePane, updatePaneItem, setPaneWidth } = useChatActions();
  const readNode = useChatNodeReader();
  const { style: shellStyle, recede } = usePaneShellStyle(item.id);
  const rootRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef);
  const compact = width > 0 && width < COMPACT_BELOW;
  const [treeOpen, setTreeOpen] = useState(false);
  const chatNodeId = item.boundNodeId ?? null;
  const chatTitle = useStructuralSelector((nodes) => (chatNodeId ? nodes[chatNodeId]?.title ?? '' : ''));

  const source = reviewPaneSource(item);
  const sourceKey = reviewPaneSourceKey(source);
  const view = reviewPaneView(item);
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = useCallback((patch: Partial<ReviewPaneView>) => {
    updatePaneItem(item.id, { view: { ...viewRef.current, ...patch } });
  }, [item.id, updatePaneItem]);

  const port = useReviewDataPort();
  const load = useReviewSource(port, source, sourceKey);
  const loaded: ReviewSource | null = load.phase === 'loaded' ? load.value : null;
  const loadedKey = loaded ? reviewSourceKey(loaded.ref) : null;
  const slots = useReviewPaneSlots();
  const readingOrder = useReadingOrder(slots, loadedKey ?? sourceKey);

  const files = useMemo(() => (loaded ? orderReviewFiles(loaded.files, view.order, readingOrder) : []), [loaded, view.order, readingOrder]);
  const currentFile = loaded ? matchReviewFile(loaded.files, view.file) : undefined;
  const currentPath = currentFile?.path ?? null;
  const currentIndex = currentPath ? files.findIndex(({ file }) => file.path === currentPath) : -1;

  // A file asked for by another name (a turn's absolute path) takes the source's.
  useEffect(() => {
    if (currentFile && view.file !== currentFile.path) setView({ file: currentFile.path });
  }, [currentFile, view.file, setView]);

  useEffect(() => {
    setReviewFileCount(item.id, loaded ? loaded.files.length : null);
  }, [item.id, loaded]);
  useEffect(() => () => setReviewFileCount(item.id, null), [item.id]);

  const { marks, setViewed } = useViewedMarks(viewedScope(source));
  const viewedOf = useCallback((file: ReviewFile) => viewedState(marks[file.path], file), [marks]);
  const toggleViewed = useCallback((file: ReviewFile) => {
    setViewed(file.path, viewedOf(file) === 'viewed' ? null : file.newBlobId ?? '');
  }, [setViewed, viewedOf]);

  const byPath = useMemo(() => threadsByPath(loaded?.threads ?? []), [loaded]);
  const waitingByPath = useMemo(() => new Map([...byPath].map(([path, threads]) => [path, threads.filter(isWaitingThread).length] as const)), [byPath]);
  const waitingTotal = loaded?.threads.filter(isWaitingThread).length ?? 0;
  const fileThreads = useMemo(() => (currentPath ? byPath.get(currentPath) ?? [] : []), [byPath, currentPath]);

  // Layout, wrap and whitespace are the diff prefs every diff follows; DiffView folds whitespace itself.
  const diffPrefs = useDiffViewPrefs();
  const diffLoad = useReviewFileDiff(port, loaded?.ref ?? null, loadedKey, currentPath);
  const viewedPaths = useMemo(() => new Set((loaded?.files ?? []).filter((file) => viewedOf(file) === 'viewed').map((file) => file.path)), [loaded, viewedOf]);

  // A picked line range opens a draft field only where its draft has a chat to go out through.
  const lineComposerSlot = slots.renderLineComposer;
  const renderLineComposer = useMemo(() => (chatNodeId && lineComposerSlot && loadedKey
    ? (props: ReviewLineComposerProps) => lineComposerSlot({ ...props, chatNodeId, sourceKey: loadedKey, readOnly: !!loaded?.cr?.merged })
    : undefined), [chatNodeId, lineComposerSlot, loadedKey, loaded?.cr?.merged]);

  const selectFile = useCallback((path: string | null) => {
    setView(path ? { file: path } : { file: undefined });
    setTreeOpen(false);
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [setView]);

  const renderThread = useCallback((thread: ReviewThread) => (
    <ReviewThreadCard
      key={thread.id}
      paneId={item.id}
      thread={thread}
      actions={loaded && slots.renderThreadActions ? slots.renderThreadActions({ thread, source: loaded, sourceKey: loadedKey ?? sourceKey, chatNodeId }) : undefined}
    />
  ), [item.id, loaded, slots, loadedKey, sourceKey, chatNodeId]);

  const close = () => {
    // The chat gets back the width ⤢ took from it.
    if (view.widened && chatNodeId) setPaneWidth(chatNodeId, view.restoreWidths?.chat);
    closePane(item.id);
  };

  const toggleWiden = () => {
    if (!chatNodeId) return;
    if (view.widened) {
      setPaneWidth(chatNodeId, view.restoreWidths?.chat);
      setPaneWidth(item.id, view.restoreWidths?.review);
      setView({ widened: false, restoreWidths: undefined });
      return;
    }
    const wrapper = rootRef.current?.closest<HTMLElement>('[data-node-id]');
    const chat = Array.from(wrapper?.parentElement?.children ?? []).find((child): child is HTMLElement => child instanceof HTMLElement && child.dataset.nodeId === chatNodeId);
    if (!wrapper || !chat) return;
    const total = chat.getBoundingClientRect().width + wrapper.getBoundingClientRect().width;
    const restoreWidths: NonNullable<ReviewPaneView['restoreWidths']> = {};
    const chatWidth = readNode(chatNodeId)?.paneWidth;
    if (chatWidth !== undefined) restoreWidths.chat = chatWidth;
    if (item.width !== undefined) restoreWidths.review = item.width;
    setPaneWidth(chatNodeId, WIDENED_CHAT_WIDTH);
    setPaneWidth(item.id, Math.max(WIDENED_CHAT_WIDTH, Math.round(total - WIDENED_CHAT_WIDTH)));
    setView({ widened: true, restoreWidths });
  };

  const stepFile = (delta: number) => {
    if (!files.length) return;
    const next = Math.max(-1, Math.min(files.length - 1, currentIndex + delta));
    selectFile(next < 0 ? null : files[next].file.path);
  };

  const stepChange = (delta: number) => {
    const main = mainRef.current;
    if (!main) return;
    const top = main.getBoundingClientRect().top;
    const offsets = (selector: string) => Array.from(main.querySelectorAll<HTMLElement>(selector)).map((element) => element.getBoundingClientRect().top - top);
    const nearest = (list: number[]) => (delta > 0 ? list.find((offset) => offset > 8) : [...list].reverse().find((offset) => offset < -8));
    // A long diff renders only the chunks near the scroller: past the last change drawn, the next chunk not drawn yet.
    const target = nearest(offsets('[data-change-start]')) ?? nearest(offsets('[data-diff-chunk]:not([data-rendered])'));
    if (target !== undefined) main.scrollTo?.({ top: main.scrollTop + target - 8 });
  };

  const waitingIndex = useRef(-1);
  // A thread ] jumped to in another file: shown once that file's diff has loaded.
  const pendingThread = useRef<string | null>(null);
  useEffect(() => {
    const threadId = pendingThread.current;
    if (!threadId || diffLoad?.phase !== 'loaded') return;
    pendingThread.current = null;
    document.getElementById(reviewThreadElementId(item.id, threadId))?.scrollIntoView?.({ block: 'center' });
  }, [diffLoad, item.id]);
  const nextWaitingThread = () => {
    if (!loaded) return;
    const order = new Map(files.map(({ file }, i) => [file.path, i] as const));
    const waiting = loaded.threads
      .filter((thread) => thread.anchor && isWaitingThread(thread) && order.has(thread.anchor.path))
      .sort((a, b) => order.get(a.anchor!.path)! - order.get(b.anchor!.path)! || a.anchor!.endLine - b.anchor!.endLine);
    if (!waiting.length) return;
    waitingIndex.current = (waitingIndex.current + 1) % waiting.length;
    const thread = waiting[waitingIndex.current];
    const card = thread.anchor!.path === currentPath ? document.getElementById(reviewThreadElementId(item.id, thread.id)) : null;
    if (card) {
      card.scrollIntoView?.({ block: 'center' });
      return;
    }
    pendingThread.current = thread.id;
    if (thread.anchor!.path !== currentPath) selectFile(thread.anchor!.path);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && treeOpen) {
      event.preventDefault();
      setTreeOpen(false);
      return;
    }
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
    switch (event.key) {
      case 'j': stepFile(1); break;
      case 'k': stepFile(-1); break;
      case 'n': stepChange(1); break;
      case 'p': stepChange(-1); break;
      case 's': diffPrefs.set({ layout: diffPrefs.layout === 'split' ? 'unified' : 'split' }); break;
      case ']': nextWaitingThread(); break;
      case 'v': {
        if (!currentFile) return;
        const marking = viewedOf(currentFile) !== 'viewed';
        toggleViewed(currentFile);
        if (marking) stepFile(1);
        break;
      }
      default: return;
    }
    event.preventDefault();
  };

  const tree = loaded ? (
    <ReviewFileTree
      files={files}
      order={view.order}
      currentPath={currentPath}
      viewed={viewedOf}
      waitingByPath={waitingByPath}
      waitingTotal={waitingTotal}
      onSelect={selectFile}
      onToggleViewed={toggleViewed}
      onOrderChange={(order: ReviewFileOrder) => setView({ order })}
    />
  ) : null;

  const chipLabel = currentFile ? baseName(currentFile.path) : 'Overview';
  const chipBody = (
    <>
      <span className="review-cap__chip-name">{chipLabel}</span>
      {loaded && <span className="review-cap__chip-count">{currentIndex + 1}/{files.length}</span>}
    </>
  );
  // Compact, the chip holds the file list; beside the list it only names the file.
  const chip = compact ? (
    <button
      type="button"
      className="review-cap__chip"
      aria-expanded={treeOpen}
      aria-label={`Files: ${chipLabel}`}
      title={currentFile?.path}
      disabled={!loaded}
      onClick={() => setTreeOpen((open) => !open)}
    >
      {chipBody}
      <ChevronDownIcon size="sm" aria-hidden />
    </button>
  ) : (
    <span className="review-cap__chip review-cap__chip--static" title={currentFile?.path}>{chipBody}</span>
  );

  let main: React.ReactNode;
  // Beside the list, the list says loading or not loaded; compact, the diff's place does.
  if (load.phase === 'loading') main = compact ? <LoadingNote label="Loading review…" inset="pane" /> : null;
  else if (load.phase !== 'loaded') main = compact ? <LoadProblem load={load} what="review" /> : null;
  else if (!currentFile) {
    main = (
      <>
        {slots.renderOverview?.({ source: load.value, sourceKey: loadedKey ?? sourceKey, chatNodeId, openFile: selectFile, viewed: viewedPaths })}
        <SourceOverview source={load.value} renderThread={renderThread} />
      </>
    );
  } else {
    main = (
      <>
        <div className="review-file-head">
          <span className="review-status" data-status={currentFile.status}>{currentFile.status}</span>
          <span className="review-file-head__path" title={currentFile.path}>
            {currentFile.oldPath && <span className="review-file-head__dir">{currentFile.oldPath} → </span>}
            {dirName(currentFile.path) && <span className="review-file-head__dir">{dirName(currentFile.path)}/</span>}
            {baseName(currentFile.path)}
          </span>
          {!currentFile.binary && !currentFile.countsUnknown && (
            <span className="review-stat">
              <span className="review-stat__add">+{currentFile.additions}</span>
              <span className="review-stat__del">−{currentFile.deletions}</span>
            </span>
          )}
          <ViewedCheck name={baseName(currentFile.path)} state={viewedOf(currentFile)} onToggle={() => toggleViewed(currentFile)} />
        </div>
        {diffLoad?.phase === 'loading' && <LoadingNote label="Loading diff…" inset="pane" resetKey={currentPath} />}
        {(diffLoad?.phase === 'unavailable' || diffLoad?.phase === 'failed') && <LoadProblem load={diffLoad} what="diff" />}
        {diffLoad?.phase === 'loaded' && (
          <ReviewFileView
            file={currentFile}
            diff={diffLoad.value}
            threads={fileThreads}
            sourceRef={load.value.ref}
            layout={diffPrefs.layout}
            wrap={diffPrefs.wrap}
            ignoreWhitespace={diffPrefs.ignoreWhitespace}
            renderThread={renderThread}
            {...(renderLineComposer ? { renderLineComposer } : {})}
          />
        )}
      </>
    );
  }

  const bound = !!chatNodeId;
  return (
    <div
      ref={rootRef}
      data-pane-id={item.id}
      data-pane-kind="review"
      data-review-presentation={presentation}
      className="terminal-pane review-pane"
      onMouseDown={() => focusPane(item.id)}
      onKeyDown={onKeyDown}
      style={shellStyle}
    >
      <div className="review-cap">
        {bound && (
          <HoverTip label={chatTitle ? `Bound to “${chatTitle}”` : 'Bound to its chat'}>
            <span className="review-cap__bind" role="img" aria-label={chatTitle ? `Bound to ${chatTitle}` : 'Bound to its chat'} tabIndex={0}>
              <LinkIcon size="sm" />
            </span>
          </HoverTip>
        )}
        <span className="review-cap__title">Review</span>
        {!compact && <span className="review-cap__source" title={loaded?.cr?.title}>{sourceLabel(loaded?.ref ?? source)}</span>}
        {loaded?.partial && (
          <HoverTip label={`Missing: ${loaded.partial.missing.join(', ')}`}>
            <span className="review-cap__partial" tabIndex={0} role="img" aria-label={`Partly loaded, missing ${loaded.partial.missing.join(', ')}`}>partial</span>
          </HoverTip>
        )}
        {chip}
        <span className="review-cap__spacer" />
        {!compact && (
          <HoverTip label={SHORTCUTS}>
            <span className="review-cap__keys" role="img" aria-label={`Shortcuts: ${SHORTCUTS}`} tabIndex={0}><KeyboardIcon size="sm" /></span>
          </HoverTip>
        )}
        {compact ? (
          // Compact, the layout choice folds to one toggle.
          <HoverTip label="Split view" kbd="s">
            <button type="button" className="t-icon-btn review-cap__icon" aria-label="Split view" aria-pressed={diffPrefs.layout === 'split'}
              onClick={() => diffPrefs.set({ layout: diffPrefs.layout === 'split' ? 'unified' : 'split' })}>
              <ColumnsIcon size="sm" />
            </button>
          </HoverTip>
        ) : (
          <div className="review-cap__layout">
            <Segmented opts={LAYOUT_OPTIONS} value={diffPrefs.layout} onChange={(layout) => diffPrefs.set({ layout })} label="Layout" />
          </div>
        )}
        <HoverTip label="Ignore whitespace">
          <button type="button" className="t-icon-btn review-cap__icon" aria-label="Ignore whitespace" aria-pressed={diffPrefs.ignoreWhitespace}
            onClick={() => diffPrefs.set({ ignoreWhitespace: !diffPrefs.ignoreWhitespace })}>
            <PilcrowIcon size="sm" />
          </button>
        </HoverTip>
        <HoverTip label="Wrap lines">
          <button type="button" className="t-icon-btn review-cap__icon" aria-label="Wrap lines" aria-pressed={diffPrefs.wrap}
            onClick={() => diffPrefs.set({ wrap: !diffPrefs.wrap })}>
            <WrapTextIcon size="sm" />
          </button>
        </HoverTip>
        {bound && presentation === 'track' && (
          <HoverTip label={view.widened ? 'Restore' : 'Widen the diff'}>
            <button type="button" className="t-icon-btn review-cap__icon" aria-label={view.widened ? 'Restore' : 'Widen the diff'} aria-pressed={view.widened}
              onClick={toggleWiden}>
              {view.widened ? <MinimizeIcon size="sm" /> : <MaximizeIcon size="sm" />}
            </button>
          </HoverTip>
        )}
        <HoverTip label="Close Review">
          <button type="button" className="t-icon-btn review-cap__icon" aria-label="Close Review" onClick={close}>
            <CloseIcon size="sm" />
          </button>
        </HoverTip>
      </div>
      {loaded?.cr && <ReviewCrHeader cr={loaded.cr} />}
      <div className="review-body" data-compact={compact || undefined}>
        {!compact && <aside className="review-body__tree">{tree ?? <TreeState load={load} />}</aside>}
        {compact && treeOpen && (
          <aside
            className="review-body__tree review-body__tree--over"
            onBlur={(event) => {
              const next = event.relatedTarget as Node | null;
              // Focus moving under the list closes it (TR-43); the chip toggles it itself.
              if (next && !event.currentTarget.contains(next) && !(next instanceof HTMLElement && next.closest('.review-cap__chip'))) setTreeOpen(false);
            }}
          >
            {tree ?? <TreeState load={load} />}
          </aside>
        )}
        <div ref={mainRef} className="review-body__main term-scrollbar" tabIndex={0} aria-label={currentFile ? `Diff of ${currentFile.path}` : 'Overview'}>
          {main}
        </div>
      </div>
      {recede}
    </div>
  );
}

function TreeState({ load }: { load: ReviewLoad<ReviewSource> }) {
  if (load.phase === 'loading') return <LoadingNote label="Loading files…" />;
  if (load.phase === 'loaded') return null;
  return <LoadProblem load={load} what="review" />;
}

/** Under Michi's read in the Overview: the CR's own words and its CR-level threads, or the change's size. */
function SourceOverview({ source, renderThread }: { source: ReviewSource; renderThread: (thread: ReviewThread) => React.ReactNode }) {
  const general = source.threads.filter((thread) => !thread.anchor);
  const additions = source.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = source.files.reduce((sum, file) => sum + file.deletions, 0);
  if (!source.files.length && !source.cr) return <div className="review-state">No changes</div>;
  return (
    <div className="review-overview">
      {source.cr && <h2 className="review-overview__title">{source.cr.title}</h2>}
      <div className="review-overview__meta">
        {source.cr && <span>{source.cr.author}</span>}
        <span>{source.files.length} {source.files.length === 1 ? 'file' : 'files'}</span>
        {!source.files.some((file) => file.countsUnknown) && <span className="review-stat"><span className="review-stat__add">+{additions}</span><span className="review-stat__del">−{deletions}</span></span>}
      </div>
      {source.cr?.description && (
        <MarkdownContent text={source.cr.description} size="sm" features={{ ...UNTRUSTED_MARKDOWN, literalHtml: true }} className="review-overview__desc" style={resultProseVars} />
      )}
      {general.length > 0 && <div className="review-diff__threads">{general.map(renderThread)}</div>}
    </div>
  );
}
