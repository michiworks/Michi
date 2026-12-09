import type { AgentCommand, AgentSessionState } from 'michi-shared';
import type {
  EventConfidence,
  EventSource,
  JsonValue,
} from "michi-shared";
import type { NormalizedEvent } from "./events";
import type { RuntimeDescriptor } from "./descriptor";
import type { HostNodeRecord } from "./host";

// Public wire types are owned by shared; runtime/session internals remain here.
import type {
  RuntimeId, AgentReasoning, AgentCapabilities, AgentProviderInfo,
  AgentModelInfo,
} from 'michi-shared';
export type {
  RuntimeId, AgentReasoning, AgentCapabilities, AgentProviderInfo,
  AgentRuntimeOption, AgentStatus,
  AgentSessionState, JsonValue, EventConfidence, EventSource, RuntimeReasoning, ModelReasoningCapabilities,
  WebSearchProviderInfo,
} from 'michi-shared';
export type ModelInfo = AgentModelInfo;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentTurnInput {
  /** Server-owned identities used to associate native fork points with this turn. */
  turnId?: string;
  assistantMessageId?: string;
  /**
   * A person typed this prompt in the host's composer. Set only by the
   * host's user message path, never for agent-written turns (Michi:
   * send_to_thread deliveries, Agent Run continuations). Runtimes may gate
   * human-only behavior on it.
   */
  humanOrigin?: boolean;
  userMessageId?: string;
  /** Trusted, bounded Pages context rendered for the model only. */
  pageContext?: string;
  /**
   * The host's standing instructions for the session (Michi: a workspace's
   * Instructions, and the chat's delegation policy) when they changed after
   * the session got them, or it may have lost them. Rendered for the model only,
   * ahead of memoryContext, and never kept in history. The host words the
   * block, including that it replaces earlier ones; adapters send it as given.
   */
  instructionsContext?: string;
  /**
   * Trusted, bounded memory block the host keeps for the user (Michi
   * Memory), rendered for the model only, ahead of pageContext, and never
   * kept in history. The host decides which turns carry one (for example a
   * session's first turn and turns after the memory changed); adapters send
   * it as given.
   */
  memoryContext?: string;
  /** Server-owned scheduler/batch authority; never sourced from model tool args. */
  maintenanceContext?: MaintenanceTurnContext;
  attachments?: ReadonlyArray<{
    name: string;
    absPath: string;
  }>;
  /**
   * The person ran a skill with this turn (`/name args` in the composer).
   * The host resolved it; the text passed to send() is what the user wrote
   * after the command, with the host's usual context around it, and may be
   * empty. Adapters run the skill the runtime's own way when they can (a
   * native command or skill input) and otherwise send expandSkillPrompt().
   */
  skill?: SkillTurnInvocation;
  /**
   * What the host titles this chat from, as GenerateTitleOptions: the
   * user's message as shown in the UI and the text it quotes. For a runtime
   * that titles the chat itself; the text passed to send() also carries the
   * host's framing around them.
   */
  titleSource?: { text: string; context?: string };
}

/** A skill to run in one turn (AgentTurnInput.skill). */
export interface SkillTurnInvocation {
  /** The host's catalog id; opaque to runtimes. */
  id: string;
  /** The Agent Skills name. */
  name: string;
  /**
   * library: the host's own skill library, which it mounts into sessions.
   * builtin: a skill the host ships, never mounted: the runtime always sends
   * its body (expandSkillPrompt), even when a native command shares its name.
   * runtime: a skill this runtime reported.
   */
  origin: 'library' | 'builtin' | 'runtime';
  /** The name this runtime's own command table runs it by, when the host knows it. */
  nativeName?: string;
  /** Absolute path of the SKILL.md, when the host has the file. */
  path?: string;
  /** The SKILL.md body without frontmatter, read by the host at turn start, when it has the file. */
  body?: string;
  /** What the user wrote after the command, trimmed. */
  args: string;
}

/** One skill as a runtime itself would load it for a folder (AgentRuntime.listSkills). */
export interface RuntimeSkill {
  /** The Agent Skills name (frontmatter name, else the folder name). */
  name: string;
  description: string;
  /** The name the runtime runs it by, when it differs from `name` (Claude plugin skills: 'plugin:skill'). */
  nativeName?: string;
  /** Absolute SKILL.md path, when the runtime or its files say. */
  path?: string;
  /** The runtime's own scope label: user, project, plugin, system, admin, ... */
  scope?: string;
  pluginId?: string;
  argumentHint?: string;
  /** Default true. */
  userInvocable?: boolean;
  /** Default true. */
  modelInvocable?: boolean;
  /** Who owns the files when the host must treat them as read-only ('Claude plugin', ...). */
  managedBy?: string;
  /** The runtime's own enabled flag. Default true. */
  enabled?: boolean;
}

