import { assertReleaseOwnership } from '../runs/runtimeRunAdapter';
import type { RuntimeDescriptor } from "michi-runtime/internal/contract/descriptor";
import { PI_RUNTIME_DESCRIPTOR, PI_CORE_RUNTIME_DESCRIPTOR } from "./piDescriptor";
import type {
    AgentCapabilities,
    AgentProviderInfo,
    AgentRuntimeWithProviders,
    AgentSession,
    ForkAgentSessionOptions,
    GenerateTitleOptions,
    ListRuntimeSkillsOptions,
    LoadAgentSessionOptions,
    ModelInfo,
    NativeSessionDiscardInput,
    NativeSessionDiscardResult,
    NewAgentSessionOptions,
    RuntimeSessionOwner,
    RuntimeSkill,
    RuntimeSkillListing,
    SessionMode,
    StructuredCompletion,
    StructuredCompletionOptions,
    VerifyProviderKeyOptions,
    VerifyProviderKeyResult,
} from "../types";
import type { AgentToolBridge } from "../toolBridge";
import { chatNodeOf, chatOwner, isRunOwner, runIdOfOwner } from "../ownerMapping";
import type { PlanEntry } from "michi-shared";
import { PendingSessionAcquisitions, assertSessionReusable, sessionIdentity } from "../sessionAcquisition";
import { PiSession, type PiSessionDeps } from "./PiSession";
import { PI_MODES } from "./piModes";
import { isMetaAgentProfile } from "../metaAgentGuard";
import { createPiSession, parsePiRunResumeToken, piHostHistory, selectPiSessionKind, shouldNavigatePiTreeOnMichiBranch } from "./PiSdkSession";
import {
    discardPiChatScopesById, discardPiRunScopes, discardPiSdkSessionDirectory, piRunScopeResumable, piSdkScopeOf,
    piSdkSessionDirectory, seedPiForkTranscript, sweepPiSdkSessions,
    type PiEphemeralSessionDeps, type PiSdkSweepResult,
} from "./piSdkHarness";
import * as sessionRegistry from "../sessionRegistry";
import { buildPreamble, buildFormatReminder } from "../preamble";
import { userInstructionsFor } from "../userInstructions";
import { artifactToolsForProfile } from "../artifactToolNames";
import { isAssistantProfile, isCompanionProfile } from "../../assistant/policy";
import { isMaintenanceProfile } from '../maintenancePolicy';
import { renderBranchContext } from "../../services/branchBoundary";
import {
    getModelAttemptIds,
    listPiModels,
    listProviderInfos,
    getProviderBaseUrl,
    providerBaseUrlFromEnv,
    selectDefaultModelId,
    verifyPiProviderKey,
} from "./piProviders";
import { getRuntimeDeps } from "../runtimeDeps";
import { NativeResumeUnavailableError } from "michi-runtime/internal/contract/errors";
import { rowsToAgentMessages } from "./historyAdapter";
import { log } from '../../services/logger';
import { completePiStructured, generatePiTitle } from "./piStructured";
import { DEFAULT_TITLE_TIMEOUT_MS, withTitleTimeout } from "../../services/titleGeneration";
import { skillsAvailable } from "../../services/skills/paths";

/** An assistant session's head: the Companion's for its closed profile, else the Michi assistant's. */
function assistantHead(profile: NewAgentSessionOptions['toolProfile']): "companion" | "assistant" {
    return isCompanionProfile(profile) ? "companion" : "assistant";
}

/**
 * AgentRuntime adapter for the @earendil-works/pi-ai package.
 *
 * Capabilities:
 *   - providerModels=true (a single binary catalog of providers/models is
 *     advertised; the active one is read from agentConfig)
 *   - reasoning=true / apiKeys=true / saveContext=true / spawnBranches=true
 *     (saveContext covers both save_artifact and update_artifact tools)
 *   - modes=false / permissions=true / warmSessions=false
 *
 * Pi uses a scoped SDK transcript per Michi session. SQLite remains the
 * authoritative host history; a native checkpoint must match before recovery.
 * MICHI_PI_SESSION_SDK=0 selects the agent-core rollback engine.
 *
 * Provider env bindings are registered with secrets.ts by runtimeFactories,
 * not by this class — keeps registration symmetric across runtimes.
 */
