import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { TREE_PATCH_FIELDS, WORKSPACE_PATCH_FIELDS } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { applyWorkspaceCommands, type WorkspaceCommand, type WorkspaceCommandType } from '../src/services/domainCommands';
import { DomainError } from '../src/services/domainErrors';
import { setupPersistenceRoutes } from '../src/routes/persistence';

describe('workspace create and field patches', () => {
  let tmpDir: string;
  let operation: number;
  let cloud: string | undefined;
  const now = 10_000;
  const command = (type: string, payload: Record<string, unknown>): WorkspaceCommand => ({ type: type as WorkspaceCommandType, payload });
  const apply = (...commands: WorkspaceCommand[]) => applyWorkspaceCommands('ws', { operationId: `op-${++operation}`, commands });
  const workspace = () => getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get('ws')!;
  const tree = () => getDb().prepare('SELECT * FROM trees WHERE id = ?').get('tree')!;
  const workspaceRow = {
    id: 'ws', name: 'Original', cwd: '/other', folders: '[{"path":"/other"}]', active_tree_id: 'tree',
    settings: '{"system":"assistant","instructions":"other instructions","unknown":7}',
    pinned_at: 101, archived_at: 102, deleted_at: 103, created_at: 1, updated_at: 2,
  };
  const treeRow = {
    id: 'tree', workspace_id: 'ws', root_node_id: 'root', name: 'Other title',
    pinned_at: 104, archived_at: 105, last_active_at: 106, created_at: 3,
  };
  const root = (id: string, treeId = 'tree') => command('node.upsert', { id, workspace_id: 'ws', tree_id: treeId });

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-workspace-writes-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    cloud = process.env.MICHI_CLOUD;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    operation = 0;
    mock.method(Date, 'now', () => now);
    apply(command('workspace.upsert', workspaceRow), command('tree.upsert', treeRow), root('root'), root('new-root'),
      command('tree.upsert', { ...treeRow, id: 'other-tree', root_node_id: 'other-root' }), root('other-root', 'other-tree'));
    // Values left by another writer, including a server-owned settings key.
    getDb().prepare('UPDATE workspaces SET settings = ? WHERE id = ?').run(workspaceRow.settings, 'ws');
  });

  afterEach(() => {
    mock.restoreAll();
    if (cloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = cloud;
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const workspaceValues: Record<typeof WORKSPACE_PATCH_FIELDS[number], unknown[]> = {
    name: ['New name'], cwd: ['/new', null], folders: ['[]', null], active_tree_id: ['other-tree', null],
    pinned_at: [201, null], archived_at: [202, null], deleted_at: [203, null],
    settings: [{ instructions: 'new instructions' }, { aiGlobalContext: false }],
  };
  for (const field of WORKSPACE_PATCH_FIELDS) for (const value of workspaceValues[field]) {
    test(`workspace.patch changes only ${field} (${JSON.stringify(value)}) and updated_at`, () => {
      const before = { ...workspace() };
      apply(command('workspace.patch', { id: 'ws', [field]: value }));
      const expectedValue = field === 'settings' ? JSON.stringify({ ...JSON.parse(String(before.settings)), ...value as object }) : value;
      assert.deepEqual({ ...workspace() }, { ...before, [field]: expectedValue, updated_at: now });
    });
  }

  const treeValues: Record<typeof TREE_PATCH_FIELDS[number], unknown[]> = {
    name: ['New tree name', null], pinned_at: [204, null], archived_at: [205], root_node_id: ['new-root'],
  };
  for (const field of TREE_PATCH_FIELDS) for (const value of treeValues[field]) {
    test(`tree.patch changes only ${field} (${JSON.stringify(value)})`, () => {
      const before = { ...tree() };
      apply(command('tree.patch', { id: 'tree', [field]: value }));
      assert.deepEqual({ ...tree() }, { ...before, [field]: value });
    });
  }

  test('the six stale-window cases keep both writers changes', () => {
    apply(command('tree.patch', { id: 'tree', archived_at: 300 }));
    apply(root('activity'));
    assert.equal(tree().archived_at, 300);
    apply(command('tree.patch', { id: 'tree', pinned_at: 301 }));
    apply(root('more-activity'));
    assert.equal(tree().pinned_at, 301);
    apply(command('workspace.patch', { id: 'ws', pinned_at: 302 }));
    apply(command('workspace.patch', { id: 'ws', active_tree_id: 'other-tree' }));
    assert.equal(workspace().pinned_at, 302);
    apply(command('workspace.patch', { id: 'ws', folders: '[{"path":"/added"}]', cwd: '/added' }));
    apply(command('workspace.patch', { id: 'ws', active_tree_id: 'tree' }));
    assert.equal(workspace().folders, '[{"path":"/added"}]');
    assert.equal(workspace().cwd, '/added');
    apply(command('workspace.patch', { id: 'ws', settings: { aiGlobalContext: false } }));
    apply(command('workspace.patch', { id: 'ws', active_tree_id: 'other-tree' }));
    assert.equal(JSON.parse(String(workspace().settings)).aiGlobalContext, false);
    apply(command('workspace.patch', { id: 'ws', name: 'Renamed', settings: { instructions: 'Rewritten' } }));
    apply(command('workspace.create', workspaceRow), command('tree.create', { ...treeRow, id: 'new-tree', root_node_id: 'new' }), root('new', 'new-tree'));
    assert.equal(workspace().name, 'Renamed');
    assert.equal(JSON.parse(String(workspace().settings)).instructions, 'Rewritten');
  });

  test('creating existing rows changes nothing and the existing answer is replayed', () => {
    getDb().prepare('UPDATE workspaces SET persistence_version = 1 WHERE id = ?').run('ws');
    const before = [{ ...workspace() }, { ...tree() }];
    const input = { operationId: 'existing', commands: [command('workspace.create', { ...workspaceRow, name: 'Stale' }), command('tree.create', { ...treeRow, name: 'Stale' })] };
    const result = applyWorkspaceCommands('ws', input);
    assert.deepEqual(result, { operationId: 'existing', applied: [], existing: [{ workspaceId: 'ws' }, { treeId: 'tree' }] });
    assert.deepEqual([{ ...workspace() }, { ...tree() }], before);
    apply(command('workspace.patch', { id: 'ws', name: 'Later' }));
    assert.deepEqual(applyWorkspaceCommands('ws', input), result);
    assert.equal(workspace().name, 'Later');
  });

  test('missing patches are skipped while later writes commit, and their answer is replayed', () => {
    const input = { operationId: 'missing', commands: [command('tree.patch', { id: 'gone', pinned_at: 1 }), command('workspace.patch', { id: 'ws', name: 'Saved' })] };
    const result = applyWorkspaceCommands('ws', input);
    assert.deepEqual(result.skipped, [{ treeId: 'gone' }]);
    assert.deepEqual(result.applied, [{ type: 'workspace.patch', id: 'ws' }]);
    assert.equal(workspace().name, 'Saved');
    assert.deepEqual(applyWorkspaceCommands('ws', input), result);
    assert.deepEqual(applyWorkspaceCommands('missing-ws', { operationId: 'missing-workspace', commands: [command('workspace.patch', { id: 'missing-ws', name: 'Gone' })] }), {
      operationId: 'missing-workspace', applied: [], skipped: [{ workspaceId: 'missing-ws' }],
    });
  });

  test('purged workspaces refuse creates and patches without reviving their trees', () => {
    getDb().prepare('UPDATE workspaces SET purged_at = ? WHERE id = ?').run(400, 'ws');
    const before = [{ ...workspace() }, { ...tree() }];
    const result = apply(command('workspace.create', workspaceRow), command('workspace.patch', { id: 'ws', name: 'Revived' }),
      command('tree.create', treeRow), command('tree.patch', { id: 'tree', name: 'Revived' }));
    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.skipped, [{ workspaceId: 'ws' }, { workspaceId: 'ws' }, { treeId: 'tree' }, { treeId: 'tree' }]);
    assert.deepEqual([{ ...workspace() }, { ...tree() }], before);
  });

  test('cross-workspace tree writes and workspace ids refuse the whole batch', () => {
    applyWorkspaceCommands('foreign', { operationId: 'foreign', commands: [command('workspace.upsert', { id: 'foreign', name: 'Foreign' }),
      command('tree.upsert', { id: 'foreign-tree', workspace_id: 'foreign', root_node_id: 'foreign-root' }),
      command('node.upsert', { id: 'foreign-root', workspace_id: 'foreign', tree_id: 'foreign-tree' })] });
    for (const type of ['tree.create', 'tree.patch']) {
      assert.throws(() => apply(command('workspace.patch', { id: 'ws', name: 'Should roll back' }), command(type, type === 'tree.create'
        ? { ...treeRow, id: 'foreign-tree' } : { id: 'foreign-tree', name: 'Foreign write' })),
      (err: unknown) => err instanceof DomainError && err.code === 'entity_workspace_mismatch');
      assert.equal(workspace().name, 'Original');
    }
    for (const type of ['workspace.create', 'workspace.patch']) {
      assert.throws(() => apply(command(type, { id: 'foreign', name: 'Wrong' })), (err: unknown) => err instanceof DomainError && err.code === 'workspace_id_mismatch');
    }
    assert.throws(() => apply(command('workspace.patch', { id: 'ws', active_tree_id: 'foreign-tree' })),
      (err: unknown) => err instanceof DomainError && err.code === 'active_tree_workspace_mismatch');
  });

  const invalidFields = [
    ['workspace.patch', { surprise: 1 }], ['workspace.patch', { name: '  ' }], ['workspace.patch', { name: null }],
    ['workspace.patch', { cwd: 1 }], ['workspace.patch', { folders: [] }], ['workspace.patch', { active_tree_id: false }],
    ['workspace.patch', { pinned_at: '1' }], ['workspace.patch', { archived_at: NaN }], ['workspace.patch', { deleted_at: Infinity }],
    ['workspace.patch', { settings: null }], ['workspace.patch', { settings: [] }],
    ['workspace.patch', { settings: { system: 'override' } }], ['workspace.patch', { settings: { instructions: 1 } }],
    ['workspace.patch', { settings: { aiGlobalContext: true } }],
    ['tree.patch', { surprise: 1 }], ['tree.patch', { name: false }], ['tree.patch', { archived_at: '1' }],
    ['tree.patch', { pinned_at: NaN }], ['tree.patch', { root_node_id: null }], ['tree.patch', { last_active_at: 300 }],
  ] as const;
  for (const [type, fields] of invalidFields) test(`refuses invalid ${type} ${JSON.stringify(fields)}`, () => {
    const before = [{ ...workspace() }, { ...tree() }];
    assert.throws(() => apply(command(type, { id: type === 'tree.patch' ? 'tree' : 'ws', ...fields })),
      (err: unknown) => err instanceof DomainError && err.kind === 'invalid_argument' && err.code !== 'unsupported_workspace_command');
    assert.deepEqual([{ ...workspace() }, { ...tree() }], before);
  });

  test('settings merge by key, retain system and unknown keys, and normalize cleared instructions', () => {
    apply(command('workspace.patch', { id: 'ws', settings: { instructions: '', aiGlobalContext: false } }));
    assert.deepEqual(JSON.parse(String(workspace().settings)), { system: 'assistant', unknown: 7, aiGlobalContext: false });
    apply(command('workspace.patch', { id: 'ws', settings: { aiGlobalContext: null } }));
    assert.deepEqual(JSON.parse(String(workspace().settings)), { system: 'assistant', unknown: 7 });
    getDb().prepare('UPDATE workspaces SET settings = ? WHERE id = ?').run('{"instructions":"only"}', 'ws');
    apply(command('workspace.patch', { id: 'ws', settings: { instructions: null } }));
    assert.equal(workspace().settings, null);
  });

  test('unarchiving raises activity once and never lowers a future activity timestamp', () => {
    const input = { operationId: 'unarchive', commands: [command('tree.patch', { id: 'tree', archived_at: null })] };
    const result = applyWorkspaceCommands('ws', input);
    assert.equal(tree().last_active_at, now);
    mock.method(Date, 'now', () => now + 500);
    assert.deepEqual(applyWorkspaceCommands('ws', input), result);
    assert.equal(tree().last_active_at, now);
    apply(command('tree.patch', { id: 'tree', archived_at: null }));
    assert.equal(tree().last_active_at, now);
    getDb().prepare('UPDATE trees SET archived_at = 1, last_active_at = ? WHERE id = ?').run(now + 1_000, 'tree');
    apply(command('tree.patch', { id: 'tree', archived_at: null }));
    assert.equal(tree().last_active_at, now + 1_000);
  });

  test('create workspace + tree + root is one complete batch, with idempotent replay', () => {
    const input = { operationId: 'new-workspace', commands: [command('workspace.create', { ...workspaceRow, id: 'new-ws', active_tree_id: 'new-tree' }),
      command('tree.create', { ...treeRow, id: 'new-tree', workspace_id: 'new-ws', root_node_id: 'created-root' }),
      command('node.upsert', { id: 'created-root', workspace_id: 'new-ws', tree_id: 'new-tree' })] };
    const result = applyWorkspaceCommands('new-ws', input);
    assert.equal(result.applied.length, 3);
    assert.deepEqual(applyWorkspaceCommands('new-ws', input), result);
    const ws = getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get('new-ws')!;
    assert.equal(ws.active_tree_id, 'new-tree');
    assert.equal(JSON.parse(String(ws.settings)).system, undefined);
    assert.equal(getDb().prepare('SELECT root_node_id FROM trees WHERE id = ?').get('new-tree')!.root_node_id, 'created-root');
  });

  test('create and root patches validate the final root and roll back invalid roots', () => {
    for (const cmd of [command('tree.create', { ...treeRow, id: 'invalid-tree', root_node_id: 'absent' }), command('tree.patch', { id: 'tree', root_node_id: 'other-root' })]) {
      assert.throws(() => apply(cmd), (err: unknown) => err instanceof DomainError && err.code === 'tree_root_mismatch');
    }
    assert.equal(tree().root_node_id, 'root');
    assert.equal(getDb().prepare('SELECT id FROM trees WHERE id = ?').get('invalid-tree'), undefined);
  });

  test('all new commands enforce the cloud workspace owner, including receipt replay', () => {
    process.env.MICHI_CLOUD = '1';
    getDb().prepare('UPDATE workspaces SET owner_user_id = ? WHERE id = ?').run('owner', 'ws');
    const commands = [command('workspace.create', workspaceRow), command('workspace.patch', { id: 'ws', name: 'Owned' }),
      command('tree.create', treeRow), command('tree.patch', { id: 'tree', pinned_at: 999 })];
    for (const [i, cmd] of commands.entries()) {
      const input = { operationId: `owned-${i}`, commands: [cmd], ownerUserId: 'owner' };
      applyWorkspaceCommands('ws', input);
      assert.throws(() => applyWorkspaceCommands('ws', { ...input, ownerUserId: 'stranger' }),
        (err: unknown) => err instanceof DomainError && err.code === 'workspace_not_found');
    }
    applyWorkspaceCommands('owned-new', { operationId: 'owned-new', ownerUserId: 'owner', commands: [command('workspace.create', { id: 'owned-new', name: 'New' })] });
    assert.equal(getDb().prepare('SELECT owner_user_id FROM workspaces WHERE id = ?').get('owned-new')!.owner_user_id, 'owner');
  });

  test('legacy upserts still replace supplied fields', () => {
    apply(command('workspace.upsert', { ...workspaceRow, name: 'Legacy', cwd: '/legacy' }), command('tree.upsert', { ...treeRow, name: 'Legacy tree', pinned_at: null }));
    assert.equal(workspace().name, 'Legacy');
    assert.equal(workspace().cwd, '/legacy');
    assert.equal(tree().name, 'Legacy tree');
    assert.equal(tree().pinned_at, null);
  });

  test('capabilities advertise v2 and the route accepts and validates new commands', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', setupPersistenceRoutes());
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      const capabilities = await (await fetch(`${base}/persistence/capabilities`)).json() as Record<string, unknown>;
      assert.equal(capabilities.workspaceWrites, 'v2');
      assert.equal(capabilities.maxCommandsPerBatch, 500);
      const post = (commands: WorkspaceCommand[]) => fetch(`${base}/workspaces/ws/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId: `http-${++operation}`, commands }) });
      const accepted = await post([command('workspace.patch', { id: 'ws', name: 'Through route' }), command('tree.patch', { id: 'gone', name: null })]);
      assert.equal(accepted.status, 200);
      assert.deepEqual((await accepted.json() as { skipped: unknown }).skipped, [{ treeId: 'gone' }]);
      const rejected = await post([command('tree.patch', { id: 'tree', unknown: 1 })]);
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json() as { commandType: string }).commandType, 'tree.patch');
      const tooMany = await post(Array.from({ length: 501 }, () => command('workspace.patch', { id: 'ws', name: 'Too many' })));
      assert.equal(tooMany.status, 400);
      assert.equal((await tooMany.json() as { code: string }).code, 'too_many_commands');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
