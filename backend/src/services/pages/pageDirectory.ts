/**
 * GET /workspaces/:workspaceId/page-directory (docs/features/unified-pages.md):
 * every live page of a workspace, native and saved (an Artifact's page,
 * savedPages.ts), most recently updated first, for the page picker and @page
 * mentions. Kind, path, link and notes come from the page's content through
 * the shared helpers, so they read as the frontend derives them.
 */
import {
  PAGE_DIRECTORY_LIMIT, pageKindOf, SAVED_COLLECTION, savedPageNotesCount, savedPageSource,
  type PageDirectoryEntry, type PageDirectoryResult,
} from 'michi-shared';
import { getDb } from '../db';
import { PageWriteError, requirePagesWorkspace } from './core';

/** The longest query the directory matches. */
export const PAGE_DIRECTORY_QUERY_MAX = 200;

export interface PageDirectoryOptions {
  /** Matches, ignoring ASCII case, the title, an old @name (the Artifact's contexts name) or a saved page's path or link. */
  q?: string;
  /** nextCursor of the previous request. */
  cursor?: string | null;
}

interface DirectoryRow {
  id: string;
  workspace_id: string;
  title: string;
  collection: string | null;
  blocks: string;
  updated_at: number;
}

function directoryCursor(cursor: string | null | undefined): { updatedAt: number; id: string } | null {
  if (!cursor) return null;
  const match = /^(\d+):(.{1,200})$/.exec(cursor);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new PageWriteError(400, 'invalid', 'Invalid page directory cursor');
  return { updatedAt: Number(match[1]), id: match[2] };
}

function parsedBlocks(raw: string): Array<{ type: string; path?: unknown; url?: unknown }> {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((block): block is { type: string } => !!block && typeof block === 'object' && typeof (block as { type?: unknown }).type === 'string') : [];
  } catch {
    return [];
  }
}

export function listPageDirectory(workspaceId: string, ownerUserId: string, options: PageDirectoryOptions = {}): PageDirectoryResult {
  const workspace = requirePagesWorkspace(workspaceId, ownerUserId);
  const cursor = directoryCursor(options.cursor);
  const q = options.q?.trim().toLowerCase() ?? '';
  if (q.length > PAGE_DIRECTORY_QUERY_MAX) throw new PageWriteError(400, 'invalid', `q must be at most ${PAGE_DIRECTORY_QUERY_MAX} characters`);
  const params: Array<string | number> = [workspace.id, ownerUserId];
  let filter = '';
  if (q) {
    filter = ` AND (instr(lower(p.title),?)>0
      OR (p.collection=? AND (instr(lower(COALESCE(json_extract(p.blocks,'$[0].path'),'')),?)>0 OR instr(lower(COALESCE(json_extract(p.blocks,'$[0].url'),'')),?)>0))
      OR EXISTS (SELECT 1 FROM contexts c WHERE c.page_id=p.id AND c.workspace_id=p.workspace_id AND instr(lower(c.name),?)>0))`;
    params.push(q, SAVED_COLLECTION, q, q, q);
  }
  if (cursor) {
    filter += ' AND (p.updated_at<? OR (p.updated_at=? AND p.id>?))';
    params.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
  }
  params.push(PAGE_DIRECTORY_LIMIT + 1);
  const rows = getDb().prepare(`SELECT p.id,p.workspace_id,p.title,p.collection,p.blocks,p.updated_at FROM pages p
    WHERE p.workspace_id=? AND p.owner_user_id=? AND p.deleted_at IS NULL${filter}
    ORDER BY p.updated_at DESC,p.id LIMIT ?`).all(...params) as unknown as DirectoryRow[];
  const shown = rows.slice(0, PAGE_DIRECTORY_LIMIT);
  const saved = shown.filter((row) => row.collection === SAVED_COLLECTION).map((row) => row.id);
  const artifacts = new Map<string, { name: string; origin_node_id: string | null }>();
  if (saved.length) {
    const named = getDb().prepare(`SELECT page_id,name,origin_node_id FROM contexts WHERE workspace_id=? AND page_id IN (${saved.map(() => '?').join(',')})`)
      .all(workspace.id, ...saved) as unknown as Array<{ page_id: string; name: string; origin_node_id: string | null }>;
    for (const row of named) artifacts.set(row.page_id, row);
  }
  const items = shown.map((row): PageDirectoryEntry => {
    const page = { collection: row.collection === SAVED_COLLECTION ? SAVED_COLLECTION : null, blocks: parsedBlocks(row.blocks) };
    const source = savedPageSource(page);
    const artifact = artifacts.get(row.id);
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      title: row.title,
      kind: pageKindOf(page),
      collection: page.collection,
      ...(source?.kind === 'file' ? { path: source.path } : {}),
      ...(source?.kind === 'link' ? { url: source.url } : {}),
      aliases: artifact ? [artifact.name] : [],
      ...(artifact?.origin_node_id ? { originNodeId: artifact.origin_node_id } : {}),
      notesCount: savedPageNotesCount(page),
      updatedAt: row.updated_at,
    };
  });
  const last = shown.at(-1);
  return { items, nextCursor: rows.length > PAGE_DIRECTORY_LIMIT && last ? `${last.updated_at}:${last.id}` : null };
}
