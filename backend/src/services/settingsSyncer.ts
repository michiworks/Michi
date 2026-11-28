/**
 * Settings sync over this machine's saved connections (docs/features/settings-sync.md).
 * For each connection with Sync settings on, this backend, which holds the
 * connection, carries the shared prefs both ways: it reads the other
 * machine's file and merges it here, then sends this machine's and merges
 * what comes back. It exchanges when the connection's tunnel connects, once
 * at start for connections already reachable, a second after a person
 * changed a shared pref here, and every two minutes while connected. It only uses a tunnel that is already open:
 * syncing never opens SSH.
 */
import {
  isSharedPrefsFile,
  SERVER_PREF_KEYS,
  SETTINGS_SYNC_PATH,
  type ServerPrefKey,
  type SharedPrefsFile,
} from 'michi-shared';
import { VIA_HEADER } from './accessLog';
import {
  type BackendConnectionRecord,
  type BackendConnectionSummary,
  getBackendConnection,
  listBackendConnections,
  setBackendConnectionSyncSettings,
} from './backendConnections';
import { log } from './logger';
import { readSettingsPrefs } from './prefsConfig';
import { applyChangedPrefs } from './prefsApply';
import { claimSharedPrefs, exportSharedPrefs, importSharedPrefs, onSharedPrefsChanged, type ImportSharedPrefsOptions } from './prefsSync';
import { sshTunnelManager, type SshTunnelManager } from './sshTunnelManager';

export const SETTINGS_SYNC_DEBOUNCE_MS = 1_000;
/** While a connection stays up, how often it exchanges anyway: a change made on the other machine (its phone, its agents) reaches this one without a reconnect. */
export const SETTINGS_SYNC_INTERVAL_MS = 120_000;
export const SETTINGS_SYNC_TIMEOUT_MS = 10_000;

/** A SharedPrefsFile small enough to take: at most one entry per server pref. */
export function isAcceptableSharedPrefsFile(body: unknown): body is SharedPrefsFile {
  return isSharedPrefsFile(body) && Object.keys(body.entries).length <= SERVER_PREF_KEYS.length;
}

/** How a call to the other machine failed: an older Michi without the route, no answer in time, or anything else. */
export type SettingsSyncFailure = 'unsupported' | 'unreachable' | 'failed';

export class SettingsSyncRemoteError extends Error {
  constructor(readonly kind: SettingsSyncFailure, message: string) {
    super(message);
    this.name = 'SettingsSyncRemoteError';
  }
}

/** The other machine's settings-sync routes (routes/settingsSync.ts), at its API URL with its connection's token. */
export interface SettingsSyncRemote {
  read(apiUrl: string, token: string, signal: AbortSignal): Promise<SharedPrefsFile>;
  merge(apiUrl: string, token: string, file: SharedPrefsFile, signal: AbortSignal): Promise<SharedPrefsFile>;
}

