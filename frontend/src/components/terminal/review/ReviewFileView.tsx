import React, { useCallback, useMemo, useState } from 'react';
import type { ReviewAnchor, ReviewFile, ReviewFileDiff, ReviewSourceRef, ReviewThread } from 'michi-shared';
import { anchorTextFrom, placeReviewAnchor } from 'michi-shared';
import type { DiffLayout } from '../../../state/prefs';
import { DiffView, type DiffAnchorKey, type DiffLineSelection } from '../diff/DiffView';
import type { ReviewLineComposerProps } from './reviewSlots';

export interface ReviewFileViewProps {
  file: ReviewFile;
  diff: ReviewFileDiff;
  /** The source the file is in: a CR comment lands on its pair's later revision. */
  sourceRef: ReviewSourceRef;
  threads: readonly ReviewThread[];
  layout: DiffLayout;
  wrap: boolean;
  ignoreWhitespace: boolean;
  /** One thread's card, placed under the line its anchor ends on. */
  renderThread: (thread: ReviewThread) => React.ReactNode;
  /** The draft field a picked line range opens; absent (an unbound Review), line numbers pick nothing. */
  renderLineComposer?: (props: ReviewLineComposerProps) => React.ReactNode;
}

const keyOf = (side: 'old' | 'new', line: number): DiffAnchorKey => `${side === 'new' ? 'n' : 'o'}${line}`;

/** The anchor keys a diff has rows for. */
function keysOf(diff: ReviewFileDiff): Set<string> {
  const keys = new Set<string>();
  for (const line of diff.lines) {
    if (line.t !== '+' && line.o !== undefined) keys.add(`o${line.o}`);
    if (line.t !== '-' && line.n !== undefined) keys.add(`n${line.n}`);
  }
  return keys;
}

/**
 * Where each thread goes now: under the line its anchor ends on, followed into this diff by its
 * stored text (placeReviewAnchor). A thread whose line is gone, or a file-level one, has no line here.
 */
function placeFileThreads(diff: ReviewFileDiff, threads: readonly ReviewThread[]): { at: Map<string, ReviewThread[]>; unplaced: ReviewThread[] } {
  const rows = keysOf(diff);
  const at = new Map<string, ReviewThread[]>();
  const unplaced: ReviewThread[] = [];
  for (const thread of threads) {
    const anchor = thread.anchor;
    const placed = anchor ? placeReviewAnchor(anchor, diff) : null;
    const key = anchor && placed && placed.state !== 'missing' && placed.line > 0
      ? keyOf(anchor.side, placed.line + Math.max(0, anchor.endLine - anchor.startLine))
      : null;
    if (!key || !rows.has(key)) {
      unplaced.push(thread);
      continue;
    }
    const list = at.get(key);
    if (list) list.push(thread);
    else at.set(key, [thread]);
  }
  return { at, unplaced };
}

/** The anchor a draft on `selection` stores: its lines' text and context, so it can follow them to a later revision. */
function selectionAnchor(file: ReviewFile, diff: ReviewFileDiff, sourceRef: ReviewSourceRef, selection: DiffLineSelection): ReviewAnchor {
  const text = anchorTextFrom(diff.lines, selection.side, selection.from, selection.to);
  const fileHash = selection.side === 'new' ? file.newBlobId : file.oldBlobId;
  return {
    path: file.path,
    side: selection.side,
    startLine: selection.from,
    endLine: selection.to,
    ...(sourceRef.kind === 'cr' ? { revision: sourceRef.pair.to } : {}),
    lineText: text?.lineText ?? '',
    contextBefore: text?.contextBefore ?? [],
    contextAfter: text?.contextAfter ?? [],
    ...(fileHash ? { fileHash } : {}),
  };
}

/**
 * The one place the Review pane meets the diff: DiffView with each thread's card under its line,
 * threads with no line here above it, and, when the Review is bound to a chat, a picked line range
 * opens a draft field under its last line. DiffView marks the first row of each change run
 * `data-change-start`, which n and p step through.
 */
export function ReviewFileView({ file, diff, sourceRef, threads, layout, wrap, ignoreWhitespace, renderThread, renderLineComposer }: ReviewFileViewProps) {
  const placed = useMemo(() => placeFileThreads(diff, threads), [diff, threads]);
  // The open draft field belongs to this file; another file starts without one.
  const [composing, setComposing] = useState<{ path: string; selection: DiffLineSelection } | null>(null);
  const selection = composing?.path === diff.path ? composing.selection : null;
  const composerKey = selection ? keyOf(selection.side, selection.to) : null;
  const close = useCallback(() => setComposing(null), []);
  const onSelectLines = useCallback((next: DiffLineSelection) => setComposing({ path: diff.path, selection: next }), [diff.path]);

  const anchors = useMemo(() => [...placed.at.keys(), ...(composerKey ? [composerKey] : [])], [placed, composerKey]);
  const renderAfterLine = (key: DiffAnchorKey) => {
    const cards = placed.at.get(key);
    const composer = key === composerKey && selection && renderLineComposer
      ? renderLineComposer({ anchor: selectionAnchor(file, diff, sourceRef, selection), close })
      : null;
    if (!cards && !composer) return null;
    return (
      <div className="review-diff__threads">
        {cards?.map(renderThread)}
        {composer}
      </div>
    );
  };

  return (
    <div className="review-diff">
      {placed.unplaced.length > 0 && (
        <div className="review-diff__threads review-diff__threads--off">{placed.unplaced.map(renderThread)}</div>
      )}
      <DiffView
        diff={diff}
        layout={layout}
        wrap={wrap}
        ignoreWhitespace={ignoreWhitespace}
        binary={file.binary}
        generated={file.generated}
        anchors={anchors}
        renderAfterLine={renderAfterLine}
        {...(renderLineComposer ? { onSelectLines, selection } : {})}
      />
      {diff.truncated && <div className="review-diff__fold">⋯</div>}
    </div>
  );
}
