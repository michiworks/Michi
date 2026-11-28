/**
 * Unified pages (docs/features/unified-pages.md): every saved thing is a page.
 * An Artifact is a page in the `saved` collection whose first block is the
 * file (`file` block) or link (`link` block) it names; blocks after it are
 * the notes people add. What a page shows as comes from that content, never
 * from a stored type, so backend and frontend derive it the same way here.
 */
import { artifactHasImagePreview } from '../artifactType';

/** The collection Artifact pages live in: searchable and openable, never a Space or a sidebar tree row. */
export const SAVED_COLLECTION = 'saved' as const;
export type PageCollection = typeof SAVED_COLLECTION;

/** The id of a saved page's first block, its file or link. The backend's sync owns it; notes are the blocks after it. */
export const SAVED_SOURCE_BLOCK_ID = 'saved-source';

/** The page an Artifact (a `contexts` row) is, by its id: the same id on every run, so backfill and sync are idempotent. */
export function savedPageIdFor(contextId: string): string {
  return `pg-ctx-${contextId}`;
}

/** What a file shows as when its page opens: HTML runs, Markdown reads, an image shows whole, anything else downloads. */
export type PageFileKind = 'html' | 'markdown' | 'image' | 'file';
export type PageKind = PageFileKind | 'link' | 'page';

export function fileKindForPath(path: string): PageFileKind {
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(md|mdx|markdown)$/i.test(path)) return 'markdown';
  if (artifactHasImagePreview(path)) return 'image';
  return 'file';
}

interface KindSource {
  collection?: PageCollection | null;
  blocks: ReadonlyArray<{ type: string; path?: unknown; url?: unknown }>;
}

/** A saved page's first block, when it names a file or a link; null for every other page. */
export function savedPageSource(page: KindSource): { kind: 'file'; path: string } | { kind: 'link'; url: string } | null {
  if (page.collection !== SAVED_COLLECTION) return null;
  const first = page.blocks[0];
  if (first?.type === 'file' && typeof first.path === 'string' && first.path) return { kind: 'file', path: first.path };
  if (first?.type === 'link' && typeof first.url === 'string' && first.url) return { kind: 'link', url: first.url };
  return null;
}

/** What a page shows as. Only saved pages are files or links; a native page is a `page` whatever its first block. */
export function pageKindOf(page: KindSource): PageKind {
  const source = savedPageSource(page);
  if (!source) return 'page';
  return source.kind === 'link' ? 'link' : fileKindForPath(source.path);
}

/** A saved page's notes: what people added after its file. A native page has none of its own. */
export function savedPageNotesCount(page: KindSource): number {
  return savedPageSource(page) ? page.blocks.slice(1).filter((block) => !isResolvedNote(block)).length : 0;
}

/** A note marked done (noteAnchors.ts): it stays on the page but no longer counts. */
export function isResolvedNote(block: { type?: unknown; resolved?: unknown }): boolean {
  return block.type === 'markdown' && block.resolved === true;
}

/** One row of GET /workspaces/:workspaceId/page-directory: every page of the workspace, saved or native. */
export interface PageDirectoryEntry {
  id: string;
  workspaceId: string;
  title: string;
  kind: PageKind;
  collection: PageCollection | null;
  /** A saved file page's workspace path. */
  path?: string;
  /** A saved link page's address. */
  url?: string;
  /** Old @names that still find this page (its `contexts` row's name). */
  aliases: string[];
  /** The conversation the page came from, when one did. */
  originNodeId?: string;
  notesCount: number;
  updatedAt: number;
}

export interface PageDirectoryResult {
  items: PageDirectoryEntry[];
  nextCursor: string | null;
}

/** Rows per directory request. */
export const PAGE_DIRECTORY_LIMIT = 1_000;
