import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { setupMichiRoutes } from '../src/routes/michi';
import type { ChatManager } from '../src/services/chatManager';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { closeDb, initDb } from '../src/services/db';
import * as config from '../src/services/agentConfig';
import * as registry from '../src/agents/registry';

const originalEnv = { ...process.env };
let directory: string;
let server: Server;
let base: string;
const kiroCatalog = { availableModes: [{ id: 'vibe', name: 'Vibe' }], defaultModeId: 'vibe' };

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-modes-runtime-'));
  process.env.MICHI_DATA_DIR = directory;
  delete process.env.MICHI_CLOUD;
  closeDb(); initDb(); clearAllSessions();
  const kiro = { id: 'kiro', capabilities: { modes: true } };
  const claude = {
    id: 'claude', capabilities: { modes: true },
    listModes: async () => [{ id: 'plan', label: 'Plan', description: 'Plan first' }, { id: 'default' }],
  };
  const pi = { id: 'pi', capabilities: { modes: false }, listModes: async () => [{ id: 'never', label: 'Never' }] };
  const runtimes: Record<string, unknown> = { kiro, claude, pi };
  const agentConfig = config.getAgentConfig();
  mock.method(config, 'getAgentConfig', () => ({ ...agentConfig, runtime: 'kiro' }));
  mock.method(registry, 'getRuntime', (id: string) => runtimes[id]);
  const manager = { getRuntime: () => kiro, getModeCatalog: async () => kiroCatalog } as unknown as ChatManager;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { user: { id: 'alice' } }); next(); });
  app.use('/api', setupMichiRoutes(manager));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  clearAllSessions(); closeDb(); mock.restoreAll();
  if (originalEnv.MICHI_DATA_DIR === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = originalEnv.MICHI_DATA_DIR;
  fs.rmSync(directory, { recursive: true, force: true });
});

const modes = async (query = '') => (await fetch(`${base}/modes${query}`)).json();

test('without runtimeId the configured runtime answers and nothing is echoed', async () => {
  assert.deepEqual(await modes(), kiroCatalog);
});

test('the configured runtime asked by id answers from the manager and echoes the id', async () => {
  assert.deepEqual(await modes('?runtimeId=kiro'), { ...kiroCatalog, runtimeId: 'kiro' });
});

test("another runtime's catalog is its own while a different runtime is the default", async () => {
  assert.deepEqual(await modes('?runtimeId=claude'), {
    availableModes: [{ id: 'plan', name: 'Plan', description: 'Plan first' }, { id: 'default', name: 'default' }],
    defaultModeId: null, runtimeId: 'claude',
  });
});

test('a runtime without modes, and an unknown one, list none and still echo the id', async () => {
  assert.deepEqual(await modes('?runtimeId=pi'), { availableModes: [], defaultModeId: null, runtimeId: 'pi' });
  assert.deepEqual(await modes('?runtimeId=nope'), { availableModes: [], defaultModeId: null, runtimeId: 'nope' });
});
