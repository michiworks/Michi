import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { ServerPrefKey, SharedPrefsFile } from 'michi-shared';
import type { BackendConnectionRecord, BackendConnectionSummary } from '../src/services/backendConnections';
import {
  httpSettingsSyncRemote,
  SettingsSyncError,
  SettingsSyncer,
  SettingsSyncRemoteError,
  type SettingsSyncerDeps,
  type SettingsSyncRemote,
} from '../src/services/settingsSyncer';
import { SshTunnelManager } from '../src/services/sshTunnelManager';

const LOCAL: SharedPrefsFile = { version: 1, entries: { uiFont: { value: 'Inter', at: 5, by: 'mac' } } };
const REMOTE: SharedPrefsFile = { version: 1, entries: { terminalPalette: { value: 'dusk', at: 7, by: 'dev' } } };
const MERGED: SharedPrefsFile = { version: 1, entries: { ...LOCAL.entries, ...REMOTE.entries } };
const fileName = (file: SharedPrefsFile) => file === LOCAL ? 'local' : file === REMOTE ? 'remote' : file === MERGED ? 'merged' : 'other';

function record(overrides: Partial<BackendConnectionRecord> = {}): BackendConnectionRecord {
  return {
    id: 'remote-1', name: 'Dev desktop', transport: 'ssh', apiUrl: '', sshHost: 'dev-box', remotePort: 3000,
    token: 'remote-token', syncSettings: true, createdAt: 1, updatedAt: 1, ...overrides,
  };
}

function summaryOf(connection: BackendConnectionRecord): BackendConnectionSummary {
  return {
    id: connection.id, name: connection.name, transport: connection.transport, apiUrl: connection.apiUrl,
    hasToken: connection.token.length > 0, ...(connection.syncSettings ? { syncSettings: true } : {}),
    createdAt: connection.createdAt, updatedAt: connection.updatedAt,
  };
}

/** setTimeout and clearTimeout on a clock the test advances. */
function fakeTimers() {
  let now = 0;
  let next = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    setTimeout: (run: () => void, ms: number) => { pending.set(++next, { at: now + ms, run }); return next; },
    clearTimeout: (timer: unknown) => { pending.delete(timer as number); },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.run();
      }
    },
    get pending() { return pending.size; },
  };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness(options: {
  records?: BackendConnectionRecord[];
  connected?: Record<string, string>;
  remote?: Partial<SettingsSyncRemote>;
  tunnels?: SettingsSyncerDeps['tunnels'];
  intervalMs?: number;
} = {}) {
  const events: string[] = [];
  const warnings: string[] = [];
  const records = new Map((options.records ?? [record()]).map((connection) => [connection.id, connection]));
  const connected = new Map(Object.entries(options.connected ?? {}));
  const connectedListeners = new Set<(id: string) => void>();
  const prefsListeners = new Set<(keys: ServerPrefKey[]) => void>();
  const timers = fakeTimers();
  const remote: SettingsSyncRemote = {
    read: async (apiUrl, token) => { events.push(`read ${apiUrl} ${token}`); return REMOTE; },
    merge: async (apiUrl, _token, file) => { events.push(`merge ${apiUrl} ${fileName(file)}`); return MERGED; },
    ...options.remote,
  };
  const syncer = new SettingsSyncer({
    connections: () => [...records.values()].map(summaryOf),
    connection: (id) => records.get(id) ?? null,
    setSyncSettings: (id, enabled) => {
      const existing = records.get(id);
      if (!existing) return null;
      const next = { ...existing, syncSettings: enabled || undefined };
      records.set(id, next);
      return summaryOf(next);
    },
    tunnels: options.tunnels ?? {
      connectedApiUrl: (connection) => connected.get(connection.id) ?? null,
      onConnected: (listener) => { connectedListeners.add(listener); return () => { connectedListeners.delete(listener); }; },
    },
    remote,
    exportSharedPrefs: () => { events.push('export'); return LOCAL; },
    importSharedPrefs: (file, importOptions) => {
      events.push(`import ${fileName(file)}${importOptions?.preferTheirs ? ' preferTheirs' : ''}`);
      return file === REMOTE ? ['terminalPalette'] : [];
    },
    claimSharedPrefs: () => { events.push('claim'); },
    applyChangedPrefs: async (keys) => { events.push(`apply ${keys.join(',')}`); },
    onSharedPrefsChanged: (listener) => { prefsListeners.add(listener); return () => { prefsListeners.delete(listener); }; },
    debounceMs: 1000,
    intervalMs: options.intervalMs ?? 0,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    logger: { info: () => {}, warn: (_stage, message) => { warnings.push(message); } },
  });
  return {
    syncer, events, warnings, records, timers,
    connect(id: string, apiUrl: string) {
      connected.set(id, apiUrl);
      for (const listener of connectedListeners) listener(id);
    },
    disconnect(id: string) { connected.delete(id); },
    changePrefs() { for (const listener of prefsListeners) listener(['uiFont']); },
    get listeners() { return connectedListeners.size + prefsListeners.size; },
  };
}

