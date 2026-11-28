import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  type BackendConnectionRecord,
  deleteBackendConnection,
  getBackendConnection,
  listBackendConnections,
  normalizeBackendApiUrl,
  normalizeBackendConnection,
  probeBackendConnection,
  saveBackendConnection,
  setBackendConnectionSyncSettings,
} from '../src/services/backendConnections';
import type { SharedPrefsFile } from 'michi-shared';
import { setupBackendConnectionRoutes } from '../src/routes/backendConnections';
import { setupSettingsSyncRoutes } from '../src/routes/settingsSync';
import { SettingsSyncer } from '../src/services/settingsSyncer';
import { SshTunnelManager } from '../src/services/sshTunnelManager';
import { offerUiTokenToParent } from '../src/services/uiToken';

let tempDir = '';
let originalDataDir: string | undefined;

beforeEach(() => {
  originalDataDir = process.env.MICHI_DATA_DIR;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-connections-'));
  process.env.MICHI_DATA_DIR = tempDir;
});

afterEach(() => {
  if (originalDataDir === undefined) delete process.env.MICHI_DATA_DIR;
  else process.env.MICHI_DATA_DIR = originalDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('backend connection persistence', () => {
  test('normalizes host URLs to an API root', () => {
    assert.equal(normalizeBackendApiUrl('example.com:3000'), 'http://example.com:3000/api');
    assert.equal(normalizeBackendApiUrl('https://example.com/api/'), 'https://example.com/api');
    assert.throws(() => normalizeBackendApiUrl('file:///tmp/server'), /http or https/);
  });

  test('stores tokens but redacts them from summaries', () => {
    const saved = saveBackendConnection({
      name: 'Build box',
      apiUrl: 'https://build.example.com',
      token: 'super-secret-remote-token',
    });
    assert.equal(saved.hasToken, true);
    assert.equal((saved as unknown as Record<string, unknown>).token, undefined);
    assert.equal(listBackendConnections()[0].apiUrl, 'https://build.example.com/api');
    assert.equal(getBackendConnection(saved.id)?.token, 'super-secret-remote-token');
    assert.equal(fs.statSync(path.join(tempDir, 'config.json')).mode & 0o777, 0o600);
    assert.equal(deleteBackendConnection(saved.id), true);
    assert.deepEqual(listBackendConnections(), []);
  });

  test('persists SSH settings while keeping the token server-side', () => {
    const saved = saveBackendConnection({
      name: 'SSH build box',
      transport: 'ssh',
      sshHost: 'build-server-box',
      sshUser: 'builder',
      sshPort: 2222,
      remotePort: 4649,
      token: 'super-secret-remote-token',
    });

    assert.equal(saved.transport, 'ssh');
    assert.equal(saved.sshHost, 'build-server-box');
    assert.equal(saved.hasToken, true);
    assert.equal((saved as unknown as Record<string, unknown>).token, undefined);
    assert.equal(getBackendConnection(saved.id)?.token, 'super-secret-remote-token');
    assert.equal(getBackendConnection(saved.id)?.apiUrl, '');
  });

  test('rejects unsafe SSH targets and invalid ports', () => {
    const base = { name: 'SSH', transport: 'ssh' as const, sshHost: 'build-server-box' };
    assert.throws(() => normalizeBackendConnection({ ...base, sshHost: '-proxy-command' }), /SSH host/);
    assert.throws(() => normalizeBackendConnection({ ...base, sshHost: 'host name' }), /SSH host/);
    assert.throws(() => normalizeBackendConnection({ ...base, sshUser: 'user@host' }), /SSH user/);
    assert.throws(() => normalizeBackendConnection({ ...base, sshPort: 0 }), /SSH port/);
    assert.throws(() => normalizeBackendConnection({ ...base, remotePort: 65536 }), /Remote port/);
  });

  test('Sync settings is off by default, kept by an edit, and switching it is not an edit', () => {
    const saved = saveBackendConnection({ name: 'Dev', apiUrl: 'https://dev.example.com', token: 'remote-token' });
    assert.equal(saved.syncSettings, undefined);
    const on = setBackendConnectionSyncSettings(saved.id, true);
    assert.equal(on?.syncSettings, true);
    assert.equal(on?.updatedAt, saved.updatedAt);
    assert.equal(listBackendConnections()[0].syncSettings, true);
    const edited = saveBackendConnection({ id: saved.id, name: 'Dev desktop', apiUrl: 'https://dev.example.com' });
    assert.equal(edited.syncSettings, true);
    assert.equal(getBackendConnection(saved.id)?.syncSettings, true);
    assert.equal(setBackendConnectionSyncSettings(saved.id, false)?.syncSettings, undefined);
    assert.equal('syncSettings' in getBackendConnection(saved.id)!, false);
    assert.equal(setBackendConnectionSyncSettings('missing', true), null);
  });

  test('treats omitted and explicit default SSH ports as the same target', () => {
    saveBackendConnection({ name: 'First', transport: 'ssh', sshHost: 'build-server-box' });
    assert.throws(() => saveBackendConnection({
      name: 'Duplicate',
      transport: 'ssh',
      sshHost: 'build-server-box',
      sshPort: 22,
      remotePort: 3000,
    }), /already exists/);
  });
});

class StaticTunnelManager extends SshTunnelManager {
  readonly resolved: BackendConnectionRecord[] = [];

  constructor(private readonly targetApiUrl: string) {
    super();
  }

  override async apiUrl(connection: BackendConnectionRecord): Promise<string> {
    this.resolved.push(connection);
    return this.targetApiUrl;
  }
}

test('backend connection routes reject unapproved localhost origins', async () => {
  const gateway = express();
  gateway.use(express.json());
  gateway.use('/api', setupBackendConnectionRoutes());
  const server = http.createServer(gateway);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/backend-connections`, {
      headers: { origin: 'http://localhost:9999' },
    });
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('probe and streaming proxy authenticate to a Michi backend', async () => {
  const remote = express();
  remote.use(express.json());
  remote.use((req, res, next) => {
    if (req.headers.authorization !== 'Bearer remote-secret-token') {
      return res.status(401).json({ error: 'bad token' });
    }
    next();
  });
  remote.get('/api/health', (_req, res) => res.json({ status: 'healthy', service: 'michi-backend', serverId: 'remote-1' }));
  let echoVia: unknown;
  remote.get('/api/echo', (req, res) => {
    echoVia = req.headers['x-michi-via'];
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('event: chunk\ndata: {"text":"hello"}\n\n');
    res.end();
  });
  const remoteServer = http.createServer(remote);
  await new Promise<void>((resolve) => remoteServer.listen(0, '127.0.0.1', resolve));
  const remoteAddress = remoteServer.address();
  assert.ok(remoteAddress && typeof remoteAddress === 'object');
  const apiUrl = `http://127.0.0.1:${remoteAddress.port}`;

  try {
    const bad = await probeBackendConnection({ apiUrl, token: 'wrong' });
    assert.equal(bad.ok, false);
    const good = await probeBackendConnection({ apiUrl, token: 'remote-secret-token' });
    assert.deepEqual(good, { ok: true, apiUrl: `${apiUrl}/api`, serverId: 'remote-1' });

    const saved = saveBackendConnection({ name: 'Remote', apiUrl, token: 'remote-secret-token' });
    const gateway = express();
    gateway.use(express.json());
    gateway.use('/api', setupBackendConnectionRoutes());
    const gatewayServer = http.createServer(gateway);
    await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
    const gatewayAddress = gatewayServer.address();
    assert.ok(gatewayAddress && typeof gatewayAddress === 'object');
    try {
      // The proxy labels the hop for the remote's access log. A phone stays a
      // phone there (the label only takes access away); any other value does not pass.
      const proxied = (via?: string) => fetch(`http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy/echo`,
        via ? { headers: { 'x-michi-via': via } } : {});
      const response = await proxied('phone');
      assert.equal(response.status, 200);
      assert.match(await response.text(), /event: chunk/);
      assert.equal(echoVia, 'phone');
      for (const via of [undefined, 'desktop', 'local']) {
        await (await proxied(via)).text();
        assert.equal(echoVia, 'desktop-proxy');
      }
    } finally {
      await new Promise<void>((resolve, reject) => gatewayServer.close((err) => err ? reject(err) : resolve()));
    }
  } finally {
    await new Promise<void>((resolve, reject) => remoteServer.close((err) => err ? reject(err) : resolve()));
  }
});

test('the proxy forwards the request headers Michi\'s renderer sends', async (t) => {
  let received: http.IncomingHttpHeaders = {};
  const remote = http.createServer((req, res) => {
    received = req.headers;
    req.resume();
    req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
  });
  await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => remote.close(() => resolve())));
  const remoteAddress = remote.address();
  assert.ok(remoteAddress && typeof remoteAddress === 'object');
  const saved = saveBackendConnection({ name: 'Remote', apiUrl: `http://127.0.0.1:${remoteAddress.port}`, token: 'remote-secret-token' });
  const gateway = express();
  gateway.use(express.json());
  gateway.use('/api', setupBackendConnectionRoutes());
  const gatewayServer = http.createServer(gateway);
  await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => gatewayServer.close(() => resolve())));
  const gatewayAddress = gatewayServer.address();
  assert.ok(gatewayAddress && typeof gatewayAddress === 'object');

  const response = await fetch(`http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy/agent-runs/run-1/continue-as-branch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-michi-window-id': 'window-1', 'x-idempotency-key': 'operation-1' },
    body: '{}',
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  assert.equal(received['x-michi-window-id'], 'window-1');
  assert.equal(received['x-idempotency-key'], 'operation-1', 'a retry after a lost reply replays the remote\'s receipt');
  assert.equal(received.authorization, 'Bearer remote-secret-token');

  // The UI token stays on this desktop, and nothing says the request is its UI's: a remote cannot verify that.
  let token = '';
  offerUiTokenToParent({ send: (message) => { token = (message as { token: string }).token; return true; } });
  await fetch(`http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy/prefs`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-michi-ui-token': token, 'x-michi-ui-proxy': '1' }, body: '{}',
  }).then((reply) => reply.arrayBuffer());
  assert.equal(received['x-michi-ui-token'], undefined);
  assert.equal(received['x-michi-ui-proxy'], undefined);
});

test('streaming proxy aborts upstream even before response headers arrive', async (t) => {
  let markReceived!: () => void;
  let markClosed!: () => void;
  const received = new Promise<void>((resolve) => { markReceived = resolve; });
  const closed = new Promise<void>((resolve) => { markClosed = resolve; });
  const remote = express();
  remote.get('/api/hold', (_req, res) => {
    res.on('close', markClosed);
    markReceived();
  });
  const remoteServer = http.createServer(remote);
  await new Promise<void>((resolve) => remoteServer.listen(0, '127.0.0.1', resolve));
  const remoteAddress = remoteServer.address();
  assert.ok(remoteAddress && typeof remoteAddress === 'object');
  const saved = saveBackendConnection({
    name: 'Pending stream', apiUrl: `http://127.0.0.1:${remoteAddress.port}`,
  });
  const gateway = express();
  gateway.use('/api', setupBackendConnectionRoutes());
  const gatewayServer = http.createServer(gateway);
  await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  const gatewayAddress = gatewayServer.address();
  assert.ok(gatewayAddress && typeof gatewayAddress === 'object');
  t.after(async () => {
    for (const server of [gatewayServer, remoteServer]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  const controller = new AbortController();
  const pending = fetch(`http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy/hold`, {
    signal: controller.signal,
  });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await received;
  controller.abort();
  await rejected;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      closed,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('upstream request stayed open before headers')), 2_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
});

