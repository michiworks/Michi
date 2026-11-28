/**
 * Unified pages (docs/features/unified-pages.md): every Artifact, a `contexts`
 * row, is a page in the saved collection. Its id comes from the context id
 * (savedPageIdFor), its first block is the file or link the Artifact names,
 * and the blocks after it are the notes people add (`/pages/:id/edits`, an
 * agent's edit_page). Sync writes only that first block and the title: notes
 * are never touched here.
 *
 * Every Artifact write reaches saveContext / deleteContext
 * (repository/contexts.ts), which call syncSavedPage and retireSavedPage in
 * the same transaction while Settings › Experimental › Unified pages is on.
 * Pages are written with SQL of their own, not createPage: a saved page counts
 * toward no page limit, and an archived or trashed workspace keeps its
 * Artifacts' pages too. reconcileSavedPages repairs whatever a write missed
 * (the switch was off, or a sync failed) and is idempotent.
 */
import { randomUUID } from 'node:crypto';
import {
  artifactNameKey, artifactTypeForPath, isCheckinBlockSource, isSystemWorkspaceSettings, PAGE_LIMITS, parsePageBlock, SAVED_COLLECTION, savedPageIdFor,
  type PageBlock, type ServerPrefKey,
} from 'michi-shared';
import type { ContextSnapshot } from '../repository/contexts';
import { getDb, runInTransaction } from '../db';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { log } from '../logger';

/** The server pref behind Settings › Experimental › Unified pages. */
export const UNIFIED_PAGES_PREF: ServerPrefKey = 'enableUnifiedPages';

/** The id of a saved page's first block, the file or link its Artifact names. */
import { SAVED_SOURCE_BLOCK_ID } from 'michi-shared';

/** Saved page ids, as savedPageIdFor makes them: the context id follows this prefix. */
const SAVED_PAGE_ID_PREFIX = savedPageIdFor('');

/**
 * Settings › Experimental turns unified pages on and off without a restart,
 * as Agent Runs (services/customAgentsFeatureGate.ts). Off until the server
 * pref is exactly true; server.ts applies the prefs at boot and on every
 * prefs write.
 */
export class UnifiedPagesGate {
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Reads the switch from the server prefs; true when it turned on, the moment to reconcile. */
  apply(prefs: Record<string, unknown> | null): boolean {
    const on = prefs?.[UNIFIED_PAGES_PREF] === true;
    const turnedOn = on && !this.enabled;
    this.enabled = on;
    return turnedOn;
  }
}

export const unifiedPagesFeature = new UnifiedPagesGate();

interface SyncRow {
  id: string;
  workspace_id: string;
  name: string;
  file_path: string;
  url: string | null;
  source: string;
  created_at: number;
  updated_at: number;
  page_id: string | null;
  workspace_owner: string | null;
  workspace_settings: string | null;
  workspace_purged_at: number | null;
}

interface StoredPage {
  id: string;
  owner_user_id: string;
  workspace_id: string;
  title: string;
  blocks: string;
  collection: string | null;
  parent_id: string | null;
  deleted_at: number | null;
}

export type SavedPageSync = { pageId: string; outcome: 'created' | 'updated' | 'unchanged' };

/** Who a saved page belongs to: whoever owns its workspace's pages (the signed-in owner in cloud mode, the local user on the desktop). */
function savedPageOwner(row: SyncRow): string | null {
  return process.env.MICHI_CLOUD === '1' ? row.workspace_owner : LOCAL_AGENT_OWNER_ID;
}

function pageTitle(row: SyncRow): string {
  const name = row.name.trim();
  const fallback = (row.url ?? row.file_path).split('/').filter(Boolean).pop() ?? '';
  return (name || fallback.trim() || 'Untitled').slice(0, PAGE_LIMITS.title);
}

/** The first block of the Artifact's page, as the page block parser accepts it; null when it cannot be one (an address other than https). */
function sourceBlock(row: SyncRow, title: string, rev: number): PageBlock | null {
  const content = row.url
    ? { type: 'link', url: row.url, title }
    : row.file_path ? { type: 'file', path: row.file_path, title } : null;
  return content ? parsePageBlock({ id: SAVED_SOURCE_BLOCK_ID, rev, ...content }) : null;
}