const TUNNEL = 'http://127.0.0.1:41001/api';
const EXCHANGE = [`read ${TUNNEL} remote-token`, 'import remote', 'apply terminalPalette', 'export', `merge ${TUNNEL} local`, 'import merged'];

describe('SettingsSyncer triggers', () => {
  test('exchanges when a synced connection’s tunnel connects: pull and merge here, then push and merge the answer', async () => {
    const h = harness();
    h.syncer.start();
    await h.syncer.idle();
    assert.deepEqual(h.events, [], 'not connected at start: nothing to do');
    h.connect('remote-1', TUNNEL);
    await h.syncer.idle();
    assert.deepEqual(h.events, EXCHANGE);
    h.syncer.stop();
    assert.equal(h.listeners, 0);
  });

  test('exchanges once at start with connections already reachable, and only those that sync', async () => {
    const h = harness({
      records: [record(), record({ id: 'remote-2', syncSettings: undefined }),
        record({ id: 'remote-3', transport: 'direct', apiUrl: 'https://box.example.com/api', sshHost: undefined })],
      connected: { 'remote-1': TUNNEL, 'remote-2': 'http://127.0.0.1:41002/api' },
    });
    h.syncer.start();
    await h.syncer.idle();
    const reads = h.events.filter((event) => event.startsWith('read'));
    assert.deepEqual(reads.sort(), [`read ${TUNNEL} remote-token`, 'read https://box.example.com/api remote-token']);
    h.syncer.stop();
  });

  test('a second after a shared pref changes here, one exchange per synced connection however many changes', async () => {
    const h = harness({ connected: { 'remote-1': TUNNEL } });
    h.syncer.start();
    await h.syncer.idle();
    h.events.length = 0;
    h.changePrefs();
    h.timers.advance(600);
    h.changePrefs();
    h.timers.advance(600);
    h.changePrefs();
    h.timers.advance(999);
    await h.syncer.idle();
    assert.deepEqual(h.events, [], 'waits a second after the last change');
    h.timers.advance(1);
    await h.syncer.idle();
    assert.deepEqual(h.events, EXCHANGE);
    assert.equal(h.timers.pending, 0);
    h.syncer.stop();
  });

  test('while connected, exchanges every interval, and stops with the syncer', async () => {
    const h = harness({ connected: { 'remote-1': TUNNEL }, intervalMs: 120_000 });
    h.syncer.start();
    await h.syncer.idle();
    h.events.length = 0;
    h.timers.advance(119_999);
    await h.syncer.idle();
    assert.deepEqual(h.events, []);
    h.timers.advance(1);
    await h.syncer.idle();
    assert.deepEqual(h.events, EXCHANGE);
    h.events.length = 0;
    h.disconnect('remote-1');
    h.timers.advance(120_000);
    await h.syncer.idle();
    assert.deepEqual(h.events, [], 'disconnected: the tick does nothing');
    assert.equal(h.timers.pending, 1, 'the next tick is still scheduled');
    h.syncer.stop();
    assert.equal(h.timers.pending, 0);
  });

  test('one exchange per connection at a time; triggers during one run a single exchange after it', async () => {
    const gate = deferred();
    let running = 0;
    let most = 0;
    let reads = 0;
    const h = harness({
      connected: { 'remote-1': TUNNEL },
      remote: {
        read: async () => {
          reads += 1;
          most = Math.max(most, ++running);
          if (reads === 1) await gate.promise;
          running -= 1;
          return REMOTE;
        },
      },
    });
    h.syncer.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 1);
    h.connect('remote-1', TUNNEL);
    h.changePrefs();
    h.timers.advance(1000);
    h.connect('remote-1', TUNNEL);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 1, 'no second exchange starts while one runs');
    gate.resolve();
    await h.syncer.idle();
    assert.equal(reads, 2);
    assert.equal(most, 1);
    h.syncer.stop();
  });

  test('an older Michi (404) is skipped until it connects again; other failures retry on the next trigger', async () => {
    let failure: SettingsSyncRemoteError | null = new SettingsSyncRemoteError('unsupported', 'HTTP 404');
    let reads = 0;
    const h = harness({
      connected: { 'remote-1': TUNNEL },
      remote: { read: async () => { reads += 1; if (failure) throw failure; return REMOTE; } },
    });
    h.syncer.start();
    await h.syncer.idle();
    assert.equal(reads, 1);
    h.changePrefs();
    h.timers.advance(1000);
    await h.syncer.idle();
    assert.equal(reads, 1, 'unsupported: no exchange on a change');
    assert.deepEqual(h.warnings, []);

    failure = new SettingsSyncRemoteError('failed', 'HTTP 500');
    h.connect('remote-1', TUNNEL);
    await h.syncer.idle();
    assert.equal(reads, 2, 'connecting again tries it again');
    assert.equal(h.warnings.length, 1);
    failure = null;
    h.changePrefs();
    h.timers.advance(1000);
    await h.syncer.idle();
    assert.equal(reads, 3, 'a failure retries on the next trigger');
    assert.ok(h.events.includes('import merged'));
    h.syncer.stop();
  });

  test('skips disconnected connections, those turned off, and does nothing after stop', async () => {
    const h = harness();
    h.syncer.start();
    h.changePrefs();
    h.timers.advance(1000);
    await h.syncer.idle();
    assert.deepEqual(h.events, []);
    h.records.set('remote-1', record({ syncSettings: undefined }));
    h.connect('remote-1', TUNNEL);
    await h.syncer.idle();
    assert.deepEqual(h.events, [], 'turned off');
    h.records.set('remote-1', record());
    h.syncer.stop();
    h.connect('remote-1', TUNNEL);
    h.changePrefs();
    h.timers.advance(1000);
    await h.syncer.idle();
    assert.deepEqual(h.events, []);
  });

  test('never starts a tunnel: a disconnected SSH connection is left alone on start, change and enable', async () => {
    let spawned = 0;
    const tunnels = new SshTunnelManager({
      spawnSsh: () => { spawned += 1; throw new Error('must not spawn'); },
      allocatePort: async () => { throw new Error('must not allocate'); },
    });
    const h = harness({ tunnels });
    h.syncer.start();
    h.changePrefs();
    h.timers.advance(1000);
    await h.syncer.idle();
    await assert.rejects(h.syncer.enable('remote-1', 'this'), (error: unknown) => error instanceof SettingsSyncError && error.code === 'unreachable');
    assert.equal(spawned, 0);
    assert.equal(tunnels.status('remote-1').phase, 'disconnected');
    assert.deepEqual(h.events, []);
    h.syncer.stop();
  });
});

