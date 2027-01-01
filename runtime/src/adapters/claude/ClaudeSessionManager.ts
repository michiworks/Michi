import { randomUUID } from 'node:crypto';
import { PendingSessionAcquisitions, assertSessionReusable, sessionIdentity } from '../../core/sessionAcquisition';
import { interactiveOwner, sameOwner } from '../../contract/types';
import { SessionLifecycleOwner } from '../../core/sessionLifecycle';
import { normalizeWorkspaceCwd } from '../../core/pathSandbox';
import type {
  AgentReasoning,
  AgentSession,
  ChatMessage,
  IdleReleaseVerdict,
  RuntimePermissionBroker,
  RuntimeSessionOwner,
  RuntimeToolProfile,
} from '../../contract/types';
import type { AgentToolBridge } from '../../contract/tools';
import type { McpSlotProvider } from '../../contract/mcp';
import { ownerMode, type MetadataOutputMode, type RuntimeHost } from '../../contract/host';
import type { ClaudeAdapterOptions } from './claudeAdapterOptions';
import { ClaudeSession, type ClaudeSessionDeps, type SelfTurnInfo } from './ClaudeSession';
import { ClaudeWarmPool } from './ClaudeWarmPool';

/** How long after its last use an idle session holding background work is never reclaimed. */
export const BACKGROUND_RECLAIM_PROTECT_MS = 6 * 60 * 60_000;

export class ClaudeConcurrencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeConcurrencyError';
  }
}

export interface ClaudeSessionManagerDeps {
  bridge: AgentToolBridge;
  mcpRegistry: McpSlotProvider;
  options: ClaudeAdapterOptions;
  concurrencyCap: number;
  currentModel: string;
  poolDisabled?: boolean;
  waitForWarm?: boolean;
  sessionsPerSlot?: number;
  onSelfTurn?: (info: SelfTurnInfo & { session: AgentSession }) => void;
  /**
   * The runtime titles chats beside the turn (ClaudeRuntime.generateTitle),
   * so the stable prompt asks for no [TITLE:] line. Fixed for the manager's
   * life: warm and cold spawns share one prompt.
   */
  sidecarTitles?: boolean;
}

export interface CreateClaudeSessionOptions {
  id: string;
  forkFromNativeSessionId?: string;
  owner?: RuntimeSessionOwner;
  cwd: string;
  parentChatId?: string;
  workspaceId?: string | null;
  model?: string | null;
  firstTurnPrefix?: string;
  ownerUserId?: string | null;
  /** Default true. Gates only the per-turn follow-up reminder. */
  enableFollowUps?: boolean;
  replayHistory?: ChatMessage[];
  toolProfile?: RuntimeToolProfile;
  permissionBroker?: RuntimePermissionBroker;
  profileHash?: string | null;
  reasoning?: AgentReasoning | null;
  /** NewAgentSessionOptions.ephemeral: never a warm process, never persisted (ClaudeSessionDeps.ephemeral). */
  ephemeral?: boolean;
  /** RuntimeSessionBootstrapOptions.outputSchema of a headless owner (ClaudeSessionDeps.outputSchema). */
  outputSchema?: Record<string, unknown>;
}

export interface LoadClaudeSessionOptions {
  id: string;
  parentChatId?: string;
  owner?: RuntimeSessionOwner;
  cwd: string;
  workspaceId?: string | null;
  model?: string | null;
  externalSessionId: string;
  ownerUserId?: string | null;
  replayHistory?: ChatMessage[];
  bootstrapInstructions?: string;
  toolProfile?: RuntimeToolProfile;
  permissionBroker?: RuntimePermissionBroker;
  profileHash?: string | null;
  reasoning?: AgentReasoning | null;
  enableFollowUps?: boolean;
  outputSchema?: Record<string, unknown>;
}

export interface ClaudeSessionManagerStats {
  cap: number;
  active: number;
  warm: number;
  pending: number;
  total: number;
}

export class ClaudeSessionManager {
  private readonly acquisitions = new PendingSessionAcquisitions<ClaudeSession>();
  private readonly active = new Map<string, ClaudeSession>();
  private readonly pendingSessions = new Set<ClaudeSession>();
  private readonly pool: ClaudeWarmPool;
  private readonly metadataOutputMode: MetadataOutputMode;
  private readonly host: RuntimeHost;
  private pendingSpawns = 0;
  /**
   * One CLI process per session; warm processes are pool entries that count
   * against the cap. The warm pool stays its own policy (ClaudeWarmPool):
   * its rule, a profile-neutral process rebound to a chat on take, has no
   * counterpart on a shared daemon or a per-folder kiro-cli.
   */
  private readonly lifecycle: SessionLifecycleOwner;

