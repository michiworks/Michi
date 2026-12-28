import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { setupPageMaintenanceRoutes } from '../src/routes/pageMaintenance';
import { closeDb, getDb, initDb } from '../src/services/db';
import { ScheduledJobScheduler } from '../src/services/scheduledJobs/scheduler';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import type { MaintenanceWorkspaceResponse } from 'michi-shared';

let server: http.Server | null = null;

afterEach(async () => {
  if (!server) return;
  const open = server;
  server = null;
  await new Promise<void>((resolve) => { open.close(() => resolve()); open.closeAllConnections(); });
});

async function listen(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/api', setupPageMaintenanceRoutes({ scheduler: null }));
  // A router mounted after it, as server.ts mounts backup, search and the Meta agent routes.
  app.get('/api/version', (_req, res) => { res.json({ ok: true }); });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

test('without scheduled jobs the maintenance routes answer 503 and leave every other route alone', async () => {
  const base = await listen();
  for (const [method, path] of [
    ['GET', '/api/workspaces/ws/maintenance'],
    ['PATCH', '/api/workspaces/ws/maintenance'],
    ['POST', '/api/workspaces/ws/maintenance/run'],
    ['PATCH', '/api/workspaces/ws/spaces/sp/maintenance'],
  ] as const) {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    assert.equal(response.status, 503, `${method} ${path}`);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'scheduler_unavailable');
  }
  const other = await fetch(`${base}/api/version`);
  assert.equal(other.status, 200);
  assert.deepEqual(await other.json(), { ok: true });
});

test('the maintenance routes keep revision-checked workspace instructions', async () => {
  const previous = process.env.MICHI_DATA_DIR;
  const priorCloud = process.env.MICHI_CLOUD;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-maintenance-instructions-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  const scheduler = new ScheduledJobScheduler({
    repository: new ScheduledJobsRepository(), events: new ScheduledJobEventBus(),
    workspaceExists: () => true, runtimeExists: () => true,
    executor: { start: async () => { throw new Error('No execution expected'); } },
  });
  try {
    getDb().prepare('INSERT INTO workspaces(id,name,created_at,updated_at) VALUES(?,?,?,?)').run('ws', 'Workspace', 1, 1);
    const app = express();
    app.use(express.json());
    app.use('/api', setupPageMaintenanceRoutes({ scheduler, clock: () => 10 }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server!.once('listening', resolve));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/workspaces/ws/maintenance`;
    const save = (expectedRevision: number, text: string) => fetch(`${base}/instructions`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision, text }),
    });
    const saved = await save(0, '  Track Sev-2 only.  ');
    assert.equal(saved.status, 200);
    const body = await saved.json() as MaintenanceWorkspaceResponse;
    assert.deepEqual(body.instructions, { text: 'Track Sev-2 only.', revision: 1, updatedAt: 10 });
    assert.deepEqual(body.watches, [], 'an older renderer shows the instructions editor only beside a watches list');
    assert.equal((await save(0, 'stale')).status, 409);
    const cleared = await save(1, '  ');
    assert.equal(cleared.status, 200);
    assert.deepEqual((await cleared.json() as MaintenanceWorkspaceResponse).instructions,
      { text: '', revision: 2, updatedAt: 10 });
  } finally {
    await scheduler.stop();
    closeDb();
    if (previous === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = previous;
    if (priorCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = priorCloud;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
