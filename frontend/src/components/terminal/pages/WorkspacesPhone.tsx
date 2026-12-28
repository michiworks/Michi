import React from 'react';
import { flushSync } from 'react-dom';
import { plural } from 'michi-shared';
import { ChevronRightIcon, TrashIcon } from '../icons';
import type { Project } from '../../../state/chatTypes';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/controls';
import { Dot } from '../primitives';
import { RollingCount } from '../RollingCount';
import type { WorkspaceCardData } from './workspaceList';
import './WorkspacesPhone.css';

// What the Workspaces page has on a phone alone: the running and needs-you
// filters, the link to Trash, and the sheet where renaming and deleting
// continue. The list itself is the desktop's (Workspaces.tsx).

export type LiveFilter = 'running' | 'waiting';

/** The counts of what runs and what waits, each a filter toggle; nothing while both are zero. */
export function PhoneLiveFilter({ counts, filter, onFilter }: {
  counts: Record<LiveFilter, number>;
  filter: LiveFilter | null;
  onFilter: (filter: LiveFilter | null) => void;
}) {
  if (counts.running === 0 && counts.waiting === 0 && !filter) return null;
  const chip = (kind: LiveFilter, dot: React.ReactNode, words: React.ReactNode) => (counts[kind] > 0 || filter === kind) && (
    <button
      type="button"
      className="ws-phone__chip"
      data-tone={kind}
      aria-pressed={filter === kind}
      onClick={() => onFilter(filter === kind ? null : kind)}
    >
      {dot}
      {words}
    </button>
  );
  return (
    <div className="ws-phone__chips" role="group" aria-label="Show only">
      {chip('running', <Dot color="var(--term-run)" size={7} pulse={counts.running > 0} />, <><b>{counts.running}</b> running</>)}
      {chip('waiting', <Dot color="var(--term-waiting)" size={7} />, <><b><RollingCount value={counts.waiting} /></b> needs you</>)}
    </div>
  );
}

export function PhoneTrashLink({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="ws-phone__link" onClick={onOpen}>
      Trash
      <ChevronRightIcon aria-hidden="true" />
    </button>
  );
}

/** Renaming and deleting continue in the sheet; every other action is done in the menu. */
type SheetView = 'rename' | 'delete';

const SHEET_TITLE_ID = 'workspace-sheet-title';

function deleteExplanation(card: WorkspaceCardData): string {
  const threads = card.threadCount === 0
    ? 'It has no threads.'
    : `Its ${plural(card.threadCount, 'thread')} ${card.threadCount === 1 ? 'moves' : 'move'} to Trash with it.`;
  const files = card.cwd ? ' Files in its folder stay on disk.' : '';
  return `${threads} You can restore it from Trash.${files}`;
}

/** The phone's rename and delete sheet: `openRename` and `openDelete` for the row menu, `sheet` to render. */
export function useWorkspaceSheet({ cards, projects, onRename, onDelete }: {
  /** Every workspace the page lists, archived ones included. */
  cards: WorkspaceCardData[];
  projects: Project[];
  onRename: (projectId: string, name: string) => void;
  onDelete: (projectId: string) => void;
}) {
  const [open, setOpen] = React.useState<{ id: string; view: SheetView } | null>(null);
  const [draft, setDraft] = React.useState('');
  const renameRef = React.useRef<HTMLInputElement>(null);
  const keepRef = React.useRef<HTMLButtonElement>(null);
  const card = open ? cards.find((item) => item.id === open.id) : undefined;
  const project = open ? projects.find((item) => item.id === open.id && !item.deletedAt) : undefined;
  const close = React.useCallback(() => setOpen(null), []);
  // The workspace went away underneath the sheet (deleted elsewhere).
  React.useEffect(() => {
    if (open && (!card || !project)) setOpen(null);
  }, [open, card, project]);

  // In the same tap that chose Rename, so iOS raises the keyboard for the field.
  const openRename = (id: string) => {
    flushSync(() => {
      setDraft(projects.find((item) => item.id === id)?.name ?? '');
      setOpen({ id, view: 'rename' });
    });
    renameRef.current?.focus();
    renameRef.current?.select();
  };
  const openDelete = (id: string) => {
    flushSync(() => setOpen({ id, view: 'delete' }));
    keepRef.current?.focus();
  };

  const commitRename = () => {
    if (!card) return;
    const name = draft.trim();
    if (name && name !== card.name) onRename(card.id, name);
    close();
  };
  const confirmDelete = () => {
    if (!card) return;
    // Its toast, with Undo, comes from the store's undoable delete.
    onDelete(card.id);
    close();
  };

  const sheet = (
    <BottomSheet open={!!(open && card && project)} onClose={close} labelledBy={SHEET_TITLE_ID}>
      {open && card && open.view === 'rename' && (
        <form onSubmit={(event) => { event.preventDefault(); commitRename(); }}>
          <div className="ui-sheet__section">
            <h2 className="ui-sheet__title" id={SHEET_TITLE_ID}>Rename workspace</h2>
            <input
              ref={renameRef}
              className="ws-phone__field"
              aria-label="Workspace name"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              enterKeyHint="done"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <div className="ui-sheet__buttons">
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!draft.trim()}>Save</Button>
          </div>
        </form>
      )}
      {open && card && open.view === 'delete' && (
        <>
          <div className="ui-sheet__section">
            <span className="ws-phone__danger-icon" aria-hidden="true"><TrashIcon size={22} /></span>
            <h2 className="ui-sheet__title" id={SHEET_TITLE_ID}>Delete “{card.name}”?</h2>
            <p className="ui-sheet__body">{deleteExplanation(card)}</p>
          </div>
          <div className="ui-sheet__buttons" data-stacked="">
            <Button variant="primary" danger onClick={confirmDelete}>Delete workspace</Button>
            <Button ref={keepRef} onClick={close}>Cancel</Button>
          </div>
        </>
      )}
    </BottomSheet>
  );
  return { openRename, openDelete, sheet };
}