export interface RuntimeSkillListing {
  skills: RuntimeSkill[];
  /** Problems worth showing (an unreadable SKILL.md, a failed probe); the listing may still be partial. */
  errors?: string[];
}

export interface ListRuntimeSkillsOptions {
  /** The workspace folder: project skills depend on it. */
  cwd: string;
  /** See NewAgentSessionOptions.ownerUserId. */
  ownerUserId?: string | null;
  /** The person asked to look again: bypass what the runtime keeps (Codex: forceReload). */
  refresh?: boolean;
  /** Aborts when the host gives the listing up. */
  signal?: AbortSignal;
}

export interface MaintenanceTurnContext {
  workspaceId: string;
  ownerUserId: string;
  jobId: string;
  runId: string;
  claimedBy: string;
  configRevision: number;
  planId: string;
  sources: Array<{
    sourceTurnId: string;
    evidence: { nodeId: string; turnId: string; assistantId: string };
    /** Complete frozen candidate set for model routing; never an authority grant. */
    manifest: Array<{ kind: 'page' | 'database'; id: string; revision: number; pageIds: string[] }>;
  }>;
}

/** Bound to the currently owning scheduled chat send; cleared on its completion. */
export interface MaintenanceExecutionContext extends MaintenanceTurnContext {
  execution: { nodeId: string; turnId: string; assistantId: string; runId: string };
}
export type ExtraContext = {
  name: string;
  /** Empty string for `link` artifacts (which carry `url` instead). */
  filePath: string;
  /** External URL for `link` artifacts. Mutually exclusive with a real filePath. */
  url?: string;
  size?: number;
  kind?: "embedded" | "reference" | "symlink";
};

/**
 * Result of a runtime's local install/auth probe.
 *
 * `/agent/status` used to hardcode `available: true` for every registered
 * runtime, which made the runtime picker's "unavailable" state dead code and
 * meant a user with no kiro-cli / claude / codex installed was told all four
 * were ready — the failure only surfaced on the first send. Probes must be
 * cheap enough to run on a status request: filesystem and cached state only,
 * never a process spawn or a network call.
 */
export interface RuntimeAvailability {
  available: boolean;
  /** Short human-readable reason when unavailable (never a credential value). */
  detail?: string;
}

export interface SessionMode {
  id: string;
  label?: string;
  description?: string;
}

/** Who drives a session: a person in a chat, or a coordinator with no live viewer. */
export type RuntimeOwnerMode = 'interactive' | 'headless';

/** Durable owner of one runtime session, named by the host. A runtime reads only `mode` and `key`. */
export interface RuntimeSessionOwner {
  readonly mode: RuntimeOwnerMode;
  /** Host-chosen identity. It equals the public id of the session the owner holds; runtimes compare owners by mode and key only. */
  readonly key: string;
  /** Host data the runtime carries unchanged and never reads. */
  readonly hostRef?: unknown;
}

export interface RuntimeToolProfile {
  /** When present, tools outside this allow-list must not execute. */
  allowedToolNames?: readonly string[];
  /** Immutable public capability snapshot/configuration for adapter use. */
  capabilitySnapshot?: JsonValue;
  /**
   * The contract's restricted flag: the session may call only the host's own
   * tools. Runtimes must not let it edit files, run shell commands or reach
   * the network natively, whatever the chat's permission mode; each adapter
   * enforces it on its own runtime or refuses the session (see
   * SessionProfilePort.isRestricted, which must honor it). Set only by the
   * host, never from a request. Michi uses this for background maintenance;
   * the interactive Assistant's identity marker does not imply restrictions.
   */
  restricted?: boolean;
  /** Host identity marker for Michi Assistant profiles; does not restrict tools. */
  assistant?: boolean;
  /** Server-created hard-restricted scheduled Pages maintenance profile. */
  maintenance?: true;
  /**
   * The Meta agent's closed toolset this profile carries. Set only by the
   * backend (assistantToolProfile / maintenanceToolProfile); runtimes check
   * what they actually expose against allowedToolNames and fail closed.
   */
  metaAgentToolset?: 'chat' | 'maintenance' | 'memory';
}

export interface RuntimePermissionRequest {
  owner: RuntimeSessionOwner;
  ownerUserId: string | null;
  workspaceId: string | null;
  toolName: string;
  input: unknown;
  toolCallId?: string;
  /**
   * The runtime asks to run this call outside its own sandbox (a Codex
   * escalation): approved, it runs with none of the sandbox's limits.
   */
  outsideSandbox?: true;
}

export type RuntimePermissionDecision = "allow_once" | "allow_always" | "deny" | "ask";

