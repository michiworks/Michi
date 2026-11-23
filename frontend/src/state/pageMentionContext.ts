/**
 * What a sent message's @page mentions bring the agent (docs/features/unified-pages.md):
 * for each page, a reference block (contextBudget.ts buildPageReferenceBlock)
 * with its title, kind, path or link, id and notes within the budget, read
 * from the workspace's page directory and the page itself. Reads wait at
 * most PAGE_REFERENCE_WAIT_MS; a page that does not answer in time still goes
 * by its id and the label the user picked, for the agent to read with read_page.
 */
import { pageBlockName, pageKindOf, savedPageSource, type PageBlock, type PageDto } from 'michi-shared';
import { remoteEntityIdentity, LOCAL_BACKEND_CONNECTION_ID } from '../config/backendIdentity';
import { fetchPage } from '../services/api/pages';
import { mentionedPageIds, replacePageMentionTokens } from '../lib/pageMentionTokens';
import { buildPageReferenceBlock, type PageReference } from './contextBudget';
import { ensurePageDirectory, readPageDirectory } from './pages/pageDirectory';

/** The longest a send waits for its mentioned pages before it goes with what it has. */
export const PAGE_REFERENCE_WAIT_MS = 2_000;

export interface PageMentionScope { workspaceId: string; backendConnectionId: string }

const connectionOf = (pageId: string) => remoteEntityIdentity(pageId)?.connectionId ?? LOCAL_BACKEND_CONNECTION_ID;

/** A note's text: a text block as written, anything else by its name. */
function noteText(block: PageBlock): string {
  const text = (block as { text?: unknown }).text;
  return (typeof text === 'string' && text.trim() ? text : pageBlockName(block, 200)).trim();
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(undefined); },
    );
  });
}

/**
 * The pages a wire text mentions, in this workspace's backend, as references;
 * `labels` names the ones nothing else does (the chips' labels). Never throws.
 */
export async function resolvePageReferences(
  text: string,
  scope: PageMentionScope,
  labels: ReadonlyMap<string, string> = new Map(),
  waitMs = PAGE_REFERENCE_WAIT_MS,
): Promise<PageReference[]> {
  const ids = mentionedPageIds(text).filter((pageId) => connectionOf(pageId) === scope.backendConnectionId);
  if (!ids.length) return [];
  const [, pages] = await Promise.all([
    within(ensurePageDirectory(scope.backendConnectionId, scope.workspaceId), waitMs),
    Promise.all(ids.map((pageId) => within(fetchPage(pageId, scope), waitMs))),
  ]);
  const directory = new Map((readPageDirectory(scope.backendConnectionId, scope.workspaceId) ?? []).map((entry) => [entry.id, entry]));
  return ids.map((pageId, index): PageReference => {
    const page: PageDto | null | undefined = pages[index];
    const entry = directory.get(pageId);
    const source = page ? savedPageSource(page) : null;
    return {
      pageId,
      title: page?.title || entry?.title || labels.get(pageId) || 'Untitled page',
      kind: page ? pageKindOf(page) : entry?.kind ?? 'page',
      ...(source?.kind === 'file' ? { path: source.path } : entry?.path ? { path: entry.path } : {}),
      ...(source?.kind === 'link' ? { url: source.url } : entry?.url ? { url: entry.url } : {}),
      ...(entry?.aliases.length ? { aliases: entry.aliases } : {}),
      notes: page && source ? page.blocks.slice(1).map(noteText).filter(Boolean) : page ? [] : null,
      ...(entry ? { notesCount: entry.notesCount } : {}),
    };
  });
}

/**
 * The prompt a message with @page mentions goes as: a block per page, then
 * the message with each mention read as `@<title>`. Unchanged without any.
 */
export function withPageReferences(text: string, references: readonly PageReference[], backendConnectionId: string): string {
  if (!mentionedPageIds(text).length) return text;
  const titles = new Map(references.map((reference) => [reference.pageId, reference.title]));
  // A mention of a page this backend does not have leaves no token behind.
  const prose = replacePageMentionTokens(text, (pageId, trailing) => (titles.has(pageId) ? `@${titles.get(pageId)}${trailing}` : ''));
  if (!references.length) return prose;
  return 'The user referenced the following pages. Each block says what the page is and where it lives; '
    + 'read a page with read_page when you need what it holds:\n\n'
    + references.map((reference) => buildPageReferenceBlock(reference, backendConnectionId)).join('\n\n')
    + `\n\n---\n\n${prose}`;
}
