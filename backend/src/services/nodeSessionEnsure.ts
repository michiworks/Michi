import { isReasoningLevel, isChatPermissionMode, isCrewMemoryMode, type HandoffReceipt } from 'michi-shared';
import { descriptorOf } from 'michi-runtime/internal/core/descriptors';
import { matchesSessionMcpPolicy } from 'michi-runtime/internal/core/sessionAcquisition';
import { normalizeWorkspaceCwd } from '../agents/tools/pathSandbox';
import { getRuntime } from '../agents/registry';
import * as sessionRegistry from '../agents/sessionRegistry';
import { chatOwner } from '../agents/ownerMapping';
import { chatHub } from '../agents/chatHub';
import { getModelReasoningOptions } from '../agents/modelReasoning';
import { artifactToolsForProfile, canLookUpArtifacts } from '../agents/artifactToolNames';
import { workspaceArtifactManifest } from '../agents/artifactTools';
import { sessionReplayTranscript } from '../agents/sessionReplayView';
import type { AgentSession } from '../agents/types';
import { isAssistantNode } from '../assistant/identity';
import { isAgentRunChatNode } from './agentRunChatIdentity';
import { getAgentConfig, resolveProvider, recordLastUsedProviderModel, isNativeResumeEnabled } from './agentConfig';
import { ChatManager, type ExtraContext, primaryAgentSessionOptions } from './chatManager';
import { clearPendingChatModel, pendingChatModel } from './chatModelChange';
import { LOCAL_AGENT_OWNER_ID, requestAgentOwnerOrNull } from './agentOwner';
import { getNode, getNodeSessionBinding, getNodeWorkspaceId, listMessages, saveWorkspace, setEdgeForkProvenance, type WorkspaceRow } from './dbRepository';
import { deriveSandboxCwd, NotFoundError, ownedSandboxCwd } from './workspaceSandbox';
import { ensureWorkConversationCwd } from './workConversationWorktree';
import { startTemporaryConversation } from './memory/memoryService';
import { crewMemoryModeFor } from './crewMemory';
import { writeNodePermissionMode } from './chatPermissions';
import { BranchBoundaryError, resolveBranchBoundary, toBranchContext, type BranchBoundary } from './branchBoundary';
import { rebuildInheritance, restoreSessionMode } from './sessionRestore';
import { loadNativeSession, NativeResumeFailedError, nativeResumeIdFor } from './nativeResume';
import { tryForkChatSession } from './nativeFork';
import { persistResumeBinding } from './persistResumeBinding';
import { setSessionHandoffReceipt } from './handoffReceipt';
import { getCompanionSettings } from './companion/settings';
import { log } from './logger';
import { startupMark } from './startupTrace';
import {
    buildCompatibleResumeContextWithReceipt, buildMessageReplayReceipt, buildTargetResumeSignature,
    chooseResumeStrategy, normalizeResumeSignature, normalizeReasoning, normalizeSignaturePart,
    signaturesEqual, type ResumeSignature, type ResumeStrategy, type TranscriptMessage,
} from './resumeStrategy';

/** Artifacts a first turn's manifest names at most. */
export const CONTEXT_MANIFEST_MAX = 50;

export interface ParsedEnsureSessionBody {
    cwd?: string;
    model?: string;
    agentDefinitionId?: string;
    modeId?: string;
    mergeContexts: string[];
    contextManifest?: ExtraContext[];
    artifactCount?: number;
    enableFollowUps: boolean;
    /** A temporary chat, chosen before the first turn (startTemporaryConversation). */
    temporary: boolean;
}

interface NodeSessionInput {
    nodeId: string;
    body: Record<string, unknown>;
    parsed: ParsedEnsureSessionBody;
    user: { id: string } | undefined;
}

interface NodeSessionFailure {
    status: number;
    body: { error: string; code?: string };
}

function sessionFailure(status: number, body: NodeSessionFailure['body']): NodeSessionFailure {
    return { status, body };
}

export function inferRuntimeId(row: ReturnType<typeof getNode> | null, nodeId: string): string | null {
    const explicit = normalizeSignaturePart(row?.runtime_id);
    if (explicit) return explicit;
    const sid = normalizeSignaturePart(row?.acp_session_id);
    if (!sid) return null;
    return sid === nodeId ? "pi" : "kiro";
}

