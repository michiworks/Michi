import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BotMadePage, BotProfile, WorkEdit } from 'michi-shared';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { commentOnMade, fetchMadeEdits, pickEditVersion, workError } from '../../../../services/api/botWork';
import { keep } from '../../../../state/bots/workKeep';
import { reloadWork } from '../../../../state/bots/workStore';
import { notifyPageChanged, subscribePageChanges } from '../../../../state/pages/pageEvents';
import type { NoteStanding, PageBot } from '../../pageview/pageBot';
import { useWorkSnapshot } from './useWorkSnapshot';

const NO_EDITS: WorkEdit[] = [];
const identityOf = (workspaceId: string) => ({ backendConnectionId: entityConnectionId(workspaceId), workspaceId });

/** What a page a Bot made lets its viewer do (pageview/pageBot.ts): comments go to the Bot, and what it changed for them comes back. */
export function useMadeNotes(page: BotMadePage | null, bot: BotProfile | null): PageBot | null {
  const { tasks } = useWorkSnapshot();
  const pageId = page?.id ?? null, workspaceId = page?.workspaceId ?? null;

  // ---- what it changed: read when the page opens, and as the workspace's pages change
  const [read, setRead] = useState<{ pageId: string; edits: WorkEdit[] } | null>(null);
  /** The last read or pick; an answer from before it is not taken. */
  const turn = useRef(0);
  const take = useCallback((of: string, change: (was: WorkEdit[]) => WorkEdit[]) => {
    setRead((was) => { const edits = was?.pageId === of ? was.edits : NO_EDITS; return keep(was, { pageId: of, edits: change(edits) }); });
  }, []);
  useEffect(() => {
    if (!pageId || !workspaceId) return undefined;
    const controller = new AbortController();
    const load = () => {
      const mine = ++turn.current;
      // One that fails leaves what is shown: the page's next change reads again.
      fetchMadeEdits(pageId, controller.signal).then((edits) => { if (mine === turn.current && !controller.signal.aborted) take(pageId, () => edits); }, () => {});
    };
    load();
    const stop = subscribePageChanges(identityOf(workspaceId), load);
    return () => { stop(); controller.abort(); };
  }, [pageId, workspaceId, take]);

  /** Picks reach the file in the order they were made. */
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const pick = useCallback((editId: string, version: number): Promise<string | null> => {
    const run = async () => {
      let failed: string | null = null;
      try {
        const edit = await pickEditVersion(editId, version);
        turn.current++;
        take(edit.pageId, (was) => was.map((one) => (one.id === edit.id ? edit : one)));
      } catch (error) {
        failed = workError(error, 'Couldn’t change it.');
      }
      // After a refusal too: the file is not what this window thought.
      if (workspaceId) notifyPageChanged(identityOf(workspaceId));
      return failed;
    };
    const mine = line.current.then(run);
    line.current = mine;
    return mine;
  }, [take, workspaceId]);

  // ---- what was said: the tasks' own words, and before those are read, what this window sent
  const [sent, setSent] = useState<ReadonlyMap<string, NoteStanding>>(new Map());
  const out = useRef(new Set<string>());
  const comment = useCallback(async (noteId: string) => {
    if (!pageId || out.current.has(noteId)) return true;
    out.current.add(noteId);
    const stands = (at: NoteStanding) => setSent((was) => new Map(was).set(noteId, at));
    stands({ state: 'sent' });
    try {
      await commentOnMade(pageId, noteId);
      void reloadWork(entityConnectionId(pageId));
      return true;
    } catch (error) {
      out.current.delete(noteId);
      stands({ failed: workError(error, 'Couldn’t send it.') });
      return false;
    }
  }, [pageId]);
  const standing = useMemo(() => {
    const all = new Map(sent);
    for (const task of tasks) for (const { on, reply } of task.words) if (on && on.pageId === pageId) all.set(on.noteId, { state: task.state, ...(reply && { reply }) });
    return all;
  }, [sent, tasks, pageId]);

  const edits = read && read.pageId === pageId ? read.edits : NO_EDITS;
  return useMemo(() => (bot && pageId ? { name: bot.name, seed: bot.seed, hue: bot.hue, builtin: bot.builtin, comment, standing, edits, pick } : null),
    [bot, pageId, comment, standing, edits, pick]);
}
