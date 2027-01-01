import { Button } from '../ui/controls';
import { FileMissingIcon } from './icons';
import { copyFilePath } from './useFileActions';

/** In a file's place when it cannot be read: which one, where it should be, and why when it is there. */
export default function FileUnreadable({ name, folder, path, failure, arrived, onRetry }: {
  name: string;
  folder: string;
  path: string;
  failure: { missing: boolean; message: string };
  /** It came while the pane was on screen. */
  arrived: boolean;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="file-unreadable" data-pane-notice-arrived={arrived || undefined}>
      <FileMissingIcon size={28} aria-hidden="true" className="t-empty-glyph" />
      <strong>Couldn’t {failure.missing ? 'find' : 'open'} {name}</strong>
      <span>{failure.missing ? folder : failure.message}</span>
      <div className="file-unreadable__actions">
        <Button size="sm" onClick={onRetry}>Retry</Button>
        <Button size="sm" variant="ghost" onClick={() => copyFilePath(path)}>Copy path</Button>
      </div>
    </div>
  );
}