  constructor(private readonly deps: ClaudeSessionManagerDeps) {
    this.host = deps.options.host;
    this.metadataOutputMode = this.host.prompt.followUpsMetadataOutputMode(false, this.host.prompt.followUpsExperimentMode());
    this.pool = new ClaudeWarmPool({
      spawner: (cwd, model) => this.spawnWarmSession(cwd, model),
      perf: deps.options.host.observability.perf,
      currentModel: deps.currentModel,
      disabled: deps.poolDisabled,
      sessionsPerSlot: deps.sessionsPerSlot,
    });
    this.lifecycle = new SessionLifecycleOwner({
      topology: 'per-session',
      nativeResume: true,
      idleTimeoutMs: deps.options.limits.sessionIdleTtlMs,
      processCap: deps.concurrencyCap,
      warmPoolSize: deps.poolDisabled ? 0 : this.pool.sessionsPerSlot,
      turns: () => this.host.backgroundTurns,
      owner: (id) => this.active.get(id)?.owner,
      acquisitions: this.acquisitions,
      nativeIdle: (id) => {
        const session = this.active.get(id)!;
        // A check-in session has no transcript to resume; its own discard ends it.
        if (session.ephemeral) return { blocker: 'ephemeral' };
        const blocker = session.idleReleaseBlocker();
        return blocker ? { blocker } : { since: session.getIdleSince() };
      },
      dispose: (id) => this.disposeSession(id),
    });
  }

  private get shuttingDown(): boolean { return this.lifecycle.isClosing; }

  waitForRelease(id: string): Promise<void> { return this.acquisitions.waitForRelease(id); }

  get(id: string): ClaudeSession | undefined {
    return this.active.get(id);
  }

  /** A session under this id is live, opening or still being released: its native files are not to be touched. */
  holds(id: string): boolean {
    return this.active.has(id) || this.acquisitions.has(id);
  }

  /**
   * ClaudeRuntime.idleRelease: a live chat session, not ephemeral, not
   * being acquired and not held by its owner's turn, whose process has
   * nothing to keep it (idleReleaseBlocker) and that nothing has used for
   * limits.sessionIdleTtlMs. Warm processes are not in `active`, so they
   * never come up here.
   */
  idleRelease(id: string, now: number): IdleReleaseVerdict {
    return this.lifecycle.idleRelease(id, now);
  }

  getCompatible(
    id: string,
    owner: RuntimeSessionOwner,
    profileHash: string | null,
    ownerUserId: string | null,
  ): ClaudeSession | undefined {
    const existing = this.active.get(id);
    return existing && assertSessionReusable(existing, { owner, ownerUserId, profileHash }, (session) => session.getOwnerUserId());
  }

  stats(): ClaudeSessionManagerStats {
    const active = this.active.size;
    const warm = this.pool.size();
    const pending = this.pendingSpawns;
    return {
      cap: this.deps.concurrencyCap,
      active,
      warm,
      pending,
      total: active + warm + pending,
    };
  }

  async warm(cwd: string, model?: string | null): Promise<void> {
    if (this.deps.poolDisabled) return;
    const targetModel = model ?? this.host.config.defaultModel('claude');
    if (targetModel) {
      await this.pool.notifyModelChange(targetModel);
    }
    // Keyed by the canonical folder, as createFreshSession looks it up.
    await this.pool.registerWorkspace(normalizeWorkspaceCwd(cwd));
  }

  async notifyModelChange(model: string): Promise<void> {
    await this.pool.notifyModelChange(model);
  }

  /** AgentRuntime.refreshWarmSessions: the pool's processes started with the old spawn settings. */
  refreshWarmPool(): void {
    this.pool.refresh();
  }

  async createSession(opts: CreateClaudeSessionOptions): Promise<ClaudeSession> {
    return this.acquireSession(opts, () => this.createFreshSession(opts));
  }