describe('SettingsSyncer.enable', () => {
  test('this machine’s settings: reads the remote first, claims, then exchanges, then turns sync on', async () => {
    const h = harness({ records: [record({ syncSettings: undefined })], connected: { 'remote-1': TUNNEL } });
    const summary = await h.syncer.enable('remote-1', 'this');
    assert.equal(summary.syncSettings, true);
    assert.equal(h.records.get('remote-1')?.syncSettings, true);
    assert.deepEqual(h.events, [`read ${TUNNEL} remote-token`, 'claim', 'import remote', 'apply terminalPalette', 'export', `merge ${TUNNEL} local`, 'import merged']);
  });

  test('the remote’s settings: takes every value it has, then exchanges, then turns sync on', async () => {
    const h = harness({ records: [record({ syncSettings: undefined })], connected: { 'remote-1': TUNNEL } });
    const summary = await h.syncer.enable('remote-1', 'remote');
    assert.equal(summary.syncSettings, true);
    assert.deepEqual(h.events, [`read ${TUNNEL} remote-token`, 'import remote preferTheirs', 'apply terminalPalette',
      'import remote', 'apply terminalPalette', 'export', `merge ${TUNNEL} local`, 'import merged']);
  });

  test('an unreachable or older remote changes nothing here and leaves sync off', async () => {
    const h = harness({ records: [record({ syncSettings: undefined })] });
    await assert.rejects(h.syncer.enable('remote-1', 'this'),
      (error: unknown) => error instanceof SettingsSyncError && error.code === 'unreachable' && /Dev desktop/.test(error.message));
    assert.deepEqual(h.events, []);

    const older = harness({
      records: [record({ syncSettings: undefined })], connected: { 'remote-1': TUNNEL },
      remote: { read: async () => { throw new SettingsSyncRemoteError('unsupported', 'HTTP 404'); } },
    });
    await assert.rejects(older.syncer.enable('remote-1', 'this'),
      (error: unknown) => error instanceof SettingsSyncError && error.code === 'unsupported');
    assert.deepEqual(older.events, [], 'not claimed');
    assert.equal(older.records.get('remote-1')?.syncSettings, undefined);

    await assert.rejects(h.syncer.enable('missing', 'remote'), (error: unknown) => error instanceof SettingsSyncError && error.code === 'not_found');
  });

  test('a failed push leaves sync off', async () => {
    const h = harness({
      records: [record({ syncSettings: undefined })], connected: { 'remote-1': TUNNEL },
      remote: { merge: async () => { throw new SettingsSyncRemoteError('failed', 'HTTP 401'); } },
    });
    await assert.rejects(h.syncer.enable('remote-1', 'remote'), (error: unknown) => error instanceof SettingsSyncError && error.code === 'failed');
    assert.equal(h.records.get('remote-1')?.syncSettings, undefined);
  });

  test('turning off clears the flag, and a later connect does not exchange', async () => {
    const h = harness();
    h.syncer.start();
    assert.equal(h.syncer.disable('remote-1').syncSettings, undefined);
    h.connect('remote-1', TUNNEL);
    await h.syncer.idle();
    assert.deepEqual(h.events, []);
    assert.throws(() => h.syncer.disable('missing'), (error: unknown) => error instanceof SettingsSyncError && error.code === 'not_found');
    h.syncer.stop();
  });
});

