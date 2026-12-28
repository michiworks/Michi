import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { sweepExpiredTrash, startTrashExpiry } from '../src/services/trashExpiry';
import { getMichiConfigPaths } from '../src/services/configPaths';

const day = 86_400_000;
const now = 100 * day;
let dir: string;
const config = getMichiConfigPaths().configPath;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-expiry-')); process.env.MICHI_DATA_DIR = dir;
  closeDb(); initDb(); fs.mkdirSync(path.dirname(config), { recursive: true }); prefs({});
  workspace('w');
});
afterEach(() => { delete process.env.MICHI_CLOUD; closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });
function prefs(value: Record<string, unknown>) { fs.writeFileSync(config, JSON.stringify({ prefs: value })); }
function workspace(id: string, owner: string | null = 'alice') {
  getDb().prepare('INSERT INTO workspaces (id,name,created_at,owner_user_id) VALUES (?,?,1,?)').run(id, id, owner);
}
function node(id: string, group: string, at: number, ws = 'w') {
  getDb().prepare('INSERT INTO nodes (id,workspace_id,deletion_group_id,deleted_at,created_at) VALUES (?,?,?,?,1)').run(id, ws, group, at);
}
function purged(id: string) { return getDb().prepare('SELECT purged_at FROM nodes WHERE id = ?').get(id)?.purged_at; }

test('default 30 days: strict cutoff, oldest member expires the whole group, archives never expire', () => {
  node('equal', 'cutoff', now - 30 * day);
  node('old', 'mixed', now - 30 * day - 1); node('new', 'mixed', now - 1);
  node('archive', 'arch-old', 0);
  assert.equal(sweepExpiredTrash(now), 2);
  assert.ok(purged('old')); assert.ok(purged('new'));
  assert.equal(purged('equal'), null); assert.equal(purged('archive'), null);
  assert.equal(sweepExpiredTrash(now), 0);
});

test('zero, invalid and unreadable settings all remove nothing', () => {
  node('old', 'g', 0);
  for (const value of [0, -1, '30', null, 0.5]) { prefs({ trashTTLDays: value }); assert.equal(sweepExpiredTrash(now), 0); }
  fs.writeFileSync(config, '{invalid');
  assert.equal(sweepExpiredTrash(now), 0);
  assert.equal(purged('old'), null);
});

test('purging a trashed root retains its live child and all tombstones', () => {
  node('root', 'g', 0);
  getDb().exec(`INSERT INTO trees (id,workspace_id,root_node_id,created_at,last_active_at) VALUES ('t','w','root',1,1);
    UPDATE nodes SET tree_id = 't' WHERE id = 'root';
    INSERT INTO nodes (id,workspace_id,tree_id,parent_node_id) VALUES ('child','w','t','root');
    INSERT INTO edges (id,workspace_id,source_node_id,target_node_id) VALUES ('edge','w','root','child');
    INSERT INTO messages (id,node_id,role,seq) VALUES ('message','root','user',1);`);
  assert.equal(sweepExpiredTrash(now), 1);
  assert.ok(purged('root'));
  const child = getDb().prepare("SELECT * FROM nodes WHERE id = 'child'").get()!;
  assert.equal(child.purged_at, null); assert.equal(child.parent_node_id, null); assert.equal(child.tree_id, 't');
  assert.equal(getDb().prepare("SELECT root_node_id FROM trees WHERE id = 't'").get()!.root_node_id, 'child');
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM messages').get()!.n, 0);
});

test('an empty expired tree is dropped only after clearing every node reference', () => {
  node('root', 'g', 0); node('archive', 'arch-g', 0);
  getDb().exec(`INSERT INTO trees (id,workspace_id,root_node_id,created_at,last_active_at) VALUES ('t','w','root',1,1);
    UPDATE nodes SET tree_id = 't'; UPDATE workspaces SET active_tree_id = 't';`);
  assert.equal(sweepExpiredTrash(now), 1);
  assert.ok(purged('root')); assert.equal(purged('archive'), null);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM trees').get()!.n, 0);
  assert.equal(getDb().prepare("SELECT tree_id FROM nodes WHERE id = 'archive'").get()!.tree_id, null);
});

test('trash and archived workspaces are swept; cloud ownerless workspaces are excluded', () => {
  workspace('trash', 'bob'); workspace('archive', 'carol'); workspace('ownerless', null);
  getDb().exec("UPDATE workspaces SET deleted_at = 1 WHERE id = 'trash'; UPDATE workspaces SET archived_at = 1 WHERE id = 'archive'");
  node('trash-node', 'g', 0, 'trash'); node('archive-node', 'g', 0, 'archive'); node('skip', 'g', 0, 'ownerless');
  process.env.MICHI_CLOUD = '1';
  assert.equal(sweepExpiredTrash(now), 2);
  assert.ok(purged('trash-node')); assert.ok(purged('archive-node')); assert.equal(purged('skip'), null);
});

test('one failing workspace rolls back its purge and does not stop the others', () => {
  workspace('good'); node('bad', 'g', 0); node('good-node', 'g', 0, 'good');
  getDb().exec(`CREATE TRIGGER fail_purge BEFORE UPDATE OF purged_at ON nodes
    WHEN NEW.workspace_id = 'w' BEGIN SELECT RAISE(ABORT, 'failed workspace'); END;`);
  assert.equal(sweepExpiredTrash(now), 1);
  assert.equal(purged('bad'), null); assert.ok(purged('good-node'));
});

test('startup is delayed, daily passes recur, and stopping clears both timers', t => {
  node('old', 'g', 0); prefs({ trashTTLDays: 1 });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const stop = startTrashExpiry();
  assert.equal(purged('old'), null);
  t.mock.timers.tick(10 * 60_000);
  assert.ok(purged('old'));
  node('next', 'g2', 0); t.mock.timers.tick(day);
  assert.ok(purged('next'));
  stop(); node('stopped', 'g3', 0); t.mock.timers.tick(day);
  assert.equal(purged('stopped'), null);
});
