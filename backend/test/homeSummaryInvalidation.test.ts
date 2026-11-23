import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';

let directory: string;
let previousDataDir: string | undefined;
const OWNERS = ['alice', 'bob', 'carol', 'local-user'];

function workspace(id: string, owner: string | null): void {
  getDb().prepare('INSERT INTO workspaces(id,name,owner_user_id,created_at,updated_at) VALUES(?,?,?,1,1)')
    .run(id, id, owner);
}

function page(id: string, workspaceId: string, owner: string, role: string | null): void {
  getDb().prepare(`INSERT INTO pages(id,workspace_id,owner_user_id,title,blocks,role,created_at,updated_at)
    VALUES(?,?,?,?,'[]',?,1,1)`).run(id, workspaceId, owner, id, role);
}

function job(id: string, workspaceId: string): void {
  getDb().prepare(`INSERT INTO scheduled_jobs(id,workspace_id,name,prompt,schedule,created_at,updated_at)
    VALUES(?,?,?,'Refresh','{"kind":"every","minutes":60}',1,1)`).run(id, workspaceId, id);
}

function config(workspaceId: string, owner: string, jobId: string): void {
  getDb().prepare(`INSERT INTO page_maintenance_configs(workspace_id,owner_user_id,job_id,completion_cursor,updated_at)
    VALUES(?,?,?,0,1)`).run(workspaceId, owner, jobId);
}

function run(id: string, jobId: string, workspaceId: string, trigger: 'manual' | 'scheduled'): void {
  getDb().prepare(`INSERT INTO scheduled_job_runs(id,job_id,workspace_id,trigger,status,started_at,claimed_by)
    VALUES(?,?,?,?,'running',10,'test')`).run(id, jobId, workspaceId, trigger);
}

function markChecked(): void {
  getDb().exec('UPDATE home_summary_discovery SET checked_version=input_version');
}

function dirtyOwners(db: DatabaseSync = getDb()): string[] {
  return (db.prepare(`SELECT owner_user_id FROM home_summary_discovery
    WHERE input_version<>checked_version ORDER BY owner_user_id`).all() as Array<{ owner_user_id: string }>)
    .map((row) => row.owner_user_id);
}

function expectInvalidation(owners: string[], write: () => void, message: string): void {
  markChecked();
  write();
  assert.deepEqual(dirtyOwners(), [...owners].sort(), message);
}

beforeEach(() => {
  previousDataDir = process.env.MICHI_DATA_DIR;
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-home-summary-invalidation-'));
  process.env.MICHI_DATA_DIR = directory;
  closeDb();
  initDb();
  for (const owner of OWNERS) {
    getDb().prepare('INSERT INTO meta_agent_home_state(owner_user_id,requested_at,updated_at) VALUES(?,1,1)').run(owner);
  }
  workspace('ws-a', 'alice');
  workspace('ws-b', 'bob');
  workspace('ws-spare', 'alice');
  workspace('ws-local', null);
  page('home-a', 'ws-a', 'alice', 'workspace-home');
  page('home-b', 'ws-b', 'bob', 'workspace-home');
  page('home-local', 'ws-local', 'local-user', 'workspace-home');
  page('plain-a', 'ws-a', 'alice', null);
  page('spaces-a', 'ws-a', 'alice', 'spaces-home');
  job('job-a', 'ws-a');
  job('job-b', 'ws-b');
  job('job-spare', 'ws-spare');
  job('job-unconfigured', 'ws-spare');
  markChecked();
});

afterEach(() => {
  closeDb();
  fs.rmSync(directory, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.MICHI_DATA_DIR;
  else process.env.MICHI_DATA_DIR = previousDataDir;
});

test('discovery is created with its owner and removed with that owner', () => {
  getDb().prepare('INSERT INTO meta_agent_home_state(owner_user_id,requested_at,updated_at) VALUES(?,1,1)').run('new-owner');
  assert.deepEqual(dirtyOwners(), ['new-owner'], 'a new owner starts with uncomputed input');
  getDb().prepare('DELETE FROM meta_agent_home_state WHERE owner_user_id=?').run('new-owner');
  assert.equal(getDb().prepare('SELECT 1 FROM home_summary_discovery WHERE owner_user_id=?').get('new-owner'), undefined);
});

test('input invalidation commits and rolls back with the content, including reads from another connection', (t) => {
  const observer = new DatabaseSync(getDbPath(), { readOnly: true });
  t.after(() => observer.close());
  const db = getDb();
  db.exec('BEGIN');
  db.prepare('UPDATE pages SET blocks=? WHERE id=?').run('[{"type":"markdown","text":"Rolled back"}]', 'home-a');
  assert.deepEqual(dirtyOwners(), ['alice'], 'the writing connection sees its pending change');
  assert.deepEqual(dirtyOwners(observer), [], 'another connection sees only committed invalidation');
  db.exec('ROLLBACK');
  assert.deepEqual(dirtyOwners(), [], 'rolling back the content also rolls back its invalidation');
  assert.equal((db.prepare('SELECT blocks FROM pages WHERE id=?').get('home-a') as { blocks: string }).blocks, '[]');

  db.exec('BEGIN');
  db.prepare('UPDATE pages SET blocks=? WHERE id=?').run('[{"type":"markdown","text":"Committed"}]', 'home-a');
  db.exec('COMMIT');
  assert.deepEqual(dirtyOwners(observer), ['alice'], 'the durable signal reaches another connection at commit');
});

test('workspace home content, visibility, lifecycle and timestamps invalidate only its owner', () => {
  for (const [column, value] of [
    ['blocks', '[{"type":"markdown","text":"Changed"}]'],
    ['hidden_at', 2],
    ['hidden_at', null],
    ['deleted_at', 3],
    ['deleted_at', null],
    ['updated_at', 4],
  ] as const) {
    expectInvalidation(['alice'], () => {
      getDb().prepare(`UPDATE pages SET ${column}=? WHERE id='home-a'`).run(value);
    }, `workspace home ${column} changes the input`);
  }
  expectInvalidation([], () => {
    getDb().prepare("UPDATE pages SET title='New title' WHERE id='home-a'").run();
  }, 'the page title is not part of the summary input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("DELETE FROM pages WHERE id='home-a'").run();
  }, 'a removed workspace home cannot stay in cached input');
});