function ensureCloudWorkspaceRow(userId: string | undefined, workspaceId: string | null | undefined): void {
    if (process.env.MICHI_CLOUD !== "1" || !userId || !workspaceId) return;
    try {
        deriveSandboxCwd(userId, workspaceId);
        return;
    } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
    }

    const now = Date.now();
    const row: WorkspaceRow = {
        id: workspaceId,
        name: "Untitled",
        cwd: null,
        active_tree_id: null,
        created_at: now,
        updated_at: now,
        settings: null,
        deleted_at: null,
        archived_at: null,
        owner_user_id: userId,
    };
    saveWorkspace(row);
}

/** The agent's name in a replayed post's one-line fact (agents/sessionReplayView flattens it and falls back to the default). */
const companionReplayName = () => getCompanionSettings().displayName;

/**
 * A node's stored conversation as a rebuilt session replays it (DESIGN-v2
 * §2.8 T2): posted check-ins as Michi's one-line facts, never their text.
 */
export function replayTranscript(nodeId: string, userId?: string): TranscriptMessage[] {
    return sessionReplayTranscript(listMessages(nodeId, userId), { name: companionReplayName });
}

/**
 * The history a fresh session for this node starts from: the client's
 * priorMessages for an ordinary chat that sends them, else the stored rows
 * through the replay view. An assistant conversation always replays its own
 * stored rows: a client's copy could carry a post's text (§2.8 T2).
 */
function readTranscriptMessages(input: unknown, nodeId: string, userId?: string): TranscriptMessage[] {
    if (Array.isArray(input) && !isAssistantNode(nodeId)) {
        return input.flatMap((item): TranscriptMessage[] => {
            if (!item || typeof item !== "object") return [];
            const row = item as Record<string, unknown>;
            const role = row.role === "assistant" ? "assistant" : row.role === "user" ? "user" : null;
            const content =
                typeof row.content === "string"
                    ? row.content
                    : typeof row.text === "string"
                        ? row.text
                        : null;
            if (!role || content === null) return [];
            return [{ role, content }];
        });
    }
    return replayTranscript(nodeId, userId);
}

function readExistingSignature(
    row: ReturnType<typeof getNode> | null,
    body: Record<string, unknown>,
    nodeId: string,
): ResumeSignature | null {
    return normalizeResumeSignature({
        runtimeId: row?.runtime_id ?? body.runtimeId ?? inferRuntimeId(row, nodeId),
        runtimeEngine: row?.runtime_engine,
        providerId: row?.provider_id ?? body.providerId,
        modelId: row?.model_id ?? body.modelId,
        reasoning: row?.reasoning ?? body.reasoning,
    });
}

/** A turn holds its session until runtime cleanup ends, after the visible reply. */
export function turnBusy(nodeId: string): boolean {
    return chatHub.holdsSession(nodeId);
}

/** The session is still held by a turn: a 409 `turn_active` the client may
 * silently retry with the same request, not a restore failure. */
export class TurnBusyError extends Error {}

export async function retireLiveSession(session: AgentSession | undefined): Promise<void> {
    if (!session) return;
    const runtime = getRuntime(session.runtimeId);
    try {
        await Promise.resolve(runtime ? runtime.releaseSession(session.id) : session.cancel());
    } catch (error) {
        throw new NativeResumeFailedError(error);
    }
    sessionRegistry.dropSession(session.id);
}