/** Run coordinators provide a durable permission broker. Chat sessions omit it
 * and continue through the existing workspace policy/banner flow. */
export interface RuntimePermissionBroker {
  requestPermission(request: RuntimePermissionRequest): Promise<RuntimePermissionDecision>;
}

export interface RuntimeSessionBootstrapOptions {
  owner?: RuntimeSessionOwner;
  bootstrapInstructions?: string;
  replayHistory?: ChatMessage[];
  toolProfile?: RuntimeToolProfile;
  permissionBroker?: RuntimePermissionBroker;
  nativeResumeToken?: JsonValue | null;
  /** Hash of the immutable effective runtime profile/capabilities. */
  profileHash?: string | null;
  /**
   * How a headless owner's session may touch its cwd natively, beyond the
   * host's own tools (Michi: an Agent Run's environment and policy).
   * `read_only`: nothing the runtime runs writes a file or reaches the
   * network unless the permission broker approves the call. `read_write`:
   * a runtime with a sandbox of its own (Codex) writes only in the cwd,
   * offline, unless the broker approves the call. Absent: the runtime's
   * defaults. Interactive owners ignore it.
   */
  workspaceAccess?: 'read_only' | 'read_write';
  /** Absolute directories a scoped read-write session may change. */
  workspaceWritableRoots?: readonly string[];
  /**
   * With `read_write` access: the session's commands get a network of their
   * own. They may listen on and connect to its loopback, and reach nothing
   * else: not this machine's services, not the internet. Codex runs them
   * behind its network proxy with no domain allowed, which on Linux gives
   * the sandbox its own network namespace. Other runtimes ignore it.
   */
  workspacePrivateLoopback?: boolean;
  /**
   * Absolute paths, symlinks resolved, that nothing the session runs may
   * read or write (Michi: credential stores and its own data), for a
   * read-only session or one that writes where they may lie (in place, or
   * only some folders).
   * A runtime with a sandbox of its own (Codex) denies them there, and
   * refuses to open the session when its sandbox does not confirm it holds
   * them. Others leave them to the permission broker. Interactive owners
   * ignore it.
   */
  readOnlyDeniedPaths?: readonly string[];
  /** False: a headless owner's session runs no native shell command or code at all. Absent: it may. */
  nativeShell?: false;
  /** False: a headless owner's session runs no native web search or page fetch of the runtime's own (one no permission request reaches). Absent: it may. Interactive owners ignore it. */
  nativeWebSearch?: false;
  /**
   * A headless owner's every turn ends with a JSON object matching this
   * schema (Michi: a workflow step's Agent Run). A runtime whose
   * capabilities.structuredOutput is 'native' holds its turns to it and
   * reports the value on turn_end (structuredOutput); others ignore it.
   * Interactive owners ignore it.
   */
  outputSchema?: Record<string, unknown>;
}

/** One parent message included in an inherited branch transcript. */
export interface BranchContextMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Epoch ms the host stored it; the host's renderBranchContext places its per-turn summaries by it. */
  createdAt?: number;
}

/**
 * Server-resolved branch prefix. When present, the runtime must use this
 * transcript instead of walking `parentChatId`'s live ancestor chain, so the
 * visible context stops at the user's chosen branch point.
 */
export interface BranchContext {
  parentNodeId: string;
  kind: 'exact' | 'approx' | 'legacy';
  boundaryMessageId?: string;
  messages: BranchContextMessage[];
  /** Caveat about an unfinished parent tail or an approximate cut. */
  note?: string;
}