/** A block's content, without its revision and provenance. */
function blockContent(block: Record<string, unknown>): string {
  const { rev: _rev, sources: _sources, edit: _edit, ...content } = block;
  return JSON.stringify(content);
}

function storedBlocks(raw: string): Array<Record<string, unknown>> {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((block): block is Record<string, unknown> => !!block && typeof block === 'object') : [];
  } catch {
    return [];
  }
}

/** A saved page's notes: every block but its source. */
export function savedPageNoteBlocks(rawBlocks: string): Array<Record<string, unknown>> {
  return storedBlocks(rawBlocks).filter((block) => block.id !== SAVED_SOURCE_BLOCK_ID);
}

/**
 * Creates or updates the page of the Artifact `contextId` and points the row
 * at it. Writes only when its title, first block or place changed; a trashed
 * page comes back, as its Artifact is live. Null when the Artifact has no
 * page: no such row, a purged or system workspace, or an address the link
 * block does not take. Callers own the transaction.
 */
export function syncSavedPage(contextId: string): SavedPageSync | null {
  const db = getDb();
  const row = db.prepare(`SELECT c.id,c.workspace_id,c.name,c.file_path,c.url,c.source,c.created_at,c.updated_at,c.page_id,
      w.owner_user_id AS workspace_owner,w.settings AS workspace_settings,w.purged_at AS workspace_purged_at
    FROM contexts c JOIN workspaces w ON w.id=c.workspace_id WHERE c.id=?`).get(contextId) as SyncRow | undefined;
  if (!row || row.workspace_purged_at !== null || isSystemWorkspaceSettings(row.workspace_settings)) return null;
  const owner = savedPageOwner(row);
  if (!owner) return null;
  const pageId = savedPageIdFor(row.id);
  const title = pageTitle(row);
  const updatedBy = row.source === 'agent' ? 'agent' : 'user';
  const existing = db.prepare('SELECT id,owner_user_id,workspace_id,title,blocks,collection,parent_id,deleted_at FROM pages WHERE id=?')
    .get(pageId) as StoredPage | undefined;
  let outcome: SavedPageSync['outcome'];
  if (!existing) {
    const source = sourceBlock(row, title, 1);
    if (!source) return null;
    db.prepare(`INSERT INTO pages(id,owner_user_id,workspace_id,parent_id,position,title,color,blocks,revision,view_version,updated_at,updated_by,created_at,collection)
      VALUES(?,?,?,NULL,0,?,NULL,?,1,1,?,?,?,?)`)
      .run(pageId, owner, row.workspace_id, title, JSON.stringify([source]), row.updated_at, updatedBy, row.created_at, SAVED_COLLECTION);
    outcome = 'created';
  } else {
    if (existing.workspace_id !== row.workspace_id || existing.owner_user_id !== owner) {
      log.warn('workspace', 'saved page belongs elsewhere; not synced', { contextId, pageId });
      return null;
    }
    const blocks = storedBlocks(existing.blocks);
    const current = blocks[0]?.id === SAVED_SOURCE_BLOCK_ID ? blocks[0] : null;
    const currentRev = current && Number.isSafeInteger(current.rev) ? current.rev as number : 0;
    const candidate = sourceBlock(row, title, Math.max(currentRev, 1));
    if (!candidate) return null;
    const sourceChanged = !current || blockContent(current) !== blockContent(candidate as unknown as Record<string, unknown>);
    // Its source went (an edit removed it): it goes first again, while the page has room.
    if (!current && blocks.length >= PAGE_LIMITS.blocks) {
      log.warn('workspace', 'saved page is full; its source block was not restored', { pageId });
    }
    const nextBlocks = !sourceChanged ? blocks
      : current ? [{ ...candidate, rev: currentRev + 1 }, ...blocks.slice(1)]
      : blocks.length < PAGE_LIMITS.blocks ? [candidate, ...blocks] : blocks;
    const changed = nextBlocks !== blocks || existing.title !== title || existing.collection !== SAVED_COLLECTION
      || existing.parent_id !== null || existing.deleted_at !== null;
    if (changed) {
      db.prepare(`UPDATE pages SET title=?,blocks=?,collection=?,parent_id=NULL,deleted_at=NULL,deletion_group_id=NULL,
          revision=revision+1,view_version=view_version+1,updated_at=MAX(updated_at,?),updated_by=? WHERE id=?`)
        .run(title, JSON.stringify(nextBlocks), SAVED_COLLECTION, row.updated_at, updatedBy, pageId);
    }
    outcome = changed ? 'updated' : 'unchanged';
  }
  if (row.page_id !== pageId) db.prepare('UPDATE contexts SET page_id=? WHERE id=?').run(pageId, row.id);
  return { pageId, outcome };
}

