/**
 * Saves a change to a saved page's notes through the pane's usePage().apply
 * (noteModel.ts builds the edits). Every Artifact save moves the page's
 * revision on, so a first refusal as stale waits for the page read again and
 * builds the change once more against it; a second refusal, or no new read
 * within 8 s, ends as 'stale'. The caller keeps whatever text the person typed.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { PageDto, PageEditOp } from 'michi-shared';
import type { PageApplyResult } from '../../../state/pages/usePage';
import type { NoteWrite } from './noteModel';

const STALE_RETRY_WAIT_MS = 8_000;

interface Waiter { revision: number; settle: (page: PageDto | null) => void }

type Apply = (ops: PageEditOp[], revision: number, options?: { quiet?: boolean }) => Promise<PageApplyResult>;

/** `quiet` keeps a write the viewer makes on its own (a moved pin's new place) off the undo history. */
export function useNoteWriter(page: PageDto, apply: Apply, readOnly: boolean) {
  const pageRef = useRef(page);
  pageRef.current = page;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const waiters = useRef(new Set<Waiter>());

  useEffect(() => {
    for (const waiter of [...waiters.current]) {
      if (waiter.revision !== page.revision) waiter.settle(page);
    }
  }, [page]);
  useEffect(() => () => {
    for (const waiter of [...waiters.current]) waiter.settle(null);
  }, []);

  const nextRead = useCallback((revision: number) => new Promise<PageDto | null>((resolve) => {
    let timer = 0;
    const waiter: Waiter = {
      revision,
      settle: (fresh) => { window.clearTimeout(timer); waiters.current.delete(waiter); resolve(fresh); },
    };
    timer = window.setTimeout(() => waiter.settle(null), STALE_RETRY_WAIT_MS);
    waiters.current.add(waiter);
  }), []);

  return useCallback(async (write: NoteWrite, options?: { quiet?: boolean }): Promise<PageApplyResult> => {
    if (readOnlyRef.current) return 'failed';
    const first = pageRef.current;
    const ops = write(first);
    if (!ops) return 'gone';
    const send = (edits: PageEditOp[], revision: number) => (options ? apply(edits, revision, options) : apply(edits, revision))
      .catch((): PageApplyResult => 'failed');
    const result = await send(ops, first.revision);
    if (result !== 'stale') return result;
    const fresh = pageRef.current.revision !== first.revision ? pageRef.current : await nextRead(first.revision);
    if (!fresh || readOnlyRef.current) return 'stale';
    const again = write(fresh);
    if (!again) return 'gone';
    return send(again, fresh.revision);
  }, [apply, nextRead]);
}