/** The remote over HTTP, each call bounded by `timeoutMs`. A 404 or 405 is an older Michi. */
export function httpSettingsSyncRemote(options: { fetch?: typeof fetch; timeoutMs?: number } = {}): SettingsSyncRemote {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? SETTINGS_SYNC_TIMEOUT_MS;
  const call = async (apiUrl: string, token: string, signal: AbortSignal, file?: SharedPrefsFile): Promise<SharedPrefsFile> => {
    // Labels the hop for the remote's access log, as the connection proxy does.
    const headers: Record<string, string> = { Accept: 'application/json', [VIA_HEADER]: 'desktop-proxy' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (file) headers['Content-Type'] = 'application/json';
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}${SETTINGS_SYNC_PATH}`, {
        method: file ? 'PUT' : 'GET', headers, body: file ? JSON.stringify(file) : undefined, redirect: 'manual', signal: bounded,
      });
    } catch (error) {
      throw new SettingsSyncRemoteError('unreachable', (error as Error).name === 'TimeoutError' ? 'timed out' : 'no answer');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404 || response.status === 405) throw new SettingsSyncRemoteError('unsupported', `HTTP ${response.status}`);
      throw new SettingsSyncRemoteError('failed', `HTTP ${response.status}`);
    }
    const body = await response.json().catch(() => null) as unknown;
    if (!isAcceptableSharedPrefsFile(body)) throw new SettingsSyncRemoteError('failed', 'the answer is not a settings file');
    return body;
  };
  return {
    read: (apiUrl, token, signal) => call(apiUrl, token, signal),
    merge: (apiUrl, token, file, signal) => call(apiUrl, token, signal, file),
  };
}

export type SettingsSyncSource = 'this' | 'remote';

/** Why Sync settings could not be turned on; its message is for the person. */
export class SettingsSyncError extends Error {
  constructor(readonly code: 'not_found' | SettingsSyncFailure, message: string) {
    super(message);
    this.name = 'SettingsSyncError';
  }
}

type Timer = unknown;

export interface SettingsSyncerDeps {
  connections: () => BackendConnectionSummary[];
  connection: (id: string) => BackendConnectionRecord | null;
  setSyncSettings: (id: string, enabled: boolean) => BackendConnectionSummary | null;
  /** Read-only: a tunnel's URL only while connected, and when one connects. Never apiUrl(), which opens one. */
  tunnels: Pick<SshTunnelManager, 'connectedApiUrl' | 'onConnected'>;
  remote: SettingsSyncRemote;
  exportSharedPrefs: () => SharedPrefsFile;
  importSharedPrefs: (file: SharedPrefsFile, options?: ImportSharedPrefsOptions) => ServerPrefKey[];
  claimSharedPrefs: () => void;
  applyChangedPrefs: (keys: readonly ServerPrefKey[]) => Promise<void>;
  onSharedPrefsChanged: (listener: (keys: ServerPrefKey[]) => void) => () => void;
  debounceMs: number;
  /** 0: no periodic exchange. */
  intervalMs: number;
  setTimeout: (run: () => void, ms: number) => Timer;
  clearTimeout: (timer: Timer) => void;
  /** Names the connection id only, never its host or token. */
  logger: Pick<typeof log, 'info' | 'warn'>;
}

export class SettingsSyncer {
  private readonly d: SettingsSyncerDeps;
  /** Per connection, the end of what runs for it: one exchange at a time. */
  private readonly lanes = new Map<string, Promise<void>>();
  /** Connections with an exchange waiting to start; another trigger joins it. */
  private readonly queued = new Set<string>();
  /** Connections whose Michi has no settings sync, skipped until they connect again. */
  private readonly unsupported = new Set<string>();
  private readonly abort = new AbortController();
  private debounce: Timer | undefined;
  private periodic: Timer | undefined;
  private unsubscribe: Array<() => void> = [];
  private running = false;

  constructor(deps: Partial<SettingsSyncerDeps> = {}) {
    this.d = {
      connections: listBackendConnections,
      connection: getBackendConnection,
      setSyncSettings: setBackendConnectionSyncSettings,
      tunnels: sshTunnelManager,
      remote: httpSettingsSyncRemote(),
      // readSettingsPrefs first: an installation whose prefs are still only in SQLite moves them to config.json.
      exportSharedPrefs: () => { readSettingsPrefs(); return exportSharedPrefs(); },
      importSharedPrefs: (file, options) => { readSettingsPrefs(); return importSharedPrefs(file, options); },
      claimSharedPrefs: () => { readSettingsPrefs(); claimSharedPrefs(); },
      applyChangedPrefs,
      onSharedPrefsChanged,
      debounceMs: SETTINGS_SYNC_DEBOUNCE_MS,
      intervalMs: SETTINGS_SYNC_INTERVAL_MS,
      setTimeout: (run, ms) => { const timer = setTimeout(run, ms); timer.unref?.(); return timer; },
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      logger: log,
      ...deps,
    };
  }

  start(): void {
    if (this.running || this.abort.signal.aborted) return;
    this.running = true;
    this.unsubscribe.push(this.d.onSharedPrefsChanged(() => this.scheduleAll()));
    this.unsubscribe.push(this.d.tunnels.onConnected((id) => {
      this.unsupported.delete(id);
      this.trigger(id);
    }));
    this.triggerAll();
    this.schedulePeriodic();
  }

  private schedulePeriodic(): void {
    if (!this.running || this.d.intervalMs <= 0) return;
    this.periodic = this.d.setTimeout(() => {
      this.periodic = undefined;
      this.triggerAll();
      this.schedulePeriodic();
    }, this.d.intervalMs);
  }

  stop(): void {
    this.running = false;
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    if (this.debounce !== undefined) this.d.clearTimeout(this.debounce);
    this.debounce = undefined;
    if (this.periodic !== undefined) this.d.clearTimeout(this.periodic);
    this.periodic = undefined;
    this.abort.abort();
  }

  /** Resolves once nothing is queued or running for any connection. */
  async idle(): Promise<void> {
    while (this.lanes.size > 0) await Promise.all(this.lanes.values());
  }

  /**
   * Turns Sync settings on once the two machines hold the same settings:
   * `this` makes this machine's win (claimSharedPrefs), `remote` takes the
   * other machine's. Only over a connection already reachable; nothing
   * changes here when the other machine cannot take part.
   */
  enable(id: string, source: SettingsSyncSource): Promise<BackendConnectionSummary> {
    return this.exclusive(id, async () => {
      const connection = this.d.connection(id);
      if (!connection) throw new SettingsSyncError('not_found', 'Connection not found');
      const apiUrl = this.reachableApiUrl(connection);
      if (!apiUrl) throw new SettingsSyncError('unreachable', `Can’t reach ${connection.name} right now.`);
      try {
        // Read first: an older or unreachable machine must not leave this one's settings claimed.
        const theirs = await this.d.remote.read(apiUrl, connection.token, this.abort.signal);
        if (source === 'this') this.d.claimSharedPrefs();
        else await this.importAndApply(theirs, { preferTheirs: true });
        await this.exchange(connection, apiUrl, theirs);
      } catch (error) {
        if (!(error instanceof SettingsSyncRemoteError)) throw error;
        throw new SettingsSyncError(error.kind, error.kind === 'unsupported'
          ? `${connection.name} runs an older Michi. Update it, then try again.`
          : error.kind === 'unreachable' ? `Can’t reach ${connection.name} right now.` : `Couldn’t sync settings with ${connection.name}.`);
      }
      const summary = this.d.setSyncSettings(id, true);
      if (!summary) throw new SettingsSyncError('not_found', 'Connection not found');
      this.unsupported.delete(id);
      return summary;
    });
  }

  disable(id: string): BackendConnectionSummary {
    const summary = this.d.setSyncSettings(id, false);
    if (!summary) throw new SettingsSyncError('not_found', 'Connection not found');
    this.unsupported.delete(id);
    return summary;
  }

  private scheduleAll(): void {
    if (!this.running) return;
    if (this.debounce !== undefined) this.d.clearTimeout(this.debounce);
    this.debounce = this.d.setTimeout(() => {
      this.debounce = undefined;
      this.triggerAll();
    }, this.d.debounceMs);
  }

  private triggerAll(): void {
    let connections: BackendConnectionSummary[];
    try { connections = this.d.connections(); } catch (error) {
      this.d.logger.warn('settings-sync', 'could not read connections', { err: (error as Error).message });
      return;
    }
    for (const connection of connections) if (connection.syncSettings) this.trigger(connection.id);
  }

  private trigger(id: string): void {
    if (!this.running || this.queued.has(id)) return;
    this.queued.add(id);
    void this.exclusive(id, async () => {
      this.queued.delete(id);
      await this.exchangeQuietly(id);
    });
  }

  private exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
    const result = (this.lanes.get(id) ?? Promise.resolve()).then(run);
    const tail = result.then(() => undefined, () => undefined);
    this.lanes.set(id, tail);
    void tail.then(() => { if (this.lanes.get(id) === tail) this.lanes.delete(id); });
    return result;
  }

  /** The connection's API URL when it can be reached without opening anything: a direct URL, or a connected tunnel. */
  private reachableApiUrl(connection: BackendConnectionRecord): string | null {
    return connection.transport === 'ssh' ? this.d.tunnels.connectedApiUrl(connection) : connection.apiUrl || null;
  }

  private async exchangeQuietly(id: string): Promise<void> {
    if (!this.running || this.unsupported.has(id)) return;
    let connection: BackendConnectionRecord | null;
    try { connection = this.d.connection(id); } catch (error) {
      this.d.logger.warn('settings-sync', 'could not read the connection', { connectionId: id, err: (error as Error).message });
      return;
    }
    if (!connection?.syncSettings) return;
    // Disconnected: its next connect exchanges.
    const apiUrl = this.reachableApiUrl(connection);
    if (!apiUrl) return;
    try {
      const changed = await this.exchange(connection, apiUrl);
      this.d.logger.info('settings-sync', 'exchanged', { connectionId: id, changedHere: changed.length });
    } catch (error) {
      if (this.abort.signal.aborted) return;
      if (error instanceof SettingsSyncRemoteError && error.kind === 'unsupported') {
        this.unsupported.add(id);
        this.d.logger.info('settings-sync', 'remote Michi has no settings sync; skipped until it connects again', { connectionId: id });
        return;
      }
      this.d.logger.warn('settings-sync', 'exchange failed; retried on the next change or connect', { connectionId: id, err: (error as Error).message });
    }
  }

  /** Reads the other machine's file (or takes `theirs`, just read), merges it here, sends this machine's and merges the answer. */
  private async exchange(connection: BackendConnectionRecord, apiUrl: string, theirs?: SharedPrefsFile): Promise<ServerPrefKey[]> {
    const signal = this.abort.signal;
    const remote = theirs ?? await this.d.remote.read(apiUrl, connection.token, signal);
    signal.throwIfAborted();
    const pulled = await this.importAndApply(remote);
    const merged = await this.d.remote.merge(apiUrl, connection.token, this.d.exportSharedPrefs(), signal);
    signal.throwIfAborted();
    const returned = await this.importAndApply(merged);
    return [...new Set([...pulled, ...returned])];
  }

  private async importAndApply(file: SharedPrefsFile, options?: ImportSharedPrefsOptions): Promise<ServerPrefKey[]> {
    const keys = this.d.importSharedPrefs(file, options);
    if (keys.length > 0) await this.d.applyChangedPrefs(keys);
    return keys;
  }
}