/**
 * The Artifact of a saved page went (deleteContext): no row names the page
 * any more. A page with notes stays, a page of what people wrote; one with
 * none goes to the page trash, with its helper chat, as deletePage puts it
 * there. Callers own the transaction.
 */
export function retireSavedPage(pageId: string, now = Date.now()): 'kept' | 'trashed' | null {
  const db = getDb();
  const page = db.prepare('SELECT blocks,collection,deleted_at FROM pages WHERE id=?').get(pageId) as
    { blocks: string; collection: string | null; deleted_at: number | null } | undefined;
  db.prepare('UPDATE contexts SET page_id=NULL WHERE page_id=?').run(pageId);
  if (!page || page.collection !== SAVED_COLLECTION || page.deleted_at !== null) return null;
  if (savedPageNoteBlocks(page.blocks).length > 0) return 'kept';
  const groupId = `del-${randomUUID()}`;
  db.prepare('UPDATE pages SET deleted_at=?,deletion_group_id=?,view_version=view_version+1 WHERE id=? AND deleted_at IS NULL').run(now, groupId, pageId);
  db.prepare('UPDATE nodes SET deleted_at=?,deletion_group_id=? WHERE page_id=? AND deleted_at IS NULL AND purged_at IS NULL').run(now, groupId, pageId);
  return 'trashed';
}

/** A restored saved page's Artifact, as the contexts row now holds it; `renamed` when its old @name had been taken meanwhile. */
export interface RestoredSavedArtifact {
  row: Record<string, string | number | null>;
  previousName: string;
  renamed: boolean;
}

function parseSnapshot(raw: string | null | undefined): ContextSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ContextSnapshot | null;
    return value && typeof value.name === 'string' && typeof value.file_path === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** An @name for an Artifact whose snapshot is gone (deleted before 0108, or its tombstone aged out): its file name, else its page title. */
function nameFromPage(title: string, path: string | null): string {
  const base = path ? (path.split('/').pop() ?? '').replace(/\.[^.]+$/, '') : '';
  const cleaned = (base || title).normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (cleaned || 'page').slice(0, 100);
}

/** `wanted`, or the first `wanted-2`, `wanted-3`… no Artifact of the workspace holds; names that differ only by case are one name. */
function freeArtifactName(workspaceId: string, wanted: string): string {
  const taken = new Set((getDb().prepare('SELECT name FROM contexts WHERE workspace_id=?').all(workspaceId) as Array<{ name: string }>)
    .map((row) => artifactNameKey(row.name)));
  if (!taken.has(artifactNameKey(wanted))) return wanted;
  for (let n = 2; n < 1_000; n += 1) {
    const candidate = `${wanted}-${n}`;
    if (!taken.has(artifactNameKey(candidate))) return candidate;
  }
  return `${wanted}-${randomUUID().slice(0, 8)}`;
}

/**
 * Saved pages just restored from the page trash get their Artifact back:
 * the same id (so pg-ctx-<id> still names it and history that names the id
 * still finds it), the @name it had, or the first free `name-2` when another
 * Artifact took it meanwhile, and the rest of the row as deleteContext kept
 * it (migration 0108). The id's tombstone goes: bringing it back is the
 * person's explicit act, which a tombstone exists to tell apart from stale
 * writes. A page whose Artifact is still there, or that is no saved page of
 * `ownerUserId`, is left as it is. Callers own the transaction.
 */
