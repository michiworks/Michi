import { backendFetch } from './backendRequest';
import { OPENAI_COMPATIBLE_PROVIDER_ID, normalizeAgentStatus, normalizeAgentModels, normalizeRuntimeCatalog } from 'michi-shared';
import type {
  AgentStatus, AgentOptionsPatch, AgentModelsResponse, RuntimeCatalogResponse, CustomPiEndpointInput,
} from 'michi-shared';
export type {
  AgentReasoning, RuntimeId, AgentCapabilities, AgentProviderInfo,
  WebSearchProviderInfo, AgentRuntimeOption, AgentStatus, AgentModelInfo,
  AgentOptionsPatch, AgentModelsResponse, RuntimeCatalogResponse,
} from 'michi-shared';
import { connectionRevision, getKnownBackendConnections, activeBackendApiBase, backendApiBase, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendConnectionGeneration } from '../../config/backendConnectionState';
import { connectionIdFromApiUrl } from '../../config/backendIdentity';
import { readCatalogFile, supportsCatalogFiles, writeCatalogFile } from '../runtimeCatalogFiles';
import { createCatalogRequestCache } from '../catalogRequestCache';
import { remoteFirstPainted, whenRemoteFirstPaint } from '../../state/remoteFirstPaint';

/** Resolves at once for local or already-painted connections; otherwise holds until the remote's first paint (bounded). */
function afterRemoteFirstPaint(connectionId: string): Promise<void> | undefined {
  return remoteFirstPainted(connectionId) ? undefined : whenRemoteFirstPaint(connectionId);
}

// === Agent runtime API ===

export interface VerifyProviderKeyResult {
  ok: boolean;
  provider?: string;
  model?: string;
  latencyMs?: number;
  error?: string;
}

// One read per backend serves every caller that asks within a moment: the chat
// store, the key gate and the composer all want the same /agent/status at boot,
// and over a tunnel each duplicate costs a round trip. In-flight reads are shared
// for every backend; a settled answer is reused briefly for remote backends only.
// Anything that changes the status (saving options or a key, the reload event)
// drops both, so a later read is always a real one.
const STATUS_REUSE_MS = 2000;
const statusInflight = new Map<string, Promise<AgentStatus>>();
const statusSettled = new Map<string, { at: number; status: AgentStatus }>();

export function invalidateAgentStatus(): void {
  statusInflight.clear();
  statusSettled.clear();
}

if (typeof window !== 'undefined') window.addEventListener('michi:reload-agent-status', invalidateAgentStatus);

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export async function fetchAgentStatus(connectionId?: string, signal?: AbortSignal): Promise<AgentStatus> {
  const base = connectionId === undefined ? activeBackendApiBase() : backendApiBase(connectionId);
  const remote = connectionIdFromApiUrl(base) !== LOCAL_BACKEND_CONNECTION_ID;
  const settled = remote ? statusSettled.get(base) : undefined;
  if (settled && Date.now() - settled.at < STATUS_REUSE_MS) return settled.status;
  let pending = statusInflight.get(base);
  if (!pending) {
    // The shared read has no caller's signal; each caller leaves it by its own.
    const started: Promise<AgentStatus> = (async () => {
      const res = await backendFetch(`${base}/agent/status`);
      if (!res.ok) throw new Error(`fetchAgentStatus failed: ${res.status}`);
      return normalizeAgentStatus(await res.json());
    })();
    pending = started;
    statusInflight.set(base, started);
    started.then(
      (status) => {
        if (statusInflight.get(base) === started) statusSettled.set(base, { at: Date.now(), status });
      },
      () => {},
    ).finally(() => { if (statusInflight.get(base) === started) statusInflight.delete(base); });
  }
  return abortable(pending, signal);
}

/** The boot read of /agent/status: a remote's waits for its first content to paint. */
export async function fetchAgentStatusAfterFirstPaint(connectionId: string | undefined, signal?: AbortSignal): Promise<AgentStatus> {
  const id = connectionId ?? connectionIdFromApiUrl(activeBackendApiBase());
  const held = afterRemoteFirstPaint(id);
  if (held) await abortable(held, signal);
  return fetchAgentStatus(connectionId, signal);
}

export type ReadyStatus = 'pending' | 'ready' | 'failed';

export interface ReadyResponse {
  status: ReadyStatus;
  error: string | null;
}

export async function fetchReady(): Promise<ReadyResponse> {
  const res = await backendFetch(`${activeBackendApiBase()}/ready`);
  if (!res.ok) throw new Error(`fetchReady failed: ${res.status}`);
  const body = await res.json();
  return {
    status:
      body.status === 'ready' || body.status === 'failed' ? body.status : 'pending',
    error: typeof body.error === 'string' ? body.error : null,
  };
}

