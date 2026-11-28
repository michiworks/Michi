import React from 'react';
import type { ReviewFile } from 'michi-shared';
import type { ReviewFileOrder } from '../../../state/paneItems';
import { Segmented } from '../../ui/Segmented';
import { HoverTip } from '../../ui/Popover';
import { CheckIcon } from '../icons';
import { baseName, dirName, type OrderedReviewFile } from './reviewModel';
import type { ViewedState } from './reviewViewed';

const ORDER_OPTIONS = [
  { value: 'guide' as const, label: 'Reading order' },
  { value: 'path' as const, label: 'Path' },
];

const STATUS_NAME: Record<ReviewFile['status'], string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied' };

/** A file's viewed mark: amber once the file changed after it was marked, with the reason in its tip. */
export function ViewedCheck({ name, state, onToggle }: { name: string; state: ViewedState; onToggle: () => void }) {
  const check = (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === 'viewed'}
      aria-label={`Viewed ${name}`}
      className="review-check"
      data-state={state}
      onClick={(event) => { event.stopPropagation(); onToggle(); }}
    >
      <CheckIcon size="sm" aria-hidden />
    </button>
  );
  // Always wrapped, so the check keeps its focus as its state changes.
  return <HoverTip label="Changed since you viewed it" disabled={state !== 'lapsed'}>{check}</HoverTip>;
}

export interface ReviewFileTreeProps {
  files: readonly OrderedReviewFile[];
  order: ReviewFileOrder;
  /** Null: the Overview. */
  currentPath: string | null;
  viewed: (file: ReviewFile) => ViewedState;
  /** Open threads per path. */
  waitingByPath: ReadonlyMap<string, number>;
  /** Open threads on the whole source, shown on the Overview row. */
  waitingTotal: number;
  onSelect: (path: string | null) => void;
  onToggleViewed: (file: ReviewFile) => void;
  onOrderChange: (order: ReviewFileOrder) => void;
}

export function ReviewFileTree({ files, order, currentPath, viewed, waitingByPath, waitingTotal, onSelect, onToggleViewed, onOrderChange }: ReviewFileTreeProps) {
  const viewedCount = files.filter(({ file }) => viewed(file) === 'viewed').length;
  let lastGroup: string | null = null;
  return (
    <div className="review-tree" role="navigation" aria-label="Files">
      <div className="review-tree__row review-tree__row--overview" data-current={currentPath === null || undefined}>
        <button
          type="button"
          className="review-tree__open"
          aria-current={currentPath === null ? 'true' : undefined}
          onClick={() => onSelect(null)}
        >
          <span className="review-tree__name review-tree__name--ui">Overview</span>
        </button>
        {waitingTotal > 0 && <span className="review-count" aria-label={`${waitingTotal} open threads`}>{waitingTotal}</span>}
      </div>
      <div className="review-tree__order">
        <Segmented opts={ORDER_OPTIONS} value={order} onChange={onOrderChange} label="File order" />
        <span className="review-tree__progress" aria-label={`${viewedCount} of ${files.length} viewed`}>{viewedCount}/{files.length}</span>
      </div>
      <ul className="review-tree__list">
        {files.map(({ file, readingIndex, group }) => {
          const showGroup = order === 'path' && group !== lastGroup;
          lastGroup = group;
          const state = viewed(file);
          const waiting = waitingByPath.get(file.path) ?? 0;
          const current = file.path === currentPath;
          const dir = dirName(file.path);
          const subdir = order === 'path' && group && dir.startsWith(group) ? dir.slice(group.length).replace(/^\//, '') : dir;
          return (
            <React.Fragment key={file.path}>
              {showGroup && <li className="review-tree__group" aria-hidden>{group || '/'}</li>}
              <li className="review-tree__row" data-current={current || undefined} data-viewed={state === 'viewed' || undefined}>
                <button
                  type="button"
                  className="review-tree__open"
                  aria-current={current ? 'true' : undefined}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  onClick={() => onSelect(file.path)}
                >
                  <span className="review-status" data-status={file.status} aria-label={STATUS_NAME[file.status]}>{file.status}</span>
                  <span className="review-tree__name">
                    <span className="review-tree__base">
                      {order === 'guide' && readingIndex !== undefined && <span className="review-tree__index">{readingIndex}</span>}
                      {baseName(file.path)}
                    </span>
                    {subdir && <span className="review-tree__dir">{subdir}</span>}
                  </span>
                  {waiting > 0 ? <span className="review-count" aria-label={`${waiting} open threads`}>{waiting}</span> : <span />}
                  <span className="review-stat">
                    {file.binary ? <span className="review-stat__bin">bin</span> : file.countsUnknown ? null : <>
                      <span className="review-stat__add">+{file.additions}</span>
                      <span className="review-stat__del">−{file.deletions}</span>
                    </>}
                  </span>
                </button>
                <ViewedCheck name={baseName(file.path)} state={state} onToggle={() => onToggleViewed(file)} />
              </li>
            </React.Fragment>
          );
        })}
      </ul>
    </div>
  );
}