export interface NewAgentSessionOptions extends RuntimeSessionBootstrapOptions {
  crewMemoryMode?: import("michi-shared").CrewMemoryMode;
  cwd: string;
  parentChatId?: string;
  /** Exact inherited prefix; suppresses the runtime's live ancestor-chain preamble. */
  branchContext?: BranchContext;
  mergeContexts?: string[];
  /**
   * How many leading mergeContexts the host inherited on a rebuild (the
   * parent's stored transcript, a resume summary) rather than the caller
   * supplied. A runtime whose native transcript already holds the parent's
   * turns drops exactly those and keeps the rest. Absent: unknown.
   */
  inheritedMergeContexts?: number;
  extraContexts?: ExtraContext[];
  contextManifest?: ExtraContext[];
  /**
   * How many reusable items (Michi: artifacts) the host's workspace has in
   * all, when contextManifest lists only some of them. The runtime passes it
   * to the host's first-turn prompt (FirstTurnPrefixInput) unchanged.
   */
  artifactCount?: number;
  /** Default true. When false, the runtime omits set_follow_ups instructions and tool. */
  enableFollowUps?: boolean;
  /** Optional model id forwarded to runtime (e.g. Kiro --model arg, or Pi provider model) */
  model?: string | null;
  /** Provider id for Pi runtime; ignored by Kiro */
  provider?: string | null;
  /** Reasoning level for Pi runtime; ignored by Kiro */
  reasoning?: AgentReasoning | null;
  /**
   * Optional client-supplied session id. Pi runtime adopts this as
   * `session.id` so chatId === nodeId, removing the second namespace
   * (and the acp_session_id reverse-lookup that came with it). Kiro
   * ignores this — ACP requires server-minted ids.
   */
  sessionId?: string;
  /**
   * Workspace this chat belongs to. Required for the globalContext tools
   * (list_threads / search_messages / read_node) as a cold-start/cache
   * fallback. MCP-backed runtimes prefer resolving workspace_id from the
   * supplied host node id at tool-call time.
   */
  workspaceId?: string | null;
  /**
   * The host's user id of the chat owner; undefined where the host has no
   * signed-in users. A runtime may key per-user state by it (Michi: in its
   * cloud mode Pi resolves the user's own provider key by it; on desktop it
   * is undefined and Pi falls back to the shared keys).
   */
  ownerUserId?: string | null;
  /**
   * The host opens this session for one job, releases it and never resumes it
   * (Michi: a Companion check-in, DESIGN-v2 §3.2). Keep no native transcript
   * the runtime can avoid keeping; never native-resume or fork it, and when
   * its process dies, fail the turn rather than restore it. The runtime says
   * how it honors this in RuntimeTopology.ephemeralSessions; a host opens an
   * ephemeral session only on a runtime that declares one there, and calls
   * discardNativeSession after releasing it. W1-A implements it per adapter
   * (Claude persistSession:false, Codex an ephemeral thread on a scratch
   * home, Pi an in-memory session manager); W1-B's
   * chatManager.openEphemeralSession sets it.
   */
  ephemeral?: true;
}

export interface LoadAgentSessionOptions extends RuntimeSessionBootstrapOptions {
  nativeEngine?: string | null;
  /** Keep the same follow-up setting when restoring a native session. */
  enableFollowUps?: boolean;
  sessionId: string;
  /** The host's node id for this runtime session, when distinct from sessionId. */
  nodeId?: string | null;
  cwd: string;
  model?: string | null;
  provider?: string | null;
  reasoning?: AgentReasoning | null;
  /**
   * Workspace this session belongs to. Used as a cache/fallback by
   * globalContext tools; MCP-backed runtimes prefer nodeId -> nodes.workspace_id.
   * Optional because legacy callers (and Pi rehydrate) can derive it from the
   * persisted node row.
   */
  workspaceId?: string | null;
  /** See NewAgentSessionOptions.ownerUserId. */
  ownerUserId?: string | null;
}

/** What a host passes to AgentRuntime.discardNativeSession: the released session, as its binding recorded it. */
export interface NativeSessionDiscardInput {
  /** The host's public id of the released session (Michi: the check-in node id). */
  sessionId: string;
  owner: RuntimeSessionOwner;
  /** The native id the binding recorded (resumeTokenFromBinding), or null when the runtime keeps none. */
  nativeSessionId: string | null;
  /** The cwd the session ran in: runtimes find, and check, its native files by it. */
  cwd: string;
  /** The session's profile hash, for runtimes that keep restricted sessions apart by profile. */
  profileHash?: string | null;
  /**
   * See NewAgentSessionOptions.ownerUserId: the per-user profile the native
   * files live under (Claude's projects directory depends on it). Not in the
   * DESIGN-v2 §3.2 sketch; added because Claude's discard cannot find the
   * files without it outside the desktop's single user.
   */
  ownerUserId?: string | null;
}

/**
 * What discardNativeSession did:
 * - `discarded`: the runtime's native record of the session is gone;
 * - `absent`: there was none (never written, or already removed);
 * - `deferred`: it cannot be removed yet (Kiro: the shared worker still
 *   holds its lock, or the session is still loaded); the host keeps it
 *   pending and retries at its next cleanup, and must not record it as discarded;
 * - `unsupported`: the runtime will not remove it: it keeps no discard for
 *   this kind of session, or the id or the path it would delete is one it
 *   cannot vouch for (Claude: a native id that is not a UUID, a path outside
 *   that cwd's projects directory). Retrying does not help.
 */
export type NativeSessionDiscardResult = 'discarded' | 'absent' | 'deferred' | 'unsupported';

export interface ForkAgentSessionOptions extends NewAgentSessionOptions {
  /** Backend-validated parent token. The new session must have a different native identity. */
  sourceNativeSessionId: string;
  /**
   * Set only when the child must stop at a historical anchor. Runtimes that
   * can only fork their latest native state reject this so the caller can use
   * the exact text fallback instead of silently inheriting later turns.
   */
  anchorMessageId?: string;
}