export async function prepareNodeSession(input: NodeSessionInput, durableNode: NonNullable<ReturnType<typeof getNode>>) {
    const { nodeId, body, parsed } = input;
    const userId = input.user?.id;
    if (durableNode.maintenance_job_id) {
        return sessionFailure(409, { error: 'Scheduled maintenance nodes can only be opened by their managed job', code: 'MAINTENANCE_PROFILE_LOCKED' });
    }
    if (body.workspaceId && body.workspaceId !== durableNode.workspace_id) {
        return sessionFailure(409, { code: 'IDENTITY_MISMATCH', error: 'node and workspace do not match' });
    }
    // A temporary chat is chosen before its first turn (a synced first
    // message does not count); every later send carries the flag again
    // and changes nothing (startTemporaryConversation).
    const memoryOwner = parsed.temporary ? requestAgentOwnerOrNull(userId) : null;
    if (memoryOwner) startTemporaryConversation({ ownerUserId: memoryOwner }, nodeId);
    // A temporary chat's Crew sessions keep nothing either, whatever the client asked for.
    const crewMemoryMode = crewMemoryModeFor(nodeId, isCrewMemoryMode(body.crewMemoryMode) ? body.crewMemoryMode : undefined);
    writeNodePermissionMode(nodeId, isChatPermissionMode(body.permissionMode) ? body.permissionMode : 'ask', userId, true, body.approveForMe === true);

    // In cloud mode, derive cwd server-side from the node's workspace ownership.
    // Desktop trusts client-supplied cwd.
    let cwd = process.cwd();
    if (process.env.MICHI_CLOUD === "1") {
        const userId = input.user!.id;
        // Prefer client-supplied workspaceId; fall back to the node's workspace.
        const wsIdForCwd: string | null =
            (typeof body.workspaceId === "string" && body.workspaceId.length > 0
                ? body.workspaceId
                : null) ??
            getNodeWorkspaceId(nodeId);
        if (wsIdForCwd) {
            try {
                ensureCloudWorkspaceRow(userId, wsIdForCwd);
            } catch (err) {
                return sessionFailure(400, { error: (err as Error).message });
            }
            const owned = ownedSandboxCwd(userId, wsIdForCwd);
            if ("error" in owned) return sessionFailure(owned.status, { error: owned.error });
            cwd = owned.cwd;
        }
    } else if (parsed.cwd !== undefined) {
        cwd = parsed.cwd;
    }
    // A work conversation with its own worktree opens there, whatever folder the client sends (D18, Q26).
    if (process.env.MICHI_CLOUD !== "1") cwd = await ensureWorkConversationCwd(nodeId) ?? cwd;
    cwd = normalizeWorkspaceCwd(cwd);

    const existingChatId = normalizeSignaturePart(body.chatId);
    const parentChatId = normalizeSignaturePart(body.parentChatId) ?? undefined;
    const workspaceId = normalizeSignaturePart(body.workspaceId) ?? getNodeWorkspaceId(nodeId);
    const requestedDefinitionId = normalizeSignaturePart(parsed.agentDefinitionId);
    const desiredModeId = normalizeSignaturePart(parsed.modeId);

    return { ...input, userId, cwd, existingChatId, parentChatId, workspaceId, requestedDefinitionId, desiredModeId, crewMemoryMode };
}

type PreparedNodeSession = Exclude<Awaited<ReturnType<typeof prepareNodeSession>>, NodeSessionFailure>;

function resolveNodeBranch(input: PreparedNodeSession) {
    const { nodeId, body, userId, parentChatId } = input;
    const michiUserId: string | undefined = process.env.MICHI_CLOUD === "1" ? userId : undefined;
    const cfg = getAgentConfig(michiUserId);
    // Resolved only when this call actually creates a session: a live
    // or exact resume must not fail because the original anchor message
    // was trimmed after the branch was created.
    let branchBoundary: BranchBoundary | undefined;
    const row = getNode(nodeId);
    const freshBranch = !!row?.parent_node_id && !row.acp_session_id && !row.external_session_id && !isAgentRunChatNode(row);
    // Only a selection the user made for this branch is checked against the catalog;
    // one inherited from the parent was validated when the parent bound it.
    const explicitBranchSelection = body.branchSelection !== undefined || body.manualModelSelection === true;
    if (body.branchSelection !== undefined && !freshBranch) {
        // A lost ensure-session response can resend the creation request.
        const sameSelection = row?.parent_node_id && body.runtimeId === row.runtime_id && body.modelId === row.model_id
            && (body.providerId === undefined || normalizeSignaturePart(body.providerId) === row.provider_id)
            && (body.reasoning === undefined || normalizeReasoning(body.reasoning) === normalizeReasoning(row.reasoning));
        if (!sameSelection) return sessionFailure(400, { error: 'A branch selection requires a new branch' });
        body.manualModelSelection = false;
    }
    if (freshBranch && row) {
        // Resolve the durable, owner-scoped cut before reading the parent's selection.
        branchBoundary = resolveBranchBoundary({ childNodeId: nodeId, parentNodeId: parentChatId, userId: michiUserId });
        const parent = branchBoundary && getNode(branchBoundary.parentNodeId);
        if (parent && (parent.workspace_id !== row.workspace_id || parent.tree_id !== row.tree_id)) {
            return sessionFailure(409, { code: 'BRANCH_PARENT_UNAVAILABLE', error: 'The branch parent is outside this thread.' });
        }
        const next = parent && pendingChatModel(parent);
        if (parent && body.manualModelSelection !== true
            && (!body.runtimeId || body.runtimeId === parent.runtime_id)
            && (!body.providerId || body.providerId === parent.provider_id)) {
            body.runtimeId ??= parent.runtime_id;
            body.providerId ??= parent.provider_id;
            if (next) Object.assign(body, { modelId: next.modelId, reasoning: next.reasoning });
            else {
                body.modelId ??= parent.model_id;
                body.reasoning ??= parent.reasoning;
            }
        }
    }
    const pending = row && pendingChatModel(row);
    const explicitSelection = body.manualModelSelection === true
        || (body.runtimeId && body.runtimeId !== row?.runtime_id)
        || (body.providerId && body.providerId !== row?.provider_id);
    if (row && explicitSelection) clearPendingChatModel(row);
    const keepPending = !!pending && !explicitSelection;
    // Multi-model branches (nodes.multi_model_run_id): a fresh one
    // inherits nothing from its caller, and a fork keeps its cut of the
    // caller rather than the caller's current tail (rebuildInheritance).
    // Both ignore the client's parentChatId.
    const freshContext = row?.fresh_context === 1;
    const effectiveParentChatId = freshContext ? undefined : parentChatId;
    const boundSignature = row?.acp_session_id || row?.external_session_id
        ? normalizeResumeSignature({
            runtimeId: row.runtime_id ?? inferRuntimeId(row, nodeId),
            runtimeEngine: row.runtime_engine,
            providerId: row.provider_id,
            modelId: row.model_id,
            reasoning: row.reasoning,
        })
        : null;
    return { ...input, michiUserId, cfg, row, freshBranch, explicitBranchSelection, keepPending,
        freshContext, effectiveParentChatId, boundSignature, branchBoundary };
}