export interface PiRuntimeSdkOptions {
    /** Trusted host factories only; resolved separately for every owner scope. */
    extensionFactories?: (scope: {
        sessionId: string; owner: RuntimeSessionOwner; ownerUserId: string | null;
        workspaceId: string | null;
    }) => PiSessionDeps['sdkExtensionFactories'];
}

/**
 * Which skills the preamble names: a chat whose session loads the library's
 * folders (PiSession's skillPaths, given wherever it is not host-prompt
 * only) has them listed by Pi itself, so only the built-in ones.
 */
function piHostSkills(owner: RuntimeSessionOwner, toolProfile: NewAgentSessionOptions["toolProfile"]): { hostSkills?: { librarySkillsLoaded: boolean } } {
    if (isRunOwner(owner) || toolProfile?.restricted === true || isMetaAgentProfile(toolProfile)
        || isMaintenanceProfile(toolProfile) || isAssistantProfile(toolProfile)) return {};
    return { hostSkills: { librarySkillsLoaded: true } };
}

/** The prefix of a Run session's nativeSessionId; PiSdkSession makes it, the rest is the scope's Attempt id. */
const RUN_SCOPE_ID_PREFIX = 'pi-run:v1:';
/** The preamble's note that a chat's history is a copy of its parent's (a native fork). */
function forkParentNote(parentId: string): { nativeForkParentNodeId: string } {
    return { nativeForkParentNodeId: parentId };
}

