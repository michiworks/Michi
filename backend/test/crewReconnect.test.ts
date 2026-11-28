import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { crewRoutes } from '../src/routes/crew';

const APP = 'michi-crew-runtime';
const saved = { KIROCREW_HOME: process.env.KIROCREW_HOME, CREW_GATEWAY_URL: process.env.CREW_GATEWAY_URL, MICHI_CLOUD: process.env.MICHI_CLOUD };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

async function listen(server: http.Server): Promise<string> {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A Kiro Crew 0.13 home with Michi's App enabled before 0.13, and a Gateway that records the owner's enable. */
async function crew() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-crew-reconnect-'));
  cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'apps', APP);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ enabled: true }));
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ version: '0.6.1' }));
  fs.mkdirSync(path.join(home, 'member-records', 'app-secrets'), { recursive: true });
  const calls: string[] = [];
  const baseUrl = await listen(http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url?.split('?')[0]}`);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/token/local?ttl=2m' && req.headers['x-local-secret'] === 'local') return res.end(JSON.stringify({ token: 'owner' }));
    if (req.url === `/api/apps/${APP}/enable?token=owner`) {
      fs.mkdirSync(path.join(home, 'host-exec-grants'), { recursive: true });
      fs.writeFileSync(path.join(home, 'host-exec-grants', APP), '');
      return res.end(JSON.stringify({ ok: true }));
    }
    res.statusCode = 403; res.end(JSON.stringify({ error: 'refused' }));
  }));
  fs.mkdirSync(path.join(home, 'run'));
  fs.writeFileSync(path.join(home, 'run', `gateway-${new URL(baseUrl).port}-127.0.0.1.secret`), 'local');
  process.env.KIROCREW_HOME = home;
  process.env.CREW_GATEWAY_URL = baseUrl;
  return { calls };
}

async function michi(): Promise<string> {
  const app = express(); app.use(express.json()); app.use('/api', crewRoutes());
  return listen(http.createServer(app));
}

test('Reconnect records the owner enable Kiro Crew 0.13 asks for, and status clears', async () => {
  const gateway = await crew();
  const base = await michi();
  assert.equal(((await (await fetch(`${base}/api/crew/status`)).json()) as { reconnectRequired: boolean }).reconnectRequired, true);
  const res = await fetch(`${base}/api/crew/reconnect`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { status: { reconnectRequired: boolean } }).status.reconnectRequired, false);
  assert.deepEqual(gateway.calls, ['GET /api/token/local', `POST /api/apps/${APP}/enable`]);
});

test('Reconnect reports a refusal and is not offered to cloud users, who are not the Gateway owner', async () => {
  const gateway = await crew();
  fs.writeFileSync(path.join(process.env.KIROCREW_HOME!, 'run', `gateway-${new URL(process.env.CREW_GATEWAY_URL!).port}-127.0.0.1.secret`), 'stale');
  const base = await michi();
  const refused = await fetch(`${base}/api/crew/reconnect`, { method: 'POST' });
  assert.equal(refused.status, 502);
  assert.match(((await refused.json()) as { error: string }).error, /HTTP 403/);

  process.env.MICHI_CLOUD = '1';
  const before = gateway.calls.length;
  const cloud = await fetch(`${base}/api/crew/reconnect`, { method: 'POST' });
  assert.notEqual(cloud.status, 200);
  assert.equal(gateway.calls.length, before, 'nothing reaches the Gateway');
});
