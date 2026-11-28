import { connectionIdFromApiUrl, serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';
import { jsonResponse, responseError } from './httpError';
import {
  activeBackendApiBase,
  backendApiBase,
  backendConnectionIdForWorkspace,
  nodeBackendApiBase,
  workspaceBackendApiBase,
} from '../../config/backendConnections';
import { parseSessionState, type AgentSessionState, parseAgentDefinitionDtoV1, type AgentDefinitionDtoV1, randomUuid, runtimeShortLabel } from 'michi-shared';
import { startupMark } from '../startupTrace';
import { abortableDelay } from '../../utils/sleep';
import type { RuntimeId, AgentReasoning } from './agentRuntime';
import { reportRemoteCredentialError } from '../../state/remoteAuthentication';
import { remoteFirstPainted, whenRemoteFirstPaint } from '../../state/remoteFirstPaint';

export interface SessionMode {
  id: string;
  name: string;
  description?: string;
}

export interface AgentModesResult {
  availableModes: SessionMode[];
  /** The mode ACP assigns to a fresh session. Null when unavailable. */
  defaultModeId: string | null;
  /** The runtime the catalog is for, echoed by a gateway that answers `?runtimeId=`. */
  runtimeId?: string;
}

/**
 * The mode catalog of the default runtime, or, with `runtimeId`, of that
 * runtime. A gateway that predates `?runtimeId=` answers with the default
 * runtime's catalog and no echo, so a response that does not name the asked
 * runtime is discarded rather than shown as that runtime's.
 */
export async function listAgentModes(workspaceId?: string, signal?: AbortSignal, runtimeId?: string): Promise<AgentModesResult> {
  const base = workspaceId ? workspaceBackendApiBase(workspaceId) : activeBackendApiBase();
  const route = workspaceId
    ? `/workspaces/${encodeURIComponent(serverEntityId(workspaceId))}/modes`
    : '/modes';
  const connectionId = connectionIdFromApiUrl(base);
  if (!remoteFirstPainted(connectionId)) await whenRemoteFirstPaint(connectionId);
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  const query = runtimeId ? `?runtimeId=${encodeURIComponent(runtimeId)}` : '';
  const res = await backendFetch(`${base}${route}${query}`, { signal });
  if (!res.ok) throw await responseError(res, 'listAgentModes');
  const body = await res.json();
  if (runtimeId && body.runtimeId !== runtimeId) return { availableModes: [], defaultModeId: null, runtimeId };
  return {
    availableModes: Array.isArray(body.availableModes) ? body.availableModes : [],
    defaultModeId: typeof body.defaultModeId === 'string' ? body.defaultModeId : null,
    ...(runtimeId ? { runtimeId } : {}),
  };
}


/**
 * Pre-warm the backend's ACP client + warmed session pool for this cwd.
 * Call on hydrate / workspace switch / workspace creation so the next
 * chat in that cwd is fast.
 *
 * Resolves after the backend has a warm slot ready for the cwd. That means
 * the request can take several seconds on a cold Kiro/Claude process, but the
 * next chat should avoid paying that session creation cost.
 *
 * Errors are swallowed at the call site — warm is an optimization, not
 * a prerequisite. If it fails, first chat just falls through the old
 * slow path instead of the fast pool-hit path.
 */
export async function warmCwd(cwd: string, connectionId?: string, signal?: AbortSignal): Promise<void> {
  const startedAt = Date.now();
  startupMark('warm_request_start', { cwd });
  let res: Response;
  try {
    // Warming is an optimisation: a remote's waits for its conversation to paint.
    const remoteId = connectionIdFromApiUrl(backendApiBase(connectionId));
    if (!remoteFirstPainted(remoteId)) await whenRemoteFirstPaint(remoteId);
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    res = await backendFetch(`${backendApiBase(connectionId)}/warm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd }),
      signal,
    });
  } catch (err) {
    startupMark('warm_request_failed', { cwd, durMs: Date.now() - startedAt, error: (err as Error).message });
    throw err;
  }
  if (!res.ok) {
    startupMark('warm_request_failed', { cwd, status: res.status, durMs: Date.now() - startedAt });
    throw await responseError(res, 'warmCwd');
  }
  startupMark('warm_request_done', { cwd, status: res.status, durMs: Date.now() - startedAt });
}

/**
 * "Test Connection": ask the backend to force-respawn the runtime for a cwd /
 * workspace and probe backend reachability. Powers the affordance shown after a
 * connection-class turn failure. Unlike warmCwd, errors are surfaced (not
 * swallowed) — the whole point is to report the connection's health. Resolves
 * `{ ok }` on success or `{ ok:false, detail }` with the backend's reason.
 */
export async function checkRuntimeHealth(
  target: { cwd?: string; workspaceId?: string; runtimeId?: string },
): Promise<{ ok: boolean; detail?: string }> {
  let res: Response;
  try {
    const base = target.workspaceId ? workspaceBackendApiBase(target.workspaceId) : activeBackendApiBase();
    res = await backendFetch(`${base}/runtime/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(target),
    });
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
  if (!res.ok) {
    return { ok: false, detail: `health check failed: ${res.status}` };
  }
  try {
    return (await res.json()) as { ok: boolean; detail?: string };
  } catch {
    return { ok: false, detail: 'invalid health response' };
  }
}

export type ResumeStrategy = 'fresh' | 'live' | 'exact' | 'compatible';

export interface EnsureSessionOptions {
  nodeId: string;
  signal?: AbortSignal;
  chatId?: string | null;
  cwd?: string;
  workspaceId?: string;
  parentChatId?: string;
  mergeContexts?: string[];
  model?: string;
  extraContexts?: Array<{ name: string; filePath: string; url?: string; size?: number; kind?: 'embedded' | 'reference' | 'symlink' }>;
  enableFollowUps?: boolean;
  /** The workspace's pinned artifacts (at most 50), named in a new session's first message. */
  contextManifest?: Array<{ name: string; filePath: string; url?: string; kind?: 'embedded' | 'reference' | 'symlink' }>;
  /** How many artifacts the workspace has in all; the agent finds the unpinned ones with its artifact tools. */
  artifactCount?: number;
  priorMessages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  runtimeId?: RuntimeId;
  providerId?: string | null;
  modelId?: string | null;
  reasoning?: AgentReasoning | null;
  /** Desired agent/mode to apply when a fresh session is created (pre-session pick). */
  modeId?: string | null;
  graphPrerequisite?: Record<string, unknown>;
  agentDefinitionId?: string;
  crewMemoryMode?: import('michi-shared').CrewMemoryMode;
  /** Create the chat as a temporary chat (memory off). Sent only before it has a session. */
  temporary?: boolean;
  permissionMode?: import('michi-shared').ChatPermissionMode;
  /** Approve for me on top of permissionMode 'ask' for a new chat. */
  approveForMe?: boolean;
}

export interface PrimaryAgentDefinitionOption {
  backendConnectionId: string;
  definition: AgentDefinitionDtoV1;
}

interface PendingPrimaryAgentBinding {
  workspaceId: string;
  backendConnectionId: string;
  definitionId: string;
}

const pendingPrimaryAgents = new Map<string, PendingPrimaryAgentBinding>();

/** Bind a Home/new-thread selection to exactly the first ensure-session call. */
export function bindPendingPrimaryAgent(
  nodeId: string,
  binding: PendingPrimaryAgentBinding,
): void {
  const ownerBackend = backendConnectionIdForWorkspace(binding.workspaceId);
  if (binding.backendConnectionId !== ownerBackend) {
    throw new Error('The selected Agent belongs to a different Backend than this Workspace.');
  }
  pendingPrimaryAgents.set(nodeId, binding);
}

export function clearPendingPrimaryAgent(nodeId: string): void {
  pendingPrimaryAgents.delete(nodeId);
}

export async function listPrimaryAgentDefinitions(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<PrimaryAgentDefinitionOption[]> {
  const backendConnectionId = backendConnectionIdForWorkspace(workspaceId);
  const payload = await jsonResponse(await backendFetch(
    `${workspaceBackendApiBase(workspaceId)}/agents?workspaceId=${encodeURIComponent(serverEntityId(workspaceId))}&discover=enabled`,
    { signal },
  ), 'listPrimaryAgentDefinitions');
  const definitions = payload && typeof payload === 'object' && 'definitions' in payload && Array.isArray(payload.definitions)
    ? payload.definitions
    : [];
  return definitions.map((definition, index) => ({
    backendConnectionId,
    definition: parseAgentDefinitionDtoV1(definition, `definitions[${index}]`),
  }));
}

export interface EnsureSessionResult {
  sessionState?: AgentSessionState;
  chatId: string;
  currentModeId: string | null;
  runtimeId?: RuntimeId;
  providerId?: string | null;
  modelId?: string | null;
  reasoning?: AgentReasoning | null;
  /**
   * True when this send changed the runtime's remembered provider/model
   * (agentStatus.providerByRuntime / modelByRuntime), so cached agent status
   * is stale. Older gateways omit it.
   */
  lastUsedUpdated?: boolean;
  resumeStrategy: ResumeStrategy;
  resumeReason?: string;
  /** How a branch child was seeded when this call created one. */
  forkKind?: 'native' | 'text';
}

/**
 * Generate node IDs locally using `randomUuid()`. This is the same
 * format the backend produces (`n-${randomUUID()}`) but avoids a network
 * round-trip, which is critical when the backend event loop is busy with
 * concurrent ensure-session / SQLite operations. UUID v4 collision probability
 * is ~2^-122, so local generation is safe.
 */
export function allocateNodeIdsLocal(count = 1): string[] {
  return Array.from({ length: count }, () => `n-${randomUuid()}`);
}

const TURN_ACTIVE_RETRY_START_MS = 150;
const TURN_ACTIVE_RETRY_BUDGET_MS = 10_000;
// The desktop gateway answers 502 with one of these codes while its SSH
// tunnel to a remote machine reconnects or the remote service starts
// (backendConnections proxy). ensure-session is idempotent: it reuses a live
// or persisted session under a per-node lock. So unlike a message send, it
// may be repeated after a gateway failure.
const REMOTE_RECOVERING_CODES: ReadonlySet<string> = new Set(['tunnel_reconnecting', 'remote_starting']);
const REMOTE_RECOVERY_RETRY_START_MS = 500;
const REMOTE_RECOVERY_RETRY_MAX_MS = 4_000;
const REMOTE_RECOVERY_RETRY_BUDGET_MS = 30_000;

export async function ensureSession(opts: EnsureSessionOptions): Promise<EnsureSessionResult> {
  const startedAt = Date.now();
  startupMark('ensure_session_start', { nodeId: opts.nodeId, chatId: opts.chatId, cwd: opts.cwd, workspaceId: opts.workspaceId });
  const body: Record<string, unknown> = {};
  if (opts.chatId) body.chatId = opts.chatId;
  if (opts.cwd) body.cwd = opts.cwd;
  if (opts.workspaceId) body.workspaceId = opts.workspaceId;
  if (opts.parentChatId) body.parentChatId = opts.parentChatId;
  if (opts.mergeContexts && opts.mergeContexts.length > 0) body.mergeContexts = opts.mergeContexts;
  if (opts.model) body.model = opts.model;
  if (opts.extraContexts && opts.extraContexts.length > 0) body.extraContexts = opts.extraContexts;
  if (opts.enableFollowUps === false) body.enableFollowUps = false;
  if (opts.contextManifest && opts.contextManifest.length > 0) body.contextManifest = opts.contextManifest;
  if (opts.artifactCount !== undefined && opts.artifactCount > 0) body.artifactCount = opts.artifactCount;
  if (opts.priorMessages) body.priorMessages = opts.priorMessages;
  if (opts.runtimeId) body.runtimeId = opts.runtimeId;
  if (opts.modeId) body.modeId = opts.modeId;
  if (opts.crewMemoryMode) body.crewMemoryMode = opts.crewMemoryMode;
  if (opts.temporary && !opts.chatId) body.temporary = true;
  if (opts.permissionMode) body.permissionMode = opts.permissionMode;
  if (opts.permissionMode === 'ask' && opts.approveForMe) body.approveForMe = true;
  if (opts.providerId) body.providerId = opts.providerId;
  if (opts.modelId) body.modelId = opts.modelId;
  if (opts.reasoning !== undefined) body.reasoning = opts.reasoning;
  if (opts.graphPrerequisite) body.graphPrerequisite = opts.graphPrerequisite;
  const pendingPrimary = pendingPrimaryAgents.get(opts.nodeId);
  if (pendingPrimary) {
    if (opts.workspaceId !== pendingPrimary.workspaceId) {
      throw new Error('The selected primary Agent no longer matches this Workspace.');
    }
    if (backendConnectionIdForWorkspace(pendingPrimary.workspaceId) !== pendingPrimary.backendConnectionId) {
      throw new Error('The selected primary Agent no longer matches this Workspace Backend.');
    }
    body.agentDefinitionId = pendingPrimary.definitionId;
  } else if (opts.agentDefinitionId) {
    body.agentDefinitionId = opts.agentDefinitionId;
  }

  const base = opts.workspaceId ? workspaceBackendApiBase(opts.workspaceId) : nodeBackendApiBase(opts.nodeId);
  const url = `${base}/nodes/${encodeURIComponent(opts.nodeId)}/ensure-session`;
  const requestBody = JSON.stringify(body);
  let res: Response;
  let raw = '';
  let payload: { code?: string; error?: string; runtimeId?: string } | null = null;
  // A just-finished turn can hold the session while its runtime cleans up.
  // That 409 turn_active is a normal handoff: repeat this same request,
  // silently, until the session is free or the bound is spent. A remote
  // machine whose tunnel is reconnecting is waited out the same way.
  let busyDelay = TURN_ACTIVE_RETRY_START_MS;
  let recoveryDelay = REMOTE_RECOVERY_RETRY_START_MS;
  for (;;) {
    res = await backendFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody,
      signal: opts.signal
        ? AbortSignal.any([opts.signal, AbortSignal.timeout(60_000)])
        : AbortSignal.timeout(60_000),
    });
    if (res.ok) break;
    raw = await res.text().catch(() => '');
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }
    const elapsed = Date.now() - startedAt;
    let delay: number;
    if (res.status === 409 && payload?.code === 'turn_active') {
      delay = busyDelay;
      busyDelay *= 2;
      if (elapsed + delay > TURN_ACTIVE_RETRY_BUDGET_MS) break;
    } else if (res.status === 502 && typeof payload?.code === 'string' && REMOTE_RECOVERING_CODES.has(payload.code)) {
      delay = recoveryDelay;
      recoveryDelay = Math.min(REMOTE_RECOVERY_RETRY_MAX_MS, recoveryDelay * 2);
      if (elapsed + delay > REMOTE_RECOVERY_RETRY_BUDGET_MS) break;
    } else break;
    await abortableDelay(delay, opts.signal);
  }
  if (!res.ok) {
    if (payload?.code === 'RUNTIME_SESSIONS_BUSY' || payload?.code === 'CLAUDE_SESSIONS_BUSY') {
      startupMark('ensure_session_failed', { nodeId: opts.nodeId, status: res.status, code: payload.code, durMs: Date.now() - startedAt });
      // Older gateways use CLAUDE_SESSIONS_BUSY for every runtime.
      const runtimeId = payload.runtimeId ?? opts.runtimeId;
      const label = (runtimeId && runtimeShortLabel(runtimeId)) || 'Agent';
      throw new Error(
        `${label} session capacity is full. Wait for an idle session to be released, then retry.`,
      );
    }
    startupMark('ensure_session_failed', { nodeId: opts.nodeId, status: res.status, durMs: Date.now() - startedAt });
    const message = payload?.error || `ensureSession failed: ${res.status} ${raw}`;
    reportRemoteCredentialError(opts.nodeId, message);
    const error = new Error(message) as Error & { code?: string };
    if (typeof payload?.code === 'string') error.code = payload.code;
    throw error;
  }
  const json = await res.json();
  if (pendingPrimary) pendingPrimaryAgents.delete(opts.nodeId);
  startupMark('ensure_session_done', {
    nodeId: opts.nodeId,
    chatId: json.chatId,
    resumeStrategy: json.resumeStrategy ?? 'compatible',
    durMs: Date.now() - startedAt,
  });
  return {
    chatId: json.chatId as string,
    currentModeId: json.currentModeId ?? null,
    sessionState: json.sessionState ? parseSessionState(json.sessionState) : undefined,
    runtimeId: json.runtimeId as RuntimeId | undefined,
    providerId: json.providerId ?? null,
    modelId: json.modelId ?? null,
    reasoning: json.reasoning ?? null,
    lastUsedUpdated: json.lastUsedUpdated === true,
    resumeStrategy: (json.resumeStrategy ?? 'compatible') as ResumeStrategy,
    resumeReason: typeof json.resumeReason === 'string' ? json.resumeReason : undefined,
    forkKind: json.forkKind === 'native' || json.forkKind === 'text' ? json.forkKind : undefined,
  };
}

export async function setChatMode(chatId: string, modeId: string): Promise<string> {
  const res = await backendFetch(`${nodeBackendApiBase(chatId)}/chats/${chatId}/set-mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modeId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `status ${res.status}` }));
    throw new Error(err.error || `setMode failed: ${res.status}`);
  }
  const json = await res.json();
  return json.currentModeId as string;
}

/**
 * Execute a runtime-native command (e.g. Kiro slash command) without
 * consuming a prompt turn. Returns the structured response from the
 * runtime.
 */
export async function executeChatCommand(
  chatId: string,
  command: string,
  args?: Record<string, unknown>,
): Promise<{ success: boolean; message?: string; data?: unknown; sessionState?: AgentSessionState }> {
  const res = await backendFetch(`${nodeBackendApiBase(chatId)}/chats/${chatId}/execute-command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, ...(args ? { args } : {}) }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `status ${res.status}` }));
    throw new Error(err.error || `executeCommand failed: ${res.status}`);
  }
  return res.json();
}
