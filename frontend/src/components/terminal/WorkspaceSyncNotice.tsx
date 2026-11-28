import { useWorkspaceSyncNotices, type WorkspaceSyncNotice as Notice } from '../../state/workspaceSyncNotices';
import { Button } from '../ui/controls';
import { ErrorDetails } from '../ui/ErrorDetails';

/**
 * Why the backend refused, in plain words, and the action to offer first
 * (UX-CT-03). A 409 or 404 means the backend's picture moved (another
 * window, Michi's tools, another machine) and sending again fails the same
 * way: Reload. Any other refusal is Michi's own fault: Retry. Discard can't
 * be undone, so it is never the filled button.
 */
function syncFailure(notice: Notice): { reason: string; first: 'reload' | 'retry' } {
  if (notice.kind === 'conflict') return { reason: 'It changed elsewhere.', first: 'reload' };
  if (notice.status === 404) {
    return { reason: notice.code === 'node_not_found' ? 'The server can’t find a chat in it.' : 'The server can’t find it.', first: 'reload' };
  }
  return { reason: 'The server refused them.', first: 'retry' };
}

/** The status, code and the server's words, which are only `HTTP <status>` when it sent none. */
function syncDetail(notice: Notice): string {
  const head = `HTTP ${notice.status}${notice.code ? ` ${notice.code}` : ''}`;
  return notice.message === `HTTP ${notice.status}` ? head : `${head}: ${notice.message}`;
}

/**
 * One notice per workspace whose unsaved changes the backend keeps refusing
 * (see the command flush in state/workspacePersistence.ts): what failed and
 * why, with the backend's own words under Details. Reload starts this window
 * over from the backend; Retry sends the changes again; Discard drops them
 * and takes the backend's state back.
 */
export default function WorkspaceSyncNotice() {
  const notices = useWorkspaceSyncNotices();
  if (notices.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 px-3 pt-2" aria-label="Unsaved workspace changes">
      {notices.map((notice) => {
        const { reason, first } = syncFailure(notice);
        const reload = <Button size="sm" variant={first === 'reload' ? 'primary' : 'secondary'} onClick={() => window.location.reload()}>Reload</Button>;
        const retry = <Button size="sm" variant={first === 'retry' ? 'primary' : 'secondary'} onClick={notice.retry}>Retry</Button>;
        return (
          <div
            key={notice.workspaceId}
            className="flex flex-wrap items-center gap-2 rounded-[var(--ui-radius)] border border-line bg-surface px-3 py-2 text-[length:var(--fs-lg)] text-fg"
          >
            <p role="alert" className="m-0 min-w-0 flex-1">
              <span className="text-(--term-danger-text)">Couldn’t save changes to {notice.workspaceName}.</span>{' '}
              <span>{reason}</span>
            </p>
            {first === 'reload' ? <>{reload}{retry}</> : <>{retry}{reload}</>}
            <Button size="sm" danger onClick={notice.discard}>Discard changes</Button>
            {/* On its own line, so opening it leaves the message and buttons where they are. */}
            <ErrorDetails className="basis-full" text={syncDetail(notice)} />
          </div>
        );
      })}
    </div>
  );
}