/** Retired transcripts nothing reads: kept this long for a look after a mishap. */
const RETIRED_TRANSCRIPT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** A scope with no index (from before there were any) goes after this long untouched; the host's tombstone TTL. */
const LEGACY_SCOPE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export class PiRuntime implements AgentRuntimeWithProviders {
    public readonly id = "pi" as const;
    public readonly label = "Pi (multi-provider)";
    /** Pi's Approve for me is rule-based (piApproveForMe.ts), with no classifier. */
    public readonly approveForMe = true;
    public readonly capabilities: AgentCapabilities = {
        modes: true,
        permissions: true,
        models: true,
        providerModels: true,
        reasoning: true,
        supportedReasoningLevels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        apiKeys: true,
        warmSessions: false,
        saveContext: true,
        spawnBranches: true,
        // Public bindings use Michi ids and loadSession. Native restoration is
        // an internal checkpointed optimization, not a separate resume-token API.
        nativeResume: false,
        // submit_result is an in-process tool here (piTools.ts), not Michi's MCP server.
        structuredOutput: 'tool',
    };
    public get descriptor(): RuntimeDescriptor {
        return selectPiSessionKind() === 'sdk' ? PI_RUNTIME_DESCRIPTOR : PI_CORE_RUNTIME_DESCRIPTOR;
    }

    /**
     * The SDK engine keys its transcripts by the public session id, so the host
     * forks by node id (AgentRuntime.forkByPublicId). The agent-core rollback
     * keeps no transcript to fork.
     */
    public get forkByPublicId(): boolean {
        return selectPiSessionKind() === 'sdk';
    }

    private readonly acquisitions = new PendingSessionAcquisitions<AgentSession>();
    private sessions = new Map<string, AgentSession & { destroy(): void; dispose?(): Promise<void> }>();
    /** The workspace each ephemeral session was opened in, by public id, until its discard: its scope directory depends on it. */
    private readonly sessionWorkspaces = new Map<string, string | null>();
    /**
     * The transcript scope (an Attempt id) of each live Run session, by its own
     * Attempt id: its own, or the one it resumed. Scopes are shared across a
     * Run's Attempts, so a release removes none; the sweep does, once the Run is over.
     */
    private readonly runScopes = new Map<string, string>();

    constructor(private readonly bridge: AgentToolBridge, private readonly sdkOptions: PiRuntimeSdkOptions = {}) {}

    private extensionsFor(id: string, owner: RuntimeSessionOwner, opts: NewAgentSessionOptions | LoadAgentSessionOptions): PiSessionDeps['sdkExtensionFactories'] {
        if (isMetaAgentProfile(opts.toolProfile)) return [];
        return this.sdkOptions.extensionFactories?.({ sessionId: id, owner,
            ownerUserId: opts.ownerUserId ?? null, workspaceId: opts.workspaceId ?? null });
    }

    /** Default and Plan, for chats; Agent Runs and restricted sessions accept only Default (PiSession.setMode). */
    async listModes(_sessionId: string): Promise<SessionMode[]> {
        return PI_MODES.map((mode) => ({ ...mode }));
    }

    async warm(_cwd: string): Promise<void> {
        // No-op — Pi has no expensive process to spawn.
    }

    async newSession(opts: NewAgentSessionOptions): Promise<AgentSession> {
        const { owner, id } = sessionIdentity(opts.owner, opts.sessionId);
        return this.acquisitions.acquire(id, () => this.createSession({ ...opts, owner, sessionId: id }),
            (session) => assertReusable(session, owner, opts));
    }

    /**
     * A new chat that starts from its parent's native SDK transcript, branched
     * at the parent's last settled leaf. Only the parent's latest state can be
     * lent, and only while its checkpoint matches SQLite exactly; whatever else
     * throws NativeResumeUnavailableError and the host builds the child from text.
     */
    async forkSession(opts: ForkAgentSessionOptions): Promise<AgentSession> {
        const unavailable = (why: string) => new NativeResumeUnavailableError(`Pi cannot fork natively: ${why}`);
        if (!this.forkByPublicId) throw unavailable('the SDK engine is off');
        if (opts.ephemeral) throw unavailable('an ephemeral session keeps no transcript');
        if (opts.anchorMessageId !== undefined) throw unavailable('only the parent\'s latest state can be forked');
        if (!opts.sessionId || !opts.parentChatId) throw unavailable('the fork names no parent');
        if (opts.profileHash) throw unavailable('a profile scope has its own transcripts');
        const { owner, id } = sessionIdentity(opts.owner, opts.sessionId);
        if (isRunOwner(owner)) throw unavailable('an Agent Run has no parent chat');
        const parentId = opts.parentChatId;
        return this.acquisitions.acquire(id, async () => {
            if (this.sessions.has(id)) throw unavailable('the child already has a session');
            await seedPiForkTranscript({
                parentId, childId: id, ownerUserId: opts.ownerUserId ?? null, workspaceId: opts.workspaceId ?? null, cwd: opts.cwd,
                parentHostHistory: piHostHistory(getRuntimeDeps().historyStore.listMessages(parentId)),
            });
            return this.createSession({ ...opts, owner, sessionId: id, branchContext: undefined }, { nativeFork: true });
        }, (session) => assertReusable(session, owner, opts));
    }

    private async createSession(
        opts: NewAgentSessionOptions, internal: { nativeFork?: true; runScope?: PiSessionDeps['runScope'] } = {},
    ): Promise<AgentSession> {
        const runScope = internal.runScope;
        // Adopt the caller-supplied id when present so chatId === nodeId
        // (Pi runtime convention; Kiro must server-mint per ACP). When
        // absent (legacy callers), fall back to a UUID.
        const { owner, id } = sessionIdentity(opts.owner, opts.sessionId);
        const existing = this.sessions.get(id);
        if (existing) return existing;
        const enableFollowUps = opts.enableFollowUps !== false
            && !isAssistantProfile(opts.toolProfile)
            && !isMaintenanceProfile(opts.toolProfile);

        // Walk the parent's chain (parent's own ancestors + parent itself).
        // Lazy-load any session whose getHistory() is empty — this covers the
        // cold path where the user branches from a parent that hasn't been
        // re-opened since backend restart.
        // A native fork's transcript already holds the parent's turns: no text of them.
        const ancestorChain: AgentSession[] = [];
        if (!internal.nativeFork && !opts.branchContext && !isRunOwner(owner) && opts.parentChatId) {
            sessionRegistry.ensureAncestorChainLoaded(opts.parentChatId);
            const parent = sessionRegistry.getSession(opts.parentChatId);
            if (parent) {
                ancestorChain.push(...sessionRegistry.getAncestors(opts.parentChatId), parent);
            }
        }

        const branchContextText = opts.branchContext
            ? renderBranchContext(opts.branchContext)
            : null;
        const preambleWith = (ancestors: AgentSession[], mergeContexts: string[], forkParent?: string) => buildPreamble({
            enableFollowUps,
            // The assistant gets its own short tool note, not the ordinary chat tools; the Companion its own.
            ...(isAssistantProfile(opts.toolProfile) ? { toolCapabilities: assistantHead(opts.toolProfile) } : {}),
            ...(isMaintenanceProfile(opts.toolProfile) ? { toolCapabilities: "maintenance" as const } : {}),
            // Pi gives the artifact tools beyond save/update to chat threads only (piTools.ts).
            artifactTools: isRunOwner(owner) ? [] : artifactToolsForProfile(opts.toolProfile),
            cwd: opts.cwd,
            contextManifest: opts.contextManifest,
            artifactCount: opts.artifactCount,
            extraContexts: opts.extraContexts,
            ancestors,
            mergeContexts,
            ...(forkParent ? forkParentNote(forkParent) : {}),
            userInstructions: userInstructionsFor(opts.toolProfile),
            ...piHostSkills(owner, opts.toolProfile),
        });
        const preamble = preambleWith(ancestorChain, [
            ...(branchContextText ? [branchContextText] : []),
            ...(opts.mergeContexts ?? []),
        ], internal.nativeFork ? opts.parentChatId : undefined);
        const effectivePreamble = [preamble, opts.bootstrapInstructions].filter(Boolean).join("\n\n");
        // A rebuilt child that began as a native fork: its transcript, when it
        // resumes, has the parent's turns, so neither the ancestors' text nor
        // what the rebuild inherited as merge context belongs in its prompt.
        // The caller's own contexts (a linked peer, a digest parent) stay; when
        // the host does not say which are inherited, none are kept.
        const mergeContexts = opts.mergeContexts ?? [];
        const ownContexts = mergeContexts.slice(Math.min(opts.inheritedMergeContexts ?? mergeContexts.length, mergeContexts.length));
        const nativeForkPreamble = opts.replayHistory !== undefined && !opts.ephemeral && !isRunOwner(owner) && opts.parentChatId
            ? [preambleWith([], ownContexts, opts.parentChatId), opts.bootstrapInstructions].filter(Boolean).join("\n\n")
            : undefined;
        const initialMessages = opts.replayHistory
            ? rowsToAgentMessages(opts.replayHistory.map((message) => ({
                role: message.role,
                content: message.content,
                created_at: Date.now(),
            })))
            : undefined;

        void shouldNavigatePiTreeOnMichiBranch();
        const sessionDeps: PiEphemeralSessionDeps = {
            bridge: this.bridge,
            sdkExtensionFactories: this.extensionsFor(id, owner, opts),
            cwd: opts.cwd,
            enableFollowUps,
            preamble: effectivePreamble,
            // A forked transcript's first turn has had its reminder already.
            firstUserGlue: isAssistantProfile(opts.toolProfile) || internal.nativeFork ? "" : buildFormatReminder(enableFollowUps),
            parentChatId: isRunOwner(owner) ? undefined : opts.parentChatId,
            workspaceId: opts.workspaceId ?? null,
            ownerUserId: opts.ownerUserId ?? null,
            owner,
            profileHash: opts.profileHash ?? null,
            toolProfile: opts.toolProfile,
            permissionBroker: opts.permissionBroker,
            requestedProvider: opts.provider ?? null,
            requestedModel: opts.model ?? null,
            requestedReasoning: opts.reasoning ?? null,
            initialMessages,
            // An ephemeral session lives in memory only and is never restored (piSdkHarness).
            // A native fork resumes the seeded transcript against an empty host history.
            restoreNative: (opts.replayHistory !== undefined || internal.nativeFork === true) && !opts.ephemeral,
            ...(nativeForkPreamble === undefined ? {} : { nativeForkPreamble }),
            initialPlan: initialPlanFor(owner, opts, opts.branchContext),
            ...(opts.ephemeral ? { ephemeral: true as const } : {}),
            ...(runScope ? { runScope } : {}),
        };
        const session = await createPiSession(id, sessionDeps);
        if (opts.ephemeral) this.sessionWorkspaces.set(id, opts.workspaceId ?? null);
        else if (isRunOwner(owner)) this.runScopes.set(id, piSdkScopeOf(id, sessionDeps).id);
        this.sessions.set(id, session as AgentSession & { destroy(): void; dispose?(): Promise<void> });
        sessionRegistry.registerSession(session, opts.ownerUserId ?? null, owner);
        return session;
    }

    /**
     * Rehydrate a Pi session by reading the node's prior messages from SQLite
     * and seeding them into a fresh PiSession. Tool calls / thinking blocks
     * are not persisted, so the rehydrated transcript is text-only — the
     * model can still continue the conversation, but won't see prior
     * spawn_branches / save_artifact calls in its context.
     *
     * chatId === nodeId for Pi, so opts.sessionId is the row id for both
     * the nodes lookup (parent chain) and the messages lookup (history).
     *
     * The systemPrompt is rebuilt here too — the preamble (role identity,
     * TITLE/FOLLOW-UP sentinel rules, ancestor chain) lives in pi-agent-core's
     * systemPrompt slot, so a reloaded session needs it reconstructed or every
     * resumed turn loses that guidance. ContextManifest / extraContexts /
     * mergeContexts aren't persisted; rehydrated user messages still carry
     * whatever the original turn had glued in.
     */
    async loadSession(opts: LoadAgentSessionOptions): Promise<AgentSession> {
        const { owner } = sessionIdentity(opts.owner, opts.sessionId);
        return this.acquisitions.acquire(opts.sessionId,
            () => isRunOwner(owner) ? this.resumeRunSession(opts) : this.restoreSession(opts),
            (session) => assertReusable(session, owner, opts));
    }

    /**
     * A Run Attempt that resumes the SDK transcript an earlier Attempt of the
     * Run wrote (its nativeResumeToken names the scope). The session is built
     * as a fresh Run's, over that scope, so its preamble and bootstrap are the
     * same. The Run id comes from this Attempt's owner, so a token naming
     * another Run's or user's scope finds no directory. Never throws for a
     * scope that cannot be used (missing, invalidated, agent-core engine, a
     * malformed token, or a live session of this process holding it): the
     * Attempt starts fresh from its handoff instead.
     */
    private async resumeRunSession(opts: LoadAgentSessionOptions): Promise<AgentSession> {
        const existing = this.sessions.get(opts.sessionId);
        if (existing) return existing;
        const { owner, id } = sessionIdentity(opts.owner, opts.sessionId);
        const token = parsePiRunResumeToken(opts.nativeResumeToken);
        let runScope: PiSessionDeps['runScope'];
        if (token && selectPiSessionKind() === 'sdk' && runIdOfOwner(owner)
            && ![...this.runScopes].some(([attemptId, scopeId]) => attemptId !== id && scopeId === token.scopeAttemptId)) {
            const candidate = { attemptId: token.scopeAttemptId, profileHash: token.scopeProfileHash };
            if (piRunScopeResumable(id, {
                ownerUserId: opts.ownerUserId ?? null, workspaceId: opts.workspaceId ?? null,
                owner, profileHash: opts.profileHash ?? null, runScope: candidate,
            })) runScope = candidate;
        }
        return this.createSession({ ...opts, owner, sessionId: id } as NewAgentSessionOptions, { runScope });
    }

    private async restoreSession(opts: LoadAgentSessionOptions): Promise<AgentSession> {
        const { owner } = sessionIdentity(opts.owner, opts.sessionId);
        const existing = this.sessions.get(opts.sessionId);
        if (existing) return existing;
        let initialMessages: ReturnType<typeof rowsToAgentMessages> = [];
        let parentChatId: string | undefined;
        // Caller-supplied workspaceId wins — covers the cold-start window where the
        // node row hasn't been synced from the frontend yet.
        let workspaceId: string | null = opts.workspaceId ?? null;
        if (isRunOwner(owner)) {
            initialMessages = rowsToAgentMessages((opts.replayHistory ?? []).map((message) => ({
                role: message.role,
                content: message.content,
                created_at: Date.now(),
            })));
        } else try {
            const row = getRuntimeDeps().historyStore.getNode(opts.sessionId);
            parentChatId = row?.parent_node_id ?? undefined;
            if (!workspaceId) workspaceId = row?.workspace_id ?? null;
            // The same view the settled-turn checkpoint hashes (PiSdkSession.piHostHistory):
            // posted check-ins replay as facts, never their text (DESIGN-v2 §2.8 T2).
            const rows = getRuntimeDeps().historyStore.listMessages(opts.sessionId);
            initialMessages = rowsToAgentMessages(piHostHistory(rows));
        } catch (err) {
            throw Object.assign(new Error('Pi history could not be restored; original history was retained. Please retry.'), { cause: err });
        }

        const ancestorChain: AgentSession[] = [];
        if (parentChatId) {
            sessionRegistry.ensureAncestorChainLoaded(parentChatId);
            const parent = sessionRegistry.getSession(parentChatId);
            if (parent) {
                ancestorChain.push(...sessionRegistry.getAncestors(parentChatId), parent);
            }
        }

        const enableFollowUps = opts.enableFollowUps !== false
            && !isAssistantProfile(opts.toolProfile)
            && !isMaintenanceProfile(opts.toolProfile);
        const preambleWith = (ancestors: AgentSession[], forkParent?: string) => [buildPreamble({
            enableFollowUps,
            ...(isAssistantProfile(opts.toolProfile) ? { toolCapabilities: assistantHead(opts.toolProfile) } : {}),
            ...(isMaintenanceProfile(opts.toolProfile) ? { toolCapabilities: "maintenance" as const } : {}),
            artifactTools: isRunOwner(owner) ? [] : artifactToolsForProfile(opts.toolProfile),
            cwd: opts.cwd,
            ancestors,
            ...(forkParent ? forkParentNote(forkParent) : {}),
            userInstructions: userInstructionsFor(opts.toolProfile),
            ...piHostSkills(owner, opts.toolProfile),
        }), opts.bootstrapInstructions].filter(Boolean).join("\n\n");
        const effectivePreamble = preambleWith(ancestorChain);
        // For a transcript that began as a native fork of its parent (piSdkHarness):
        // it holds the parent's turns, so the ancestors' text stays out.
        const nativeForkPreamble = parentChatId ? preambleWith([], parentChatId) : undefined;

        const sessionDeps = {
            bridge: this.bridge,
            sdkExtensionFactories: this.extensionsFor(opts.sessionId, owner, { ...opts, workspaceId }),
            cwd: opts.cwd,
            enableFollowUps,
            preamble: effectivePreamble,
            ...(nativeForkPreamble === undefined ? {} : { nativeForkPreamble }),
            initialMessages,
            parentChatId,
            workspaceId,
            ownerUserId: opts.ownerUserId ?? null,
            owner,
            profileHash: opts.profileHash ?? null,
            toolProfile: opts.toolProfile,
            permissionBroker: opts.permissionBroker,
            requestedProvider: opts.provider ?? null,
            requestedModel: opts.model ?? null,
            requestedReasoning: opts.reasoning ?? null,
            initialPlan: initialPlanFor(owner, opts),
        };
        const session = await createPiSession(opts.sessionId, { ...sessionDeps, restoreNative: true });
        this.sessions.set(opts.sessionId, session as AgentSession & { destroy(): void; dispose?(): Promise<void> });
        sessionRegistry.registerSession(session, opts.ownerUserId ?? null, owner);
        return session;
    }

    /** Pi's shared library is supplied by Michi; no runtime-owned skills are discovered. */
    async listSkills(_opts: ListRuntimeSkillsOptions): Promise<RuntimeSkillListing> { return { skills: [] }; }

    async listModels(opts?: { provider?: string }): Promise<ModelInfo[]> {
        const cfg = getRuntimeDeps().agentConfig.getAgentConfig();
        const provider = opts?.provider ?? cfg.provider;
        try {
            const models = await listPiModels(provider);
            return models.map((m) => ({
                id: m.model_id,
                label: m.model_name,
                description: m.description,
                supportsReasoning: m.supportsReasoning,
                supportedReasoningLevels: m.supportedReasoningLevels,
                defaultReasoning: m.defaultReasoning,
            }));
        } catch (err) {
            console.warn(`[piRuntime] listPiModels(${provider}) failed:`, err);
            return [];
        }
    }

    /** Used by /api/agent/status to surface the multi-provider catalog. */
    async listProviders(): Promise<AgentProviderInfo[]> {
        return listProviderInfos().map((p) => ({
            id: p.id,
            label: p.name,
            keyLabel: p.apiKeyLabel,
            envVars: p.envVars,
            // The UI selects this entry in the model picker, so it has to name
            // the model users actually get (the floating alias when there is one).
            defaultModel: selectDefaultModelId(p),
            keyUrl: p.keyUrl,
            supportsReasoning: p.supportsReasoning,
            requiresUserKey: p.requiresUserKey,
            modelLocked: p.modelLocked,
            ...(p.customBaseUrlEnvVar ? {
                customEndpoint: { baseUrl: getProviderBaseUrl(p.id), fromEnv: providerBaseUrlFromEnv(p.id) },
            } : {}),
        }));
    }

    /**
     * Used by /api/agent/provider-key/verify. Falls back to the disk-stored
     * key when the body omits one (e.g. a "verify the key I just saved" flow).
     */
    async verifyProviderKey(body: VerifyProviderKeyOptions): Promise<VerifyProviderKeyResult> {
        const cfg = getRuntimeDeps().agentConfig.getAgentConfig();
        const provider = body.provider ?? cfg.provider;
        const apiKey = body.key ?? getRuntimeDeps().providerKeys.getProviderApiKey(provider) ?? undefined;
        return verifyPiProviderKey({ provider, key: apiKey, model: body.model });
    }

    /** One provider request with no tools and no session (piStructured.ts). */
    completeStructured(opts: StructuredCompletionOptions): Promise<StructuredCompletion> {
        return completePiStructured(opts);
    }

    /**
     * A sidebar title from the chat's own provider and model, so it needs no
     * key beyond the one the chat already uses. MICHI_TITLE_MODEL_PI names a
     * cheaper model, or `off` to leave Pi titles to the agent's own. It applies
     * to every chat's provider, so it should name a model all of them serve.
     */
    async generateTitle(opts: GenerateTitleOptions): Promise<string | null> {
        const override = process.env.MICHI_TITLE_MODEL_PI?.trim();
        if (override && ['off', 'none'].includes(override.toLowerCase())) return null;
        try {
            const live = opts.sessionId ? this.sessions.get(opts.sessionId) : undefined;
            const session = live as Partial<Pick<PiSession, 'provider' | 'currentModelId'>> | undefined;
            // A local backend uses the desktop's own configuration and keys.
            const ownerUserId = process.env.MICHI_CLOUD === '1' ? opts.ownerUserId ?? undefined : undefined;
            const deps = getRuntimeDeps();
            const provider = session?.provider || deps.agentConfig.getAgentConfig(ownerUserId).provider;
            // A provider that locks its model (the free trial) keeps it for titles too, as for turns.
            const model = getModelAttemptIds(provider, override || session?.currentModelId || deps.agentConfig.resolveModel(this.id, ownerUserId))[0];
            return await withTitleTimeout(
                (signal) => generatePiTitle({
                    userText: opts.userText, contextText: opts.contextText, provider, model, ownerUserId,
                    timeoutMs: DEFAULT_TITLE_TIMEOUT_MS,
                    signal: opts.signal ? AbortSignal.any([signal, opts.signal]) : signal,
                }),
                DEFAULT_TITLE_TIMEOUT_MS,
                'Pi title generation',
            );
        } catch (err) {
            log.warn('chat', 'Pi sidecar title unavailable', { error: err instanceof Error ? err.message : String(err) });
            return null;
        }
    }

    /** Compatibility alias; release must await provider/MCP retirement. */
    dropSession(id: string): Promise<void> { return this.releaseSession(id); }

    async releaseSession(id: string, expectedOwner?: RuntimeSessionOwner): Promise<void> {
        return this.acquisitions.release(id, () => this.disposeSession(id, expectedOwner));
    }

    private async disposeSession(id: string, expectedOwner?: RuntimeSessionOwner): Promise<void> {
        const session = this.sessions.get(id);
        const actualOwner = session?.owner ?? (session ? chatOwner(session.id) : undefined);
        if (expectedOwner && actualOwner) assertReleaseOwnership(actualOwner, expectedOwner);
        if (session?.dispose) await session.dispose();
        else session?.destroy();
        if (this.sessions.get(id) === session) this.sessions.delete(id);
        sessionRegistry.dropSession(id);
        // The transcript stays: a later Attempt of the Run may resume it.
        this.runScopes.delete(id);
    }

    /**
     * Removes a released session's scope directory under
     * `<data>/pi-sessions/` (DESIGN-v2 §3.2). An ephemeral session never
     * wrote one, so this answers `absent` for it; it also clears what an
     * earlier session under that id left. The workspace part of the scope
     * comes from this process's record of the session, else the node row.
     * `deferred` while the session is live or opening.
     */
    async discardNativeSession(input: NativeSessionDiscardInput): Promise<NativeSessionDiscardResult> {
        const id = isRunOwner(input.owner) ? input.owner.key : (input.sessionId ?? input.owner.key);
        if (this.sessions.has(id) || this.acquisitions.has(id)) return 'deferred';
        if (isRunOwner(input.owner)) {
            // The scope the Attempt wrote: its own, or the one its token names.
            const scopeId = input.nativeSessionId?.startsWith(RUN_SCOPE_ID_PREFIX)
                ? input.nativeSessionId.slice(RUN_SCOPE_ID_PREFIX.length) : id;
            if ([...this.runScopes.values()].includes(scopeId)) return 'deferred';
            const runId = runIdOfOwner(input.owner);
            return runId && discardPiRunScopes(scopeId, runId, input.ownerUserId ?? null) > 0 ? 'discarded' : 'absent';
        }
        const workspaces = new Set<string | null>();
        if (this.sessionWorkspaces.has(id)) workspaces.add(this.sessionWorkspaces.get(id) ?? null);
        if (!isRunOwner(input.owner)) {
            const node = getRuntimeDeps().historyStore.getNode(id);
            if (node) workspaces.add(node.workspace_id ?? null);
        }
        // A purged node has no row to name its workspace, but its scope's index does.
        const purged = !isRunOwner(input.owner) && workspaces.size === 0
            ? discardPiChatScopesById(id, input.ownerUserId ?? null) > 0 : false;
        let removed = false;
        for (const workspaceId of workspaces) {
            removed = discardPiSdkSessionDirectory(id, {
                ownerUserId: input.ownerUserId ?? null, workspaceId, owner: input.owner, profileHash: input.profileHash ?? null,
            }) || removed;
        }
        this.sessionWorkspaces.delete(id);
        return removed || purged ? 'discarded' : 'absent';
    }

    /**
     * Removes the scope directories nothing can read again (sweepPiSdkSessions):
     * those of purged chats and of Runs that are over, superseded profiles and
     * old retired transcripts. Without the host's lookups it removes only the
     * latter and the long-untouched scopes that have no index.
     */
    async sweepNativeStorage(): Promise<PiSdkSweepResult> {
        const lookups = getRuntimeDeps().nativeStorage;
        return sweepPiSdkSessions({
            now: Date.now(),
            retiredTtlMs: RETIRED_TRANSCRIPT_TTL_MS,
            legacyTtlMs: LEGACY_SCOPE_TTL_MS,
            // A Run session holds the scope it resumed as well as its own id.
            isHeld: (id) => this.sessions.has(id) || this.acquisitions.has(id) || [...this.runScopes.values()].includes(id),
            chatNodeState: (id) => lookups?.chatNodeState(id) ?? 'live',
            runAttemptState: (id) => lookups?.runAttemptState(id) ?? 'active',
            runState: (id) => lookups?.runState(id) ?? 'active',
        });
    }

    async shutdown(): Promise<void> {
        await Promise.allSettled([...this.acquisitions.values()]);
        await Promise.allSettled([...this.sessions.keys()].map((id) => this.releaseSession(id)));
    }
}