  private acquireSession(opts: CreateClaudeSessionOptions | LoadClaudeSessionOptions,
    create: () => Promise<ClaudeSession>): Promise<ClaudeSession> {
    const { owner } = sessionIdentity(opts.owner, opts.id);
    return this.acquisitions.acquire(opts.id, create, (session) => assertSessionReusable(session,
      { owner, ownerUserId: opts.ownerUserId, profileHash: opts.profileHash }, (s) => s.getOwnerUserId()));
  }

  private sessionOptions(opts: CreateClaudeSessionOptions | LoadClaudeSessionOptions, owner: RuntimeSessionOwner): ClaudeSessionDeps {
    return {
      nodeId: opts.id,
      owner,
      cwd: opts.cwd,
      workspaceId: opts.workspaceId ?? null,
      parentChatId: opts.parentChatId,
      model: opts.model ?? undefined,
      systemPromptAppend: this.systemPromptFor(opts.toolProfile, owner),
      mcpRegistry: this.deps.mcpRegistry,
      bridge: this.deps.bridge,
      options: this.deps.options,
      ownerUserId: opts.ownerUserId ?? null,
      profileHash: opts.profileHash ?? null,
      replayHistory: opts.replayHistory,
      toolProfile: opts.toolProfile,
      permissionBroker: opts.permissionBroker,
      reasoning: opts.reasoning ?? null,
      ...(opts.outputSchema ? { outputSchema: opts.outputSchema } : {}),
    };
  }

  private async createFreshSession(opts: CreateClaudeSessionOptions): Promise<ClaudeSession> {
    if (this.shuttingDown) {
      throw new ClaudeConcurrencyError('ClaudeRuntime is shutting down');
    }
    const owner = opts.owner ?? interactiveOwner(opts.id);
    const existing = this.getCompatible(opts.id, owner, opts.profileHash ?? null, opts.ownerUserId ?? null);
    if (existing) return existing;

    const model = opts.model ?? this.host.config.defaultModel('claude');
    // Warm sessions are intentionally profile-neutral chat resources: their
    // processes run unrestricted. A Run attempt, or any session with a tool
    // profile or permission broker, has immutable tools/permissions/profile
    // state and must cold-spawn unless a future pool explicitly keys those
    // dimensions.
    const poolable = ownerMode(owner) === 'interactive' && !opts.profileHash && !opts.forkFromNativeSessionId
      && !opts.toolProfile && !opts.permissionBroker && !opts.ephemeral;
    // The pool's folders are canonical (warm), whichever path the caller spelled.
    const poolCwd = poolable ? normalizeWorkspaceCwd(opts.cwd) : opts.cwd;
    const servesChat = (warm: ClaudeSession) => warm.servesEffortOf(opts.reasoning ?? null, opts.ownerUserId ?? null);
    let session = poolable ? this.pool.take(poolCwd, model, servesChat) : undefined;
    let coldSpawned = false;
    let releaseReservation: (() => void) | undefined;
    let releasePending: (() => void) | undefined;

    try {
      if (!session && poolable && !this.deps.poolDisabled && this.deps.waitForWarm) {
        session = await this.pool.waitForInflight(poolCwd, model, servesChat);
      }
      if (session) {
        session.rebindIdentity(opts.id, opts.id, {
          workspaceId: opts.workspaceId ?? null,
          ownerUserId: opts.ownerUserId ?? null,
          owner,
          profileHash: opts.profileHash ?? null,
          toolProfile: opts.toolProfile,
          permissionBroker: opts.permissionBroker,
          reasoning: opts.reasoning ?? null,
          replayHistory: opts.replayHistory,
        });
      } else {
        this.host.observability.perf.mark('warmpool:cold_spawn', { cwd: opts.cwd, model, waitForWarm: !!this.deps.waitForWarm });
        releaseReservation = await this.reserveSlot('active');
        session = new ClaudeSession(opts.id, {
          ...this.sessionOptions(opts, owner),
          ...(opts.ephemeral ? { ephemeral: true } : {}),
        });
        releasePending = this.trackPendingSession(session);
        await session.spawnFresh(opts.forkFromNativeSessionId);
        coldSpawned = true;
      }

      if (opts.firstTurnPrefix) {
        session.setFirstTurnPrefix(opts.firstTurnPrefix);
      }
      if (opts.enableFollowUps === false) {
        session.setEnableFollowUps(false);
      }
      if (!this.registerActiveSession(opts.id, session)) {
        throw new Error('Claude session exited during creation');
      }
      // After the chat's own process, so the two starts do not compete.
      if (coldSpawned && poolable) this.pool.replenish(poolCwd, model);
      return session;
    } catch (err) {
      await session?.dispose().catch(() => {});
      throw err;
    } finally {
      releasePending?.();
      releaseReservation?.();
    }
  }