test('queued tunnel startup times out without forwarding or retrying a write', async (t) => {
  let release!: (url: string) => void;
  const tunnel = new SshTunnelManager();
  let attempts = 0;
  tunnel.apiUrl = () => { attempts++; return new Promise(resolve => { release = resolve; }); };
  const saved = saveBackendConnection({ name: 'Queued', apiUrl: 'http://127.0.0.1:31333' });
  const app = express();
  app.use('/api', setupBackendConnectionRoutes({ tunnelManager: tunnel, proxyHeaderTimeoutMs: 50 }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const response = await fetch(`http://127.0.0.1:${address.port}/api/backend-connections/${saved.id}/proxy/message`, { method: 'POST' });
  assert.equal(response.status, 504);
  assert.equal(response.headers.get('x-michi-overload'), 'proxy-timeout');
  assert.equal(attempts, 1);
  release(saved.apiUrl!);
});

test('ordinary reads have capacity while eight remote event feeds remain open', async (t) => {
  const remote = express();
  remote.get('/api/events', (_req, res) => { res.type('text/event-stream'); res.write('data: hello\n\n'); });
  remote.get('/api/health', (_req, res) => { res.json({ status: 'healthy' }); });
  const remoteServer = remote.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => remoteServer.once('listening', resolve));
  const address = remoteServer.address();
  assert.ok(address && typeof address !== 'string');
  const saved = saveBackendConnection({ name: 'Feeds', apiUrl: `http://127.0.0.1:${address.port}` });
  const app = express();
  app.use('/api', setupBackendConnectionRoutes());
  const gateway = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => gateway.once('listening', resolve));
  const gatewayAddress = gateway.address();
  assert.ok(gatewayAddress && typeof gatewayAddress !== 'string');
  const controller = new AbortController();
  t.after(() => { controller.abort(); for (const server of [gateway, remoteServer]) { server.closeAllConnections(); server.close(); } });
  const proxy = `http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy`;
  await Promise.all(Array.from({ length: 8 }, () => fetch(`${proxy}/events`, { signal: controller.signal })));
  const health = await fetch(`${proxy}/health`, { signal: AbortSignal.timeout(2000) });
  assert.equal(health.status, 200);
});