type NodeBranch = Exclude<ReturnType<typeof resolveNodeBranch>, NodeSessionFailure>;

async function resolveNodeRuntime(input: NodeBranch, chatManager: ChatManager) {
    const { nodeId, body, userId, workspaceId, requestedDefinitionId, desiredModeId, row,
        michiUserId, cfg, freshBranch, boundSignature, existingChatId, parsed } = input;
    const { contextManifest, artifactCount } = parsed;
    const primaryAgent = await chatManager.resolvePrimaryAgentBinding({
        ownerUserId: userId ?? LOCAL_AGENT_OWNER_ID,
        workspaceId,
        nodeId,
        definitionId: requestedDefinitionId,
    });
    // The first message's artifact manifest, for a session this call
    // creates. artifactCount goes only where it was sent, so a legacy
    // client's list renders as before. A session that cannot list or
    // search artifacts (a primary Agent: its allow-list leaves them
    // out) is not told to: it gets the workspace's list itself,
    // pinned first, as a client without artifactCount sends it.
    let firstTurnArtifacts: { contextManifest?: ExtraContext[]; artifactCount?: number } | undefined;
    const artifactManifestOptions = () => firstTurnArtifacts ??= artifactCount === undefined
        ? { contextManifest }
        : canLookUpArtifacts(artifactToolsForProfile(primaryAgentSessionOptions(primaryAgent).toolProfile))
            ? { contextManifest, artifactCount }
            : { contextManifest: workspaceId
                ? workspaceArtifactManifest(workspaceId, michiUserId, contextManifest ?? [], CONTEXT_MANIFEST_MAX)
                : contextManifest };
    const primaryProfile = primaryAgent?.effectiveDefinition.runtimeProfile
        ?? (row?.bot_id ? { runtimeId: row.runtime_id!, modelId: row.model_id, providerId: row.provider_id, reasoning: row.reasoning, modeId: null } : undefined);
    const requestedModeId = normalizeSignaturePart(primaryProfile?.modeId) ?? desiredModeId;
    const runtimeId = primaryProfile?.runtimeId ?? normalizeSignaturePart(body.runtimeId)
        ?? boundSignature?.runtimeId ?? cfg.runtime;
    const runtime = getRuntime(runtimeId);
    if (!runtime) {
        return sessionFailure(freshBranch ? 400 : 500, { error: `Unknown agent runtime: ${runtimeId}` });
    }
    const persistedBinding = nativeResumeIdFor(runtime, row);
    const liveSession = sessionRegistry.getSessionForOwner(nodeId, chatOwner(nodeId), userId ?? null)
        ?? (existingChatId ? sessionRegistry.getSessionForOwner(existingChatId, chatOwner(nodeId), userId ?? null) : undefined);
    const targetSignature: ResumeSignature = primaryProfile
        ? {
            runtimeId,
            providerId: normalizeSignaturePart(primaryProfile.providerId),
            modelId: normalizeSignaturePart(primaryProfile.modelId),
            reasoning: normalizeReasoning(primaryProfile.reasoning),
        }
        : boundSignature?.runtimeId === runtimeId
        ? { ...boundSignature }
        : buildTargetResumeSignature(
            { ...cfg, runtime: runtimeId },
            runtime,
            normalizeSignaturePart(body.modelId) ?? (typeof parsed.model === "string" ? parsed.model : undefined),
            michiUserId,
        );
    if (runtime.nativeEngine) targetSignature.runtimeEngine = runtime.nativeEngine;
    return { ...input, primaryAgent, artifactManifestOptions, primaryProfile, requestedModeId,
        runtimeId, runtime, persistedBinding, liveSession, targetSignature };
}

