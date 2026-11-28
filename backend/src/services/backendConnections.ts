import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isMichiBackendHealth } from 'michi-shared';
import { getMichiConnectionConfigPath } from './configPaths';
import { readJsonConfig, updateJsonConfig } from './jsonConfigStore';

const CONFIG_PATH = getMichiConnectionConfigPath;

export type BackendConnectionTransport = 'direct' | 'ssh';

export interface BackendConnectionRecord {
  id: string;
  name: string;
  transport: BackendConnectionTransport;
  apiUrl: string;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number;
  remotePort?: number;
  token: string;
  /** Settings › Machines › Sync settings: this machine and that one share their settings (services/settingsSyncer.ts). Off when absent. */
  syncSettings?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface BackendConnectionSummary {
  id: string;
  name: string;
  transport: BackendConnectionTransport;
  apiUrl: string;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number;
  remotePort?: number;
  tunnelStatus?: 'disconnected' | 'connecting' | 'connected' | 'error';
  tunnelError?: string;
  hasToken: boolean;
  syncSettings?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface BackendConnectionInput {
  id?: string;
  name: string;
  transport?: BackendConnectionTransport;
  apiUrl?: string;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number | null;
  remotePort?: number | null;
  token?: string;
}

interface MichiConfigFile {
  backendConnections?: unknown;
  [key: string]: unknown;
}

function readConfig(): MichiConfigFile {
  return readJsonConfig(CONFIG_PATH()) ?? {};
}

function parseRecord(value: unknown): BackendConnectionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const transport: BackendConnectionTransport = row.transport === 'ssh' ? 'ssh' : 'direct';
  if (
    typeof row.id !== 'string'
    || typeof row.name !== 'string'
    || typeof row.apiUrl !== 'string'
    || typeof row.token !== 'string'
  ) return null;
  if (transport === 'ssh' && typeof row.sshHost !== 'string') return null;
  return {
    id: row.id,
    name: row.name,
    transport,
    apiUrl: row.apiUrl,
    sshHost: transport === 'ssh' ? row.sshHost as string : undefined,
    sshUser: typeof row.sshUser === 'string' ? row.sshUser : undefined,
    sshPort: typeof row.sshPort === 'number' ? row.sshPort : undefined,
    remotePort: typeof row.remotePort === 'number' ? row.remotePort : transport === 'ssh' ? 3000 : undefined,
    token: row.token,
    ...(row.syncSettings === true ? { syncSettings: true } : {}),
    createdAt: typeof row.createdAt === 'number' ? row.createdAt : Date.now(),
    updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : Date.now(),
  };
}

function readRecords(config: MichiConfigFile = readConfig()): BackendConnectionRecord[] {
  const raw = config.backendConnections;
  return Array.isArray(raw) ? raw.flatMap((value) => {
    const parsed = parseRecord(value);
    return parsed ? [parsed] : [];
  }) : [];
}

function summary(record: BackendConnectionRecord): BackendConnectionSummary {
  return {
    id: record.id,
    name: record.name,
    transport: record.transport,
    apiUrl: record.apiUrl,
    sshHost: record.sshHost,
    sshUser: record.sshUser,
    sshPort: record.sshPort,
    remotePort: record.remotePort,
    hasToken: record.token.length > 0,
    ...(record.syncSettings ? { syncSettings: true } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function normalizeBackendApiUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error('Backend URL is required');
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    throw new Error('Backend URL is invalid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Backend URL must use http or https');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Backend URL must not contain credentials, a query, or a fragment');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!pathname || pathname === '/') pathname = '/api';
  else if (!pathname.endsWith('/api')) pathname = `${pathname}/api`;
  url.pathname = pathname;
  return url.toString().replace(/\/$/, '');
}

function normalizeSshHost(raw: string): string {
  const host = raw.trim();
  if (!host) throw new Error('SSH host is required');
  if (host.length > 255) throw new Error('SSH host is too long');
  if (host.startsWith('-') || /\s/.test(host) || host.includes('@')) {
    throw new Error('SSH host must be a hostname or SSH config alias');
  }
  return host;
}

function normalizeSshUser(raw: string | undefined): string | undefined {
  const user = raw?.trim();
  if (!user) return undefined;
  if (user.length > 128 || user.startsWith('-') || /[\s@]/.test(user)) {
    throw new Error('SSH user is invalid');
  }
  return user;
}

function normalizePort(value: number | null | undefined, fallback: number, label: string): number {
  const port = value == null ? fallback : value;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label} must be between 1 and 65535`);
  }
  return port;
}

export function normalizeBackendConnection(
  input: BackendConnectionInput,
  existing?: BackendConnectionRecord,
): BackendConnectionRecord {
  const name = input.name.trim();
  if (!name) throw new Error('Connection name is required');
  if (name.length > 80) throw new Error('Connection name must be 80 characters or fewer');
  const transport = input.transport ?? existing?.transport ?? 'direct';
  const now = Date.now();
  const token = input.token === undefined || (existing && input.token.trim() === '')
    ? existing?.token ?? ''
    : input.token.trim();
  // An edit keeps the machine's sync switch; only its own route changes it.
  const syncSettings = existing?.syncSettings ? { syncSettings: true } : {};

  if (transport === 'ssh') {
    return {
      id: existing?.id ?? input.id ?? `remote-${randomUUID()}`,
      name,
      transport,
      apiUrl: '',
      sshHost: normalizeSshHost(input.sshHost ?? existing?.sshHost ?? ''),
      sshUser: normalizeSshUser(input.sshUser === undefined ? existing?.sshUser : input.sshUser),
      sshPort: input.sshPort === null
        ? undefined
        : input.sshPort === undefined
          ? existing?.sshPort
          : normalizePort(input.sshPort, 22, 'SSH port'),
      remotePort: normalizePort(input.remotePort, existing?.remotePort ?? 3000, 'Remote port'),
      token,
      ...syncSettings,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  }

  return {
    id: existing?.id ?? input.id ?? `remote-${randomUUID()}`,
    name,
    transport,
    apiUrl: normalizeBackendApiUrl(input.apiUrl ?? existing?.apiUrl ?? ''),
    token,
    ...syncSettings,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

let proxyRecords: { path: string; stamp: string; records: BackendConnectionRecord[] } | undefined;

/** Config also has writers outside this process. Its atomic replacement (or a permission change)
 * invalidates the cached records; stat runs off the request thread. */
export async function getProxyBackendConnection(id: string): Promise<BackendConnectionRecord | null> {
  const path = CONFIG_PATH();
  let stamp: string;
  try {
    const info = await stat(path, { bigint: true });
    stamp = `${info.dev}/${info.ino}/${info.ctimeNs}/${info.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!proxyRecords || proxyRecords.path !== path || proxyRecords.stamp !== stamp) {
    proxyRecords = { path, stamp, records: readRecords(readJsonConfig(path) ?? {}) };
  }
  return proxyRecords.records.find(record => record.id === id) ?? null;
}

export function listBackendConnections(): BackendConnectionSummary[] {
  return readRecords().map(summary);
}

export function getBackendConnection(id: string): BackendConnectionRecord | null {
  return readRecords().find((record) => record.id === id) ?? null;
}

export function saveBackendConnection(input: BackendConnectionInput): BackendConnectionSummary {
  let result!: BackendConnectionSummary;
  updateJsonConfig(CONFIG_PATH(), (config) => {
    const records = readRecords(config);
    const existing = input.id ? records.find((record) => record.id === input.id) : undefined;
    if (input.id && !existing) throw new Error('Connection not found');
    const record = normalizeBackendConnection(input, existing);
    const duplicate = records.find((candidate) => (
      candidate.id !== existing?.id
      && candidate.transport === record.transport
      && (record.transport === 'direct'
        ? candidate.apiUrl === record.apiUrl
        : candidate.sshHost === record.sshHost
          && candidate.sshUser === record.sshUser
          && (candidate.sshPort ?? 22) === (record.sshPort ?? 22)
          && (candidate.remotePort ?? 3000) === (record.remotePort ?? 3000))
    ));
    if (duplicate) throw new Error('A connection for this backend already exists');
    const nextRecords = existing
      ? records.map((candidate) => candidate.id === existing.id ? record : candidate)
      : [...records, record];
    result = summary(record);
    return { ...config, backendConnections: nextRecords };
  });
  proxyRecords = undefined;
  return result;
}

/**
 * Turns Sync settings on or off for a saved connection; null when there is
 * none. Not an edit of its target: updatedAt, which stamps cached remote
 * copies, stays.
 */
export function setBackendConnectionSyncSettings(id: string, enabled: boolean): BackendConnectionSummary | null {
  let result: BackendConnectionSummary | null = null;
  updateJsonConfig(CONFIG_PATH(), (config) => {
    const records = readRecords(config);
    const existing = records.find((record) => record.id === id);
    if (!existing) return config;
    const record: BackendConnectionRecord = { ...existing };
    if (enabled) record.syncSettings = true;
    else delete record.syncSettings;
    result = summary(record);
    return { ...config, backendConnections: records.map((candidate) => candidate.id === id ? record : candidate) };
  });
  proxyRecords = undefined;
  return result;
}

export function deleteBackendConnection(id: string): boolean {
  let removed = false;
  updateJsonConfig(CONFIG_PATH(), (config) => {
    const records = readRecords(config);
    const next = records.filter((record) => record.id !== id);
    removed = next.length !== records.length;
    return { ...config, backendConnections: next };
  });
  proxyRecords = undefined;
  return removed;
}

export async function probeBackendConnection(input: {
  apiUrl: string;
  token?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onDiagnostic?: (message: string) => void;
}): Promise<{ ok: true; apiUrl: string; serverId?: string } | { ok: false; apiUrl?: string; error: string; reachable?: boolean; httpStatus?: number }> {
  let apiUrl: string;
  try {
    apiUrl = normalizeBackendApiUrl(input.apiUrl);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 8_000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = input.token?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${apiUrl}/health`, { headers,
      signal: input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal });
    input.onDiagnostic?.('GET ' + apiUrl + '/health → HTTP ' + response.status);
    const body = await response.json().catch(() => null) as unknown;
    if (!response.ok) {
      const error = (body as { error?: unknown } | null)?.error;
      const detail = typeof error === 'string' ? `: ${error}` : '';
      return { ok: false, apiUrl, reachable: true, httpStatus: response.status, error: `Backend returned ${response.status}${detail}` };
    }
    if (!isMichiBackendHealth(body)) {
      return { ok: false, apiUrl, reachable: true, httpStatus: response.status, error: 'The server did not identify itself as a Michi backend' };
    }
    return {
      ok: true,
      apiUrl,
      serverId: typeof body.serverId === 'string' ? body.serverId : undefined,
    };
  } catch (err) {
    input.onDiagnostic?.(err instanceof Error ? (err.stack ?? err.message) + (err.cause ? '\nCause: ' + String(err.cause) : '') : String(err));
    const message = (err as Error).name === 'AbortError'
      ? 'Connection timed out'
      : (err as Error).message || 'Connection failed';
    return { ok: false, apiUrl, error: message };
  } finally {
    clearTimeout(timer);
  }
}