describe('httpSettingsSyncRemote', () => {
  test('sends the connection’s token, reads and merges files, and tells an older Michi from a failure', async (t) => {
    const seen: Array<{ method: string; authorization?: string; via?: unknown; body?: unknown }> = [];
    const app = express();
    app.use(express.json());
    app.get('/new/api/settings-sync', (req, res) => { seen.push({ method: 'GET', authorization: req.headers.authorization, via: req.headers['x-michi-via'] }); res.json(REMOTE); });
    app.put('/new/api/settings-sync', (req, res) => { seen.push({ method: 'PUT', authorization: req.headers.authorization, body: req.body }); res.json(MERGED); });
    app.get('/bad/api/settings-sync', (_req, res) => res.json({ version: 2, entries: {} }));
    app.get('/denied/api/settings-sync', (_req, res) => res.status(401).json({ error: 'invalid remote access token' }));
    app.get('/slow/api/settings-sync', () => { /* never answers */ });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const remote = httpSettingsSyncRemote({ timeoutMs: 200 });
    const signal = new AbortController().signal;

    assert.deepEqual(await remote.read(`${base}/new/api`, 'remote-token', signal), REMOTE);
    assert.deepEqual(await remote.merge(`${base}/new/api`, 'remote-token', LOCAL, signal), MERGED);
    assert.deepEqual(seen, [
      { method: 'GET', authorization: 'Bearer remote-token', via: 'desktop-proxy' },
      { method: 'PUT', authorization: 'Bearer remote-token', body: LOCAL },
    ]);
    const kind = (expected: string) => (error: unknown) => error instanceof SettingsSyncRemoteError && error.kind === expected;
    await assert.rejects(remote.read(`${base}/old/api`, 'remote-token', signal), kind('unsupported'));
    await assert.rejects(remote.read(`${base}/bad/api`, 'remote-token', signal), kind('failed'));
    await assert.rejects(remote.read(`${base}/denied/api`, 'remote-token', signal), kind('failed'));
    await assert.rejects(remote.read(`${base}/slow/api`, 'remote-token', signal), kind('unreachable'));
  });
});