export interface AgentSession {
  getSessionState?(): AgentSessionState;
  onSessionState?(notify: () => void): () => void;
  /** Refresh idle retention when a caller acquires this live session. */
  touch?(): void;
  /**
   * False once the process behind this session has exited or been disposed:
   * its next turn would start it again. Undefined when the runtime does not say.
   */
  isAlive?(): boolean;
  readonly nativeEngine?: string;
  getNativeResumeToken?(): JsonValue;
  /** The owner's key (Michi: the node id for chats, the Attempt id for Agent Runs). */
  id: string;
  /** Explicit product owner. Optional only for backward-compatible adapters. */
  owner?: RuntimeSessionOwner;
  /** Immutable profile hash used to reject unsafe session reuse. */
  runtimeProfileHash?: string | null;
  /**
   * Runtime-owned resume/transport id when it differs from the host's node
   * id (for example Kiro's ACP session id). Never expose this to the frontend.
   */
  nativeSessionId?: string | null;
  runtimeId: RuntimeId;
  parentChatId?: string;
  currentModeId?: string | null;
  currentModelId?: string | null;
  /** Returns this session's own user/assistant transcript, used by ancestor preamble stitching. */
  getHistory(): ChatMessage[];
  /** Mid-stream partial assistant text for an in-progress turn (auto-branch case). Returns undefined when not streaming. */
  getPendingAssistant(): string | undefined;
  send(text: string, input?: AgentTurnInput): AsyncIterableIterator<NormalizedEvent>;
  /**
   * ChatHub committed to running a turn on this session (called before its
   * first await). Runtimes that start turns on their own can make those give
   * way to it. Returns a release for a turn that ends without sending.
   */
  claimTurn?(): (() => void) | void;
  cancel(): Promise<CancelAck | void> | CancelAck | void;
  steer?(text: string): Promise<SteerResult>;
  followUp?(text: string): Promise<SteerResult>;
  clearQueue?(): Promise<void> | void;
  compact?(instructions?: string): Promise<CompactResult>;
  describeNativeState?(): Record<string, unknown>;
  setMode?(modeId: string): Promise<void>;
  setModel?(modelId: string): Promise<void>;
  /**
   * Apply the chat's changed Ultracode choice (RuntimeConfigPort.features.ultracode)
   * to the live agent now, instead of at its next turn. The host saves the
   * choice first: the session reads it from there at every spawn and turn.
   */
  setUltracode?(enabled: boolean): Promise<void>;
  respondToPermission?(requestId: number, optionId: string): void;
  cancelPermission?(requestId: number): void;
  respondToUserInput?(requestId: number, answers: Array<{ question: string; answer: string }>): void;
  skipUserInput?(requestId: number): void;
  /**
   * Execute a runtime-native command (e.g. Kiro slash command via ACP
   * `_kiro.dev/commands/execute`). Optional; when absent, commands are
   * sent as prompt text. Returns structured result.
   */
  executeCommand?(command: string, args?: Record<string, unknown>): Promise<{ success: boolean; message?: string; data?: unknown }>;
}

export interface CancelAck {
  acknowledged: boolean;
  /**
   * Provenance of the acknowledgement. Runtimes with a real protocol-level
   * interrupt response (Codex `turn/interrupt`, Pi `agent.abort()`) report
   * `native`. Runtimes that can only observe a proxy for the stop — an ACP
   * notification accepted by the transport, or a confirmed process death —
   * report `inferred` so the UI never claims the agent itself confirmed.
   * Defaults to `native` for backward compatibility with older adapters.
   */
  source?: EventSource;
  confidence?: EventConfidence;
  /** Wire method or mechanism that produced the ack, for the activity line. */
  nativeMethod?: string;
}

export interface SteerResult {
  accepted: boolean;
  turnId?: string;
  pending?: boolean;
  reason?: string;
}

export interface CompactResult {
  started: boolean;
  /**
   * True when this call also observed compaction *finish* (Kiro's ACP command
   * is a request that resolves on completion; Codex's idle /compact drains its
   * own compaction turn). False when it ended without compacting. Left unset
   * when the runtime's translator closes the lifecycle through the event
   * stream (an in-turn Codex compaction), so the hub does not emit a premature
   * `compaction_end`.
   */
  completed?: boolean;
  /** Context fill (percent) after a completed compaction, when the runtime reports it. */
  contextUsagePercentage?: number;
  /** Human-readable summary the runtime returned, when it returns one. */
  detail?: string;
}

/**
 * AgentRuntime.idleRelease: `release` frees the live session (the next
 * message resumes it natively); `keep` leaves it, with why; `stop_background`
 * means background work has held it past its cap and should be stopped first.
 */
