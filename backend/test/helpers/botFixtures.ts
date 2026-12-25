import { beforeEach, afterEach } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../../src/services/db';

export function botFixtures(): void {
  let dir: string, data: string | undefined, cloud: string | undefined;
  beforeEach(() => {
    data = process.env.MICHI_DATA_DIR; cloud = process.env.MICHI_CLOUD;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-bots-'));
    process.env.MICHI_DATA_DIR = dir;
    process.env.MICHI_CLOUD = '1';
    closeDb(); initDb();
    const workspace = getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?,?,?,1,1)');
    workspace.run('ws', 'Workspace', 'alice'); workspace.run('other', 'Other', 'alice'); workspace.run('foreign', 'Foreign', 'bob');
    seedBot('builder'); seedBot('reviewer', 'other'); seedBot('foreign-bot', 'foreign', 'bob');
  });
  afterEach(() => {
    closeDb();
    if (data === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = data;
    if (cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = cloud;
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
export function seedBot(id: string, workspace = 'ws', owner = 'alice'): void {
  getDb().prepare(`INSERT INTO bots(id,owner_user_id,name,name_key,default_workspace_id,runtime_profile,permission_tier,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'approve_for_me',1,1)`)
    .run(id, owner, id, id, workspace, JSON.stringify({ runtimeId: 'codex', providerId: 'openai', modelId: 'gpt', reasoning: 'high' }));
  getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,kind,title,created_at) VALUES(?,?,?,'chat',?,1)")
    .run(`${id}-main`, workspace, id, id);
  getDb().prepare('UPDATE bots SET main_node_id=? WHERE id=?').run(`${id}-main`, id);
}
