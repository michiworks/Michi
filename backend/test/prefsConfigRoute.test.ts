import { isolatedConfigDir } from './isolatedConfigDir';
import { afterEach, beforeEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { SERVER_PREF_KEYS } from 'michi-shared';
import { setupPersistenceRoutes } from '../src/routes/persistence';
import { closeDb } from '../src/services/db';
import { agentConfigEvents, getAgentConfig, updateAgentConfig, updateAgentModelForRuntime } from '../src/services/agentConfig';
import { offerUiTokenToParent } from '../src/services/uiToken';

/** The UI token, as the Michi app gets it over the fork channel. */
function uiToken(): string {
  let token = '';
  offerUiTokenToParent({ send: (message) => { token = (message as { token: string }).token; return true; } });
  return token;
}

const configPath = path.join(isolatedConfigDir, 'config.json');
let dataDir: string;
let originalDataDir: string | undefined;
let originalCloud: string | undefined;
let originalAuth: string | undefined;
let originalRemote: string | undefined;
let server: ReturnType<express.Express['listen']>;
let base: string;
beforeEach(async () => {
  originalDataDir = process.env.MICHI_DATA_DIR; originalCloud = process.env.MICHI_CLOUD; originalAuth = process.env.MICHI_REQUIRE_AUTH;
  originalRemote = process.env.MICHI_REMOTE_ACCESS;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-prefs-route-'));
  process.env.MICHI_DATA_DIR = dataDir; delete process.env.MICHI_CLOUD; delete process.env.MICHI_REQUIRE_AUTH;
  closeDb();
  fs.writeFileSync(configPath, JSON.stringify({ agent: { runtime: 'kiro' }, unrelated: { kept: true }, prefs: { uiFont: 'Inter' } }));
  const app = express(); app.use(express.json());
  // A stand-in for server.ts's remote-access bearer check.
  app.use((req, res, next) => { if (req.headers['x-test-bearer'] === 'ok') res.locals.remoteAccessAuthenticated = true; next(); });
  app.use('/api', setupPersistenceRoutes());
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(async () => {
  mock.restoreAll();
  server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); closeDb();
  for (const [key, value] of Object.entries({ MICHI_DATA_DIR: originalDataDir, MICHI_CLOUD: originalCloud, MICHI_REQUIRE_AUTH: originalAuth, MICHI_REMOTE_ACCESS: originalRemote })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// Runs first: until uiToken() offers the token, as the app's fork would, this is a backend no app forked.
test('a backend no app forked turns Workflows on and off from what it lets in; a remote one from its bearer token (accepted limit)', async () => {
  const put = (body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(`${base}/prefs`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const saved = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).prefs as Record<string, unknown>;
  // The background service, or a backend started from a terminal.
  assert.equal((await put({ enableAgentRuns: true })).status, 200);
  assert.equal(saved().enableAgentRuns, true);
  // A remote machine: its own UI through the phone gateway, or the desktop proxy, sends the bearer token.
  process.env.MICHI_REMOTE_ACCESS = '1';
  assert.equal((await put({ enableAgentRuns: false })).status, 403);
  assert.equal((await put({ enableAgentRuns: false }, { 'x-test-bearer': 'ok' })).status, 200);
  assert.equal(saved().enableAgentRuns, false);
});

test('prefs HTTP keeps the Settings prefs a new browser starts from and drops this browser\'s own', async () => {
  // Trash retention decides what the trash sweep deletes for good.
  const settings = { trashTTLDays: 0, homeRecommendations: false, paneWidthMode: 'fixed', focusDim: 8, sidebarDensity: 'compact', showSidebarTimestamps: true };
  const local = { sidebarExpanded: { workspaces: { a: true } }, workspaceOrder: ['ws-1'], terminalSidebarWidth: 300, globalPermissions: true, reduceMotion: true, singlePageMode: true };
  const put = await fetch(`${base}/prefs`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...settings, ...local }) });
  assert.equal(put.status, 200);
  const { prefs } = await (await fetch(`${base}/prefs`)).json() as { prefs: Record<string, unknown> };
  assert.deepEqual(Object.fromEntries(Object.keys(settings).map((key) => [key, prefs[key]])), settings);
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')).prefs, { uiFont: 'Inter', ...settings });

  // Every key of the shared list, and nothing else (the UI-only ones with the UI token).
  const every = Object.fromEntries(SERVER_PREF_KEYS.map((key) => [key, `saved-${key}`]));
  await fetch(`${base}/prefs`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-michi-ui-token': uiToken() }, body: JSON.stringify({ ...every, ...local }) });
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')).prefs, every);
});

test('on the backend the app forked, only its UI token turns Workflows on or off; an unchanged value and every other pref save as before', async () => {
  const put = (body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(`${base}/prefs`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const saved = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).prefs as Record<string, unknown>;
  const token = uiToken();
  const refused = await put({ enableAgentRuns: true, uiFont: 'Geist' }, { origin: base.replace(/\/api$/, '') });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: 'ui_token_required', message: 'Only the Michi app can make this change' });
  assert.deepEqual(saved(), { uiFont: 'Inter' }, 'nothing of a refused write is kept');
  assert.equal((await put({ enableAgentRuns: false, uiFont: 'Geist' })).status, 200, 'the value it has already');
  assert.equal((await put({ enableAgentRuns: true }, { 'x-test-bearer': 'ok' })).status, 403, 'the bearer token counts for nothing here');
  assert.equal((await put({ enableAgentRuns: true }, { 'x-michi-ui-token': token })).status, 200);
  assert.equal(saved().enableAgentRuns, true);
  assert.equal((await put({ enableAgentRuns: false })).status, 403, 'nor off');
  assert.equal((await put({ enableAgentRuns: true, uiFont: 'Inter' })).status, 200);
});

test('a UI-only pref that is an object counts as unchanged when its value is, whatever object carries it', async () => {
  const put = (body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(`${base}/prefs`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  assert.equal((await put({ keybindings: {}, uiFont: 'Geist' })).status, 200, 'the default, sent by any window');
  assert.equal((await put({ keybindings: { 'nav.map': 'Mod+G' } })).status, 403);
  assert.equal((await put({ keybindings: { 'nav.map': 'Mod+G' } }, { 'x-michi-ui-token': uiToken() })).status, 200);
  assert.equal((await put({ keybindings: { 'nav.map': 'Mod+G' }, uiFont: 'Inter' })).status, 200, 'the value it has already');
});

test('prefs HTTP refuses corrupt read and write without replacing the file', async () => {
  const corrupt = '{"unrelated":'; fs.writeFileSync(configPath, corrupt);
  for (const method of ['GET', 'PUT']) {
    const result = await fetch(`${base}/prefs`, { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'PUT' ? { body: JSON.stringify({ uiFont: 'Mono' }) } : {}) });
    assert.equal(result.status, 500); assert.equal((await result.json() as any).ok, undefined);
    assert.equal(fs.readFileSync(configPath, 'utf8'), corrupt);
  }
});

test('prefs HTTP rename failure reports 500 and retains original namespaces', async () => {
  const before = fs.readFileSync(configPath, 'utf8'); const rename = fs.renameSync;
  mock.method(fs, 'renameSync', ((source: any, target: any) => { if (target === configPath) throw new Error('disk write failed'); return rename(source, target); }) as typeof rename);
  const result = await fetch(`${base}/prefs`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uiFont: 'Mono' }) });
  assert.equal(result.status, 500); assert.equal((await result.json() as any).ok, undefined);
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(isolatedConfigDir), ['config.json']);
});

