/**
 * What became of the last round's feedback (ReviewRead.priorFeedback), decided
 * in code from thread state and the interdiff, never by a model:
 *
 *   - gone: the thread's file is no longer in the change;
 *   - fixed: the interdiff from the revision the thread was written on changes
 *     the line it sits on, or a line within a few lines of it (a fix often
 *     rewrites the sentence above the one commented on); the evidence names
 *     that line, and without that interdiff nothing is called fixed;
 *   - resolved: resolved, while the interdiff moved other lines or files (the
 *     fix may be there, but nothing ties it to this thread);
 *   - answered: resolved, and the interdiff since the thread's revision
 *     changed nothing at all;
 *   - open: anything else.
 */

import type { ReviewFileDiff, ReviewPriorFeedback, ReviewSource, ReviewThread } from 'michi-shared';
import { cleanLine as oneLine } from 'michi-shared';
import { normalizeCode } from './diffText';

const MAX_PRIOR = 8;
/** How far from its old line a moved copy of the anchored text still counts as the thread's line. */
const NEAR_LINES = 20;
const MIN_TEXT_MATCH = 8;
/** A change this close to the anchored lines counts as a change to them. */
const NEARBY_LINES = 6;

function labelOf(thread: ReviewThread, labels: ReadonlyMap<string, string>): string {
  const given = labels.get(thread.id);
  if (given) return oneLine(given, 32);
  const words = oneLine(thread.comments[0]?.body.replace(/[`*_#>[\]()]/g, ' ') ?? '', 200).split(' ').slice(0, 4).join(' ');
  return oneLine(words, 32) || 'comment';
}

/** The line of `diff` that removes or rewrites the anchored line, or a line next to it, when there is one. */
function changedLine(thread: ReviewThread, diff: ReviewFileDiff | undefined): string | null {
  // A change next to the lines counts only once the thread is resolved: an open thread keeps its own lines.
  const allowNearby = thread.resolved;
  const anchor = thread.anchor!;
  if (!diff || anchor.side !== 'new') return null;
  const text = normalizeCode(anchor.lineText.split('\n')[0] ?? '');
  const describe = (index: number): string => {
    const line = diff.lines[index]!;
    const added = diff.lines.slice(index + 1, index + 4).find((next) => next.t === '+');
    return added ? `${oneLine(line.s, 80)} → ${oneLine(added.s, 80)}` : `${oneLine(line.s, 80)} → removed`;
  };
  let nearby: number | null = null;
  for (let index = 0; index < diff.lines.length; index++) {
    const line = diff.lines[index]!;
    if (line.t !== '-' || line.o === undefined) continue;
    const onLine = line.o >= anchor.startLine && line.o <= anchor.endLine;
    const sameText = text.length >= MIN_TEXT_MATCH && normalizeCode(line.s) === text && Math.abs(line.o - anchor.startLine) <= NEAR_LINES;
    if (onLine || sameText) return describe(index);
    if (allowNearby && nearby === null && line.o >= anchor.startLine - NEARBY_LINES && line.o <= anchor.endLine + NEARBY_LINES) nearby = index;
  }
  return nearby === null ? null : describe(nearby);
}

/** Whether the interdiff changed any line at all. */
const anyChange = (diffs: readonly ReviewFileDiff[]): boolean => diffs.some((diff) => diff.lines.some((line) => line.t !== ' '));

/** The fate of each thread written on an earlier revision of the CR read, people's threads first. */
export function priorFeedback(source: ReviewSource, interdiffs: ReadonlyMap<number, readonly ReviewFileDiff[]> | undefined,
  labels: ReadonlyMap<string, string>): ReviewPriorFeedback[] {
  if (source.ref.kind !== 'cr') return [];
  const revision = source.ref.pair.to;
  const paths = new Set(source.files.flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path])));
  const earlier = source.threads
    .filter((thread) => thread.anchor && thread.anchor.revision !== undefined && thread.anchor.revision < revision && thread.comments.length > 0)
    .sort((a, b) => Number(!!a.comments[0]!.isBot) - Number(!!b.comments[0]!.isBot) || a.comments[0]!.createdAt - b.comments[0]!.createdAt)
    .slice(0, MAX_PRIOR);
  return earlier.map((thread): ReviewPriorFeedback => {
    const anchor = thread.anchor!;
    const label = labelOf(thread, labels);
    if (!paths.has(anchor.path)) return { threadId: thread.id, label, fate: 'gone', evidence: `${anchor.path} is no longer in the change` };
    const interdiff = interdiffs?.get(anchor.revision!);
    const renamed = source.files.find((file) => file.oldPath === anchor.path)?.path;
    const diff = interdiff?.find((entry) => entry.path === anchor.path || (renamed !== undefined && entry.path === renamed));
    const evidence = changedLine(thread, diff);
    if (evidence) return { threadId: thread.id, label, fate: 'fixed', evidence: `r${anchor.revision}→r${revision}: ${evidence}` };
    if (!thread.resolved) return { threadId: thread.id, label, fate: 'open' };
    // Resolved: "without a code change" only when the interdiff shows nothing moved since.
    return { threadId: thread.id, label, fate: interdiff && !anyChange(interdiff) ? 'answered' : 'resolved' };
  });
}
