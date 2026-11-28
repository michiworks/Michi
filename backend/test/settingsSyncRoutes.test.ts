import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { SERVER_PREF_KEYS, type ServerPrefKey, type SharedPrefsFile } from 'michi-shared';
import { setupSettingsSyncRoutes } from '../src/routes/settingsSync';
import { createRemoteAccessMiddleware } from '../src/services/remoteAccess';

const HERE: SharedPrefsFile = { version: 1, entries: { uiFont: { value: 'Inter', at: 5, by: 'mac' } } };
const THEIRS: SharedPrefsFile = { version: 1, entries: { terminalPalette: { value: 'dusk', at: 7, by: 'dev' } } };

async function serve(app: express.Express, t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}/api/settings-sync`;
}

function gateway(options: { remoteAccess?: boolean } = {}) {
  const calls: string[] = [];
  const app = express();
  app.use(express.json());
  if (options.remoteAccess) app.use('/api', createRemoteAccessMiddleware());
  app.use('/api', setupSettingsSyncRoutes({
    exportSharedPrefs: () => { calls.push('export'); return HERE; },
    importSharedPrefs: (file) => { calls.push(`import ${Object.keys(file.entries).join(',')}`); return Object.keys(file.entries) as ServerPrefKey[]; },
    applyChangedPrefs: async (keys) => { calls.push(`apply ${keys.join(',')}`); },
  }));
  return { app, calls };
}

const put = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(url, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

const saved = { cloud: process.env.MICHI_CLOUD, access: process.env.MICHI_REMOTE_ACCESS, token: process.env.MICHI_REMOTE_TOKEN };
afterEach(() => {
  for (const [name, value] of [['MICHI_CLOUD', saved.cloud], ['MICHI_REMOTE_ACCESS', saved.access], ['MICHI_REMOTE_TOKEN', saved.token]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('settings sync routes', () => {
  test('GET returns this machine’s file, uncached', async (t) => {
    const { app, calls } = gateway();
    const url = await serve(app, t);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), HERE);
    assert.deepEqual(calls, ['export']);
  });

  test('PUT merges the file here, applies what changed and returns this machine’s merged file', async (t) => {
    const { app, calls } = gateway();
    const url = await serve(app, t);
    const response = await put(url, THEIRS);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), HERE);
    assert.deepEqual(calls, ['import terminalPalette', 'apply terminalPalette', 'export']);
  });

  test('PUT refuses what is not a settings file, or one with more entries than there are prefs', async (t) => {
    const { app, calls } = gateway();
    const url = await serve(app, t);
    for (const body of [
      {}, { version: 2, entries: {} }, { version: 1, entries: [] },
      { version: 1, entries: { uiFont: { value: 'Inter', at: -1, by: 'mac' } } },
      { version: 1, entries: { uiFont: { at: 1, by: 'mac' } } },
    ]) assert.equal((await put(url, body)).status, 400, JSON.stringify(body));
    const entries = Object.fromEntries(Array.from({ length: SERVER_PREF_KEYS.length + 1 }, (_, i) => [`pref${i}`, { value: i, at: 1, by: 'dev' }]));
    assert.equal((await put(url, { version: 1, entries })).status, 400);
    const atLimit = Object.fromEntries(SERVER_PREF_KEYS.map((key) => [key, { value: null, at: 1, by: 'dev' }]));
    assert.equal((await put(url, { version: 1, entries: atLimit })).status, 200);
    assert.equal(calls.filter((call) => call.startsWith('import')).length, 1);
  });

  test('refuses a phone (403) and cloud mode (404)', async (t) => {
    const { app, calls } = gateway();
    const url = await serve(app, t);
    assert.equal((await fetch(url, { headers: { 'x-michi-via': 'phone' } })).status, 403);
    assert.equal((await put(url, THEIRS, { 'x-michi-via': 'phone' })).status, 403);
    assert.equal((await fetch(url, { headers: { 'x-michi-via': 'desktop-proxy' } })).status, 200);
    process.env.MICHI_CLOUD = '1';
    assert.equal((await fetch(url)).status, 404);
    assert.equal((await put(url, THEIRS)).status, 404);
    assert.deepEqual(calls, ['export']);
  });

  test('on a remote-access backend, only a request with its bearer token reaches them', async (t) => {
    process.env.MICHI_REMOTE_ACCESS = '1';
    process.env.MICHI_REMOTE_TOKEN = 'remote-access-token-0123456789';
    const { app, calls } = gateway({ remoteAccess: true });
    const url = await serve(app, t);
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer wrong-token-0123456789' } })).status, 401);
    assert.equal((await put(url, THEIRS)).status, 401);
    assert.deepEqual(calls, []);
    const authorized = { authorization: 'Bearer remote-access-token-0123456789' };
    assert.equal((await fetch(url, { headers: authorized })).status, 200);
    assert.equal((await put(url, THEIRS, authorized)).status, 200);
  });
});