test('agent model persistence failure retains in-memory config and emits no model change', () => {
  updateAgentConfig({ modelByRuntime: { claude: 'before' } });
  const before = getAgentConfig(); const beforeDisk = fs.readFileSync(configPath, 'utf8'); let emitted = false;
  const listener = () => { emitted = true; }; agentConfigEvents.on('model_changed', listener);
  const rename = fs.renameSync;
  mock.method(fs, 'renameSync', ((source: any, target: any) => { if (target === configPath) throw new Error('rename failed'); return rename(source, target); }) as typeof rename);
  try {
    assert.throws(() => updateAgentModelForRuntime('claude', 'after'));
    assert.equal(getAgentConfig(), before); assert.equal(emitted, false);
    assert.equal(fs.readFileSync(configPath, 'utf8'), beforeDisk);
  } finally { agentConfigEvents.off('model_changed', listener); }
});

test('a PrefsWrite writes edits, an automatic resend only over its base, a seed only where nothing is held, and a whole text only over the one it was made from', async () => {
  const put = async (body: Record<string, unknown>) => {
    const res = await fetch(`${base}/prefs`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const saved = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).prefs as Record<string, unknown>;

  assert.deepEqual((await put({ seeds: { uiFont: 'Mono', focusDim: 8 } })).body, { ok: true, applied: ['focusDim'], conflicts: { uiFont: 'Inter' } });
  // The user's edit stands over a base another window replaced; the resend does not.
  assert.deepEqual((await put({ edits: { uiFont: 'Mono' }, auto: { focusDim: 12 }, base: { uiFont: 'Geist', focusDim: 20 } })).body,
    { ok: true, applied: ['uiFont'], conflicts: { focusDim: 8 } });
  assert.deepEqual((await put({ auto: { focusDim: 12 }, base: { focusDim: 8 } })).body, { ok: true, applied: ['focusDim'], conflicts: {} });
  assert.deepEqual(saved(), { uiFont: 'Mono', focusDim: 12 });

  // A resend of a pref nothing has written: its base is the default.
  assert.deepEqual((await put({ auto: { trashTTLDays: 0 }, base: { trashTTLDays: 30 } })).body, { ok: true, applied: ['trashTTLDays'], conflicts: {} });

  assert.deepEqual((await put({ edits: { userInstructions: 'Reply in Chinese.' }, base: { userInstructions: '' } })).body.applied, ['userInstructions']);
  assert.deepEqual((await put({ edits: { userInstructions: 'Be brief.' }, base: { userInstructions: 'Lead with the conclusion.' } })).body,
    { ok: true, applied: [], conflicts: { userInstructions: 'Reply in Chinese.' } });
  assert.equal(saved().userInstructions, 'Reply in Chinese.');
  assert.deepEqual((await put({ edits: { userInstructions: 'Be brief.' }, base: { userInstructions: 'Reply in Chinese.' } })).body.applied, ['userInstructions']);

  // Nothing that changes leaves the file as it was.
  const before = fs.statSync(configPath).ino;
  assert.deepEqual((await put({ edits: { uiFont: 'Mono' }, seeds: { focusDim: 12 }, base: { uiFont: 'Geist' } })).body, { ok: true, applied: ['focusDim', 'uiFont'], conflicts: {} });
  assert.equal(fs.statSync(configPath).ino, before);

  // Pref keys outside SERVER_PREF_KEYS are dropped as before; a UI-only one still needs the app.
  assert.deepEqual((await put({ edits: { sidebarCollapsed: true } })).body, { ok: true, applied: [], conflicts: {} });
  assert.equal((await put({ edits: { enableAgentRuns: true } })).status, 403);
  assert.equal(saved().userInstructions, 'Be brief.');
});
