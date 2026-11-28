import { createContext, useContext, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { ReviewAnchor, ReviewSource, ReviewThread } from 'michi-shared';
import { renderReviewLineComposer, renderReviewOverview, renderReviewThreadActions, reviewReadingOrders } from './reviewSlotViews';

export interface ReviewOverviewProps {
  source: ReviewSource;
  sourceKey: string;
  /** The chat the Review is bound to; null for an unbound Review. */
  chatNodeId: string | null;
  openFile: (path: string) => void;
  /** Paths the person marked viewed at their current blob. */
  viewed: ReadonlySet<string>;
}

/** What the file view gives the draft field a picked line range opens. */
export interface ReviewLineComposerProps {
  anchor: ReviewAnchor;
  close: () => void;
}

export interface ReviewLineDraftProps extends ReviewLineComposerProps {
  chatNodeId: string;
  sourceKey: string;
  /** A merged CR takes no comment drafts: a picked range only asks Michi. */
  readOnly?: boolean;
}

export interface ReviewThreadActionsProps {
  thread: ReviewThread;
  source: ReviewSource;
  sourceKey: string;
  chatNodeId: string | null;
}

/** Michi's reading order for a source, first path first; read from a store, never through a hook of its own. */
export interface ReviewReadingOrder {
  get: (sourceKey: string) => readonly string[] | undefined;
  subscribe: (listener: () => void) => () => void;
}

/**
 * What other parts of the review workbench put into the pane: Michi's read
 * as the Overview (ReviewOverview), the actions and free-text line of each
 * thread card and the field a picked line range opens (the draft tray: every
 * action a draft until one Send), and the reading order. DEFAULT_SLOTS holds
 * them (reviewSlotViews.tsx); a provider may give others.
 */
export interface ReviewPaneSlots {
  renderOverview?: (props: ReviewOverviewProps) => ReactNode;
  renderThreadActions?: (props: ReviewThreadActionsProps) => ReactNode;
  /** Only for a Review bound to a chat: its drafts go out through that chat's Send. */
  renderLineComposer?: (props: ReviewLineDraftProps) => ReactNode;
  readingOrder?: ReviewReadingOrder;
}

const DEFAULT_SLOTS: ReviewPaneSlots = {
  renderOverview: renderReviewOverview,
  renderThreadActions: renderReviewThreadActions,
  renderLineComposer: renderReviewLineComposer,
  readingOrder: reviewReadingOrders,
};

export const ReviewSlotsContext = createContext<ReviewPaneSlots | null>(null);

export function useReviewPaneSlots(): ReviewPaneSlots {
  return useContext(ReviewSlotsContext) ?? DEFAULT_SLOTS;
}

const noSubscribe = () => () => {};
const noOrder = () => undefined;

function sameOrder(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((path, i) => path === b[i]));
}

export function useReadingOrder(slots: ReviewPaneSlots, sourceKey: string): readonly string[] | undefined {
  const order = slots.readingOrder;
  // The same order read again is the same snapshot, whatever array the store hands back.
  const last = useRef<readonly string[] | undefined>(undefined);
  const get = order ? () => {
    const next = order.get(sourceKey);
    if (!sameOrder(next, last.current)) last.current = next;
    return last.current;
  } : noOrder;
  return useSyncExternalStore(order?.subscribe ?? noSubscribe, get, get);
}