export type IdleReleaseVerdict =
  | { action: 'release' }
  | { action: 'keep'; reason: string }
  | { action: 'stop_background'; reason: string };

/** The native session id fields of a host's stored chat binding. */
export type RuntimeResumeBinding = Pick<HostNodeRecord, 'acp_session_id' | 'external_session_id'> & { id?: string };

export interface AgentRuntime {
  readonly nativeEngine?: string;
  /**
   * Interactive chats can use Approve for me: in Ask, the runtime's own trust
   * classifier approves what no rule settles (PermissionPolicyPort.approveForMe).
   */
  readonly approveForMe?: boolean;
  id: RuntimeId;
  label: string;
  /**
   * What the adapter supports. `spawnBranches` and `saveContext` do not look
   * at the host's AgentToolBridge: the tools they name also need its methods.
   */
  capabilities: AgentCapabilities;
  /** What this instance can do and how it behaves. */
  readonly descriptor: RuntimeDescriptor;

  /**
   * Cheap, synchronous local readiness probe: is the CLI installed and are
   * credentials present? Runtimes that need no local binary (Pi) may omit it
   * and are treated as available. Must not spawn processes or hit the network —
   * `/agent/status` calls this on every poll. Runtimes that do run a one-time
   * version/auth probe should cache it at construction and read the cache here.
   */
  checkAvailability?(): RuntimeAvailability;

