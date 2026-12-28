import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb, initDb, closeDb } from '../src/services/db';
import { createPage } from '../src/services/pages/repository';
import { getSpacesHome, setWorkspaceHomeHidden } from '../src/services/pages/homePages';
import { recordStartedConversation, startedConversations } from '../src/services/pages/startedConversations';

let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;
beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR;
  oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-started-conversations-'));
  process.env.MICHI_DATA_DIR = dir;
  process.env.MICHI_CLOUD = '1';
  closeDb(); initDb();
  const insert = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?,?,?,1,1)');
  insert.run('ws', 'Notes', 'alice');
  insert.run('other', 'Other', 'bob');
});
afterEach(() => {
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('historical starts stay ordered, bounded and owner-isolated regardless of seen or dismissed stamps', () => {
  const page = createPage({ workspaceId: 'ws', ownerUserId: 'alice', title: 'Origin' });
  for (const [id, workspace, owner, at] of [['older', 'ws', 'alice', 1], ['newer', 'ws', 'alice', 2], ['foreign', 'other', 'bob', 3]] as const) {
    getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,title,status) VALUES(?,?,'chat',?,'idle')").run(id, workspace, id);
    getDb().prepare('INSERT INTO page_progress_cards(owner_user_id,thread_node_id,started_from_page_id,created_at,seen_at,dismissed_at) VALUES(?,?,?,?,1,1)')
      .run(owner, id, page.id, at);
  }
  assert.deepEqual(startedConversations('alice', 10).map(({ node, pageTitle }) => [node.id, pageTitle]), [['newer', 'Origin'], ['older', 'Origin']]);
  assert.deepEqual(startedConversations('alice', 1).map(({ node }) => node.id), ['newer']);
  getDb().prepare("UPDATE nodes SET deleted_at=10 WHERE id='newer'").run();
  assert.deepEqual(startedConversations('alice', 10).map(({ node }) => node.id), ['older']);
  setWorkspaceHomeHidden('ws', 'alice', true, 20);
  assert.deepEqual(startedConversations('alice', 10), []);
  setWorkspaceHomeHidden('ws', 'alice', false, 30);
  getDb().prepare("UPDATE workspaces SET archived_at=40 WHERE id='ws'").run();
  assert.deepEqual(startedConversations('alice', 10), []);
});

test('a start is recorded only for the owner\'s own page and live conversation, once, from one page', () => {
  const page = createPage({ workspaceId: 'ws', ownerUserId: 'alice', title: 'Origin' });
  const other = createPage({ workspaceId: 'ws', ownerUserId: 'alice', title: 'Other' });
  const thread = (id: string, workspace = 'ws') => getDb().prepare("INSERT INTO nodes(id,workspace_id,kind,title,status) VALUES(?,?,'chat',?,'idle')").run(id, workspace, id);
  const status = (code: number) => (error: unknown) => (error as { status?: number }).status === code;
  const record = (ownerUserId: string, threadNodeId: string, startedFromPageId = page.id, now = 5) =>
    recordStartedConversation({ ownerUserId, threadNodeId, startedFromPageId, now });
  thread('nb', 'other');
  assert.throws(() => record('alice', 'nb'), status(404), 'another owner\'s conversation');
  assert.throws(() => record('bob', 'nb'), status(404), 'another owner\'s page');
  assert.throws(() => record('alice', 'missing'), status(404));
  thread('sys', getSpacesHome('alice').page.workspaceId);
  assert.throws(() => record('alice', 'sys'), status(404), 'a system workspace\'s conversation');
  thread('n');
  record('alice', 'n');
  record('alice', 'n', page.id, 9);
  assert.deepEqual(startedConversations('alice', 10).map(({ card }) => [card.thread_node_id, card.created_at]), [['n', 5]]);
  assert.throws(() => record('alice', 'n', other.id), status(409));
});