export async function saveAgentOptions(
  patch: AgentOptionsPatch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  invalidateAgentStatus();
  const res = await backendFetch(`${activeBackendApiBase()}/agent/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  invalidateAgentStatus();
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

const agentModelsCache = createCatalogRequestCache<AgentModelsResponse>();
const agentModelsKey = (base: string, generation: number, runtime: string, provider?: string) =>
  JSON.stringify([base, generation, runtime, provider ?? '']);

export async function listAgentModels(opts?: { provider?: string; runtime?: string; refresh?: boolean; connectionId?: string }): Promise<AgentModelsResponse> {
  const base = opts?.connectionId === undefined ? activeBackendApiBase() : backendApiBase(opts.connectionId);
  const generation = backendConnectionGeneration(connectionIdFromApiUrl(base));
  const url = new URL(`${base}/agent/models`, window.location.href);
  if (opts?.provider) url.searchParams.set('provider', opts.provider);
  if (opts?.runtime) url.searchParams.set('expectedRuntime', opts.runtime);
  const load = async (refresh: boolean): Promise<AgentModelsResponse> => {
    if (refresh) url.searchParams.set('refresh', '1');
    // An explicit refresh is a click; the boot read waits for the remote's first paint.
    const held = refresh ? undefined : afterRemoteFirstPaint(connectionIdFromApiUrl(base));
    if (held) await held;
    const res = await backendFetch(url.toString());
    if (!res.ok) throw new Error(`listAgentModels failed: ${res.status}`);
    return normalizeAgentModels(await res.json());
  };
  // Unscoped callers cannot safely cache an endpoint whose runtime is implicit.
  return opts?.runtime && opts.provider !== OPENAI_COMPATIBLE_PROVIDER_ID && !(opts.runtime === 'pi' && !opts.provider)
    ? agentModelsCache.load(agentModelsKey(base, generation, opts.runtime, opts.provider), load, opts.refresh)
    : load(opts?.refresh === true);
}

/** The last /agent/models answer this window holds for a runtime and provider, without asking. */
export function peekAgentModels(runtime: string, provider?: string, connectionId?: string): AgentModelsResponse | undefined {
  const base = connectionId === undefined ? activeBackendApiBase() : backendApiBase(connectionId);
  return agentModelsCache.peek(agentModelsKey(base, backendConnectionGeneration(connectionIdFromApiUrl(base)), runtime, provider));
}

/**
 * Providers, models, and capabilities for an ARBITRARY runtime (the Agent
 * editor and per-node composer pickers use this for any runtime, not just
 * the active chat runtime). Backend returns cached data when available.
 */
const runtimeCatalogCache = createCatalogRequestCache<RuntimeCatalogResponse>((value) => value.capabilities !== null);

export function runtimeCatalogFileScope(base: string, runtime: string, provider?: string, userId?: string) {
  const connectionId = connectionIdFromApiUrl(base);
  const connection = getKnownBackendConnections().find(({ id }) => id === connectionId);
  if (!connection || !runtime || provider === OPENAI_COMPATIBLE_PROVIDER_ID || (runtime === 'pi' && !provider)) return undefined;
  return JSON.stringify([userId ?? null, base, connectionRevision(connection), runtime, provider ?? '']);
}

function runtimeCatalogKey(base: string, runtime: string, provider?: string, userId?: string) {
  return JSON.stringify([backendConnectionGeneration(connectionIdFromApiUrl(base)),
    runtimeCatalogFileScope(base, runtime, provider, userId) ?? [userId, base, runtime, provider]]);
}

export function peekRuntimeCatalog(base: string, runtime: string, provider?: string, userId?: string) {
  return runtimeCatalogCache.peek(runtimeCatalogKey(base, runtime, provider, userId));
}

const fileReads = new Map<string, Promise<void>>();
export function restoreRuntimeCatalog(base: string, runtime: string, provider?: string, userId?: string): Promise<void> {
  const scope = runtimeCatalogFileScope(base, runtime, provider, userId);
  const key = runtimeCatalogKey(base, runtime, provider, userId);
  if (!scope || !supportsCatalogFiles() || runtimeCatalogCache.peek(key)) return Promise.resolve();
  const pending = fileReads.get(key);
  if (pending) return pending;
  const read = readCatalogFile(scope).then((snapshot) => {
    if (snapshot) runtimeCatalogCache.restore(key, snapshot);
  }).finally(() => fileReads.delete(key));
  fileReads.set(key, read);
  return read;
}

export async function fetchRuntimeCatalog(runtimeId: string, provider?: string, opts?: { refresh?: boolean; connectionId?: string; userId?: string }): Promise<RuntimeCatalogResponse> {
  const base = opts?.connectionId === undefined ? activeBackendApiBase() : backendApiBase(opts.connectionId);
  const fileScope = runtimeCatalogFileScope(base, runtimeId, provider, opts?.userId);
  const key = runtimeCatalogKey(base, runtimeId, provider, opts?.userId);
  const url = new URL(`${base}/agent/runtime-catalog`, window.location.href);
  url.searchParams.set('runtime', runtimeId);
  if (provider) url.searchParams.set('provider', provider);
  const load = async (refresh: boolean) => {
    if (refresh) url.searchParams.set('refresh', '1');
    const held = refresh ? undefined : afterRemoteFirstPaint(connectionIdFromApiUrl(base));
    if (held) await held;
    const res = await backendFetch(url.toString());
    if (!res.ok) throw new Error(`fetchRuntimeCatalog failed: ${res.status}`);
    return normalizeRuntimeCatalog(await res.json());
  };
  if (provider === OPENAI_COMPATIBLE_PROVIDER_ID || (runtimeId === 'pi' && !provider)) return load(opts?.refresh === true);
  return runtimeCatalogCache.load(key, load, opts?.refresh, (value) => {
    if (fileScope && supportsCatalogFiles() && key === runtimeCatalogKey(base, runtimeId, provider, opts?.userId)) {
      void writeCatalogFile(fileScope, value);
    }
  });
}

export async function saveCustomPiEndpoint(input: CustomPiEndpointInput): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/provider-endpoint`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }, { mapPayload: false });
  invalidateAgentStatus();
  const result = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return res.ok ? { ok: true } : { ok: false, error: result.error ?? `HTTP ${res.status}` };
}