  warm(cwd: string, opts?: { model?: string | null }): Promise<void>;
  newSession(opts: NewAgentSessionOptions): Promise<AgentSession>;
  forkSession?(opts: ForkAgentSessionOptions): Promise<AgentSession>;
  /**
   * Native state is keyed by the public session id (Pi's scoped transcripts),
   * so a runtime has no native token to bind. The host then passes the parent
   * node id as `sourceNativeSessionId` and accepts a child whose own id is the
   * child node id. May be a getter, as the engine can change.
   */
  readonly forkByPublicId?: boolean;
  loadSession?(opts: LoadAgentSessionOptions): Promise<AgentSession>;
  /** Opt in only for failures where another native load is safe, never for ambiguous timeouts. */
  isNativeResumeRetryable?(error: unknown): boolean;
  /**
   * The native session id a stored chat binding resumes, read the way this
   * runtime records it, or null when the binding has none. A host asks the
   * runtime first and falls back to its own column rule only when absent.
   */
  resumeTokenFromBinding?(binding: RuntimeResumeBinding | null | undefined): string | null;
  /**
   * Runtime-owned teardown for a live session. Callers should use this instead
   * of casting AgentSession to runtime-specific dispose/destroy methods so the
   * runtime can keep its private maps, process/slot ownership, and
   * sessionRegistry in sync.
   */
  releaseSession(sessionId: string, expectedOwner?: RuntimeSessionOwner): Promise<void> | void;
  /**
   * Whether an idle live chat session may be released now, as far as the
   * runtime can tell (its native turns, background work, idle time). The
   * host checks its own turns and whether the next message can resume the
   * session natively, then calls releaseSession. Runtimes that release idle
   * sessions themselves (Codex) leave this undefined.
   */
  idleRelease?(sessionId: string, now: number): IdleReleaseVerdict;
  /**
   * Stop the background work that keeps an idle session past its cap
   * (idleRelease said `stop_background`); a later idleRelease releases it.
   */
  stopIdleBackgroundWork?(sessionId: string): Promise<void>;
  /**
   * Removes what this runtime stored on disk for a session the host released
   * (its native transcript, session directories and index entries), for the
   * sessions a host opened `ephemeral` and for the leftovers of ones it could
   * not discard before (DESIGN-v2 §3.2, §3.7). Idempotent. Never touches a
   * session the runtime still holds: that answers `deferred`. Declared with
   * RuntimeTopology.ephemeralSessions; absent means the host has nothing to
   * call. W1-A implements it (Claude: the cwd's `projects/<slug>/<id>.jsonl`,
   * `<id>/` and `session-env/<id>/` only; Codex: the scratch home, or
   * `thread/delete`; Pi: the scope directory; Kiro: `session/delete`, or its
   * files after checking their cwd). W1-B's chatManager.discardEphemeralSession
   * and W2-G1a's boot cleanup call it.
   */
  discardNativeSession?(input: NativeSessionDiscardInput): Promise<NativeSessionDiscardResult>;
  /**
   * Removes native files nothing can use again, whoever released them: the
   * leftovers of purged chats and finished Runs, and transcripts past their
   * retention. The host calls it once after boot and then daily, for every
   * runtime that has it. Idempotent; never touches a session the runtime
   * holds; the result is only for logs.
   */
  sweepNativeStorage?(): Promise<unknown> | unknown;
  listModes?(sessionId: string): Promise<SessionMode[]>;
  /**
   * The skills this runtime would load for a folder, without starting a
   * chat turn. The host's own skill library is not included unless the
   * runtime reports it like any other skill. The host keeps the listings
   * it gets and asks again when it wants a newer one, so an implementation
   * caches only what its runtime itself tells it when to forget (Codex's
   * skills/changed). A listing may need a short-lived process (Codex
   * app-server, a Claude initialize probe) but never a model call; it
   * rejects when the runtime cannot list.
   */
  listSkills?(opts: ListRuntimeSkillsOptions): Promise<RuntimeSkillListing>;
  /**
   * The commands a chat on this runtime runs before a live session lists
   * its own (AgentSessionState.commands): what its sessions' executeCommand
   * answers without a model turn, each with what it does, so a host can
   * offer them, and keep skills from taking their names, in a chat that has
   * no session yet. It includes the ones only some versions of the runtime,
   * or some sessions, support; a live session's state, where every command
   * executeCommand runs has kind 'command', names the ones that session
   * runs, so a host prefers that list once a session has reported it. The
   * host's own commands are not included. Absent: none.
   */
  hostCommands?(): AgentCommand[];
  listModels?(opts?: { provider?: string; ownerUserId?: string }): Promise<ModelInfo[]>;
  /** Refresh a dynamic model catalog from the underlying runtime. */
  refreshModels?(): Promise<ModelInfo[]>;
  /**
   * Map a persisted model id onto the id this runtime's catalog uses for the
   * same model (for example a legacy alias onto its concrete id). Lets the
   * model sanitizer keep a user's choice instead of resetting it when a
   * catalog switches id scheme. Returns the input unchanged when unknown.
   */
  canonicalModelId?(modelId: string): string;
  /**
   * Force a fresh connectivity check for a cwd, tearing down any stale
   * process/connection first. Powers the "Test Connection" affordance the UI
   * shows after a connection-class turn failure. Resolves `{ ok }` when the
   * runtime can reach its backend again, or `{ ok: false, detail }` with a
   * human-readable reason. Optional: runtimes without it fall back to warm().
   */
  checkHealth?(cwd: string, opts?: { model?: string | null }): Promise<{ ok: boolean; detail?: string }>;
  /**
   * Replace the processes this runtime keeps warm for new chats, after a
   * host setting that a process reads only when it starts (its spawn
   * environment) changed. Running chats keep theirs. Runtimes that keep no
   * warm processes leave it undefined.
   */
  refreshWarmSessions?(): void;
  /**
   * Sidecar thread-title generation on a cheap model owned by this runtime
   * (for example Luna for Kiro). Runs in parallel with the main turn so the
   * sidebar stops showing "Untitled" before the agent has
   * finished thinking. Resolves `null` when the runtime cannot produce a
   * title; callers fall back to the agent's own title sentinel. Runtimes that
   * generate titles inside the session (Claude, Codex) leave this undefined.
   */
  generateTitle?(opts: GenerateTitleOptions): Promise<string | null>;
  /**
   * One direct structured answer on a cheap model, for a host's background
   * work such as memory extraction: a system prompt and a prompt in, a JSON
   * value meant to match `schema` out. No tools, no session, no user or
   * project settings and nothing persisted. The runtime enforces the schema
   * where its model API can; the host validates the value either way.
   * Runtimes without such a call leave it undefined, and hosts open a
   * session instead.
   */
  completeStructured?(opts: StructuredCompletionOptions): Promise<StructuredCompletion>;
  shutdown(): Promise<void>;
}

export interface StructuredCompletionOptions {
  system: string;
  prompt: string;
  /** JSON Schema of the answer: an object whose properties are all listed. */
  schema: Record<string, unknown>;
  /** The model; absent or null: the runtime's cheap model when it has one (its title model, a small model the account lists), else its default. */
  model?: string | null;
  /** The provider of `model`, for a runtime with providers; others ignore it. */
  provider?: string | null;
  /** Default: low. */
  reasoning?: AgentReasoning | null;
  /** The user whose credentials the call uses, where the runtime keeps them per user. */
  ownerUserId?: string | null;
  /** Default: 120 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface StructuredCompletionUsage {
  inputTokens: number;
  outputTokens: number;
  /** Prompt tokens read from, or written to, the provider's cache, when it reports them. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface StructuredCompletion {
  /** The parsed answer, or null when the model gave none. */
  value: unknown;
  /** The answer as the model wrote it, for a repair prompt or a log. */
  text: string;
  /** The model that answered, when known. */
  model: string | null;
  /** What the call used, when the runtime reports it. */
  usage: StructuredCompletionUsage | null;
}

