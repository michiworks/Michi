import { pageBlockText, pageBlockTitle, type PageBlock, type PageBlockInput } from 'michi-shared';
import { getDb } from '../db';
import { PageWriteError } from './core';

/**
 * How much text Pages upkeep may leave on a page, in characters other than
 * whitespace (CJK and Latin count alike). A workspace home is read at a glance,
 * and so is a topic page Pages upkeep made itself: where its subject stands,
 * not the story of how it got there, which the conversations its sources link
 * keep. A page a person or a chat made keeps the wider budget, so upkeep never
 * cuts their writing to fit. Only automatic maintenance writes are held to it:
 * a person's edits and a chat agent writing at the person's request are not.
 */
export const PAGE_TEXT_BUDGET = { workspaceHome: 3_000, spacesHome: 6_000, topicPage: 3_000, page: 20_000 } as const;

export type PageRole = 'workspace-home' | 'spaces-home' | 'topic-page' | null;

/** The visible text of blocks as the catalog renders it, without whitespace. */
export function pageTextSize(blocks: ReadonlyArray<PageBlock | PageBlockInput>): number {
  let size = 0;
  for (const block of blocks) size += `${pageBlockTitle(block)}${pageBlockText(block)}`.replace(/\s+/g, '').length;
  return size;
}

export function pageTextBudget(role: PageRole | string | null): number {
  return role === 'workspace-home' ? PAGE_TEXT_BUDGET.workspaceHome
    : role === 'spaces-home' ? PAGE_TEXT_BUDGET.spacesHome
      : role === 'topic-page' ? PAGE_TEXT_BUDGET.topicPage : PAGE_TEXT_BUDGET.page;
}

/** A page Pages upkeep made itself: its first revision is a maintenance write (the editor pass's insertTopicPage). */
function madeByUpkeep(pageId: string): boolean {
  const row = getDb().prepare(`SELECT json_extract(source,'$.kind') AS kind FROM page_revisions WHERE page_id=? ORDER BY revision LIMIT 1`)
    .get(pageId) as { kind: string | null } | undefined;
  return row?.kind === 'maintenance';
}

export function pageRole(pageId: string): PageRole {
  const row = getDb().prepare('SELECT role,collection FROM pages WHERE id=?').get(pageId) as { role: string | null; collection: string | null } | undefined;
  if (!row) return null;
  if (row.role === 'workspace-home' || row.role === 'spaces-home') return row.role;
  return row.role === null && row.collection === null && madeByUpkeep(pageId) ? 'topic-page' : null;
}

export interface PageBudgetStatus { size: number; budget: number; over: boolean }

export function pageBudgetStatus(pageId: string, blocks: ReadonlyArray<PageBlock | PageBlockInput>): PageBudgetStatus {
  const size = pageTextSize(blocks);
  const budget = pageTextBudget(pageRole(pageId));
  return { size, budget, over: size > budget };
}

/** The largest blocks first, for a refusal or a preview to say where the text is. */
export function largestBlocks(blocks: readonly PageBlock[], limit = 5): Array<{ id: string; type: string; title: string; size: number }> {
  return blocks.map((block) => ({ id: block.id, type: block.type, title: pageBlockTitle(block).slice(0, 80), size: pageTextSize([block]) }))
    .sort((a, b) => b.size - a.size).slice(0, limit);
}

function overBudgetMessage(status: PageBudgetStatus, before: number, after: readonly PageBlock[], strict: boolean): string {
  const largest = largestBlocks(after, 3).map((block) => `${block.id} (${block.type}${block.title ? ` "${block.title}"` : ''}, ${block.size})`).join(', ');
  return `This write would leave the page at ${status.size} characters, over its budget of ${status.budget}`
    + (strict ? '' : ` (it is ${before} now, so a write may not make it longer)`)
    + `. Shorten the text you write, drop what is finished or superseded, or put detail on a topic page. Largest blocks: ${largest}. Nothing was applied.`;
}

/**
 * Refuses a maintenance write that leaves a page over its budget and longer
 * than it was. A page already over budget can still take writes that keep it
 * the same length or shorten it, so no conversation is stuck behind an old
 * page; `strict` (the editor pass) requires the result to fit.
 */
export function assertWithinPageBudget(pageId: string, before: readonly PageBlock[], after: readonly PageBlock[], strict = false): PageBudgetStatus {
  const status = pageBudgetStatus(pageId, after);
  if (!status.over) return status;
  const prior = pageTextSize(before);
  if (!strict && status.size <= prior) return status;
  throw new PageWriteError(400, 'invalid', overBudgetMessage(status, prior, after, strict));
}
