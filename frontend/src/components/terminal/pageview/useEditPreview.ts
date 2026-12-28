/**
 * The versions of a made page's changed places, tried and picked
 * (docs/features/bots.md, E4 and E5). Pointing at one only changes the text
 * that is drawn; a pick is drawn at once, saved, and taken back when it could
 * not be saved.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { withEditVersion, type PageBlock, type WorkEdit } from 'michi-shared';
import { editsWithPicks, openPicks, standingEdits, withPicks, type Pick, type Preview } from './editText';
import type { PageBot } from './pageBot';

export interface EditVersions {
  edits: readonly WorkEdit[];
  preview: (at: Preview | null) => void;
  pick: (edit: WorkEdit, version: number) => void;
  /** Why the last pick of an edit was not saved, by edit. */
  failures: ReadonlyMap<string, string>;
}

const NO_EDITS: readonly WorkEdit[] = [];

/** `file`: the file's text as last read; null before that, and for a file that is not text. */
export function useEditPreview(bot: PageBot | null, file: string | null, notes: readonly PageBlock[]): EditVersions & { draw: (text: string) => string } {
  const [allPicks, setPicks] = useState<readonly Pick[]>([]);
  const [previewed, preview] = useState<Preview | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const picks = useMemo(() => (file === null ? allPicks : openPicks(allPicks, file)), [allPicks, file]);
  if (picks !== allPicks) setPicks(picks);
  const read = bot?.edits ?? NO_EDITS;
  const picked = useMemo(() => editsWithPicks(read, picks), [read, picks]);
  const text = useMemo(() => (file === null ? null : withPicks(file, picks)), [file, picks]);
  const edits = useMemo(() => standingEdits(picked, text, notes), [picked, text, notes]);

  const draw = useCallback((raw: string) => {
    const now = withPicks(raw, picks);
    const edit = previewed && picked.find((one) => one.id === previewed.editId);
    return (edit && previewed.version !== edit.picked && withEditVersion(now, edit, previewed.version)) || now;
  }, [picks, picked, previewed]);

  const save = bot?.pick;
  const nowRef = useRef({ file, text });
  nowRef.current = { file, text };
  const pick = useCallback((edit: WorkEdit, version: number) => {
    if (!save || edit.picked === version) return;
    const { file: from, text: shown } = nowRef.current;
    const mine: Pick = { edit, version, from: from ?? '', to: shown === null ? null : withEditVersion(shown, edit, version), saved: false };
    preview(null);
    setFailures((was) => { const next = new Map(was); next.delete(edit.id); return next; });
    // Where the words cannot be found here, the backend says so: nothing is shown that is not so.
    if (mine.to !== null) setPicks((was) => [...was, mine]);
    void save(edit.id, version).then((failed) => {
      setPicks((was) => (failed === null ? was.map((one) => (one === mine ? { ...one, saved: true } : one)) : was.filter((one) => one !== mine)));
      if (failed !== null) setFailures((was) => new Map(was).set(edit.id, failed));
    });
  }, [save]);

  return { edits, preview, pick, failures, draw };
}