type NodeRuntime = Exclude<Awaited<ReturnType<typeof resolveNodeRuntime>>, NodeSessionFailure>;

async function selectNodeSessionStrategy(input: NodeRuntime) {
    const { nodeId, body, parsed, primaryProfile, keepPending, targetSignature, runtime, runtimeId,
        michiUserId, boundSignature, liveSession, persistedBinding, primaryAgent, freshBranch,
        explicitBranchSelection, existingChatId, row } = input;
    if (!primaryProfile) {
        // An omitted selection means "continue this conversation", not
        // "replace it with whichever global defaults were last saved".
        const modelOverride = keepPending ? null : normalizeSignaturePart(body.modelId)
            ?? normalizeSignaturePart(parsed.model);
        if (modelOverride) targetSignature.modelId = modelOverride;
        const previousProvider = targetSignature.providerId;
        targetSignature.providerId = runtime.capabilities.providerModels
            ? normalizeSignaturePart(body.providerId) ?? targetSignature.providerId ?? resolveProvider(runtimeId, michiUserId)
            : null;
        if (runtime.capabilities.providerModels && body.providerId !== undefined
            && body.providerId !== previousProvider
            && body.modelId === undefined && parsed.model === undefined) {
            targetSignature.modelId = null;
        }
        const requestedReasoning = !keepPending && body.reasoning !== undefined
            ? normalizeReasoning(body.reasoning) : targetSignature.reasoning;
        targetSignature.reasoning = requestedReasoning;
        // The live session already validated these settings when it was
        // bound. Ordinary follow-ups must not wait on catalog discovery
        // (which can start another CLI session) before sending a prompt.
        const settingsAlreadyValidated = !!boundSignature && !!liveSession && liveSession.isAlive?.() !== false && !!persistedBinding
            && liveSession.runtimeId === runtimeId
            && (liveSession.nativeSessionId ?? liveSession.id) === persistedBinding
            && (liveSession.runtimeProfileHash ?? null) === (primaryAgent?.profileHash ?? null)
            && (liveSession.currentModelId ?? null) === targetSignature.modelId
            && signaturesEqual(boundSignature, targetSignature);
        if (!settingsAlreadyValidated) {
            const validateBranchSelection = freshBranch && explicitBranchSelection;
            if (validateBranchSelection && targetSignature.modelId) {
                const models = runtime.listModels ? await runtime.listModels({ provider: targetSignature.providerId ?? undefined }) : [];
                if ((body.branchSelection !== undefined || body.manualModelSelection === true || runtime.capabilities.models || runtime.capabilities.providerModels)
                    && !models.some(model => model.id === targetSignature.modelId)) {
                    return sessionFailure(400, { error: 'Choose a model listed for this conversation’s runtime and provider.' });
                }
            }
            const effort = await getModelReasoningOptions(runtime, targetSignature.modelId, targetSignature.providerId, requestedReasoning);
            if (validateBranchSelection && (effort.modelId !== targetSignature.modelId
                || (body.reasoning != null && (!isReasoningLevel(body.reasoning) || !effort.levels.includes(body.reasoning))))) {
                return sessionFailure(400, { error: 'This model does not support the requested selection.' });
            }
            targetSignature.modelId = effort.modelId ?? targetSignature.modelId;
            targetSignature.reasoning = effort.value ?? null;
        }
    }
    const legacyBinding = existingChatId
        ? getNodeSessionBinding(existingChatId, michiUserId)
        : null;
    const mirrorHistory = isAgentRunChatNode(row) && !row?.acp_session_id && !row?.external_session_id;
    const hasResumeBinding = !!persistedBinding || legacyBinding?.nodeId === nodeId || mirrorHistory;
    const existingSignature = boundSignature ?? readExistingSignature(row, body, nodeId);
    const nativeResumeAvailable =
        runtime.capabilities.nativeResume &&
        typeof runtime.loadSession === "function" &&
        hasResumeBinding && !mirrorHistory;
    const decision = chooseResumeStrategy({
        existingChatId: hasResumeBinding ? nodeId : null,
        liveSessionMatches: !!liveSession && liveSession.isAlive?.() !== false && liveSession.runtimeId === targetSignature.runtimeId
            && matchesSessionMcpPolicy(liveSession)
            && (!persistedBinding || (liveSession.nativeSessionId ?? liveSession.id) === persistedBinding)
            && (liveSession.runtimeProfileHash ?? null) === (primaryAgent?.profileHash ?? null)
            && (!existingSignature || existingSignature.reasoning === targetSignature.reasoning)
            && (!targetSignature.modelId || liveSession.currentModelId === targetSignature.modelId || !!liveSession.setModel),
        nativeResumeAvailable,
        nativeResumeEnabled: isNativeResumeEnabled(runtimeId, michiUserId),
        nativeResumeSettings: runtime.capabilities.nativeResumeSettings,
        existingSignature,
        targetSignature,
    });

    return { ...input, existingSignature, decision };
}

