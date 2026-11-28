/**
 * Unified pages (docs/features/unified-pages.md): every Artifact is a saved
 * page (services/pages/savedPages.ts), kept in step by the contexts
 * repository while Settings › Experimental › Unified pages is on, repaired by
 * reconcile, and kept out of Spaces, trees, the turn manifest, upkeep and the
 * page limit.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { savedPageIdFor } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { applyWorkspaceCommands } from '../src/services/domainCommands';
import {
  deleteContext, deleteContextAtomically, isContextTombstoned, listContexts, saveContext, saveNode, saveWorkspace, type ContextRow,
} from '../src/services/dbRepository';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { buildPageManifest } from '../src/services/pages/pageManifest';
import { applyUserPageEdits } from '../src/services/pages/pageWrites';
import { listEligibleMaintenanceManifest } from '../src/services/pages/maintenanceRepository';
import { createPage, deletePage, getPage, listPages, listSpaces, restorePageDeletionGroup, updatePageMetadata } from '../src/services/pages/repository';
import type { RestoredSavedArtifact } from '../src/services/pages/savedPages';
import { reconcileSavedPages, unifiedPagesFeature } from '../src/services/pages/savedPages';
import { SAVED_SOURCE_BLOCK_ID } from 'michi-shared';

const OWNER = LOCAL_AGENT_OWNER_ID;
let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-saved-pages-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  saveWorkspace({ id: 'ws-a', name: 'Workspace A', created_at: 1, updated_at: 1 });
  unifiedPagesFeature.apply({ enableUnifiedPages: true });
});

afterEach(() => {
  unifiedPagesFeature.apply(null);
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function artifact(id: string, overrides: Partial<ContextRow> = {}): ContextRow {
  return {
    id, workspace_id: 'ws-a', name: id.replace(/^ctx-/, ''), file_path: `.contexts/${id}.md`, size: 3, auto_inject: 0,
    source: 'agent', type: 'doc', url: null, kind: 'embedded', created_at: 100, updated_at: 200, ...overrides,
  };
}

type StoredPage = { id: string; title: string; blocks: string; collection: string | null; parent_id: string | null;
  deleted_at: number | null; deletion_group_id: string | null; revision: number; view_version: number;
  created_at: number; updated_at: number; updated_by: string; owner_user_id: string; workspace_id: string };

function storedPage(id: string): StoredPage | undefined {
  return getDb().prepare('SELECT * FROM pages WHERE id=?').get(id) as StoredPage | undefined;
}

function blocksOf(id: string): Array<Record<string, unknown>> {
  return JSON.parse(storedPage(id)!.blocks) as Array<Record<string, unknown>>;
}

function pageIdOf(contextId: string): string | null {
  return (getDb().prepare('SELECT page_id FROM contexts WHERE id=?').get(contextId) as { page_id: string | null } | undefined)?.page_id ?? null;
}

function addNote(pageId: string, text: string): void {
  const page = getPage(pageId, OWNER);
  applyUserPageEdits({ pageId, ownerUserId: OWNER, revision: page.revision,
    ops: [{ op: 'insert', after: page.blocks.at(-1)!.id, block: { type: 'markdown', text } }] });
}

describe('saved page sync', () => {
  test('with the switch off an Artifact write makes no page', () => {
    unifiedPagesFeature.apply({ enableUnifiedPages: false });
    saveContext(artifact('ctx-off'));
    assert.equal(storedPage(savedPageIdFor('ctx-off')), undefined);
    assert.equal(pageIdOf('ctx-off'), null);
    assert.equal(deleteContextAtomically('ctx-off'), true);
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n, 0);
  });

  test('saving an Artifact makes its page: the file first, the Artifact\'s name and times, the row pointing at it', () => {
    saveContext(artifact('ctx-doc', { name: 'Release notes' }));
    const pageId = savedPageIdFor('ctx-doc');
    const page = storedPage(pageId)!;
    assert.equal(page.collection, 'saved');
    assert.equal(page.parent_id, null);
    assert.equal(page.title, 'Release notes');
    assert.equal(page.owner_user_id, OWNER);
    assert.deepEqual([page.created_at, page.updated_at, page.updated_by], [100, 200, 'agent']);
    assert.deepEqual(blocksOf(pageId), [{ id: SAVED_SOURCE_BLOCK_ID, rev: 1, type: 'file', path: '.contexts/ctx-doc.md', title: 'Release notes' }]);
    assert.equal(pageIdOf('ctx-doc'), pageId);
    assert.equal(listContexts('ws-a')[0]?.page_id, pageId);
    const dto = getPage(pageId, OWNER);
    assert.equal(dto.collection, 'saved');
    assert.equal(dto.blocks[0]?.type, 'file');
  });

  test('a link Artifact\'s page starts with its link; an address the link block refuses gets no page', () => {
    saveContext(artifact('ctx-link', { name: 'Spec', file_path: '', url: 'https://example.com/spec', type: 'link' }));
    assert.deepEqual(blocksOf(savedPageIdFor('ctx-link')), [{ id: SAVED_SOURCE_BLOCK_ID, rev: 1, type: 'link', url: 'https://example.com/spec', title: 'Spec' }]);
    saveContext(artifact('ctx-http', { file_path: '', url: 'http://example.com', type: 'link' }));
    assert.equal(storedPage(savedPageIdFor('ctx-http')), undefined);
    assert.equal(listContexts('ws-a').find((row) => row.id === 'ctx-http')?.page_id, null);
  });

  test('a later save rewrites only the first block and the title: notes stay, and nothing changes twice', () => {
    saveContext(artifact('ctx-doc'));
    const pageId = savedPageIdFor('ctx-doc');
    addNote(pageId, 'Check the numbers');
    const noted = storedPage(pageId)!;
    saveContext(artifact('ctx-doc', { name: 'Renamed', file_path: 'docs/renamed.md', updated_at: 300 }));
    const blocks = blocksOf(pageId);
    assert.deepEqual(blocks[0], { id: SAVED_SOURCE_BLOCK_ID, rev: 2, type: 'file', path: 'docs/renamed.md', title: 'Renamed' });
    assert.equal(blocks.length, 2);
    assert.equal(blocks[1]?.text, 'Check the numbers');
    const renamed = storedPage(pageId)!;
    assert.equal(renamed.title, 'Renamed');
    assert.equal(renamed.revision, noted.revision + 1);
    assert.equal(renamed.updated_at, Math.max(noted.updated_at, 300));
    saveContext(artifact('ctx-doc', { name: 'Renamed', file_path: 'docs/renamed.md', updated_at: 300, pinned_at: 5 }));
    assert.equal(storedPage(pageId)!.revision, renamed.revision);
  });

  test('an old client\'s upsert, which never sends page_id, keeps it, with the switch on or off', () => {
    saveContext(artifact('ctx-doc'));
    const pageId = savedPageIdFor('ctx-doc');
    const upsert = (operationId: string) => applyWorkspaceCommands('ws-a', { operationId, commands: [{ type: 'context.upsert', payload: {
      id: 'ctx-doc', workspace_id: 'ws-a', name: 'doc', file_path: '.contexts/ctx-doc.md', source: 'user', created_at: 100, updated_at: 400 } }] });
    upsert('op-on');
    assert.equal(pageIdOf('ctx-doc'), pageId);
    unifiedPagesFeature.apply({ enableUnifiedPages: false });
    upsert('op-off');
    assert.equal(pageIdOf('ctx-doc'), pageId);
  });

  test('deleting an Artifact trashes a page without notes and keeps one with notes; its tombstone keeps both gone', () => {
    saveContext(artifact('ctx-bare'));
    saveContext(artifact('ctx-noted'));
    addNote(savedPageIdFor('ctx-noted'), 'Keep me');
    assert.equal(deleteContextAtomically('ctx-bare'), true);
    runInBatch(() => deleteContext('ctx-noted'));
    const bare = storedPage(savedPageIdFor('ctx-bare'))!;
    assert.ok(bare.deleted_at !== null && bare.deletion_group_id);
    const noted = storedPage(savedPageIdFor('ctx-noted'))!;
    assert.equal(noted.deleted_at, null);
    assert.equal(blocksOf(noted.id).length, 2);
    assert.ok(isContextTombstoned('ctx-bare'));
    saveContext(artifact('ctx-bare'));
    assert.equal(storedPage(savedPageIdFor('ctx-bare'))!.deleted_at, bare.deleted_at);
    // Run again, reconcile keeps the noted page and leaves the trashed one where it is.
    assert.deepEqual(reconcileSavedPages(), { created: 0, updated: 0, retired: 0, failed: 0 });
    assert.equal(storedPage(noted.id)!.deleted_at, null);
  });

  test('an archived or trashed workspace keeps its Artifacts\' pages; a system workspace gets none', () => {
    saveWorkspace({ id: 'ws-archived', name: 'Archived', created_at: 1, updated_at: 1, archived_at: 5 });
    getDb().prepare('INSERT INTO workspaces(id,name,created_at,updated_at,settings) VALUES (?,?,1,1,?)').run('ws-system', 'System', JSON.stringify({ system: 'assistant' }));
    saveContext(artifact('ctx-archived', { workspace_id: 'ws-archived' }));
    saveContext(artifact('ctx-system', { workspace_id: 'ws-system' }));
    assert.equal(storedPage(savedPageIdFor('ctx-archived'))?.workspace_id, 'ws-archived');
    assert.equal(storedPage(savedPageIdFor('ctx-system')), undefined);
  });

  test('a failed sync leaves the Artifact written, and reconcile makes the page after', () => {
    getDb().exec("CREATE TEMP TRIGGER refuse_pages BEFORE INSERT ON pages BEGIN SELECT RAISE(ABORT, 'refused'); END");
    saveContext(artifact('ctx-doc'));
    assert.equal(listContexts('ws-a').length, 1);
    assert.equal(storedPage(savedPageIdFor('ctx-doc')), undefined);
    getDb().exec('DROP TRIGGER refuse_pages');
    assert.equal(reconcileSavedPages().created, 1);
    assert.equal(pageIdOf('ctx-doc'), savedPageIdFor('ctx-doc'));
  });

  test('reconcile repairs what changed with the switch off, and run again writes nothing', () => {
    saveContext(artifact('ctx-kept'));
    saveContext(artifact('ctx-gone'));
    saveContext(artifact('ctx-noted'));
    addNote(savedPageIdFor('ctx-noted'), 'Mine');
    unifiedPagesFeature.apply({ enableUnifiedPages: false });
    saveContext(artifact('ctx-new'));
    saveContext(artifact('ctx-kept', { name: 'Kept, renamed', updated_at: 500 }));
    deleteContextAtomically('ctx-gone');
    deleteContextAtomically('ctx-noted');
    assert.equal(storedPage(savedPageIdFor('ctx-gone'))!.deleted_at, null);
    assert.equal(unifiedPagesFeature.apply({ enableUnifiedPages: true }), true);
    assert.deepEqual(reconcileSavedPages(), { created: 1, updated: 1, retired: 1, failed: 0 });
    assert.equal(storedPage(savedPageIdFor('ctx-kept'))!.title, 'Kept, renamed');
    assert.equal(storedPage(savedPageIdFor('ctx-new'))!.collection, 'saved');
    assert.notEqual(storedPage(savedPageIdFor('ctx-gone'))!.deleted_at, null);
    assert.equal(storedPage(savedPageIdFor('ctx-noted'))!.deleted_at, null);
    const before = getDb().prepare('SELECT id,revision,view_version,updated_at FROM pages ORDER BY id').all();
    assert.deepEqual(reconcileSavedPages(), { created: 0, updated: 0, retired: 0, failed: 0 });
    assert.deepEqual(getDb().prepare('SELECT id,revision,view_version,updated_at FROM pages ORDER BY id').all(), before);
  });
});

/** deleteContext as the command batch runs it, inside a transaction of its caller's. */
function runInBatch(fn: () => void): void {
  getDb().exec('BEGIN');
  try { fn(); getDb().exec('COMMIT'); } catch (error) { getDb().exec('ROLLBACK'); throw error; }
}

