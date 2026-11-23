/**
 * A saved page's notes (docs/features/unified-pages.md): the blocks after its
 * `saved-source` block (the file or link), written by the person or by a
 * conversation's agent. Notes belong to the whole page (plan D7); the file
 * itself never changes. The backend's sync owns `saved-source` and rewrites
 * it, so this panel only ever inserts: a Markdown block after the page's
 * current last block. Editing and deleting a note are not here yet.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SAVED_SOURCE_BLOCK_ID, PAGE_BLOCK_LIMITS, type PageBlock, type PageDto, type PageEditOp } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';
import MarkdownContent from '../../MarkdownContent';
import { TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../../markdownProse';
import { pageBlockTarget } from '../spaces/metaChat/blockTarget';
import { relativeTime } from '../../../lib/relativeTime';
import { isImeComposing } from '../../../lib/ime';
import { kbd } from '../../../lib/platform';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { CloseIcon, NoteIcon } from '../icons';


/** The notes of a saved page: every block after its `saved-source` block (all of them while the sync restores a deleted one). */
export function savedPageNotes(page: Pick<PageDto, 'blocks'>): PageBlock[] {
  const source = page.blocks.findIndex((block) => block.id === SAVED_SOURCE_BLOCK_ID);
  return source < 0 ? [...page.blocks] : page.blocks.slice(source + 1);
}

/** Who wrote a note: an agent's carries the conversation it came from; the person's carries none. */
function noteAuthor(note: PageBlock, conversationTitle: (nodeId: string) => string | undefined): string {
  const nodeId = note.sources?.[0]?.nodeId;
  if (nodeId === undefined) return 'You';
  return (nodeId && conversationTitle(nodeId)?.trim()) || 'A conversation';
}

function noteText(note: PageBlock): string {
  return note.type === 'markdown' ? note.text : pageBlockTarget(note).content;
}

const ADD_KEYS = kbd('mod', 'enter');
/** How long a note refused as stale waits for the page read again before it shows Retry. */
const STALE_RETRY_WAIT_MS = 8_000;

const FAILURE: Record<Exclude<PageApplyResult, 'ok'>, string> = {
  stale: 'The page kept changing while your note was saved. Your text is kept.',
  gone: 'This page is no longer available. Your text is kept.',
  failed: 'Couldn’t add the note. Your text is kept.',
};

export function PageNotes({ id, page, apply, readOnly, conversationTitle, onClose }: {
  /** The panel's id, which the viewer's Notes button controls. */
  id: string;
  page: PageDto;
  /** usePage().apply: saves edits made against a revision and says how it ended; on 'stale' it reads the page again. */
  apply: (ops: PageEditOp[], revision: number) => Promise<PageApplyResult>;
  readOnly: boolean;
  conversationTitle: (nodeId: string) => string | undefined;
  onClose: () => void;
}) {
  const notes = savedPageNotes(page);
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** A note refused as stale, waiting for the page read again: it is saved once more against that read. */
  const [staleRetry, setStaleRetry] = useState<{ text: string; revision: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  /** Set by a note this panel added: the list shows its end once the note is in it. */
  const revealAddedRef = useRef(false);
  /** One save at a time, even for two presses in one frame. */
  const savingRef = useRef(false);
  const title = page.title || 'this page';

  useLayoutEffect(() => {
    if (!revealAddedRef.current) return;
    revealAddedRef.current = false;
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [notes.length]);

  const settle = useCallback((result: PageApplyResult) => {
    savingRef.current = false;
    setAdding(false);
    if (result === 'ok') {
      revealAddedRef.current = true;
      setDraft('');
    } else {
      setFailure(FAILURE[result]);
    }
  }, []);

  /** Inserts after the page's current last block. Every Artifact save moves the revision on, so a
   *  first refusal as stale waits for the page read again and tries once more. */
  const save = useCallback(async (text: string, retried: boolean) => {
    const current = pageRef.current;
    const after = current.blocks.at(-1)?.id ?? null;
    const result = await apply([{ op: 'insert', block: { type: 'markdown', text }, after }], current.revision);
    if (result === 'stale' && !retried) setStaleRetry({ text, revision: current.revision });
    else settle(result);
  }, [apply, settle]);

  useEffect(() => {
    if (!staleRetry) return undefined;
    if (readOnly) {
      setStaleRetry(null);
      settle('stale');
      return undefined;
    }
    if (page.revision === staleRetry.revision) {
      const timer = window.setTimeout(() => { setStaleRetry(null); settle('stale'); }, STALE_RETRY_WAIT_MS);
      return () => window.clearTimeout(timer);
    }
    setStaleRetry(null);
    void save(staleRetry.text, true).catch(() => settle('failed'));
    return undefined;
  }, [page.revision, readOnly, save, settle, staleRetry]);

  const submit = () => {
    const text = draft.trim();
    if (!text || savingRef.current || readOnly) return;
    savingRef.current = true;
    setAdding(true);
    setFailure(null);
    void save(text, false).catch(() => settle('failed'));
  };

  return (
    <aside id={id} className="pv-notes" aria-label={`Notes on ${title}`}>
      <header className="pv-notes__head">
        <h2 className="pv-notes__title">Notes</h2>
        <span className="pv-notes__count">{notes.length}</span>
        <HoverTip label="Close notes">
          <button type="button" className="t-icon-btn pv-notes__close" aria-label="Close notes" onClick={onClose}><CloseIcon size="sm" /></button>
        </HoverTip>
      </header>
      {notes.length === 0 ? (
        <div className="pv-notes__empty">
          <NoteIcon size={30} />
          <p>{readOnly ? 'This page has no notes.' : 'Notes you add stay on this page. The file itself is not changed.'}</p>
        </div>
      ) : (
        <ol ref={listRef} className="pv-notes__list term-scrollbar">
          {notes.map((note) => {
            const at = note.edit?.at;
            return (
              <li key={note.id} className="pv-note" data-note-id={note.id}>
                <div className="pv-note__meta">
                  <span className="pv-note__author">{noteAuthor(note, conversationTitle)}</span>
                  {at !== undefined && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{relativeTime(at)}</time>}
                </div>
                <MarkdownContent text={noteText(note)} className={TERM_PROSE_CLASS} features={UNTRUSTED_MARKDOWN} />
              </li>
            );
          })}
        </ol>
      )}
      {!readOnly && (
        <form className="pv-notes__add" aria-busy={adding || undefined} onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <textarea
            className="ui-input pv-notes__field"
            rows={2}
            value={draft}
            maxLength={PAGE_BLOCK_LIMITS.text}
            readOnly={adding}
            placeholder="Add a note…"
            aria-label="Add a note"
            aria-invalid={failure ? true : undefined}
            aria-describedby={failure ? `${id}-failure` : undefined}
            onChange={(event) => { setDraft(event.target.value); setFailure(null); }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || isImeComposing(event)) return;
              event.preventDefault();
              submit();
            }}
          />
          {failure && <p id={`${id}-failure`} className="pv-notes__failure" role="alert">{failure}</p>}
          <div className="pv-notes__actions">
            <HoverTip label="Add note" kbd={ADD_KEYS}>
              <Button type="submit" variant="primary" size="sm" disabled={!draft.trim()} busy={adding} busyLabel="Adding…">{failure ? 'Retry' : 'Add note'}</Button>
            </HoverTip>
          </div>
        </form>
      )}
    </aside>
  );
}