export function restoreSavedPageArtifacts(pageIds: readonly string[], ownerUserId: string, now = Date.now()): RestoredSavedArtifact[] {
  if (!unifiedPagesFeature.isEnabled()) return [];
  const db = getDb();
  const restored: RestoredSavedArtifact[] = [];
  for (const pageId of pageIds) {
    if (!pageId.startsWith(SAVED_PAGE_ID_PREFIX)) continue;
    const page = db.prepare('SELECT workspace_id,owner_user_id,title,blocks,collection,deleted_at FROM pages WHERE id=?').get(pageId) as
      { workspace_id: string; owner_user_id: string; title: string; blocks: string; collection: string | null; deleted_at: number | null } | undefined;
    if (!page || page.collection !== SAVED_COLLECTION || page.deleted_at !== null || page.owner_user_id !== ownerUserId) continue;
    const contextId = pageId.slice(SAVED_PAGE_ID_PREFIX.length);
    if (!contextId || db.prepare('SELECT 1 FROM contexts WHERE id=? OR page_id=?').get(contextId, pageId)) continue;
    const tombstone = db.prepare('SELECT snapshot FROM context_tombstones WHERE id=? AND workspace_id=?').get(contextId, page.workspace_id) as
      { snapshot: string | null } | undefined;
    const snapshot = parseSnapshot(tombstone?.snapshot);
    const source = storedBlocks(page.blocks).find((block) => block.id === SAVED_SOURCE_BLOCK_ID);
    const sourcePath = source?.type === 'file' && typeof source.path === 'string' ? source.path : null;
    const sourceUrl = source?.type === 'link' && typeof source.url === 'string' ? source.url : null;
    const url = snapshot ? snapshot.url ?? null : sourceUrl;
    const filePath = snapshot ? snapshot.file_path : sourcePath ?? '';
    if (!filePath && !url) continue;
    const previousName = snapshot?.name ?? nameFromPage(page.title, sourcePath);
    const name = freeArtifactName(page.workspace_id, previousName);
    const row: RestoredSavedArtifact['row'] = {
      id: contextId, workspace_id: page.workspace_id, name, file_path: filePath, size: snapshot?.size ?? null, auto_inject: 0,
      source: snapshot?.source ?? 'user', type: snapshot?.type ?? (url ? 'link' : artifactTypeForPath(filePath)), url,
      origin_node_id: snapshot?.origin_node_id ?? null, origin_message_id: snapshot?.origin_message_id ?? null,
      kind: snapshot?.kind ?? 'embedded', pinned_at: snapshot?.pinned_at ?? null,
      created_at: snapshot?.created_at ?? now, updated_at: now, page_id: pageId,
    };
    db.prepare('DELETE FROM context_tombstones WHERE id=?').run(contextId);
    db.prepare(`INSERT INTO contexts (id, workspace_id, name, file_path, size, auto_inject, source, type, url, origin_node_id, origin_message_id, kind, pinned_at, created_at, updated_at, page_id)
      VALUES (@id, @workspace_id, @name, @file_path, @size, @auto_inject, @source, @type, @url, @origin_node_id, @origin_message_id, @kind, @pinned_at, @created_at, @updated_at, @page_id)`).run(row);
    restored.push({ row, previousName, renamed: name !== previousName });
  }
  return restored;
}

/** syncSavedPage in a savepoint of its own: a failure is logged and rolled back, never the caller's write (reconcile repairs it). */
export function syncSavedPageQuietly(contextId: string): SavedPageSync | null {
  try {
    return runInTransaction(() => syncSavedPage(contextId));
  } catch (error) {
    log.warn('workspace', 'saved page sync failed', { contextId, error: (error as Error).message });
    return null;
  }
}

/** retireSavedPage in a savepoint of its own, failing as syncSavedPageQuietly does. */
export function retireSavedPageQuietly(pageId: string): void {
  try {
    runInTransaction(() => retireSavedPage(pageId));
  } catch (error) {
    log.warn('workspace', 'saved page retire failed', { pageId, error: (error as Error).message });
  }
}

export interface SavedPagesReconcile { created: number; updated: number; retired: number; failed: number }

/**
 * Brings every saved page in line with its Artifact, in one workspace or all:
 * a page for each Artifact that has none, the title and first block of each
 * whose Artifact changed, and retireSavedPage for each whose Artifact went.
 * Run again, it writes nothing.
 */
