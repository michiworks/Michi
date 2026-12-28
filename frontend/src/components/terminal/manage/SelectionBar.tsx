import { CloseIcon } from '../icons';
import './manage.css';

/** The floating bar while threads are selected. It is the list's last item and sticks to the window's bottom, so the end of the list is never under it. */
export function SelectionBar({ count, archived, onAll, onArchive, onUnarchive, onDelete, onDone }: {
  count: number;
  /** An archived thread is among them: they are unarchived instead. */
  archived: boolean;
  onAll: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  return (
    <div className="wm-selbar term-glass" role="toolbar" aria-label={`${count} selected`}>
      <span className="wm-selbar__count"><strong>{count}</strong> selected</span>
      <button type="button" className="t-text-btn" aria-label="Select all" onClick={onAll}>All</button>
      <button type="button" className="t-text-btn" disabled={count === 0} onClick={archived ? onUnarchive : onArchive}>
        {archived ? 'Unarchive' : 'Archive'}
      </button>
      <button type="button" className="t-text-btn" data-danger="" disabled={count === 0} onClick={onDelete}>Delete</button>
      <button type="button" className="t-icon-btn" aria-label="Stop selecting" onClick={onDone}>
        <CloseIcon size="sm" aria-hidden="true" />
      </button>
    </div>
  );
}
