import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { listWorkspaceHomes } from '../src/services/pages/homePages';
import { pendingProposalCounts } from '../src/services/pages/pendingProposals';
import { pendingProposalCount } from '../src/services/pages/repository';

let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;

beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR;
  oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-pending-proposals-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  closeDb(); initDb();
  insertWorkspace('ws');
});

afterEach(() => {
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

function insertWorkspace(id: string, owner = 'alice'): void {
  getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES (?,?,?,1,1)')
    .run(id, id, owner);
}

function insertPage(id: string, workspace = 'ws', owner = 'alice', home = false): void {
  getDb().prepare(`INSERT INTO pages(id,owner_user_id,workspace_id,title,blocks,updated_at,created_at,role)
    VALUES (?,?,?,?,'[]',1,1,?)`).run(id, owner, workspace, id, home ? 'workspace-home' : null);
}

function insertDatabase(id: string): void {
  getDb().prepare(`INSERT INTO page_databases(id,owner_user_id,workspace_id,title,columns_json,views_json,updated_at,created_at)
    VALUES (?,'alice','ws',?,'[]','[]',1,1)`).run(id, id);
}

function insertChange(id: string, pageId: string | null, databaseId: string | null, state = 'pending'): void {
  getDb().prepare(`INSERT INTO page_changes(id,owner_user_id,workspace_id,page_id,database_id,target_key,target,batch_id,op,
    forward_json,inverse_json,base_rev,source,proposal_state,application_state,created_at)
    VALUES (?,'alice','ws',?,?,?,'{}','batch','update','{}','{}',1,'{"kind":"maintenance"}',?,?,1)`)
    .run(id, pageId, databaseId, id, state, state === 'accepted' ? 'applied' : null);
}

test('per-page counts include shared databases and preserve distinct proposal semantics', () => {
  for (const page of ['one', 'two', 'empty']) insertPage(page);
  insertDatabase('shared');
  const reference = getDb().prepare('INSERT INTO page_database_refs(page_id,database_id) VALUES (?,?)');
  reference.run('one', 'shared');
  reference.run('two', 'shared');
  insertChange('direct', 'one', null);
  insertChange('database', null, 'shared');
  insertChange('accepted', null, 'shared', 'accepted');
  insertChange('dismissed', 'two', null, 'dismissed');

  // A historical record reachable through both paths must still count once.
  getDb().exec('PRAGMA ignore_check_constraints=ON');
  try { insertChange('both-paths', 'one', 'shared'); }
  finally { getDb().exec('PRAGMA ignore_check_constraints=OFF'); }

  const counts = pendingProposalCounts(['one', 'two', 'empty', 'one']);
  assert.deepEqual([...counts], [['one', 3], ['two', 2], ['empty', 0]]);
  for (const [id, count] of counts) assert.equal(count, pendingProposalCount([id]));
  assert.equal(pendingProposalCount(['one', 'two']), 3, 'the existing aggregate counts unique proposals across pages');
});

test('large page sets use bounded batches and count shared proposals across batch boundaries', (t) => {
  insertDatabase('shared');
  const pageIds = Array.from({ length: 805 }, (_, index) => `page-${index}`);
  const reference = getDb().prepare('INSERT INTO page_database_refs(page_id,database_id) VALUES (?,?)');
  for (const id of pageIds) {
    insertPage(id);
    reference.run(id, 'shared');
  }
  insertChange('database', null, 'shared');
  insertChange('boundary-one', 'page-400', null);
  insertChange('boundary-two', 'page-800', null);

  const database = getDb();
  const prepare = database.prepare.bind(database);
  const statements: string[] = [];
  const spy = t.mock.method(database, 'prepare', (sql: string) => {
    statements.push(sql);
    return prepare(sql);
  });
  assert.equal(pendingProposalCounts([]).size, 0);
  assert.equal(statements.length, 0, 'an empty page set does no database work');
  const counts = pendingProposalCounts([...pageIds, ...pageIds.slice(0, 20)]);
  spy.mock.restore();

  assert.equal(counts.size, pageIds.length);
  for (const id of pageIds) assert.equal(counts.get(id), id === 'page-400' || id === 'page-800' ? 2 : 1);
  assert.ok(statements.length <= 3, `805 pages took ${statements.length} statements`);
  assert.ok(statements.every((sql) => (sql.match(/\?/g) ?? []).length < 999), 'each batch stays below conservative SQLite variable limits');
});

test('home summaries batch live visible pages while preserving hidden, deleted and owner boundaries', (t) => {
  insertPage('home', 'ws', 'alice', true);
  for (const workspace of ['hidden', 'deleted-home', 'missing-home', 'archived', 'deleted', 'purged', 'system']) {
    insertWorkspace(workspace);
    if (workspace !== 'missing-home') insertPage(`${workspace}-home`, workspace, 'alice', true);
  }
  insertWorkspace('other-owner', 'bob');
  insertPage('other-home', 'other-owner', 'bob', true);
  getDb().prepare("UPDATE pages SET hidden_at=5 WHERE id='hidden-home'").run();
  getDb().prepare("UPDATE pages SET deleted_at=5 WHERE id='deleted-home-home'").run();
  getDb().prepare("UPDATE workspaces SET archived_at=5 WHERE id='archived'").run();
  getDb().prepare("UPDATE workspaces SET deleted_at=5 WHERE id='deleted'").run();
  getDb().prepare("UPDATE workspaces SET purged_at=5 WHERE id='purged'").run();
  getDb().prepare(`UPDATE workspaces SET settings='{"system":"spaces"}' WHERE id='system'`).run();
  insertDatabase('shared');
  const reference = getDb().prepare('INSERT INTO page_database_refs(page_id,database_id) VALUES (?,?)');
  reference.run('home', 'shared');
  reference.run('hidden-home', 'shared');
  insertChange('database', null, 'shared');
  insertChange('direct', 'home', null);
  insertChange('deleted-home-proposal', 'deleted-home-home', null);
  insertChange('other-owner-proposal', 'other-home', null);

  const database = getDb();
  const prepare = database.prepare.bind(database);
  const proposalQueries: string[] = [];
  const spy = t.mock.method(database, 'prepare', (sql: string) => {
    if (sql.includes('page_changes')) proposalQueries.push(sql);
    return prepare(sql);
  });
  const homes = listWorkspaceHomes('alice');
  spy.mock.restore();

  assert.deepEqual(homes.map(({ workspaceId, homePageId, hiddenAt, pendingProposals }) => ({
    workspaceId, homePageId, hiddenAt, pendingProposals,
  })), [
    { workspaceId: 'deleted-home', homePageId: null, hiddenAt: null, pendingProposals: 0 },
    { workspaceId: 'hidden', homePageId: 'hidden-home', hiddenAt: 5, pendingProposals: 1 },
    { workspaceId: 'missing-home', homePageId: null, hiddenAt: null, pendingProposals: 0 },
    { workspaceId: 'ws', homePageId: 'home', hiddenAt: null, pendingProposals: 2 },
  ]);
  assert.equal(proposalQueries.length, 1, 'all live visible homes share one proposal query');
});