  async loadSession(opts: LoadClaudeSessionOptions): Promise<ClaudeSession> {
    return this.acquireSession(opts, () => this.restoreSession(opts));
  }

  private async restoreSession(opts: LoadClaudeSessionOptions): Promise<ClaudeSession> {
    if (this.shuttingDown) {
      throw new ClaudeConcurrencyError('ClaudeRuntime is shutting down');
    }
    const owner = opts.owner ?? interactiveOwner(opts.id);
    const existing = this.getCompatible(opts.id, owner, opts.profileHash ?? null, opts.ownerUserId ?? null);
    if (existing) return existing;

    const releaseReservation = await this.reserveSlot('active');
    const session = new ClaudeSession(opts.id, this.sessionOptions(opts, owner));
    const releasePending = this.trackPendingSession(session);

    try {
      await session.spawnResume(opts.externalSessionId);
      if (opts.enableFollowUps === false) session.setEnableFollowUps(false);
      if (opts.bootstrapInstructions) session.setFirstTurnPrefix(opts.bootstrapInstructions);
      if (!this.registerActiveSession(opts.id, session)) {
        throw new Error('Claude session exited during resume');
      }
      return session;
    } catch (err) {
      await session.dispose().catch(() => {});
      throw err;
    } finally {
      releasePending();
      releaseReservation();
    }
  }

  async releaseSession(sessionId: string, expectedOwner?: RuntimeSessionOwner): Promise<void> {
    return this.lifecycle.release(sessionId, expectedOwner, 'manual_shutdown');
  }

  private async disposeSession(sessionId: string): Promise<void> {
    const session = this.active.get(sessionId);
    if (session) {
      await session.dispose();
    }
    if (this.active.get(sessionId) === session) {
      this.active.delete(sessionId);
      this.host.sessions.dropSession(sessionId);
    }
  }

  async shutdown(): Promise<void> {
    let poolShutdown: Promise<void> | undefined;
    await this.lifecycle.shutdown(
      // Starts first: a warm or cold spawn must not land after its pool or slot is gone.
      async () => {
        poolShutdown = this.pool.shutdown();
        await Promise.allSettled([...this.pendingSessions].map((s) => s.dispose()));
      },
      () => poolShutdown,
      async () => {
        await Promise.allSettled([...this.active.values()].map((s) => s.dispose()));
        this.pendingSessions.clear();
        this.active.clear();
      },
    );
  }

  /**
   * The same text for a fresh, restored or warm session of one profile: a
   * warm session must equal a cold ordinary spawn byte for byte. A restricted
   * profile has no AskUserQuestion; the assistant does, through its native tools.
   * Every profile (a primary Agent's) goes along, so the prompt names only
   * the tools that profile has. A warm session has no owner yet.
   */
  private systemPromptFor(toolProfile: RuntimeToolProfile | undefined, owner: RuntimeSessionOwner | null): string {
    const restricted = this.host.profile.isRestricted(toolProfile);
    return this.host.prompt.stableSystemPrompt(owner, this.metadataOutputMode,
      !restricted && toolProfile?.assistant !== true, !restricted, restricted, toolProfile, this.deps.sidecarTitles !== true);
  }

  private async spawnWarmSession(cwd: string, model: string): Promise<ClaudeSession> {
    if (this.shuttingDown) {
      throw new ClaudeConcurrencyError('ClaudeRuntime is shutting down');
    }
    const releaseReservation = await this.reserveSlot('warm');
    const anonymousId = randomUUID();
    const session = new ClaudeSession(anonymousId, {
      nodeId: anonymousId,
      persistNativeIdentity: false,
      owner: interactiveOwner(anonymousId),
      cwd,
      workspaceId: null,
      model,
      systemPromptAppend: this.systemPromptFor(undefined, null),
      mcpRegistry: this.deps.mcpRegistry,
      bridge: this.deps.bridge,
      options: this.deps.options,
    });
    const releasePending = this.trackPendingSession(session);

    try {
      await session.spawnFresh();
      await session.warmInit();
      return session;
    } catch (err) {
      await session.dispose().catch(() => {});
      throw err;
    } finally {
      releasePending();
      releaseReservation();
    }
  }