/** The caller holds the node's restore lock from resolution through response delivery. */
export async function resolveNodeSession(input: PreparedNodeSession, chatManager: ChatManager) {
    const branch = resolveNodeBranch(input);
    if ('status' in branch) return branch;
    const runtime = await resolveNodeRuntime(branch, chatManager);
    if ('status' in runtime) return runtime;
    return selectNodeSessionStrategy(runtime);
}

type ResolvedNodeSession = Exclude<Awaited<ReturnType<typeof resolveNodeSession>>, NodeSessionFailure>;

export async function resumeNodeSession(input: ResolvedNodeSession) {
    const { nodeId, decision, liveSession, targetSignature, runtime, cwd, workspaceId, userId,
        primaryAgent, persistedBinding } = input;
    let session: AgentSession | undefined;
    let liveSessionRetired = false;
    let resumeStrategy: ResumeStrategy = decision.strategy;
    let resumeReason = decision.reason;

    if (decision.strategy === "live" && liveSession) {
        session = liveSession;
        if (targetSignature.modelId && session.currentModelId !== targetSignature.modelId && session.setModel) {
            if (turnBusy(nodeId)) throw new TurnBusyError('Cannot change settings during an active turn');
            await session.setModel(targetSignature.modelId);
        }
    } else if (decision.strategy === "exact" && runtime.loadSession) {
        if (turnBusy(nodeId)) throw new TurnBusyError('Cannot reload an active turn');
        if (liveSession) await retireLiveSession(liveSession);
        liveSessionRetired = true;
        session = await loadNativeSession(runtime, {
            sessionId: nodeId,
            nodeId,
            cwd,
            model: targetSignature.modelId,
            provider: targetSignature.providerId,
            reasoning: targetSignature.reasoning,
            workspaceId,
            ownerUserId: userId ?? null,
            ...primaryAgentSessionOptions(primaryAgent),
        }, persistedBinding) ?? undefined;
        if (session) sessionRegistry.registerSession(session, userId ?? null);
        else {
            resumeStrategy = "compatible";
            resumeReason = "native_session_unavailable";
        }
    }

    return { session, liveSessionRetired, resumeStrategy, resumeReason };
}

type ResumedNodeSession = Awaited<ReturnType<typeof resumeNodeSession>>;