describe('Sync settings switch', () => {
  const HERE: SharedPrefsFile = { version: 1, entries: { uiFont: { value: 'Inter', at: 5, by: 'mac' } } };
  const THEIRS: SharedPrefsFile = { version: 1, entries: { terminalPalette: { value: 'dusk', at: 7, by: 'dev' } } };

  async function listen(app: express.Express, t: { after: (fn: () => void) => void }): Promise<string> {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
  }

  /** A remote Michi behind its bearer token: with the settings-sync routes, or an older one without. */
  async function remoteMichi(t: { after: (fn: () => void) => void }, supported = true) {
    const received: SharedPrefsFile[] = [];
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => req.headers.authorization === 'Bearer remote-secret-token' ? next() : res.status(401).json({ error: 'bad token' }));
    if (supported) app.use('/api', setupSettingsSyncRoutes({
      exportSharedPrefs: () => THEIRS,
      importSharedPrefs: (file) => { received.push(file); return []; },
      applyChangedPrefs: async () => {},
    }));
    return { url: await listen(app, t), received };
  }

  async function desktop(t: { after: (fn: () => void) => void }, withSyncer = true) {
    const events: string[] = [];
    let spawned = 0;
    const syncer = new SettingsSyncer({
      tunnels: new SshTunnelManager({ spawnSsh: () => { spawned += 1; throw new Error('must not spawn'); } }),
      exportSharedPrefs: () => HERE,
      importSharedPrefs: (file, options) => {
        events.push(`import ${file.entries.terminalPalette ? 'theirs' : 'other'}${options?.preferTheirs ? ' preferTheirs' : ''}`);
        return [];
      },
      claimSharedPrefs: () => { events.push('claim'); },
      applyChangedPrefs: async () => {},
      onSharedPrefsChanged: () => () => {},
    });
    const app = express();
    app.use(express.json());
    app.use('/api', setupBackendConnectionRoutes(withSyncer ? { settingsSyncer: syncer } : {}));
    const base = await listen(app, t);
    const toggle = (id: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/api/backend-connections/${id}/settings-sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    return { events, toggle, spawned: () => spawned };
  }

  test('turning on with the remote’s settings takes them, sends this machine’s, and saves the switch; turning off clears it', async (t) => {
    const remote = await remoteMichi(t);
    const { events, toggle } = await desktop(t);
    const saved = saveBackendConnection({ name: 'Dev desktop', apiUrl: remote.url, token: 'remote-secret-token' });
    const on = await toggle(saved.id, { enabled: true, source: 'remote' });
    assert.equal(on.status, 200);
    assert.equal((await on.json() as { connection: { syncSettings?: boolean } }).connection.syncSettings, true);
    assert.deepEqual(events, ['import theirs preferTheirs', 'import theirs', 'import theirs']);
    assert.deepEqual(remote.received, [HERE]);
    assert.equal(getBackendConnection(saved.id)?.syncSettings, true);

    const off = await toggle(saved.id, { enabled: false });
    assert.equal(off.status, 200);
    assert.equal((await off.json() as { connection: { syncSettings?: boolean } }).connection.syncSettings, undefined);
    assert.equal(getBackendConnection(saved.id)?.syncSettings, undefined);
  });

  test('turning on with this machine’s settings claims them before the exchange', async (t) => {
    const remote = await remoteMichi(t);
    const { events, toggle } = await desktop(t);
    const saved = saveBackendConnection({ name: 'Dev desktop', apiUrl: remote.url, token: 'remote-secret-token' });
    assert.equal((await toggle(saved.id, { enabled: true, source: 'this' })).status, 200);
    assert.deepEqual(events, ['claim', 'import theirs', 'import theirs']);
    assert.deepEqual(remote.received, [HERE]);
  });

  test('an unreachable, older or refusing remote leaves the switch off, with a reason to show', async (t) => {
    const older = await remoteMichi(t, false);
    const { events, toggle, spawned } = await desktop(t);
    const ssh = saveBackendConnection({ name: 'Lab box', transport: 'ssh', sshHost: 'lab-box', token: 'remote-secret-token' });
    const notConnected = await toggle(ssh.id, { enabled: true, source: 'this' });
    assert.equal(notConnected.status, 409);
    assert.deepEqual(await notConnected.json(), { error: 'Can’t reach Lab box right now.', code: 'unreachable' });
    assert.equal(spawned(), 0, 'turning sync on does not open SSH');

    // A port nothing listens on any more.
    const closed = http.createServer();
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
    const closedAddress = closed.address();
    assert.ok(closedAddress && typeof closedAddress !== 'string');
    await new Promise<void>(resolve => closed.close(() => resolve()));
    const gone = saveBackendConnection({ name: 'Gone', apiUrl: `http://127.0.0.1:${closedAddress.port}`, token: 'remote-secret-token' });
    const oldMichi = saveBackendConnection({ name: 'Old', apiUrl: older.url, token: 'remote-secret-token' });
    const wrongToken = saveBackendConnection({ name: 'Wrong', apiUrl: `${older.url}/other`, token: 'wrong-token' });
    const unsupported = await toggle(oldMichi.id, { enabled: true, source: 'remote' });
    assert.equal(unsupported.status, 409);
    assert.equal((await unsupported.json() as { code: string }).code, 'unsupported');
    const refused = await toggle(wrongToken.id, { enabled: true, source: 'remote' });
    assert.equal(refused.status, 502);
    assert.equal((await refused.json() as { error: string }).error, 'Couldn’t sync settings with Wrong.');
    assert.equal((await toggle(gone.id, { enabled: true, source: 'this' })).status, 409);
    assert.deepEqual(events, []);
    for (const id of [ssh.id, gone.id, oldMichi.id, wrongToken.id]) assert.equal(getBackendConnection(id)?.syncSettings, undefined);
  });

  test('checks the request, and is only for the local app', async (t) => {
    const { toggle } = await desktop(t);
    const saved = saveBackendConnection({ name: 'Dev desktop', apiUrl: 'http://127.0.0.1:9', token: 'remote-secret-token' });
    assert.equal((await toggle(saved.id, { enabled: true })).status, 400);
    assert.equal((await toggle(saved.id, { enabled: 'yes', source: 'this' })).status, 400);
    assert.equal((await toggle('missing', { enabled: false })).status, 404);
    assert.equal((await toggle(saved.id, { enabled: false }, { origin: 'http://localhost:9999' })).status, 403);
    const elsewhere = await desktop(t, false);
    assert.equal((await elsewhere.toggle(saved.id, { enabled: false })).status, 404);
  });
});