test('plain pages and the summary output do not invalidate input, while role transitions do', () => {
  expectInvalidation([], () => {
    getDb().prepare("UPDATE pages SET blocks='[1]',updated_at=2 WHERE id IN ('plain-a','spaces-a')").run();
  }, 'writing the summary itself must not cause a new summary');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE pages SET role=NULL WHERE id='home-a'").run();
  }, 'removing the home role removes an input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE pages SET role='workspace-home' WHERE id='plain-a'").run();
  }, 'promoting a plain page introduces an input');
  expectInvalidation([], () => {
    page('another-plain', 'ws-a', 'alice', null);
    getDb().prepare("DELETE FROM pages WHERE id='another-plain'").run();
  }, 'ordinary page creation and deletion are not input changes');
  expectInvalidation(['alice'], () => {
    page('new-home', 'ws-spare', 'alice', 'workspace-home');
  }, 'inserting a workspace home introduces an input');
});

test('moving a home invalidates its owner and transferring ownership invalidates both owners', () => {
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE pages SET workspace_id='ws-spare' WHERE id='home-a'").run();
  }, 'moving an input between workspaces changes its identity');
  expectInvalidation(['alice', 'bob'], () => {
    getDb().prepare("UPDATE pages SET owner_user_id='bob' WHERE id='home-a'").run();
  }, 'the former owner must remove the home and its new owner must discover it');
  expectInvalidation(['bob'], () => {
    getDb().prepare("DELETE FROM pages WHERE id='home-a'").run();
  }, 'deletion follows the current owner');
});

test('workspace display and eligibility changes invalidate its owner and the desktop audience', () => {
  for (const [column, value] of [
    ['name', 'Renamed'],
    ['archived_at', 2],
    ['archived_at', null],
    ['purged_at', 3],
    ['purged_at', null],
    ['deleted_at', 4],
    ['deleted_at', null],
    ['settings', '{"system":"assistant"}'],
    ['settings', '{"aiGlobalContext":false}'],
    ['created_at', 5],
  ] as const) {
    expectInvalidation(['alice', 'local-user'], () => {
      getDb().prepare(`UPDATE workspaces SET ${column}=? WHERE id='ws-a'`).run(value);
    }, `workspace ${column} may change the summary's content or membership`);
  }
  expectInvalidation([], () => {
    getDb().prepare("UPDATE workspaces SET updated_at=99 WHERE id='ws-a'").run();
    getDb().prepare("UPDATE workspaces SET name=name,settings=settings,updated_at=100 WHERE id='ws-a'").run();
  }, 'an unrelated timestamp or unchanged input does not invalidate');
});

test('workspace ownership, insertion and deletion preserve desktop discovery and owner isolation', () => {
  expectInvalidation(['alice', 'bob', 'local-user'], () => {
    getDb().prepare("UPDATE workspaces SET owner_user_id='bob' WHERE id='ws-a'").run();
  }, 'both cloud owners and the desktop audience observe an ownership transfer');
  expectInvalidation(['carol', 'local-user'], () => workspace('ws-new', 'carol'), 'a new owned workspace is discoverable');
  expectInvalidation(['carol', 'local-user'], () => {
    getDb().prepare("DELETE FROM workspaces WHERE id='ws-new'").run();
  }, 'deleting a workspace removes it from the same audiences');
  expectInvalidation(['local-user'], () => workspace('ws-legacy', null), 'legacy NULL-owner workspaces belong to the desktop audience');
  expectInvalidation(['local-user'], () => {
    getDb().prepare("UPDATE workspaces SET name='Legacy renamed' WHERE id='ws-legacy'").run();
  }, 'legacy workspace changes do not invalidate unrelated cloud owners');
  expectInvalidation(['local-user'], () => {
    getDb().prepare("UPDATE pages SET hidden_at=7 WHERE id='home-local'").run();
  }, 'the desktop owner has its own page invalidations');
});