export async function forkNodeSession(input: ResolvedNodeSession, resumed: ResumedNodeSession) {
    const { nodeId, body, michiUserId, parentChatId, freshContext, liveSession, runtime, cwd,
        targetSignature, workspaceId, userId, primaryAgent, artifactManifestOptions, parsed } = input;
    const { mergeContexts, enableFollowUps } = parsed;
    let { branchBoundary, effectiveParentChatId } = input;
    let branchContext: ReturnType<typeof toBranchContext> | undefined;
    let { session, liveSessionRetired, resumeReason } = resumed;
    // History is only needed for a fresh/fallback reconstruction. Live
    // and exact continuations already retain the runtime's conversation.
    const transcript = session ? [] : readTranscriptMessages(body.priorMessages, nodeId, michiUserId);
    // A host command can bind a blank child before its first prompt.
    // If that native session later disappears, rebuild from the saved
    // branch cut rather than inheriting the parent's current tail.
    if (!session) {
        try {
            branchBoundary ??= resolveBranchBoundary({
                childNodeId: nodeId,
                parentNodeId: parentChatId,
                userId: michiUserId,
            });
        } catch (error) {
            if (error instanceof BranchBoundaryError) {
                return sessionFailure(409, { code: error.code, error: error.message });
            }
            throw error;
        }
        branchContext = branchBoundary ? toBranchContext(branchBoundary) : undefined;
        effectiveParentChatId = freshContext ? undefined : parentChatId ?? branchBoundary?.parentNodeId;
        // A fork replaces the node's session like the fallback below:
        // wait for the turn to release it, and never orphan a live one.
        // A branch-boundary conflict above is reported first: it does
        // not clear when the turn ends, so retrying it cannot help.
        if (turnBusy(nodeId)) throw new TurnBusyError('Cannot replace an active turn');
        if (liveSession && !liveSessionRetired) {
            await retireLiveSession(liveSession);
            liveSessionRetired = true;
        }
        session = transcript.length === 0 ? await tryForkChatSession(runtime, {
            cwd, parentChatId: effectiveParentChatId, branchContext,
            mergeContexts, ...artifactManifestOptions(), enableFollowUps,
            model: targetSignature.modelId, provider: targetSignature.providerId,
            reasoning: targetSignature.reasoning, sessionId: nodeId, workspaceId,
            ownerUserId: userId ?? null, ...primaryAgentSessionOptions(primaryAgent),
        }) ?? undefined : undefined;
        if (session) {
            sessionRegistry.registerSession(session, userId ?? null);
            resumeReason = 'native_fork';
        }
    }

    return { ...resumed, session, liveSessionRetired, resumeReason, transcript,
        branchBoundary, branchContext, effectiveParentChatId };
}

type ForkedNodeSession = Exclude<Awaited<ReturnType<typeof forkNodeSession>>, NodeSessionFailure>;

export async function createNodeSession(input: ResolvedNodeSession, forked: ForkedNodeSession) {
    const { nodeId, liveSession, runtime, row, michiUserId, existingSignature, crewMemoryMode,
        cwd, targetSignature, workspaceId, userId, primaryAgent, artifactManifestOptions, parsed } = input;
    const { mergeContexts, enableFollowUps } = parsed;
    const { liveSessionRetired, transcript, branchContext } = forked;
    let { session, resumeReason, effectiveParentChatId } = forked;
    let handoffReceipt: HandoffReceipt | undefined;
    if (!session) {
        if (turnBusy(nodeId)) throw new TurnBusyError('Cannot replace an active turn');
        if (liveSession && !liveSessionRetired) {
            await retireLiveSession(liveSession);
        }
        const replaysMessages = descriptorOf(runtime).topology.historyReplay === 'messages';
        const replay = replaysMessages ? null : buildCompatibleResumeContextWithReceipt(transcript, {
            nodeId,
            title: row?.title ?? null,
        });

        // Rebuild from each durable fork cut, independent of live session history.
        const inherited = rebuildInheritance({
            nodeId, row, parentChatId: effectiveParentChatId, hasBranchContext: !!branchContext, userId: michiUserId,
        });
        effectiveParentChatId = inherited.parentChatId;

        const receipt = replaysMessages ? buildMessageReplayReceipt(transcript) : replay?.receipt;
        if (receipt && receipt.totalMessages > 0) {
            handoffReceipt = { ...receipt,
                ...(existingSignature?.runtimeId ? { fromRuntime: existingSignature.runtimeId } : {}) };
        }
        const seededMergeContexts = [
            ...(replay && !replaysMessages ? [replay.context] : []),
            ...(inherited.context ? [inherited.context] : []),
            ...mergeContexts,
        ];
        session = await runtime.newSession({
            ...(crewMemoryMode ? { crewMemoryMode } : {}),
            cwd,
            parentChatId: effectiveParentChatId,
            ...(branchContext === undefined ? {} : { branchContext }),
            ...(replaysMessages ? { replayHistory: transcript } : {}),
            mergeContexts: seededMergeContexts.length > 0 ? seededMergeContexts : undefined,
            ...(seededMergeContexts.length > mergeContexts.length ? { inheritedMergeContexts: seededMergeContexts.length - mergeContexts.length } : {}),
            ...artifactManifestOptions(),
            enableFollowUps,
            model: targetSignature.modelId,
            provider: targetSignature.providerId,
            reasoning: targetSignature.reasoning,
            sessionId: nodeId,
            workspaceId,
            ownerUserId: userId ?? null,
            ...primaryAgentSessionOptions(primaryAgent),
        });
        sessionRegistry.registerSession(session, userId ?? null);
        if (branchContext) resumeReason = 'text_fallback';
    }

    return { ...forked, session, resumeReason, handoffReceipt };
}