describe('pinned notes', () => {
  test('a note keeps its anchor, is marked done and back, and goes, while the file block stays as the sync wrote it', () => {
    saveContext(artifact('ctx-card', { file_path: 'mocks/card.html', type: 'file' }));
    const pageId = savedPageIdFor('ctx-card');
    const anchor = { kind: 'element', selector: 'main > button:nth-of-type(2)', tag: 'button', text: 'Confirm', x: 0.9, y: 0.4 };
    let page = getPage(pageId, OWNER);
    applyUserPageEdits({ pageId, ownerUserId: OWNER, revision: page.revision,
      ops: [{ op: 'insert', after: SAVED_SOURCE_BLOCK_ID, block: { type: 'markdown', text: 'Give it 8px more', anchor } as never }] });
    page = getPage(pageId, OWNER);
    const note = page.blocks[1]!;
    assert.deepEqual({ text: (note as { text?: string }).text, anchor: (note as { anchor?: unknown }).anchor }, { text: 'Give it 8px more', anchor });

    applyUserPageEdits({ pageId, ownerUserId: OWNER, revision: page.revision,
      ops: [{ op: 'update', id: note.id, block: { type: 'markdown', text: 'Give it 8px more', anchor, resolved: true } as never }] });
    page = getPage(pageId, OWNER);
    assert.equal((page.blocks[1] as { resolved?: boolean }).resolved, true);
    assert.deepEqual(blocksOf(pageId)[0], { id: SAVED_SOURCE_BLOCK_ID, rev: 1, type: 'file', path: 'mocks/card.html', title: 'card' });

    applyUserPageEdits({ pageId, ownerUserId: OWNER, revision: page.revision, ops: [{ op: 'delete', id: note.id }] });
    assert.equal(blocksOf(pageId).length, 1);
  });
});