// A warm that kept nothing (a failed or incomplete answer) does not ask the
// backend again until this passes or the connection's generation (in the key)
// changes: a backend without the catalog runs the runtime's discovery for each
// request, and every picker open would send one.
const WARM_RETRY_MS = 5 * 60_000;
const warmMisses = new Map<string, number>();

/**
 * Put a runtime's catalog in memory before a switch to it, so the switch
 * renders it at once: its local file, else the backend's cached answer. Never
 * refresh=1, which runs the runtime's discovery (a CLI probe) before answering;
 * the picker revalidates the catalog once it is the one shown.
 */
export async function warmRuntimeCatalog(runtime: string, provider?: string, opts?: { connectionId?: string; userId?: string }): Promise<void> {
  const base = opts?.connectionId === undefined ? activeBackendApiBase() : backendApiBase(opts.connectionId);
  const key = runtimeCatalogKey(base, runtime, provider, opts?.userId);
  const cached = () => peekRuntimeCatalog(base, runtime, provider, opts?.userId) !== undefined;
  try {
    if (!cached()) await restoreRuntimeCatalog(base, runtime, provider, opts?.userId);
    const missed = warmMisses.get(key);
    if (cached() || (missed !== undefined && Date.now() - missed < WARM_RETRY_MS)) return;
    await fetchRuntimeCatalog(runtime, provider, { ...opts, refresh: false });
  } catch { /* A switch to it loads it then. */ }
  if (cached()) warmMisses.delete(key);
  else warmMisses.set(key, Date.now());
}

export async function saveProviderKey(
  provider: string,
  key: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  invalidateAgentStatus();
  const res = await backendFetch(`${activeBackendApiBase()}/agent/provider-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, key }),
  });
  invalidateAgentStatus();
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

export async function clearProviderKey(
  provider: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  invalidateAgentStatus();
  const res = await backendFetch(
    `${activeBackendApiBase()}/agent/provider-key/${encodeURIComponent(provider)}`,
    { method: 'DELETE' },
  );
  invalidateAgentStatus();
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

export async function verifyProviderKey(
  provider: string,
  opts?: { key?: string; model?: string },
): Promise<VerifyProviderKeyResult> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/provider-key/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, key: opts?.key, model: opts?.model }),
  });
  const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
  if (!res.ok) return { ok: false, error: body.error ?? `status ${res.status}` };
  return body;
}

export async function saveWebSearchKey(
  provider: string,
  key: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/search-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, key }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

export async function clearWebSearchKey(
  provider: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await backendFetch(
    `${activeBackendApiBase()}/agent/search-key/${encodeURIComponent(provider)}`,
    { method: 'DELETE' },
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// Bedrock credential configuration
// ---------------------------------------------------------------------------

export type BedrockCredentialSource = 'bearer-token' | 'access-keys' | 'profile' | 'auto';

export interface BedrockConfigSanitized {
  configured: boolean;
  region: string | null;
  credentialSource: BedrockCredentialSource | 'env' | null;
  hasProfile: boolean;
  hasBearerToken: boolean;
  hasAccessKeys: boolean;
  hasAuthRefresh: boolean;
  envDetected: boolean;
  envProfile?: string;
  envRegion?: string;
}

export interface BedrockConfigInput {
  region?: string;
  credentialSource?: BedrockCredentialSource;
  bearerToken?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  profile?: string;
  authRefreshCommand?: string;
}

export async function getBedrockConfig(): Promise<BedrockConfigSanitized> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/bedrock-config`);
  if (!res.ok) throw new Error(`getBedrockConfig failed: ${res.status}`);
  return res.json();
}

export async function saveBedrockConfig(
  cfg: BedrockConfigInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/bedrock-config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

export async function clearBedrockConfig(): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/bedrock-config`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
    return { ok: false, error: body.error ?? `status ${res.status}` };
  }
  return res.json();
}

export async function verifyBedrockConfig(): Promise<VerifyProviderKeyResult> {
  const res = await backendFetch(`${activeBackendApiBase()}/agent/bedrock-config/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const body = await res.json().catch(() => ({ error: `status ${res.status}` }));
  if (!res.ok) return { ok: false, error: body.error ?? `status ${res.status}` };
  return body;
}