test('first-run state, completion time, removal and owner migration invalidate the affected input', () => {
  expectInvalidation(['alice'], () => {
    getDb().prepare(`INSERT INTO page_first_runs(workspace_id,owner_user_id,started_at,start_seq,total,state,updated_at)
      VALUES('ws-a','alice',1,0,2,'queued',1)`).run();
  }, 'a new first run changes readiness');
  expectInvalidation([], () => {
    getDb().prepare("UPDATE page_first_runs SET read_count=1 WHERE workspace_id='ws-a'").run();
  }, 'read progress alone is absent from summary input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE page_first_runs SET state='done',updated_at=5 WHERE workspace_id='ws-a'").run();
  }, 'completion changes readiness and its eligibility deadline');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE page_first_runs SET state='failed',error='Failed',updated_at=6 WHERE workspace_id='ws-a'").run();
  }, 'the failure state and message are summary input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE page_first_runs SET workspace_id='ws-spare' WHERE workspace_id='ws-a'").run();
  }, 'first-run workspace movement removes and introduces an input');
  expectInvalidation(['alice', 'bob'], () => {
    getDb().prepare("UPDATE page_first_runs SET owner_user_id='bob' WHERE workspace_id='ws-spare'").run();
  }, 'first-run ownership changes invalidate both sides');
  expectInvalidation(['bob'], () => {
    getDb().prepare("DELETE FROM page_first_runs WHERE workspace_id='ws-spare'").run();
  }, 'removal changes readiness');
});

test('only manual maintenance run inputs invalidate, including trigger and job transitions', () => {
  config('ws-a', 'alice', 'job-a');
  config('ws-b', 'bob', 'job-b');
  expectInvalidation([], () => run('run-scheduled', 'job-a', 'ws-a', 'scheduled'), 'an automatic run is not manual input');
  expectInvalidation([], () => {
    getDb().prepare("UPDATE scheduled_job_runs SET status='succeeded',finished_at=20,summary='Done' WHERE id='run-scheduled'").run();
  }, 'run completion fields do not change manual-start time');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE scheduled_job_runs SET trigger='manual' WHERE id='run-scheduled'").run();
  }, 'a run becoming manual changes manual-start time');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE scheduled_job_runs SET started_at=30 WHERE id='run-scheduled'").run();
  }, 'changing manual-start time affects eligibility');
  expectInvalidation(['alice', 'bob'], () => {
    getDb().prepare("UPDATE scheduled_job_runs SET job_id='job-b',workspace_id='ws-b' WHERE id='run-scheduled'").run();
  }, 'moving a manual run between configured jobs invalidates both owners');
  expectInvalidation(['bob'], () => {
    getDb().prepare("UPDATE scheduled_job_runs SET trigger='scheduled' WHERE id='run-scheduled'").run();
  }, 'a run no longer manual removes that input');
  expectInvalidation([], () => {
    getDb().prepare("DELETE FROM scheduled_job_runs WHERE id='run-scheduled'").run();
  }, 'deleting an automatic run does not affect manual input');
  expectInvalidation(['alice'], () => run('run-manual', 'job-a', 'ws-a', 'manual'), 'a manual start is input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("DELETE FROM scheduled_job_runs WHERE id='run-manual'").run();
  }, 'deleting a manual run may change the latest manual time');
});

test('maintenance config insert, job replacement, ownership transfer and deletion invalidate manual input', () => {
  expectInvalidation([], () => run('unconfigured-manual', 'job-unconfigured', 'ws-spare', 'manual'),
    'unconfigured jobs cannot affect any owner summary');
  expectInvalidation(['alice'], () => config('ws-a', 'alice', 'job-a'), 'a config introduces the manual-run association');
  expectInvalidation([], () => {
    getDb().prepare("UPDATE page_maintenance_configs SET enabled=1,paused=1,revision=2,updated_at=20 WHERE job_id='job-a'").run();
  }, 'config execution settings are not summary input');
  expectInvalidation(['alice'], () => {
    getDb().prepare("UPDATE page_maintenance_configs SET job_id='job-unconfigured' WHERE job_id='job-a'").run();
  }, 'changing the job changes which manual run is input');
  expectInvalidation(['alice', 'carol'], () => {
    getDb().prepare("UPDATE page_maintenance_configs SET owner_user_id='carol' WHERE job_id='job-unconfigured'").run();
  }, 'config ownership moves the manual input between owners');
  expectInvalidation(['carol'], () => {
    getDb().prepare("DELETE FROM page_maintenance_configs WHERE job_id='job-unconfigured'").run();
  }, 'removing the association removes that manual input');
});