describe('saved pages stay out of page lists', () => {
  test('Spaces, the tree list, the turn manifest and upkeep leave saved pages out', () => {
    const space = createPage({ workspaceId: 'ws-a', ownerUserId: OWNER, title: 'Plans', now: 10 });
    saveContext(artifact('ctx-doc'));
    assert.deepEqual(listSpaces(OWNER).items.map((item) => item.id), [space.id]);
    assert.deepEqual(listPages('ws-a', OWNER).items.map((item) => item.id), [space.id]);
    assert.equal(listPages('ws-a', OWNER).items[0]?.collection, null);
    assert.deepEqual(listPages('ws-a', OWNER, { parentId: null }).items.map((item) => item.id), [space.id]);
    assert.deepEqual(listEligibleMaintenanceManifest('ws-a', OWNER).pages.map((page) => page.id), [space.id]);
    saveNode({ id: 'n-chat', workspace_id: 'ws-a', kind: 'chat', title: 'Chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    const manifest = buildPageManifest({ workspaceId: 'ws-a', nodeId: 'n-chat', now: 1000 });
    assert.match(manifest, /"totalPages":1/);
    assert.doesNotMatch(manifest, /pg-ctx-/);
  });

  test('a saved page holds no pages, cannot move, and keeps its place when renamed', () => {
    const space = createPage({ workspaceId: 'ws-a', ownerUserId: OWNER, title: 'Plans', now: 10 });
    saveContext(artifact('ctx-doc'));
    const pageId = savedPageIdFor('ctx-doc');
    assert.throws(() => createPage({ workspaceId: 'ws-a', ownerUserId: OWNER, parentId: pageId, title: 'Child' }), /cannot hold pages/);
    assert.throws(() => updatePageMetadata(pageId, OWNER, { parentId: space.id }, { expectedRevision: 1 }), /cannot move/);
    assert.throws(() => updatePageMetadata(space.id, OWNER, { parentId: pageId }, { expectedRevision: 1 }), /Invalid parent/);
    const spaceBefore = storedPage(space.id)!;
    updatePageMetadata(pageId, OWNER, { title: 'Retitled' }, { expectedRevision: 1, now: 50 });
    assert.equal(storedPage(pageId)!.title, 'Retitled');
    assert.deepEqual(storedPage(space.id), spaceBefore);
  });

  test('the page limit counts live native pages only', () => {
    const insert = getDb().prepare(`INSERT INTO pages(id,owner_user_id,workspace_id,parent_id,position,title,blocks,updated_at,created_at,deleted_at)
      VALUES(?,?,?,NULL,?,?,'[]',1,1,?)`);
    getDb().exec('BEGIN');
    for (let index = 0; index < 1999; index++) insert.run(`pg-${index}`, OWNER, 'ws-a', index, `Page ${index}`, null);
    insert.run('pg-trashed', OWNER, 'ws-a', 2000, 'Trashed', 5);
    getDb().exec('COMMIT');
    for (let index = 0; index < 5; index++) saveContext(artifact(`ctx-${index}`));
    createPage({ workspaceId: 'ws-a', ownerUserId: OWNER, title: 'The last one' });
    assert.throws(() => createPage({ workspaceId: 'ws-a', ownerUserId: OWNER, title: 'One too many' }), /page limit/);
    // An Artifact's page is not refused at the limit.
    saveContext(artifact('ctx-after'));
    assert.equal(storedPage(savedPageIdFor('ctx-after'))?.collection, 'saved');
  });
});

describe('a saved page and its Artifact go to the trash and come back together', () => {
  const contextRow = (id: string) => getDb().prepare('SELECT * FROM contexts WHERE id=?').get(id) as (ContextRow & { page_id: string | null }) | undefined;
  const restore = (pageId: string) => {
    const restoredArtifacts: RestoredSavedArtifact[] = [];
    restorePageDeletionGroup(storedPage(pageId)!.deletion_group_id!, OWNER, { restoredArtifacts, now: 900 });
    return restoredArtifacts;
  };

  test('restoring the page of a deleted Artifact registers it again: same id, @name, path and pin, and it stays', () => {
    saveContext(artifact('ctx-release', { name: 'release-notes', pinned_at: 42, origin_node_id: 'node-1' }));
    const pageId = savedPageIdFor('ctx-release');
    assert.equal(deleteContextAtomically('ctx-release'), true);
    assert.ok(storedPage(pageId)!.deleted_at !== null);
    assert.ok(isContextTombstoned('ctx-release'));

    const restored = restore(pageId);
    assert.equal(restored.length, 1);
    assert.equal(restored[0]!.renamed, false);
    const row = contextRow('ctx-release')!;
    assert.equal(row.name, 'release-notes');
    assert.equal(row.file_path, '.contexts/ctx-release.md');
    assert.equal(row.pinned_at, 42);
    assert.equal(row.origin_node_id, 'node-1');
    assert.equal(row.page_id, pageId);
    assert.equal(isContextTombstoned('ctx-release'), false);
    assert.equal(storedPage(pageId)!.deleted_at, null);
    // Reconcile finds its Artifact and leaves the page live.
    assert.equal(reconcileSavedPages().retired, 0);
    assert.equal(storedPage(pageId)!.deleted_at, null);
  });

  test('an @name taken meanwhile comes back as name-2', () => {
    saveContext(artifact('ctx-old', { name: 'spec' }));
    deleteContextAtomically('ctx-old');
    saveContext(artifact('ctx-new', { name: 'Spec' }));
    const restored = restore(savedPageIdFor('ctx-old'));
    assert.equal(restored[0]!.renamed, true);
    assert.equal(restored[0]!.previousName, 'spec');
    assert.equal(contextRow('ctx-old')!.name, 'spec-2');
    assert.equal(contextRow('ctx-new')!.name, 'Spec');
  });

  test('trashing a saved page deletes its Artifact, so sync leaves it in the trash; restoring brings both back', () => {
    saveContext(artifact('ctx-proto', { name: 'card-mock', file_path: 'mocks/card.html', type: 'file' }));
    const pageId = savedPageIdFor('ctx-proto');
    addNote(pageId, 'Review it');
    const removedArtifactIds: string[] = [];
    deletePage(pageId, OWNER, { removedArtifactIds });
    assert.deepEqual(removedArtifactIds, ['ctx-proto']);
    assert.equal(contextRow('ctx-proto'), undefined);
    assert.ok(isContextTombstoned('ctx-proto'));
    // A stale window's write of the Artifact is refused, and reconcile does not pull the page out of the trash.
    saveContext(artifact('ctx-proto', { name: 'card-mock', file_path: 'mocks/card.html', type: 'file' }));
    reconcileSavedPages();
    assert.ok(storedPage(pageId)!.deleted_at !== null);

    restore(pageId);
    assert.equal(contextRow('ctx-proto')!.name, 'card-mock');
    assert.equal(storedPage(pageId)!.deleted_at, null);
    assert.equal(blocksOf(pageId).length, 2, 'its note came back with it');
  });

  test('a tombstone without a snapshot (an older delete) restores under a name made from the file', () => {
    saveContext(artifact('ctx-legacy', { name: 'legacy', file_path: 'docs/Plan Notes.md' }));
    deleteContextAtomically('ctx-legacy');
    getDb().prepare('UPDATE context_tombstones SET snapshot=NULL WHERE id=?').run('ctx-legacy');
    restore(savedPageIdFor('ctx-legacy'));
    const row = contextRow('ctx-legacy')!;
    assert.equal(row.name, 'Plan-Notes');
    assert.equal(row.file_path, 'docs/Plan Notes.md');
    assert.equal(row.type, 'doc');
  });

  test('with the switch off, trashing and restoring pages leaves Artifacts alone', () => {
    saveContext(artifact('ctx-quiet'));
    const pageId = savedPageIdFor('ctx-quiet');
    unifiedPagesFeature.apply(null);
    const removedArtifactIds: string[] = [];
    deletePage(pageId, OWNER, { removedArtifactIds });
    assert.deepEqual(removedArtifactIds, []);
    assert.ok(contextRow('ctx-quiet'));
    assert.deepEqual(restore(pageId), []);
  });
});