// After the header test: the app holds its UI token from here on, as it does on the backend it forked.
test('the proxy asks for this desktop\'s UI token before a remote route only its UI may call', async (t) => {
  const reached: string[] = [];
  const remote = http.createServer((req, res) => {
    reached.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
  });
  await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => remote.close(() => resolve())));
  const remoteAddress = remote.address();
  assert.ok(remoteAddress && typeof remoteAddress === 'object');
  const saved = saveBackendConnection({ name: 'Remote', apiUrl: `http://127.0.0.1:${remoteAddress.port}`, token: 'remote-secret-token' });
  const gateway = express();
  gateway.use(express.json());
  gateway.use('/api', setupBackendConnectionRoutes());
  const gatewayServer = http.createServer(gateway);
  await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => gatewayServer.close(() => resolve())));
  const gatewayAddress = gatewayServer.address();
  assert.ok(gatewayAddress && typeof gatewayAddress === 'object');
  let token = '';
  offerUiTokenToParent({ send: (message) => { token = (message as { token: string }).token; return true; } });
  const proxy = `http://127.0.0.1:${gatewayAddress.port}/api/backend-connections/${saved.id}/proxy`;
  const call = (method: string, path: string, headers: Record<string, string> = {}) => fetch(`${proxy}/${path}`, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: '{}' }),
  }).then(async (reply) => ({ status: reply.status, body: await reply.json() as { error?: string } }));

  // An agent's request, with no token: refused here, so the remote's bearer token is never added to it.
  for (const [method, path] of [
    ['POST', 'profile-bundle/export'], ['POST', 'profile-bundle/import'], ['GET', 'profile-bundle/anything'],
    ['PUT', 'delegation-policies/user'], ['DELETE', 'delegation-policies/workspace/ws-1'],
    ['PUT', 'delegation-policies/run-aws-profiles'], ['POST', 'delegation-policy-drafts/d-1/confirm'],
    ['POST', 'workflows/save'], ['POST', 'workflows/trust'], ['DELETE', 'workflows/trust/t-1'],
  ]) {
    assert.deepEqual(await call(method, path), { status: 403, body: { error: 'ui_token_required', message: 'Only the Michi app can make this change' } }, `${method} ${path}`);
    assert.equal((await call(method, path, { 'x-michi-ui-token': 'guessed' })).status, 403);
  }
  assert.deepEqual(reached, []);
  // Reads, and routes the remote does not keep to its UI, pass as before; the UI's own calls pass with its token.
  assert.equal((await call('GET', 'delegation-policies/user')).status, 200);
  assert.equal((await call('GET', 'workflows')).status, 200);
  assert.equal((await call('POST', 'profile-bundle/preview', { 'x-michi-ui-token': token })).status, 200);
  assert.equal((await call('PUT', 'delegation-policies/user', { 'x-michi-ui-token': token })).status, 200);
  assert.deepEqual(reached, ['GET /api/delegation-policies/user', 'GET /api/workflows', 'POST /api/profile-bundle/preview', 'PUT /api/delegation-policies/user']);
});