export interface GenerateTitleOptions {
  /** The user's first message, as shown in the UI (no mention expansion). */
  userText: string;
  /** Quoted or selected text the user is replying to; gives the title subject context. */
  contextText?: string;
  /** Workspace folder of the chat that needs a title. Runtimes may ignore it. */
  cwd?: string | null;
  /** The chat's owner, for a runtime that resolves keys and configuration per user. Others ignore it. */
  ownerUserId?: string | null;
  /** The chat's session id, for a runtime that titles with the session's own provider and model. Others ignore it. */
  sessionId?: string;
  signal?: AbortSignal;
}

export interface VerifyProviderKeyOptions {
  provider?: string;
  key?: string;
  model?: string;
}

export interface VerifyProviderKeyResult {
  ok: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  error?: string;
}

/**
 * Sub-interface for runtimes that surface a multi-provider catalog and
 * verifiable API keys (currently Pi). The registry does not require this;
 * routes/agent.ts uses `hasProviders` to narrow before calling.
 */
export interface AgentRuntimeWithProviders extends AgentRuntime {
  listProviders(): Promise<AgentProviderInfo[]>;
  verifyProviderKey(opts: VerifyProviderKeyOptions, ownerUserId?: string): Promise<VerifyProviderKeyResult>;
}

export function hasProviders(runtime: AgentRuntime): runtime is AgentRuntimeWithProviders {
  return runtime.capabilities.apiKeys === true
    && typeof (runtime as AgentRuntimeWithProviders).listProviders === "function"
    && typeof (runtime as AgentRuntimeWithProviders).verifyProviderKey === "function";
}

export interface ProviderEnvBinding {
  provider: string;
  envVars: string[];
}

// ---------------------------------------------------------------------------
// Owner equality and assertion helpers
// ---------------------------------------------------------------------------

/** Whether a person drives the owner's session (interactive) or nobody watches it (headless). */
export function ownerMode(owner: RuntimeSessionOwner): RuntimeOwnerMode {
  const mode: unknown = owner.mode;
  if (mode === 'interactive' || mode === 'headless') return mode;
  throw new Error(`Unknown runtime session owner mode: ${JSON.stringify(mode)}`);
}

/** The interactive owner keyed by a session's public id: the owner of a session whose host names none. */
export function interactiveOwner(key: string): RuntimeSessionOwner {
  return { mode: 'interactive', key };
}

/**
 * Equality for two `RuntimeSessionOwner` values: the same mode and the same key.
 * `hostRef` takes no part: the host's key alone identifies its owner.
 *
 * This function is the single authoritative owner-matching predicate. Internal
 * modules (sessionRegistry, runWorkerTools, release guards) should delegate
 * here instead of duplicating the comparison.
 */
export function sameOwner(left: RuntimeSessionOwner, right: RuntimeSessionOwner): boolean {
  return ownerMode(left) === ownerMode(right) && left.key === right.key;
}

/**
 * Asserts that `actual` is structurally equal to `expected`.
 * Throws a descriptive error when ownership does not match — used as a
 * release guard by `AgentRuntime.releaseSession()` implementations and
 * by `submit_agent_result` validation.
 */
export function assertOwner(actual: RuntimeSessionOwner, expected: RuntimeSessionOwner): void {
  if (!sameOwner(actual, expected)) {
    throw new Error(
      `Owner mismatch: expected ${ownerLabel(expected)}, got ${ownerLabel(actual)}`,
    );
  }
}

/**
 * Returns a human-readable label for an owner, safe for error messages and logs.
 * Never includes credentials or secrets.
 */
export function ownerLabel(owner: RuntimeSessionOwner): string {
  return `${ownerMode(owner)}(${owner.key})`;
}

// ---------------------------------------------------------------------------
// Session identity documentation
// ---------------------------------------------------------------------------

/**
 * Session identity contract:
 *
 * Every runtime session exposes two distinct identities:
 *
 * 1. **Public session id** (`AgentSession.id`):
 *    - The owner's key, chosen by the host (Michi: a chat's node id, an
 *      Agent Run's Attempt id).
 *    - This is the key used by ChatHub, MCP slots, session registry, and all
 *      product-level routing.
 *
 * 2. **Native session id** (`AgentSession.nativeSessionId`):
 *    - A runtime-private transport/process identifier that may differ from the
 *      public id (e.g. Kiro ACP session id, Codex thread id).
 *    - Used only for native resume and internal runtime bookkeeping.
 *    - Persisted as a private `nativeResumeToken` in the Attempt recovery
 *      metadata and MUST NOT be surfaced to the frontend or backup exports.
 *    - May be `null` for runtimes that do not support native resume (e.g. Pi).
 *
 * Invariant: `session.id === owner.key`.
 */
