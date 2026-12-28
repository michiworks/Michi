import { useOverlayRead } from '../ui/useOverlayRead';
import { useEffect, useMemo } from 'react';
import { ModalShell } from '../ui/ModalShell';
import { leaveOverlaysEvent } from '../../state/appEvents';
import { useDiffViewPrefs } from '../../state/prefs';
import { DiffView } from './diff/DiffView';
import { DiffViewControls } from './diff/DiffViewControls';
import { diffTextToReviewFileDiff } from 'michi-review/diff';
import { useWorkspaceDiff } from './diff/useWorkspaceDiff';
import { WarningIcon } from './icons';
import { LoadingNote } from '../ui/Loading';

export interface DiffModalProps {
  /** Workspace whose cwd the diff is resolved against. */
  workspaceId: string;
  /** Workspace-relative file path. Shown as the modal title. */
  filePath: string;
  onClose: () => void;
}

/**
 * Read-only diff viewer on the shared ModalShell; fetches
 * the file's workspace diff on mount. Escape is captured so
 * TerminalShell's own Escape (clear selection / leave fullscreen pages)
 * does not also fire in the same keypress.
 */
export function DiffModal({ workspaceId, filePath, onClose }: DiffModalProps) {
  const state = useWorkspaceDiff(workspaceId, filePath);
  const diffText = state.phase === 'loaded' ? state.diff : null;
  const diff = useMemo(() => {
    if (diffText === null) return null;
    const parsed = diffTextToReviewFileDiff(diffText);
    return { ...parsed, path: parsed.path || filePath };
  }, [diffText, filePath]);
  const read = useOverlayRead(state.phase === 'loading', JSON.stringify([workspaceId, filePath]));
  const diffPrefs = useDiffViewPrefs();
  // A notification's click opens its target over the pane this sits on.
  useEffect(() => leaveOverlaysEvent.subscribe(() => onClose()), [onClose]);

  return (
    <ModalShell
      open
      onClose={onClose}
      title="Diff"
      aria-label={`Diff: ${filePath}`}
      width={880}
      maxHeight="84vh"
      captureEscape
      headerTrailing={
        <>
          <span
            title={filePath}
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 'var(--fs-md)',
              color: 'var(--term-fg)',
            }}
          >
            {filePath}
          </span>
          {state.phase === 'loaded' && state.truncated && (
            <span style={{ color: 'var(--term-muted)', flexShrink: 0, fontSize: 'var(--fs-xs)' }}>truncated at 100KB</span>
          )}
          <DiffViewControls prefs={diffPrefs} onChange={diffPrefs.set} />
        </>
      }
    >
        <div className={`term-scrollbar${diff && read.arrived ? ' overlay-read-arrived' : ''}`} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 0' }}>
          {state.phase === 'loading' && (
            <LoadingNote style={{ fontSize: 'var(--fs-sm)', padding: '12px' }} label={read.showLabel ? 'Loading diff…' : ''} resetKey={filePath} />
          )}
          {state.phase === 'error' && (
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-danger-text)', padding: '12px', display: 'flex', alignItems: 'center', gap: 6 }}>
              <WarningIcon size="sm" style={{ flexShrink: 0 }} />
              {state.status === 404 ? 'no diff available for this file' : state.status ? `request failed (${state.status})` : 'failed to fetch diff'}
            </div>
          )}
          {diff && (
            <DiffView diff={diff} layout={diffPrefs.layout} wrap={diffPrefs.wrap}
              ignoreWhitespace={diffPrefs.ignoreWhitespace} />
          )}
        </div>
    </ModalShell>
  );
}