type OpenedNodeSession = Awaited<ReturnType<typeof createNodeSession>>;

export async function finishNodeSession(input: ResolvedNodeSession, opened: OpenedNodeSession, routeStart: number) {
    const { nodeId, liveSession, row, requestedModeId, targetSignature, runtime, runtimeId,
        primaryProfile, michiUserId, persistedBinding } = input;
    const { session, resumeStrategy, handoffReceipt, branchBoundary, resumeReason } = opened;
    try {
        // A requested mode is for a session this call created, not one it resumed.
        if (session !== liveSession) await restoreSessionMode(session, row, resumeStrategy === 'exact' ? null : requestedModeId);
        await persistResumeBinding(nodeId, session, targetSignature, null, session === liveSession);
    } catch (error) {
        // Do not let a subsequent ensure reuse an uncommitted replacement.
        if (session !== liveSession) await retireLiveSession(session);
        throw error;
    }
    if (handoffReceipt) setSessionHandoffReceipt(session, handoffReceipt);
    const forkKind = branchBoundary
        && (resumeReason === 'native_fork' || resumeReason === 'text_fallback')
        ? resumeReason === 'native_fork' ? 'native' as const : 'text' as const
        : undefined;
    if (branchBoundary && forkKind) {
        try {
            setEdgeForkProvenance(branchBoundary.edgeId, {
                forkKind,
                ...(branchBoundary.boundaryMessageId === undefined
                    ? {}
                    : { forkBoundaryMessageId: branchBoundary.boundaryMessageId }),
            });
        } catch (error) {
            // Provenance is diagnostic; never fail a session that is already live.
            log.warn('chat', 'failed to persist branch provenance', {
                nodeId,
                edgeId: branchBoundary.edgeId,
                error: (error as Error).message,
            });
        }
    }
    // Pane-level provider/model picks never touch /agent/options, so
    // remember what this conversation actually ran with. A new pane
    // switched to this runtime then lands on the same model instead
    // of the built-in fallback. Provider runtimes record the provider
    // too; the others record only the model. Primary-agent profiles
    // are fixed by their definition and must not rewrite the user's
    // own memory.
    const lastUsedProvider = runtime.capabilities.providerModels ? targetSignature.providerId : null;
    const lastUsedUpdated = !primaryProfile
        && runtime.capabilities.models
        && (!runtime.capabilities.providerModels || !!lastUsedProvider)
        && recordLastUsedProviderModel(runtimeId, lastUsedProvider, targetSignature.modelId, michiUserId);
    log.info('chat', 'runtime session resolved', {
        nodeId,
        runtimeId: session.runtimeId,
        nativeSessionId: session.nativeSessionId ?? session.id,
        previousNativeSessionId: persistedBinding,
        resumeStrategy,
        resumeReason,
        providerId: targetSignature.providerId,
        modelId: targetSignature.modelId,
    });
    startupMark("ensure_session_route_done", {
        nodeId,
        chatId: session.id,
        resumeStrategy,
        durMs: Date.now() - routeStart,
    });
    return {
        chatId: session.id,
        currentModeId: session.currentModeId ?? null,
        sessionState: session.getSessionState?.(),
        runtimeId: targetSignature.runtimeId,
        providerId: targetSignature.providerId,
        modelId: targetSignature.modelId,
        reasoning: targetSignature.reasoning,
        lastUsedUpdated,
        pendingModelChange: pendingChatModel(getNode(nodeId)!),
        resumeFingerprint: null,
        resumeStrategy,
        resumeReason,
        ...(forkKind === undefined ? {} : { forkKind }),
    };
}
