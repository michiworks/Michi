import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { FileRuntimeCatalogCache } from 'michi-runtime/internal/core/runtimeModelCache';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import type { AgentRuntime } from '../src/agents/types';
import { registerRuntime } from '../src/agents/registry';
import { setupAgentRoutes } from '../src/routes/agent';

test('a non-provider runtime ignores legacy provider caches when reading model capabilities', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-catalog-route-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cache = new FileRuntimeCatalogCache(directory);
  const id = 'catalog-plain-test';
  const old = [{ id: 'sol', label: 'Sol' }];
  const models = [{ ...old[0], serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }];
  cache.save(id, models);
  cache.saveCatalog(id, { models: old, providers: [] }, 'google');
  const runtime: AgentRuntime = {
    id, label: 'Plain runtime', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { modes: false, permissions: false, models: true, providerModels: false,
      reasoning: false, supportedReasoningLevels: [], apiKeys: false, warmSessions: false,
      saveContext: false, spawnBranches: false, nativeResume: false },
    async warm() {}, async releaseSession() {}, async shutdown() {},
    async newSession() { throw new Error('Catalog reads must not start a conversation'); },
    async listModels(options) {
      assert.equal(options?.provider, undefined);
      return models;
    },
  };
  registerRuntime(runtime);
  const app = express();
  app.use('/api', setupAgentRoutes({ catalogCache: cache }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/runtime-catalog`;
  const response = await fetch(`${url}?runtime=${id}&provider=google`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { models: unknown }).models, models);
  assert.deepEqual(cache.loadCatalog(id, 'google')?.models, old);

  cache.saveCatalog(id, { models: old, providers: [] });
  const refreshed = await fetch(`${url}?runtime=${id}&provider=google&refresh=1`);
  assert.deepEqual((await refreshed.json() as { models: unknown }).models, models);
  assert.deepEqual(cache.loadCatalog(id)?.models, models);
});
