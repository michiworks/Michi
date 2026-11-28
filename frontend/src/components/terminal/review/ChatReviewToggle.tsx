import React, { useMemo } from 'react';
import { useChatActions, useChatPanes, useStructuralSelector } from '../../../state/chatStore';
import { boundReviewPaneId } from '../../../state/boundReviewPanes';
import { reviewPaneSourceKey } from '../../../state/paneItems';
import { HoverTip } from '../../ui/Popover';
import { DiffIcon } from '../icons';
import { reviewableSourceSignature, useReviewFileCount, type ReviewableSource } from './reviewChat';
import './review.css';

/**
 * The Review toggle in a chat's caption: shown once the chat has a Review or
 * something to review (a turn that changed files, a CR it names). Pressed while
 * the Review is open; the count is the files it holds.
 */
export function ChatReviewToggle({ chatNodeId }: { chatNodeId: string }) {
  const { openPanes, paneItems } = useChatPanes();
  const { openBoundReview, closePane } = useChatActions();
  const reviewId = boundReviewPaneId(chatNodeId);
  const item = paneItems[reviewId];
  const review = item?.kind === 'review' ? item : undefined;
  const open = !!review && openPanes.includes(reviewId);
  const signature = useStructuralSelector((nodes) => reviewableSourceSignature(nodes[chatNodeId]));
  const reviewable = useMemo<ReviewableSource | null>(() => (signature ? JSON.parse(signature) as ReviewableSource : null), [signature]);
  const loadedCount = useReviewFileCount(reviewId);
  if (!review?.source && !reviewable) return null;
  // Until the Review loads, a receipt's count stands for the same turn.
  const count = loadedCount ?? (reviewable && (!review?.source || reviewPaneSourceKey(review.source) === reviewPaneSourceKey(reviewable.source)) ? reviewable.files : undefined);
  const label = open ? 'Close Review' : 'Review';
  return (
    <HoverTip label={label}>
      <button
        type="button"
        data-testid="pane-review-toggle"
        aria-pressed={open}
        aria-label={count !== undefined ? `Review, ${count} ${count === 1 ? 'file' : 'files'}` : 'Review'}
        draggable={false}
        className="pane-caption-badge review-toggle"
        onClick={(event) => {
          event.stopPropagation();
          if (open) closePane(reviewId);
          else openBoundReview(chatNodeId, review?.source ?? reviewable?.source);
        }}
        onMouseDown={(event) => {
          // The caption is draggable (pane reorder): a cancelled mousedown never starts that drag.
          event.preventDefault();
          event.stopPropagation();
        }}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <DiffIcon size="sm" aria-hidden />
        {count !== undefined && <span>{count}</span>}
      </button>
    </HoverTip>
  );
}