/**
 * The persisted plan a chat session's todo list starts from. Only ordinary
 * chats get the todo tool; Runs, the assistant and maintenance start empty.
 * A lookup failure starts empty rather than failing the session.
 */
function initialPlanFor(
    owner: RuntimeSessionOwner,
    opts: NewAgentSessionOptions | LoadAgentSessionOptions,
    branch?: NewAgentSessionOptions['branchContext'],
): PlanEntry[] | null {
    const nodeId = chatNodeOf(owner);
    if (nodeId === undefined || opts.toolProfile?.restricted
        || isAssistantProfile(opts.toolProfile) || isMaintenanceProfile(opts.toolProfile)) return null;
    try {
        return getRuntimeDeps().historyStore.getPlanSnapshot?.({
            nodeId,
            userId: opts.ownerUserId ?? null,
            ...(branch ? { branch: {
                parentNodeId: branch.parentNodeId,
                ...(branch.boundaryMessageId === undefined ? {} : { boundaryMessageId: branch.boundaryMessageId }),
            } } : {}),
        }) ?? null;
    } catch (error) {
        console.warn(`[piRuntime] plan snapshot for ${nodeId} unavailable:`, (error as Error).message);
        return null;
    }
}

/** A disposed session is never reused. */
function assertReusable(session: AgentSession, owner: RuntimeSessionOwner, opts: NewAgentSessionOptions | LoadAgentSessionOptions): AgentSession {
    (session as PiSession).assertAvailable();
    return assertSessionReusable(session, { owner, ownerUserId: opts.ownerUserId, profileHash: opts.profileHash },
        (s) => (s as PiSession).getOwnerUserId());
}