export function reconcileSavedPages(workspaceId?: string): SavedPagesReconcile {
  const db = getDb();
  const result: SavedPagesReconcile = { created: 0, updated: 0, retired: 0, failed: 0 };
  const scope = workspaceId ? ' AND c.workspace_id=?' : '';
  const rows = db.prepare(`SELECT c.id,c.workspace_id FROM contexts c JOIN workspaces w ON w.id=c.workspace_id
    WHERE w.purged_at IS NULL${scope} ORDER BY c.workspace_id,c.id`).all(...(workspaceId ? [workspaceId] : [])) as Array<{ id: string; workspace_id: string }>;
  const byWorkspace = new Map<string, string[]>();
  for (const row of rows) byWorkspace.set(row.workspace_id, [...byWorkspace.get(row.workspace_id) ?? [], row.id]);
  for (const ids of byWorkspace.values()) {
    runInTransaction(() => {
      for (const id of ids) {
        try {
          const synced = runInTransaction(() => syncSavedPage(id));
          if (synced?.outcome === 'created') result.created += 1;
          if (synced?.outcome === 'updated') result.updated += 1;
        } catch (error) {
          result.failed += 1;
          log.warn('workspace', 'saved page reconcile failed', { contextId: id, error: (error as Error).message });
        }
      }
    });
  }
  const orphans = db.prepare(`SELECT p.id FROM pages p WHERE p.collection=? AND p.deleted_at IS NULL AND substr(p.id,1,?)=?
      ${workspaceId ? ' AND p.workspace_id=?' : ''}
      AND NOT EXISTS (SELECT 1 FROM contexts c WHERE c.id=substr(p.id,?))`)
    .all(SAVED_COLLECTION, SAVED_PAGE_ID_PREFIX.length, SAVED_PAGE_ID_PREFIX, ...(workspaceId ? [workspaceId] : []), SAVED_PAGE_ID_PREFIX.length + 1) as Array<{ id: string }>;
  for (const { id } of orphans) {
    try {
      if (runInTransaction(() => retireSavedPage(id)) === 'trashed') result.retired += 1;
    } catch (error) {
      result.failed += 1;
      log.warn('workspace', 'saved page reconcile failed', { pageId: id, error: (error as Error).message });
    }
  }
  return result;
}

/** reconcileSavedPages for a trigger (boot, the switch turning on): logged, never thrown. */
export function reconcileSavedPagesQuietly(trigger: string): void {
  try {
    const result = reconcileSavedPages();
    log.info('workspace', 'saved pages reconciled', { trigger, ...result });
  } catch (error) {
    log.warn('workspace', 'saved pages reconcile failed', { trigger, error: (error as Error).message });
  }
}

// ── Backup v3 (routes/backup.ts) ─────────────────────────────────────────────

/** Blocks that name another page, database, component, view or conversation: none of those comes along in a backup. */
const REFERENCE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'database-ref', 'page-link', 'component', 'threads', 'conflict', 'task-view', 'view', 'view-link', 'home-section',
]);

/** Whether a block, or one inside it, names something a backup leaves behind, or holds what a check-in wrote. */
function staysBehind(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(staysBehind);
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.type === 'string' && REFERENCE_BLOCK_TYPES.has(record.type)) return true;
  if (typeof record.nodeId === 'string' && isCheckinBlockSource(record as { nodeId: string; checkin?: true })) return true;
  return Object.values(record).some(staysBehind);
}

/** A block without the provenance that names conversations of the machine it came from (sources, segment sources). */
function withoutProvenance(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutProvenance);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== 'sources' && key !== 'segmentSources')
    .map(([key, item]) => [key, withoutProvenance(item)]));
}

/**
 * Notes as a backup carries them, and as an import takes them: each a valid
 * page block on its own, without provenance, and none that names what the
 * backup leaves behind or that a check-in wrote (whose text stays tainted
 * only while its sources say so).
 */
export function portableNoteBlocks(blocks: readonly unknown[]): PageBlock[] {
  const kept: PageBlock[] = [];
  const ids = new Set<string>([SAVED_SOURCE_BLOCK_ID]);
  for (const raw of blocks) {
    if (staysBehind(raw)) continue;
    const block = parsePageBlock(withoutProvenance(raw));
    if (!block || ids.has(block.id)) continue;
    ids.add(block.id);
    kept.push(block);
  }
  return kept;
}

/**
 * A note's pin and done mark (shared/src/pages/noteAnchors.ts). A backup
 * carries them beside the notes (savedPageNoteMarks) rather than in them, so a
 * backend that does not know the fields still takes the note itself, as a
 * note on the whole page, where it would refuse the block.
 */