  private async reserveSlot(kind: 'active' | 'warm'): Promise<() => void> {
    if (this.shuttingDown) {
      throw new ClaudeConcurrencyError('ClaudeRuntime is shutting down');
    }
    // Warm spawns never evict other warm entries: with multi-session slots,
    // a landed entry immediately triggers a refill, so evict-for-warm churns
    // the pool forever when the cap is at or below the warm target. At cap,
    // this throws and spawnWarmSlot swallows it; take() misses and the
    // caller cold-spawns.
    const evict = kind === 'active'
      ? async () => await this.pool.evictOldest('capacity_evicted_for_active') || await this.reclaimActiveSession()
      : null;
    return this.lifecycle.admit(() => this.totalCount(), evict, () => new ClaudeConcurrencyError(
      `ClaudeRuntime concurrency limit ${this.deps.concurrencyCap} reached; no idle sessions were reclaimable`,
    ), () => {
      this.pendingSpawns += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.pendingSpawns = Math.max(0, this.pendingSpawns - 1);
      };
    });
  }

  private trackPendingSession(session: ClaudeSession): () => void {
    this.pendingSessions.add(session);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingSessions.delete(session);
    };
  }

  private totalCount(): number {
    return this.active.size + this.pool.size() + this.pendingSpawns;
  }

  private registerActiveSession(id: string, session: ClaudeSession): boolean {
    this.active.set(id, session);
    session.onDisposed(() => {
      if (this.active.get(id) !== session) return;
      this.active.delete(id);
      this.host.sessions.dropSession(id);
    });
    if (this.active.get(id) !== session) {
      return false;
    }
    const onSelfTurn = this.deps.onSelfTurn;
    if (onSelfTurn && ownerMode(session.owner) === 'interactive') {
      session.onSelfTurn((info) => {
        // ClaudeSession always reports its own owner, so sameOwner holds in
        // production; the binding constraint is info.owner.key === id, the
        // session's registered public id. Keep both.
        if (this.active.get(id) !== session
          || info.chatId !== id
          || ownerMode(session.owner) !== 'interactive'
          || !sameOwner(info.owner, session.owner) || info.owner.key !== id
          || info.ownerUserId !== session.getOwnerUserId()) {
          // The Session catches callback failures and drains the claimed
          // iterator before releasing its idle-pump mutex.
          throw new Error('self turn runtime no longer matches its registered owner');
        }
        onSelfTurn({ ...info, session });
      });
    }
    this.host.sessions.registerSession(session as AgentSession, session.getOwnerUserId(), session.owner);
    return true;
  }

  private async reclaimActiveSession(): Promise<boolean> {
    const now = Date.now();
    // An idle chat may still run a background workflow or subagent inside
    // its CLI process; reclaiming it kills that work or loses a completion
    // no turn has reported yet. Protected for BACKGROUND_RECLAIM_PROTECT_MS
    // after its last use, then reclaimable only after every other idle
    // session, so work whose completion never arrives cannot hold a slot
    // forever. The renderer then reads its agents as interrupted.
    const holdsBackground = (session: ClaudeSession) => session.getState() === 'idle' && session.hasBackgroundWork();
    const candidates = [...this.active.entries()]
      .filter(([, session]) => {
        // A completed answer can leave its owner turn running cleanup in this process.
        if (this.lifecycle.ownerTurnActive(session.owner)) return false;
        const state = session.getState();
        if (holdsBackground(session) && now - session.getLastUsedAt() < BACKGROUND_RECLAIM_PROTECT_MS) return false;
        return state === 'crashed' || state === 'disposed' || state === 'idle';
      })
      .sort(([, a], [, b]) => {
        const stateRank = (s: ClaudeSession) => {
          const state = s.getState();
          if (state === 'crashed' || state === 'disposed') return 0;
          return holdsBackground(s) ? 2 : 1;
        };
        return stateRank(a) - stateRank(b) || a.getLastUsedAt() - b.getLastUsedAt();
      });

    const first = candidates[0];
    if (!first) return false;
    const [id, session] = first;
    await session.dispose();
    if (this.active.get(id) === session) {
      this.active.delete(id);
      this.host.sessions.dropSession(id);
    }
    return true;
  }
}
