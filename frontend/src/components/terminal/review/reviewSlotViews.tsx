import { useEffect } from 'react';
import type { ReviewThread } from 'michi-shared';
import { LoadingNote } from '../../ui/Loading';
import { ReviewAskInput, ReviewCardActions, ReviewLineDraftInput, type ReviewCardThread } from './ReviewCardActions';
import { ReviewOverview, type ReviewOverviewCardTarget } from './overview/ReviewOverview';
import { useReviewRead } from './overview/useReviewRead';
import type { ReviewLineDraftProps, ReviewOverviewProps, ReviewReadingOrder, ReviewThreadActionsProps } from './reviewSlots';

/* What DEFAULT_SLOTS (reviewSlots.ts) puts into the Review pane: the draft tray's card actions, the
 * field a picked line range opens, Michi's read as the Overview, and the read's reading order. */

/* ── Reading order: the read's, by the pane's source key ── */

const orders = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

function setReadingOrder(sourceKey: string, paths: readonly string[] | undefined): void {
  const previous = orders.get(sourceKey);
  if (previous === paths || (previous && paths && previous.length === paths.length && previous.every((path, i) => path === paths[i]))) return;
  if (paths) orders.set(sourceKey, paths);
  else orders.delete(sourceKey);
  for (const listener of listeners) listener();
}

/** Michi's reading order for each source whose read the Overview has shown. */
export const reviewReadingOrders: ReviewReadingOrder = {
  get: (sourceKey) => orders.get(sourceKey),
  subscribe: (listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

/* ── Card actions ── */

function cardThread(thread: ReviewThread): ReviewCardThread {
  return { id: thread.id, resolved: thread.resolved, anchor: thread.anchor, ...(thread.comments[0] ? { author: thread.comments[0].author } : {}) };
}

function ThreadActions({ chatNodeId, sourceKey, thread, readOnly }: { chatNodeId: string; sourceKey: string; thread: ReviewThread; readOnly?: boolean }) {
  return (
    <>
      <ReviewCardActions chatNodeId={chatNodeId} sourceKey={sourceKey} thread={cardThread(thread)} readOnly={readOnly} />
      <ReviewAskInput chatNodeId={chatNodeId} sourceKey={sourceKey} threadId={thread.id} {...(thread.anchor ? { anchor: thread.anchor } : {})} label="Ask Michi about this thread" />
    </>
  );
}

/** A thread card's actions in the Review pane; an unbound Review has no tray, so none. */
export function renderReviewThreadActions({ thread, source, sourceKey, chatNodeId }: ReviewThreadActionsProps) {
  if (!chatNodeId) return null;
  return <ThreadActions chatNodeId={chatNodeId} sourceKey={sourceKey} thread={thread} readOnly={!!source.cr?.merged} />;
}

export function renderReviewLineComposer({ chatNodeId, sourceKey, anchor, close, readOnly }: ReviewLineDraftProps) {
  return <ReviewLineDraftInput chatNodeId={chatNodeId} sourceKey={sourceKey} anchor={anchor} onDone={close} readOnly={readOnly} />;
}

/**
 * An Overview card's actions. Michi's read names what the CR description leaves out, not a description
 * to post, so the description card only takes a question to Michi.
 */
function OverviewCardActions({ chatNodeId, sourceKey, target, readOnly }: { chatNodeId: string; sourceKey: string; target: ReviewOverviewCardTarget; readOnly?: boolean }) {
  switch (target.kind) {
    case 'thread':
      return <ThreadActions chatNodeId={chatNodeId} sourceKey={sourceKey} thread={target.thread} readOnly={readOnly} />;
    case 'finding': {
      const { finding } = target;
      return (
        <>
          <ReviewCardActions
            chatNodeId={chatNodeId}
            sourceKey={sourceKey}
            readOnly={readOnly}
            finding={{
              id: finding.id, anchor: finding.anchor, title: finding.title,
              ...(finding.suggestion ? { suggestion: finding.suggestion } : {}),
              ...(finding.draftComment ? { draftComment: finding.draftComment } : {}),
            }}
          />
          <ReviewAskInput chatNodeId={chatNodeId} sourceKey={sourceKey} findingId={finding.id} anchor={finding.anchor} label="Ask Michi about this finding" />
        </>
      );
    }
    case 'description':
      return <ReviewAskInput chatNodeId={chatNodeId} sourceKey={sourceKey} label="Ask Michi about the description" />;
  }
}

/* ── The Overview ── */

function MichiOverview({ source, sourceKey, chatNodeId, openFile, viewed }: ReviewOverviewProps) {
  const { status, error, reread } = useReviewRead(source.ref, source.cr ? { latestRevision: source.cr.latest } : {});
  const read = status?.read ?? null;
  const order = read?.brief.readingOrder;
  useEffect(() => {
    if (order) setReadingOrder(sourceKey, order.map((entry) => entry.path));
  }, [sourceKey, order]);
  const failure = error ?? status?.error;
  // Until the stored read is known, nothing to say about it yet.
  if (!status && !error) return <LoadingNote label="Loading Michi's read…" inset="pane" />;
  return (
    <ReviewOverview
      read={read}
      state={error ? 'failed' : status?.state ?? 'none'}
      {...(failure ? { error: failure } : {})}
      source={source}
      {...(source.cr?.viewer ? { viewer: source.cr.viewer } : {})}
      viewed={viewed}
      {...(chatNodeId ? { renderActions: (target: ReviewOverviewCardTarget) => <OverviewCardActions chatNodeId={chatNodeId} sourceKey={sourceKey} target={target} readOnly={!!source.cr?.merged} /> } : {})}
      onOpenFile={openFile}
      onOpenAnchor={(anchor) => openFile(anchor.path)}
      onReread={reread}
    />
  );
}

export function renderReviewOverview(props: ReviewOverviewProps) {
  return <MichiOverview {...props} />;
}