export interface NoteMark { anchor?: unknown; resolved?: true }

/** A backup's notes without their pins and done marks, and the marks by note id. */
export function splitNoteMarks(notes: readonly PageBlock[]): { notes: PageBlock[]; marks: Record<string, NoteMark> } {
  const marks: Record<string, NoteMark> = {};
  const plain = notes.map((note) => {
    if (note.type !== 'markdown' || (note.anchor === undefined && note.resolved === undefined)) return note;
    const { anchor, resolved, ...rest } = note;
    marks[note.id] = { ...(anchor === undefined ? {} : { anchor }), ...(resolved ? { resolved } : {}) };
    return rest as PageBlock;
  });
  return { notes: plain, marks };
}

/** A backup's notes with their marks put back, by note id; marks that do not fit a note's shape are left for the parser to refuse. */
export function withNoteMarks(notes: readonly unknown[], marks: unknown): unknown[] {
  if (!marks || typeof marks !== 'object' || Array.isArray(marks)) return [...notes];
  const byId = marks as Record<string, unknown>;
  return notes.map((note) => {
    if (!note || typeof note !== 'object') return note;
    const id = (note as { id?: unknown }).id;
    const mark = typeof id === 'string' ? byId[id] : undefined;
    if (!mark || typeof mark !== 'object' || Array.isArray(mark)) return note;
    const { anchor, resolved } = mark as NoteMark;
    return { ...note, ...(anchor === undefined ? {} : { anchor }), ...(resolved === undefined ? {} : { resolved }) };
  });
}

/** Each live saved page with notes among these Artifacts: its notes, by context id (a backup's savedPageNotes). */
export function savedPageNotesForBackup(workspaceId: string, contextIds: readonly string[]): Record<string, PageBlock[]> {
  const wanted = new Set(contextIds);
  const rows = getDb().prepare(`SELECT c.id AS context_id,p.blocks FROM contexts c JOIN pages p ON p.id=c.page_id
    WHERE c.workspace_id=? AND p.workspace_id=c.workspace_id AND p.collection=? AND p.deleted_at IS NULL ORDER BY c.id`)
    .all(workspaceId, SAVED_COLLECTION) as Array<{ context_id: string; blocks: string }>;
  const notes: Record<string, PageBlock[]> = {};
  for (const row of rows) {
    if (!wanted.has(row.context_id)) continue;
    const kept = portableNoteBlocks(savedPageNoteBlocks(row.blocks));
    if (kept.length) notes[row.context_id] = kept;
  }
  return notes;
}

/**
 * Puts a backup's notes on the page of the Artifact `contextId` an import
 * just restored, after what the page holds, as many as it has room for. The
 * page is made now when the Artifact has none yet (unified pages off): notes
 * are the user's, whatever the switch says. Returns how many were added.
 * Callers own the transaction.
 */
export function restoreSavedPageNotes(contextId: string, notes: readonly unknown[]): number {
  const synced = syncSavedPage(contextId);
  if (!synced) return 0;
  const db = getDb();
  const page = db.prepare('SELECT blocks FROM pages WHERE id=?').get(synced.pageId) as { blocks: string } | undefined;
  if (!page) return 0;
  const blocks = storedBlocks(page.blocks);
  const taken = new Set(blocks.map((block) => block.id));
  const added = portableNoteBlocks(notes).filter((block) => !taken.has(block.id)).slice(0, Math.max(0, PAGE_LIMITS.blocks - blocks.length));
  if (!added.length) return 0;
  db.prepare('UPDATE pages SET blocks=?,revision=revision+1,view_version=view_version+1 WHERE id=?')
    .run(JSON.stringify([...blocks, ...added]), synced.pageId);
  return added.length;
}

/** restoreSavedPageNotes in a savepoint of its own: notes that cannot be restored are logged and left out, never the import. */
export function restoreSavedPageNotesQuietly(contextId: string, notes: readonly unknown[]): number {
  try {
    return runInTransaction(() => restoreSavedPageNotes(contextId, notes));
  } catch (error) {
    log.warn('workspace', 'saved page notes not restored', { contextId, error: (error as Error).message });
    return 0;
  }
}
