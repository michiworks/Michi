import { AgentRunChatSession } from '../agents/runs/agentRunChatSession';
import { isAgentRunChatNode } from '../services/agentRunChatIdentity';
import { setSessionHandoffReceipt } from '../services/handoffReceipt';
import { isReasoningLevel, type HandoffReceipt } from 'michi-shared';
import { chatModelSelectionResponse, clearPendingChatModel, pendingChatModel, queueChatModelChange, setChatSessionModel } from '../services/chatModelChange';
import { openOnBotSettings, refuseBotSettings, BotSettingsError } from '../services/bots/registry/settings';
import { botEvents, encodeBotsChangedEvent } from '../services/bots/events';
import { beginSse } from "../services/httpSse";
import { getAcpRegistryService } from '../agents/acpRegistryAgents';
export { writeSseFrame, type SseWritableResponse } from "../services/httpSse";
import { createToolOutputStreamProjector, projectMessageRowsForTransport } from "./toolOutputTransport";
import { resetKiroContext } from '../services/resetKiroContext';
import { subscribeSessionStates } from '../agents/sessionStateFeed';
import { sessionStateForFeed } from './sessionStateWire';
import express from "express";
import path from "path";
import fs from "fs";
import { normalizeWorkspaceCwd } from "../agents/tools/pathSandbox";
import {
    deriveSandboxCwd,
    NotFoundError,
    workspaceSessionCwd,
    WorkspaceFolderError,
    ownedSandboxCwd,
} from "../services/workspaceSandbox";
import { ensureWorkConversationCwd } from "../services/workConversationWorktree";
import { randomUUID } from "node:crypto";
import { CheckinSessionError, ChatManager, ExtraContext, PrimaryAgentBindingError, primaryAgentSessionOptions } from "../services/chatManager";
import { assistantPurposeOf, assistantTargetWorkspace, checkinNodesAmong, isAssistantNode } from "../assistant/identity";
import { workRequestAnswered } from '../services/bots/work/interactions';
import { companionStartTaint } from "../assistant/startTaint";
import { sessionReplayTranscript } from "../agents/sessionReplayView";
import { getCompanionSettings } from "../services/companion/settings";
import { forgetCompanionContext } from "../services/companion/turnContext";
import { activeTurnTrust, carriedCompanionTaintOf, clearCarriedCompanionTaint, recordCompanionTaint } from "../services/turnTrust";
import { finalTerminalEvent } from "./chatStreamEvents";
import { chatReplayAvailable, chatReplayUnavailable, subscribeChatReplay } from './chatReplay';
import { getRuntime } from "../agents/registry";
import { descriptorOf } from "michi-runtime/internal/core/descriptors";
import { getModelReasoningOptions } from '../agents/modelReasoning';
import { getAgentConfig, resolveModel, resolveProvider, recordLastUsedProviderModel } from "../services/agentConfig";
import { startupMark } from "../services/startupTrace";
import { workspaceCwdError } from "../services/workspaceCwd";
import { importSubdir, placeWorkspaceFile } from "../services/workspaceFiles";
import { fitImagesForModel } from "michi-runtime/internal/core/imageFit";
import { log } from "../services/logger";
import * as sessionRegistry from "../agents/sessionRegistry";
import { chatOwner } from "../agents/ownerMapping";
import { chatHub, TurnGuardError, type BackgroundCursor, type HubSubscriber } from "../agents/chatHub";
import { assertTurnCanStart } from "../agents/chatTurnGuards";
import { encodeScheduledJobEvent, encodeScheduledJobsChangedEvent, scheduledJobEvents } from "../services/scheduledJobs/events";
import { attentionFeed } from "../services/attention/attentionFeed";
import { runningWorkIndex } from "../services/runningWork/runningWorkService";
import { skipSessionUserInput, answerChatPermission, getSessionByIdentifier, resolvePublicNodeId } from "../services/chatPermissionAnswers";
import { CHAT_SETTINGS_CHANGED_EVENT, UI_COMMAND_WAITING_EVENT } from 'michi-shared';
import { subscribeChatSettings } from '../services/chatSettingEvents';
import { encodeWorkspaceStructureChangedEvent, structureEvents } from "../services/structureEvents";
import { urlOpenRequests } from "../services/urlOpenRequests";
import { HEARTBEAT_INTERVAL_MS } from "../config/constants";
import { CHAT_STREAM_EVENTS, encodeChatStreamEvent, encodeRunningWorkFrame, isNoAppliedTurnCursor, TURN_ERROR_CODES } from "michi-shared";
import {
    MetaAgentChatContextError,
    hasSpacesTurnContext,
    isCheckinNodeId,
    parseMetaAgentChatTurnContext,
    type CompanionTurnMetadata,
    type MetaAgentChatTurnContext,
} from 'michi-shared';
import {
    withAssistantTurnContext,
    type AssistantTurnArea,
    type CompanionTurnContext,
} from "../services/metaAgent/chatTurnContext";
import { isChatPermissionMode } from 'michi-shared';
import { writeNodePermissionMode } from '../services/chatPermissions';
import { isCrewMemoryMode, isFormFieldValue } from 'michi-shared';
// getSessionForUser enforces ownership in cloud mode; getSession is for internal callers.
const { getSessionForUser } = sessionRegistry;
import type { AgentSession } from "../agents/types";
import { LOCAL_AGENT_OWNER_ID, requestAgentOwnerOrNull } from "../services/agentOwner";
import { startTemporaryConversation } from "../services/memory/memoryService";
import { crewMemoryModeFor } from "../services/crewMemory";
import {
    getAiGlobalContext,
    getNode,
    getNodeSessionBinding,
    readNodeReplayCursors,
    getNodeWorkspaceId,
    getSavedTurn,
    getWorkspace,
    listGrants,
    listMessages,
    revokePermission,
    saveWorkspace,
    setEdgeForkProvenance,
} from "../services/dbRepository";
import { persistResumeBinding } from "../services/persistResumeBinding";
import type { WorkspaceRow } from "../services/dbRepository";
import {
    BranchBoundaryError,
    resolveBranchBoundary,
    toBranchContext,
    type BranchBoundary,
} from "../services/branchBoundary";
import { rebuildInheritance, restoreSessionMode } from "../services/sessionRestore";
import { ensureRequestedGraphNode } from "./graphPrerequisite";
import { acquireSessionRestoreLock, loadNativeSession, NativeResumeFailedError, nativeResumeIdFor } from '../services/nativeResume';
import { matchesSessionMcpPolicy } from 'michi-runtime/internal/core/sessionAcquisition';
import { tryForkChatSession } from '../services/nativeFork';
import { isNativeResumeEnabled } from '../services/agentConfig';
import { requireWorkspaceOwner, requireChatOwner, requireNodeOwner } from "./middleware/ownership";
import {
    parseSkillInvocationRequest,
    resolveSkillInvocation,
    SkillInvocationError,
    skillMessageMetadata,
} from "../services/skills/invocation";
import { workspaceSkillCwd } from "../services/skills/workspaceCwd";
import type { SkillTurnInvocation } from "michi-runtime";
import { META_AGENT_GUARD_ERROR_CODE, isMetaAgentGuardError } from '../agents/metaAgentGuard';
import { artifactToolsForProfile, canLookUpArtifacts } from '../agents/artifactToolNames';
import { workspaceArtifactManifest } from '../agents/artifactTools';
import {
    buildCompatibleResumeContextWithReceipt,
    buildMessageReplayReceipt,
    buildTargetResumeSignature,
    chooseResumeStrategy,
    normalizeResumeSignature,
    normalizeReasoning,
    normalizeSignaturePart,
    signaturesEqual,
    type ResumeSignature,
    type ResumeStrategy,
    type TranscriptMessage,
} from "../services/resumeStrategy";

function inferRuntimeId(row: ReturnType<typeof getNode> | null, nodeId: string): string | null {
    const explicit = normalizeSignaturePart(row?.runtime_id);
    if (explicit) return explicit;
    const sid = normalizeSignaturePart(row?.acp_session_id);
    if (!sid) return null;
    return sid === nodeId ? "pi" : "kiro";
}

/**
 * The Scheduled window's default workspace as its agent may use it: the
 * user's own, not deleted, archived or a system workspace, with AI navigation
 * on (assistant/tools.ts applies the same rules to every job). Null otherwise.
 */
function scheduleDefaultWorkspace(workspaceId: string | null, userId: string | null): { id: string; name: string } | null {
    if (!workspaceId) return null;
    const workspace = assistantTargetWorkspace(userId, workspaceId);
    if (!workspace || workspace.archived_at != null) return null;
    if (!getAiGlobalContext(workspace.id, userId ?? undefined)) return null;
    return { id: workspace.id, name: workspace.name };
}

export function canAccessRuntimeChat(chatId: string, userId?: string): boolean {
    if (process.env.MICHI_CLOUD !== '1') return true;
    if (!userId) return false;
    return Boolean(getNodeSessionBinding(chatId, userId) || getSessionForUser(chatId, userId));
}

/**
 * A message's UI node must be the persisted owner of its runtime chat id.
 * This closes the gap where a caller who owns two nodes could send a turn to
 * one runtime while attributing its durable events to the other node.
 */
export function isRuntimeChatBoundToNode(chatId: string, nodeId: string, userId?: string): boolean {
    if (process.env.MICHI_CLOUD !== '1' || !userId) return false;
    return getNodeSessionBinding(chatId, userId)?.nodeId === nodeId;
}

/** Artifacts a first turn's manifest names at most. */
const CONTEXT_MANIFEST_MAX = 50;

/**
 * A contextManifest's first CONTEXT_MANIFEST_MAX entries. A client that sends
 * no artifactCount sends every artifact, so a longer manifest used to be
 * refused, and with it every message of a workspace with more artifacts. The
 * agent finds the rest with list_artifacts and search_artifacts.
 */
function clampContextManifest(manifest: unknown[], route: string): unknown[] {
    if (manifest.length <= CONTEXT_MANIFEST_MAX) return manifest;
    log.warn('chat', 'contextManifest clamped', { route, received: manifest.length, kept: CONTEXT_MANIFEST_MAX });
    return manifest.slice(0, CONTEXT_MANIFEST_MAX);
}

/** The body's artifactCount: how many artifacts the workspace has in all. Undefined when absent. */
function readArtifactCount(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
        throw new Error('artifactCount must be a non-negative integer');
    }
    return raw;
}

const MAX_BACKGROUND_CURSORS = 5_000;
function readBackgroundCursors(raw: unknown): Record<string, BackgroundCursor> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, BackgroundCursor> = {};
    for (const [chatId, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_BACKGROUND_CURSORS)) {
        if (!chatId || !value || typeof value !== 'object' || Array.isArray(value)) continue;
        const turnId = (value as { turnId?: unknown }).turnId;
        const seq = (value as { seq?: unknown }).seq;
        if (typeof turnId !== 'string' || typeof seq !== 'number' || !Number.isFinite(seq)) continue;
        // A chat the window knows without an applied turn names no turn: no
        // replay log matches it, so a durable turn answers it with a gap.
        if (!turnId && !isNoAppliedTurnCursor({ turnId, seq })) continue;
        out[chatId] = { turnId, seq: Math.max(-1, Math.trunc(seq)) };
    }
    return out;
}

/**
 * Each chat's node and the latest turn SQLite applied for it (owner-scoped in
 * cloud mode), null for a chat no node is bound to. A window asks for every
 * chat it holds, thousands of them, so they are read together. A check-in's
 * chat is left out (w2-fix D13): no cursor names its node or its turns.
 */
function durableBackgroundCursors(chatIds: readonly string[], ownerUserId: string | null): Map<string, { nodeId: string; cursor?: BackgroundCursor } | null> {
    const rows = readNodeReplayCursors(chatIds, ownerUserId);
    const checkins = checkinIdsAmong([...chatIds, ...[...rows.values()].map((row) => row.nodeId)]);
    const out = new Map<string, { nodeId: string; cursor?: BackgroundCursor } | null>();
    for (const chatId of chatIds) {
        const row = rows.get(chatId);
        if (checkins.has(chatId) || (row && checkins.has(row.nodeId))) continue;
        if (!row) out.set(chatId, null);
        else out.set(chatId, row.last_applied_turn_id && typeof row.last_applied_seq === 'number'
            ? { nodeId: row.nodeId, cursor: { turnId: row.last_applied_turn_id, seq: row.last_applied_seq } }
            : { nodeId: row.nodeId });
    }
    return out;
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
function replayTranscript(nodeId: string, userId?: string): TranscriptMessage[] {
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

/**
 * A conversation whose purpose is a check-in's (identity.ts assistantPurposeOf,
 * w2-fix D13): an `n-cmph-` id, made or not, or a node recorded 'checkin' or
 * 'companion' (the MVP's closed conversation). The prefix is checked before
 * any lookup; a purpose that cannot be read leaves the id to the route's own
 * lookups.
 */
function checkinPurposeId(id: unknown): boolean {
    if (typeof id !== 'string' || !id) return false;
    if (isCheckinNodeId(id)) return true;
    try { return assistantPurposeOf(id) === 'checkin'; } catch { return false; }
}

/** checkinPurposeId for many ids, their purposes read in one query. */
function checkinIdsAmong(ids: readonly string[]): Set<string> {
    try { return checkinNodesAmong(ids); } catch { return new Set(ids.filter(isCheckinNodeId)); }
}

/**
 * A check-in's conversation (DESIGN-v2 §2.5) takes nothing from a client: no
 * message, steer, compaction, session, reload, mode, model, command, stream,
 * saved turn, cancel or answer to a prompt. Checked before the node is looked
 * up, so a purged or never-made `n-cmph-` id is refused too. Writes the 409
 * and returns true when one of `ids` is one.
 */
function refuseCheckinNode(res: express.Response, ...ids: unknown[]): boolean {
    if (!ids.some(checkinPurposeId)) return false;
    res.status(409).json({ code: 'checkin_node', error: "A check-in's conversation takes no requests" });
    return true;
}

/**
 * The chat's live session was compacted outside a turn (the compact route):
 * the agent's standing [COMPANION CONTEXT] blocks go again on its next turn
 * (a compaction inside a turn is seen by services/companion/turnContext.ts
 * itself), and the check-in material earlier turns took in is no longer
 * carried (w2-fix D1). execute-command does the same for /clear and /compact.
 */
function compactedOrCleared(nodeId: string, session: AgentSession | undefined): void {
    if (session) forgetCompanionContext(session);
    clearCarriedCompanionTaint(nodeId);
}

/**
 * The fields of a user message's metadata only the backend writes (DESIGN-v2
 * §8.1(e); `skill`, which skill a message ran); a client's copy is dropped.
 */
const SERVER_OWNED_USER_METADATA = ['companionTurn', 'companionSend', 'companionPost', 'skill'] as const;

function clientUserMetadata(raw: unknown): Record<string, unknown> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const kept = { ...(raw as Record<string, unknown>) };
    for (const key of SERVER_OWNED_USER_METADATA) delete kept[key];
    return kept;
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

function isConcurrencyError(err: unknown): boolean {
    // Every runtime's cap throws a `*ConcurrencyError` (ClaudeConcurrencyError,
    // CodexConcurrencyError, KiroConcurrencyError) — treat them uniformly.
    return /ConcurrencyError$/.test((err as Error | undefined)?.name ?? "");
}

function sendAgentRouteError(res: express.Response, err: unknown): void {
    if (err instanceof BotSettingsError) {
        res.status(409).json({ error: err.message, code: err.code });
        return;
    }
    if (isMetaAgentGuardError(err)) {
        res.status(503).json({ code: META_AGENT_GUARD_ERROR_CODE, error: (err as Error).message });
        return;
    }
    if (err instanceof BranchBoundaryError) {
        res.status(409).json({ code: err.code, error: err.message });
        return;
    }
    if (err instanceof TurnBusyError) {
        res.status(409).json({ code: TURN_ERROR_CODES.active, error: err.message });
        return;
    }
    if (err instanceof NativeResumeFailedError) {
        res.status(503).json({ code: 'NATIVE_RESUME_FAILED', error: err.message });
        return;
    }
    // DESIGN-v2 §2.5: a check-in node is refused before an open binding could answer for it.
    if (err instanceof CheckinSessionError || (err instanceof TurnGuardError && err.code === 'checkin_node')) {
        res.status(409).json({ code: 'checkin_node', error: err.message });
        return;
    }
    if (err instanceof TurnGuardError) {
        res.status(err.code === TURN_ERROR_CODES.beginFailed ? 503 : 400).json({ code: err.code, error: err.message });
        return;
    }
    if (err instanceof PrimaryAgentBindingError) {
        res.status(400).json({ code: "PRIMARY_AGENT_INVALID", error: err.message });
        return;
    }
    if (isConcurrencyError(err)) {
        const runtimeId = (err as { runtimeId?: string }).runtimeId ?? ({ ClaudeConcurrencyError: 'claude', CodexConcurrencyError: 'codex', KiroConcurrencyError: 'kiro' } as Record<string, string>)[(err as Error).name];
        res.status(503).json({
            code: "RUNTIME_SESSIONS_BUSY",
            runtimeId,
            error: (err as Error).message,
        });
        return;
    }
    // A login problem the runtime tagged (Codex's missing login): the code lets the pane offer Test Connection.
    const kind = (err as { acpErrorKind?: unknown } | null)?.acpErrorKind;
    if (kind === "auth" || kind === "login_required") {
        res.status(500).json({ code: kind, error: (err as Error).message });
        return;
    }
    res.status(500).json({ error: (err as Error).message });
}

/** A turn holds its session until runtime cleanup ends, after the visible reply. */
function turnBusy(nodeId: string): boolean {
    return chatHub.holdsSession(nodeId);
}

/** The session is still held by a turn: a 409 `turn_active` the client may
 * silently retry with the same request, not a restore failure. */
class TurnBusyError extends Error {}

/**
 * A person's message the chat cannot start yet: 409 `turn_active`, which the
 * client retries with the same request and turn id. Its turn never began. Its
 * place is kept ahead of the agent turns queued there (ChatHub.notePersonWaiting).
 */
function waitForTurn(res: express.Response, nodeId: string, turnId: string | undefined): express.Response {
    // A restarting backend cannot accept a retry when the current turn releases the chat.
    try {
        assertTurnCanStart(chatHub.isShuttingDown());
    } catch (err) {
        sendAgentRouteError(res, err);
        return res;
    }
    if (turnId) chatHub.notePersonWaiting(nodeId, turnId);
    return res.status(409).json({
        error: "Waiting for the previous response to finish.",
        code: TURN_ERROR_CODES.active,
    });
}

/**
 * A resent turn ID whose turn already began (it has a durable receipt, in any
 * state) is never run again: a second run would repeat its tool calls and
 * replace its saved answer. Turn begin itself is idempotent for that ID.
 */
function turnAlreadyBegan(turnId: string | undefined): boolean {
    return !!turnId && chatHub.requestedTurnStatus(turnId) !== null;
}
const TURN_ALREADY_BEGAN = {
    error: 'This message was already sent, so it was not sent again.',
    code: TURN_ERROR_CODES.alreadyBegan,
} as const;

async function retireLiveSession(session: AgentSession | undefined): Promise<void> {
    if (!session) return;
    const runtime = getRuntime(session.runtimeId);
    try {
        await Promise.resolve(runtime ? runtime.releaseSession(session.id) : session.cancel());
    } catch (error) {
        throw new NativeResumeFailedError(error);
    }
    sessionRegistry.dropSession(session.id);
}

/** The desktop cwd and absolute source file that link-file and copy-file take. */
function desktopSourceFile(body: { cwd?: unknown; sourcePath?: unknown } | undefined, cloudError: string):
    { cwd: string; sourcePath: string; size: number } | { status: number; body: object } {
    if (process.env.MICHI_CLOUD === "1") return { status: 400, body: { error: cloudError } };
    const cwd = body?.cwd;
    const invalid = workspaceCwdError(cwd);
    if (invalid) return { status: 400, body: invalid };
    const sourcePath: unknown = body?.sourcePath;
    if (typeof sourcePath !== "string" || !path.isAbsolute(sourcePath)) {
        return { status: 400, body: { error: "sourcePath must be an absolute path" } };
    }
    // statSync follows symlinks, so a link-to-a-file source is accepted and
    // its real size reported. Directories are rejected (symlink-to-dir would
    // let the agent tree-walk outside cwd).
    try {
        const s = fs.statSync(sourcePath);
        if (!s.isFile()) return { status: 400, body: { error: "sourcePath is not a file" } };
        return { cwd: cwd as string, sourcePath, size: s.size };
    } catch {
        return { status: 400, body: { error: "sourcePath does not exist" } };
    }
}

/** The Artifacts a first turn's manifest names; a longer list is clamped. */
function readContextManifest(raw: unknown, label: string): ExtraContext[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
    const items = clampContextManifest(raw, "ensure-session");
    for (const item of items) {
        // Link artifacts carry `url` and an empty filePath; file/doc
        // artifacts carry a real filePath. Require exactly one.
        if (
            typeof item !== "object" || item === null ||
            typeof (item as ExtraContext).name !== "string" || (item as ExtraContext).name.length > 64 ||
            typeof (item as ExtraContext).filePath !== "string" ||
            (!(item as ExtraContext).filePath && typeof (item as ExtraContext).url !== "string")
        ) {
            throw new Error(`each ${label} item must have name (<=64 chars) and either filePath or url`);
        }
        const ctx = item as ExtraContext;
        if (ctx.filePath.includes("..")) {
            throw new Error(`${label} filePath must not contain ..`);
        }
        if ("url" in ctx && ctx.url !== undefined && typeof ctx.url !== "string") {
            throw new Error(`${label}.url must be a string when provided`);
        }
        if ("size" in ctx && ctx.size !== undefined && (typeof ctx.size !== "number" || !Number.isFinite(ctx.size) || ctx.size < 0)) {
            throw new Error(`${label}.size must be a non-negative number when provided`);
        }
        if ("kind" in ctx && ctx.kind !== undefined && ctx.kind !== "embedded" && ctx.kind !== "reference" && ctx.kind !== "symlink") {
            throw new Error(`${label}.kind must be 'embedded', 'reference', or 'symlink' if present`);
        }
    }
    return items as ExtraContext[];
}

/**
 * The checks of an ensure-session body that need no node or session, so a
 * malformed request is refused before the route writes the graph node or
 * the permission mode. A cloud request's cwd is derived later, not read.
 */
function parseEnsureSessionBody(body: Record<string, unknown>): {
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
} | { invalid: Record<string, unknown> } {
    const invalid = (error: string) => ({ invalid: { error } });
    if (process.env.MICHI_CLOUD !== "1" && body.cwd !== undefined) {
        const cwdError = workspaceCwdError(body.cwd);
        if (cwdError) return { invalid: cwdError };
    }
    for (const field of ['runtimeId', 'providerId', 'modelId']) {
        if (body[field] !== undefined && (typeof body[field] !== 'string' || !(body[field] as string).trim())) {
            return invalid(`${field} must be a non-empty string`);
        }
    }
    if (body.reasoning !== undefined && body.reasoning !== null && !normalizeReasoning(body.reasoning)) {
        return invalid('Invalid reasoning level');
    }
    if (body.model !== undefined && typeof body.model !== "string") return invalid("model must be a string");
    if (body.agentDefinitionId !== undefined && (typeof body.agentDefinitionId !== "string" || !body.agentDefinitionId.trim())) {
        return invalid("agentDefinitionId must be a non-empty string");
    }
    // Desired agent/mode for a brand-new thread (e.g. Home composer pre-pick).
    // Applied after a fresh session is created so the first prompt runs under it.
    if (body.modeId !== undefined && typeof body.modeId !== "string") return invalid("modeId must be a string");
    if (body.mergeContexts !== undefined
        && (!Array.isArray(body.mergeContexts) || !body.mergeContexts.every((x) => typeof x === "string"))) {
        return invalid("mergeContexts must be an array of strings");
    }
    // An older window may still send `extraContexts` (Artifacts by @name, their files
    // inlined): mentions go as @page references now, so it is ignored.
    let contextManifest: ExtraContext[] | undefined;
    let artifactCount: number | undefined;
    try {
        contextManifest = readContextManifest(body.contextManifest, "contextManifest");
        artifactCount = readArtifactCount(body.artifactCount);
    } catch (err) {
        return invalid((err as Error).message);
    }
    if (body.enableFollowUps !== undefined && typeof body.enableFollowUps !== "boolean") {
        return invalid("enableFollowUps must be a boolean");
    }
    if (body.temporary !== undefined && typeof body.temporary !== "boolean") return invalid("temporary must be a boolean");
    return {
        cwd: body.cwd as string | undefined,
        model: body.model as string | undefined,
        agentDefinitionId: body.agentDefinitionId as string | undefined,
        modeId: body.modeId as string | undefined,
        mergeContexts: (body.mergeContexts as string[] | undefined) ?? [],
        contextManifest,
        ...(artifactCount !== undefined ? { artifactCount } : {}),
        enableFollowUps: body.enableFollowUps !== false,
        temporary: body.temporary === true,
    };
}

function validatedWorkspaceFolder(req: express.Request, missingWorkspaceError: string):
    { cwd: string } | { status: number; body: { error: string; code?: string } } {
    if (process.env.MICHI_CLOUD === "1") {
        const userId = req.user!.id;
        const workspaceId: unknown = req.body?.workspaceId;
        if (typeof workspaceId !== "string" || !workspaceId) return { status: 400, body: { error: missingWorkspaceError } };
        const owned = ownedSandboxCwd(userId, workspaceId);
        return "error" in owned ? { status: owned.status, body: { error: owned.error } } : owned;
    }
    const cwd: unknown = req.body?.cwd;
    const invalid = workspaceCwdError(cwd);
    return invalid ? { status: 400, body: invalid } : { cwd: cwd as string };
}

/**
 * Start fitting an uploaded image to the model's limits now: a Retina
 * screenshot takes about 1.7 s, which the send would otherwise wait for.
 */
function prefitAttachment(subdir: string, file: string): void {
    if (subdir === ".attachments") void fitImagesForModel([{ absPath: file }]);
}

export function setupMichiRoutes(chatManager: ChatManager) {
    const router = express.Router();

    // Copies an externally-picked file into <cwd>/.contexts/. The frontend
    // reads the bytes via <input type="file"> (which uses the OS native
    // dialog under Electron) and posts either utf-8 text (`content`) for
    // text files or base64-encoded bytes (`contentBase64`) for binary
    // attachments like pasted images. Context injection in chatManager.ts
    // is char-based and confined to cwd, so writing here keeps both
    // untitled and real workspaces on a single code path.
    router.post("/workspaces/import-file", requireWorkspaceOwner, (req, res) => {
        // In cloud mode cwd is derived server-side from the workspace's owned
        // sandbox directory; the client-supplied cwd is ignored.
        const originalName: unknown = req.body?.originalName;
        const content: unknown = req.body?.content;
        const contentBase64: unknown = req.body?.contentBase64;
        const folder = validatedWorkspaceFolder(req, "workspaceId is required");
        if ("status" in folder) return res.status(folder.status).json(folder.body);
        const { cwd } = folder;

        if (typeof originalName !== "string" || originalName.length === 0) {
            return res.status(400).json({ error: "originalName required" });
        }
        const hasText = typeof content === "string";
        const hasBinary = typeof contentBase64 === "string";
        if (hasText === hasBinary) {
            return res.status(400).json({ error: "exactly one of content or contentBase64 required" });
        }

        let bytes: Buffer;
        if (hasText) {
            const text = content as string;
            if (text.length > 1_000_000) {
                return res.status(413).json({ error: `file too large (${text.length} chars; max 1,000,000)` });
            }
            bytes = Buffer.from(text, "utf-8");
        } else {
            const b64 = contentBase64 as string;
            try {
                bytes = Buffer.from(b64, "base64");
            } catch (err) {
                return res.status(400).json({ error: `invalid base64: ${(err as Error).message}` });
            }
            if (bytes.length === 0) {
                return res.status(400).json({ error: "decoded payload is empty" });
            }
            if (bytes.length > 20_000_000) {
                return res.status(413).json({ error: `file too large (${bytes.length} bytes; max 20,000,000)` });
            }
        }

        const subdir = importSubdir(req.body?.subdir);
        const placed = placeWorkspaceFile(cwd, subdir, originalName);
        if ("error" in placed) return res.status(placed.status).json({ error: placed.error });
        try {
            fs.writeFileSync(placed.target, bytes);
        } catch (err) {
            return res.status(500).json({ error: `write failed: ${(err as Error).message}` });
        }
        prefitAttachment(subdir, placed.target);
        res.json({ ...placed.file, size: bytes.length });
    });

    // Creates a symlink inside <cwd>/.artifacts/ pointing at an externally-picked
    // file, WITHOUT copying bytes. Because the link lives under cwd, the linked
    // file resolves as a cwd-relative path, so the agent's filesystem tools
    // (read/write/edit) follow the symlink and read/write the external original
    // live — bidirectional sync. The in-app viewers (ArtifactPane → /artifacts/read,
    // Lightbox → /api/files) intentionally 404 symlinks that escape cwd (realpath
    // guard), so the Artifacts drawer opens symlink artifacts via the OS default app.
    //
    // Desktop-only: in cloud mode the per-user sandbox must never point at arbitrary
    // host paths, so linking is refused there (upload/copy is the only import path).
    router.post("/workspaces/link-file", requireWorkspaceOwner, (req, res) => {
        const source = desktopSourceFile(req.body, "linking external files is not supported in cloud mode");
        if ("status" in source) return res.status(source.status).json(source.body);
        const placed = placeWorkspaceFile(source.cwd, ".artifacts", source.sourcePath);
        if ("error" in placed) return res.status(placed.status).json({ error: placed.error });
        try {
            fs.symlinkSync(source.sourcePath, placed.target);
        } catch {
            try {
                fs.copyFileSync(source.sourcePath, placed.target);
            } catch (err) {
                return res.status(500).json({ error: `link/copy failed: ${(err as Error).message}` });
            }
        }
        res.json({ ...placed.file, size: source.size });
    });

    // ── Copy-file: zero-encode local file import (Electron fast path) ──────
    //
    // Like link-file but copies instead of symlinking. Used by the Electron
    // renderer when it can resolve a File's absolute disk path via
    // webUtils.getPathForFile — the frontend sends just the path, we do
    // fs.copyFile, and skip all base64 encoding / JSON serialization overhead.
    // Desktop-only (same restriction as link-file).
    router.post("/workspaces/copy-file", requireWorkspaceOwner, (req, res) => {
        const source = desktopSourceFile(req.body, "copy-file is not supported in cloud mode");
        if ("status" in source) return res.status(source.status).json(source.body);
        // 20MB cap consistent with import-file's base64 path
        if (source.size > 20_000_000) {
            return res.status(413).json({ error: `file too large (${source.size} bytes; max 20,000,000)` });
        }
        const subdir = importSubdir(req.body?.subdir);
        const placed = placeWorkspaceFile(source.cwd, subdir, source.sourcePath);
        if ("error" in placed) return res.status(placed.status).json({ error: placed.error });
        try {
            fs.copyFileSync(source.sourcePath, placed.target);
        } catch (err) {
            return res.status(500).json({ error: `copy failed: ${(err as Error).message}` });
        }
        prefitAttachment(subdir, placed.target);
        res.json({ ...placed.file, size: source.size });
    });

    /**
     * Pre-warm a cwd's ACP client + warmed session pool.
     *
     * Dispatches through the active runtime. Kiro warms its cwd ACP client
     * and next session; Claude registers the workspace in its warm pool and
     * resolves when the first warm slot is available.
     *
     * Frontend calls this on:
     *   - hydrate complete (for the active workspace's cwd)
     *   - workspace creation (for the new cwd)
     *   - workspace switch (for the target cwd)
     *
     * Idempotent: repeat calls for a cwd that already has a warmed session
     * are no-ops.
     */
    router.post("/warm", async (req, res) => {
        const routeStart = Date.now();
        // In cloud mode cwd is derived server-side from workspaceId.
        const folder = validatedWorkspaceFolder(req, "workspaceId is required in cloud mode");
        if ("status" in folder) return res.status(folder.status).json(folder.body);
        // Match the local folder ensure-session opens.
        const cwd = process.env.MICHI_CLOUD === "1" ? folder.cwd : normalizeWorkspaceCwd(folder.cwd);

        const userIdForConfig: string | undefined = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
        const cfg = getAgentConfig(userIdForConfig);
        const runtime = getRuntime(cfg.runtime);
        startupMark("warm_route_start", { cwd, runtime: cfg.runtime });
        if (!runtime?.capabilities.warmSessions) {
            startupMark("warm_route_skipped", { cwd, runtime: cfg.runtime, durMs: Date.now() - routeStart });
            return res.json({ ok: true, skipped: true });
        }

        try {
            await runtime.warm(cwd, { model: resolveModel(cfg.runtime, userIdForConfig) });
            startupMark("warm_route_done", { cwd, runtime: cfg.runtime, durMs: Date.now() - routeStart });
            return res.json({ ok: true });
        } catch (err) {
            console.warn(`runtime.warm(${cwd}) failed:`, err);
            startupMark("warm_route_failed", {
                cwd,
                runtime: cfg.runtime,
                durMs: Date.now() - routeStart,
                error: (err as Error).message,
            });
            return res.json({ ok: true, warning: (err as Error).message });
        }
    });

    // "Test Connection": force-respawn the runtime for a cwd and probe backend
    // reachability. Powers the affordance the UI shows after a connection-class
    // turn failure so the user can tell "Kiro is back" from "still broken".
    router.post("/runtime/health", async (req, res) => {
        const folder = validatedWorkspaceFolder(req, "workspaceId is required in cloud mode");
        if ("status" in folder) return res.status(folder.status).json(folder.body);
        const { cwd } = folder;

        const userIdForConfig: string | undefined = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
        const cfg = getAgentConfig(userIdForConfig);
        const requested: unknown = req.body?.runtimeId;
        if (requested !== undefined && (typeof requested !== 'string' || !requested.trim())) {
            return res.status(400).json({ ok: false, detail: "runtimeId must be a non-empty string" });
        }
        const runtimeId = requested ?? cfg.runtime;
        const runtime = getRuntime(runtimeId);
        if (!runtime) {
            return res.json({ ok: false, code: "not_registered", detail: `Runtime ${runtimeId} is not registered` });
        }
        if (!runtime.checkHealth) {
            return res.json({ ok: false, code: "unsupported", detail: "This runtime has no connection test" });
        }
        try {
            const result = await runtime.checkHealth(cwd, { model: resolveModel(runtimeId, userIdForConfig) });
            return res.json(result);
        } catch (err) {
            return res.json({ ok: false, detail: (err as Error).message });
        }
    });

    router.post("/chats", requireWorkspaceOwner, async (req, res) => {
        try {
            const parentChatId: string | undefined = req.body?.parentChatId;
            // A durable public node must own every runtime session.
            const nodeId: unknown = req.body?.nodeId;
            let validatedSessionId: string | undefined;
            if (nodeId !== undefined) {
                if (typeof nodeId !== "string" || nodeId.length === 0 || nodeId.length > 128) {
                    return res.status(400).json({ error: "nodeId must be a non-empty string ≤128 chars" });
                }
                validatedSessionId = nodeId;
            }

            if (!validatedSessionId) {
                return res.status(409).json({ code: 'NODE_NOT_PERSISTED', error: 'nodeId and durable node prerequisite required before session creation' });
            }
            if (process.env.MICHI_CLOUD === '1' && getNode(validatedSessionId)
                && !getNodeSessionBinding(validatedSessionId, req.user?.id)) {
                return res.status(404).json({ error: 'not_found' });
            }

            // Resolve workspaceId for the new session. Priority:
            //   1. Client-supplied workspaceId — the frontend always knows the owning
            //      project at createChat time, and the graph sync runs every 2s, so
            //      a fresh node + parent often haven't been flushed to SQLite yet.
            //      Trusting the client here avoids a cold-start race that left
            //      slot.workspaceId = null and broke list_threads/search_messages/
            //      read_node for the entire session.
            //   2. Parent node's workspace — covers older clients that don't send it.
            //   3. Supplied nodeId's workspace — last-resort fallback for replays.
            let workspaceId: string | null = null;
            const bodyWorkspaceId: unknown = req.body?.workspaceId;
            if (typeof bodyWorkspaceId === "string" && bodyWorkspaceId.length > 0) {
                if (bodyWorkspaceId.length > 128) {
                    return res.status(400).json({ error: "workspaceId must be ≤128 chars" });
                }
                workspaceId = bodyWorkspaceId;
            }
            if (!workspaceId && parentChatId) {
                workspaceId = getNode(parentChatId)?.workspace_id ?? null;
            }
            if (!workspaceId && validatedSessionId) {
                workspaceId = getNode(validatedSessionId)?.workspace_id ?? null;
            }

            // Keep legacy callers on the same locked, durable resume path as
            // the composer, which checks the rest of the body. A repeated
            // create must not replace native history.
            req.body = { ...req.body, workspaceId };
            (req.params as Record<string, string>).nodeId = validatedSessionId;
            return ensureNodeSession(req as express.Request<{ nodeId: string }>, res);
        } catch (err) {
            console.error("Failed to create chat:", err);
            sendAgentRouteError(res, err);
        }
    });

    router.post("/chats/:chatId/load", requireChatOwner, async (req, res) => {
        const { chatId } = req.params;
        if (refuseCheckinNode(res, chatId, req.body?.nodeId)) return;
        const isCloud = process.env.MICHI_CLOUD === "1";
        // Cloud derives cwd from the node's own workspace below; body.cwd is ignored.
        const bodyCwd: unknown = req.body?.cwd;
        const model: unknown = req.body?.model;
        const nodeId: unknown = req.body?.nodeId;
        const bodyRuntimeId: unknown = req.body?.runtimeId;
        if (!isCloud) {
            const invalid = workspaceCwdError(bodyCwd);
            if (invalid) return res.status(400).json(invalid);
        }
        if (model !== undefined && typeof model !== "string") {
            return res.status(400).json({ error: "model must be a string" });
        }
        if (nodeId !== undefined && (typeof nodeId !== "string" || nodeId.length === 0 || nodeId.length > 128)) {
            return res.status(400).json({ error: "nodeId must be a non-empty string <=128 chars" });
        }
        if (bodyRuntimeId !== undefined && (typeof bodyRuntimeId !== "string" || bodyRuntimeId.length === 0)) {
            return res.status(400).json({ error: "runtimeId must be a non-empty string" });
        }
        const resolvedNodeId = typeof nodeId === "string"
            ? nodeId
            : resolvePublicNodeId(chatId, req.user?.id ?? null) ?? chatId;
        if (refuseCheckinNode(res, resolvedNodeId)) return;
        if (process.env.MICHI_CLOUD === '1'
            && getNodeSessionBinding(chatId, req.user?.id)?.nodeId !== resolvedNodeId) {
            return res.status(404).json({ error: 'not_found' });
        }
        const releaseRestore = await acquireSessionRestoreLock(resolvedNodeId);
        try {
            const nodeRow = getNode(resolvedNodeId);
            const chatRow = getNode(chatId);
            const row = nodeRow ?? chatRow;
            if (row && openOnBotSettings(res, row, req.body ?? {}, req.user?.id)) return;
            if (row?.maintenance_job_id) {
                return res.status(409).json({ error: 'Scheduled maintenance nodes cannot be loaded through ordinary session recovery', code: 'MAINTENANCE_PROFILE_LOCKED' });
            }
            // Cloud: the sandbox cwd and workspace come from the owned node
            // (resolvedNodeId passed the binding check above), never the body.
            let cwd: string;
            let cloudWorkspaceId: string | null = null;
            if (isCloud) {
                const cloudUserId = req.user!.id;
                cloudWorkspaceId = nodeRow?.workspace_id ?? null;
                if (!cloudWorkspaceId) {
                    return res.status(404).json({ error: "workspace not found" });
                }
                const owned = ownedSandboxCwd(cloudUserId, cloudWorkspaceId);
                if ("error" in owned) return res.status(owned.status).json({ error: owned.error });
                cwd = owned.cwd;
            } else {
                // A work conversation with its own worktree reopens there (D18, Q26).
                cwd = await ensureWorkConversationCwd(resolvedNodeId) ?? bodyCwd as string;
            }
            const primaryAgent = row?.workspace_id ? await chatManager.resolvePrimaryAgentBinding({
                ownerUserId: req.user?.id ?? LOCAL_AGENT_OWNER_ID,
                workspaceId: row.workspace_id,
                nodeId: resolvedNodeId,
            }) : null;
            // The assistant runs only on its own settings, as ensure-session
            // pins them: a reload cannot move it to another runtime or model.
            const pinned = isAssistantNode(resolvedNodeId) ? primaryAgent?.effectiveDefinition.runtimeProfile
                : row?.bot_id ? { runtimeId: row.runtime_id!, modelId: row.model_id, providerId: row.provider_id, reasoning: row.reasoning } : undefined;
            const runtimeId =
                pinned?.runtimeId ??
                (bodyRuntimeId as string | undefined) ??
                row?.runtime_id ??
                inferRuntimeId(row, resolvedNodeId) ??
                getAgentConfig(process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined).runtime;
            const runtime = getRuntime(runtimeId);
            // A removed ACP Registry agent's chat stays readable and says how to continue it.
            const notInstalled = runtime ? null : getAcpRegistryService()?.chatUnavailable(runtimeId);
            if (notInstalled) return res.status(409).json({ error: notInstalled.message, code: notInstalled.code });
            if (!runtime?.loadSession) {
                return res.status(404).json({ error: `Runtime ${runtimeId} cannot load sessions` });
            }
            const userId = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
            // The node's native session belongs to another runtime (or Kiro engine), which
            // cannot load it: like a send, continue on a new session that carries the history.
            const boundRuntimeId = row && (row.acp_session_id || row.external_session_id)
                ? row.runtime_id ?? inferRuntimeId(row, resolvedNodeId) ?? null
                : null;
            const runtimeChanged = !!boundRuntimeId && (boundRuntimeId !== runtimeId
                || (runtimeId === 'kiro' && (row?.runtime_engine ?? 'v2') !== (runtime.nativeEngine ?? 'v2')));
            // The old runtime's model, provider and reasoning do not carry over; the new one's defaults apply.
            const switchedTo = runtimeChanged && !pinned
                ? buildTargetResumeSignature({ ...getAgentConfig(userId), runtime: runtimeId }, runtime, typeof model === 'string' ? model : undefined, userId)
                : null;

            // Resolve workspaceId for the reloaded session.
            //   Cloud: always the owned node's workspace (resolvedNodeId is
            //      the node id even when chatId is an ACP sid); body ignored.
            //   Desktop:
            //   1. Client-supplied — required for Kiro because chatId is an
            //      ACP-minted sid, not a node id, so the getNode() fallback
            //      below cannot find it. Without this, list_threads /
            //      search_messages / read_node return NO_WORKSPACE every time
            //      a Kiro session is reloaded after the backend (or its
            //      in-memory session map) has been recycled.
            //   2. getNode(chatId) — works for Pi where chatId === nodeId.
            //      Kept as fallback for clients that don't send workspaceId.
            let workspaceId: string | null = cloudWorkspaceId;
            if (!isCloud) {
                const bodyWorkspaceId: unknown = req.body?.workspaceId;
                if (typeof bodyWorkspaceId === "string" && bodyWorkspaceId.length > 0 && bodyWorkspaceId.length <= 128) {
                    workspaceId = bodyWorkspaceId;
                }
                if (!workspaceId) {
                    workspaceId = row?.workspace_id ?? null;
                }
            }
            const live = sessionRegistry.getSessionForOwner(resolvedNodeId, chatOwner(resolvedNodeId), req.user?.id ?? null);
            const requestedModel = pinned ? pinned.modelId ?? undefined
                : typeof model === 'string' ? model : switchedTo ? switchedTo.modelId ?? undefined : row?.model_id;
            // Loading a running workflow branch may attach to its live turn. A later send ensures its own selection.
            const canReuse = live?.runtimeId === runtimeId && live.isAlive?.() !== false
                && (matchesSessionMcpPolicy(live) || turnBusy(resolvedNodeId))
                && (!requestedModel || live.currentModelId === requestedModel)
                && (live instanceof AgentRunChatSession || (live.nativeEngine === runtime.nativeEngine
                    && (live.nativeSessionId ?? live.id) === nativeResumeIdFor(runtime, row)
                    && (live.runtimeProfileHash ?? null) === (primaryAgent?.profileHash ?? null)));
            if (!canReuse && turnBusy(resolvedNodeId)) {
                throw new TurnBusyError('Cannot reload an active turn');
            }
            if (live && !canReuse) await retireLiveSession(live);
            const loadOptions = {
                sessionId: resolvedNodeId,
                nodeId: resolvedNodeId,
                cwd: normalizeWorkspaceCwd(cwd),
                model: requestedModel,
                provider: pinned ? pinned.providerId : switchedTo ? switchedTo.providerId : row?.provider_id,
                reasoning: normalizeReasoning(pinned ? pinned.reasoning : switchedTo ? switchedTo.reasoning : row?.reasoning),
                workspaceId,
                ownerUserId: req.user?.id ?? null,
                ...primaryAgentSessionOptions(primaryAgent),
            };
            const nativeResumeEnabled = isNativeResumeEnabled(runtimeId, req.user?.id);
            const compatible = runtimeChanged || (runtime.capabilities.nativeResume && !nativeResumeEnabled)
                || (isAgentRunChatNode(row) && !row?.acp_session_id && !row?.external_session_id);
            // Posted check-ins replay as one-line facts (DESIGN-v2 §2.8 T2).
            const transcript = compatible ? replayTranscript(resolvedNodeId, req.user?.id) : [];
            const inherited = !canReuse && compatible ? rebuildInheritance({
                nodeId: resolvedNodeId, row, parentChatId: row?.parent_node_id ?? undefined,
                hasBranchContext: false, userId: isCloud ? req.user?.id : undefined,
            }) : null;
            const replay = compatible && descriptorOf(runtime).topology.historyReplay !== 'messages'
                ? buildCompatibleResumeContextWithReceipt(transcript, { nodeId: resolvedNodeId, title: row?.title ?? null }) : null;
            const session = canReuse ? live : compatible
                ? await runtime.newSession({
                    ...loadOptions,
                    parentChatId: inherited?.parentChatId,
                    ...(descriptorOf(runtime).topology.historyReplay === 'messages' ? { replayHistory: transcript } : {}),
                    mergeContexts: [inherited?.context, replay?.context]
                        .filter((value): value is string => !!value),
                })
                : runtime.capabilities.nativeResume
                ? await loadNativeSession(runtime, loadOptions, nativeResumeIdFor(runtime, row))
                : await runtime.loadSession(loadOptions);
            if (!session) return res.status(404).json({ error: 'Native session is unavailable' });
            sessionRegistry.registerSession(session, req.user?.id ?? null);
            try {
                if (!canReuse) await restoreSessionMode(session, row);
                await persistResumeBinding(resolvedNodeId, session, {
                    runtimeId, modelId: session.currentModelId ?? requestedModel ?? null,
                    providerId: loadOptions.provider ?? null, reasoning: loadOptions.reasoning,
                }, null);
            } catch (error) {
                if (session !== live) await retireLiveSession(session);
                throw error;
            }
            if (!canReuse && compatible && transcript.length > 0) {
                setSessionHandoffReceipt(session, {
                    ...(replay?.receipt ?? buildMessageReplayReceipt(transcript)),
                    ...(boundRuntimeId ? { fromRuntime: boundRuntimeId } : {}),
                });
            }
            res.json({
                ok: true,
                currentModeId: session.currentModeId ?? null,
                sessionState: session.getSessionState?.(),
                runtimeId: session.runtimeId,
                pendingModelChange: pendingChatModel(getNode(resolvedNodeId)!),
            });
        } catch (err) {
            console.warn(`session/load failed for ${chatId}:`, err);
            sendAgentRouteError(res, err);
        } finally {
            releaseRestore();
        }
    });

    async function ensureNodeSession(req: express.Request<{ nodeId: string }>, res: express.Response) {
        const { nodeId } = req.params;
        // Before the node lookup and the graph prerequisite: no client makes, binds or reopens a check-in node.
        if (refuseCheckinNode(res, nodeId, req.body?.chatId, req.body?.parentChatId)) return;
        const routeStart = Date.now();
        startupMark("ensure_session_route_start", { nodeId });
        const body = { ...(req.body ?? {}) } as Record<string, unknown>;
        if (body.branchSelection !== undefined) {
            const selection = body.branchSelection;
            if (!selection || typeof selection !== 'object' || Array.isArray(selection)
                || !('runtimeId' in selection) || typeof selection.runtimeId !== 'string' || !selection.runtimeId.trim()
                || !('modelId' in selection) || typeof selection.modelId !== 'string' || !selection.modelId.trim()
                || ('providerId' in selection && typeof selection.providerId !== 'string')
                || ('reasoning' in selection && selection.reasoning != null && !isReasoningLevel(selection.reasoning))) {
                return res.status(400).json({ error: 'Invalid branch model selection' });
            }
            Object.assign(body, { runtimeId: selection.runtimeId, modelId: selection.modelId,
                providerId: 'providerId' in selection ? selection.providerId : undefined,
                reasoning: 'reasoning' in selection ? selection.reasoning : undefined, manualModelSelection: true });
        }
        if (body.crewMemoryMode !== undefined && !isCrewMemoryMode(body.crewMemoryMode)) {
            return res.status(400).json({ error: "Invalid Crew memory mode" });
        }
        if (body.permissionMode !== undefined && !isChatPermissionMode(body.permissionMode)) {
            return res.status(400).json({ error: 'permissionMode must be ask, trust, or yolo' });
        }
        if (!nodeId || nodeId.length > 128) {
            return res.status(400).json({ error: "nodeId must be a non-empty string <=128 chars" });
        }
        const parsed = parseEnsureSessionBody(body);
        if ("invalid" in parsed) return res.status(400).json(parsed.invalid);
        const { model: modelRaw, mergeContexts, contextManifest, artifactCount, enableFollowUps } = parsed;
        const missing = await ensureRequestedGraphNode(req, nodeId, body.graphPrerequisite, { workspaceId: body.workspaceId });
        if (missing) return res.status(missing.status).json(missing.body);

        const durableNode = getNode(nodeId);
        if (!durableNode) return res.status(409).json({ code: 'NODE_NOT_PERSISTED', error: 'durable node prerequisite required' });
        if (openOnBotSettings(res, durableNode, body, req.user?.id)) return;
        if (durableNode.maintenance_job_id) {
            return res.status(409).json({ error: 'Scheduled maintenance nodes can only be opened by their managed job', code: 'MAINTENANCE_PROFILE_LOCKED' });
        }
        if (body.workspaceId && body.workspaceId !== durableNode.workspace_id) {
            return res.status(409).json({ code: 'IDENTITY_MISMATCH', error: 'node and workspace do not match' });
        }
        // A temporary chat is chosen before its first turn (a synced first
        // message does not count); every later send carries the flag again
        // and changes nothing (startTemporaryConversation).
        const memoryOwner = parsed.temporary ? requestAgentOwnerOrNull(req.user?.id) : null;
        if (memoryOwner) startTemporaryConversation({ ownerUserId: memoryOwner }, nodeId);
        // A temporary chat's Crew sessions keep nothing either, whatever the client asked for.
        const crewMemoryMode = crewMemoryModeFor(nodeId, isCrewMemoryMode(body.crewMemoryMode) ? body.crewMemoryMode : undefined);
        writeNodePermissionMode(nodeId, isChatPermissionMode(body.permissionMode) ? body.permissionMode : 'ask', req.user?.id, true, body.approveForMe === true);

        // In cloud mode, derive cwd server-side from the node's workspace ownership.
        // Desktop trusts client-supplied cwd.
        let cwd = process.cwd();
        if (process.env.MICHI_CLOUD === "1") {
            const userId = req.user!.id;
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
                    return res.status(400).json({ error: (err as Error).message });
                }
                const owned = ownedSandboxCwd(userId, wsIdForCwd);
                if ("error" in owned) return res.status(owned.status).json({ error: owned.error });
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

        const releaseRestore = await acquireSessionRestoreLock(nodeId);
        try {
            const michiUserId: string | undefined = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
            const cfg = getAgentConfig(michiUserId);
            // Resolved only when this call actually creates a session: a live
            // or exact resume must not fail because the original anchor message
            // was trimmed after the branch was created.
            let branchBoundary: BranchBoundary | undefined;
            let branchContext: ReturnType<typeof toBranchContext> | undefined;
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
                if (!sameSelection) return res.status(400).json({ error: 'A branch selection requires a new branch' });
                body.manualModelSelection = false;
            }
            if (freshBranch && row) {
                // Resolve the durable, owner-scoped cut before reading the parent's selection.
                branchBoundary = resolveBranchBoundary({ childNodeId: nodeId, parentNodeId: parentChatId, userId: michiUserId });
                const parent = branchBoundary && getNode(branchBoundary.parentNodeId);
                if (parent && (parent.workspace_id !== row.workspace_id || parent.tree_id !== row.tree_id)) {
                    return res.status(409).json({ code: 'BRANCH_PARENT_UNAVAILABLE', error: 'The branch parent is outside this thread.' });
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
            let effectiveParentChatId = freshContext ? undefined : parentChatId;
            const boundSignature = row?.acp_session_id || row?.external_session_id
                ? normalizeResumeSignature({
                    runtimeId: row.runtime_id ?? inferRuntimeId(row, nodeId),
                    runtimeEngine: row.runtime_engine,
                    providerId: row.provider_id,
                    modelId: row.model_id,
                    reasoning: row.reasoning,
                })
                : null;
            const primaryAgent = await chatManager.resolvePrimaryAgentBinding({
                ownerUserId: req.user?.id ?? LOCAL_AGENT_OWNER_ID,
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
                return res.status(freshBranch ? 400 : 500).json({ error: `Unknown agent runtime: ${runtimeId}` });
            }
            const persistedBinding = nativeResumeIdFor(runtime, row);
            const liveSession = sessionRegistry.getSessionForOwner(nodeId, chatOwner(nodeId), req.user?.id ?? null)
                ?? (existingChatId ? sessionRegistry.getSessionForOwner(existingChatId, chatOwner(nodeId), req.user?.id ?? null) : undefined);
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
                    normalizeSignaturePart(body.modelId) ?? (typeof modelRaw === "string" ? modelRaw : undefined),
                    michiUserId,
                );
            if (runtime.nativeEngine) targetSignature.runtimeEngine = runtime.nativeEngine;
            if (!primaryProfile) {
                // An omitted selection means "continue this conversation", not
                // "replace it with whichever global defaults were last saved".
                const modelOverride = keepPending ? null : normalizeSignaturePart(body.modelId)
                    ?? normalizeSignaturePart(modelRaw);
                if (modelOverride) targetSignature.modelId = modelOverride;
                const previousProvider = targetSignature.providerId;
                targetSignature.providerId = runtime.capabilities.providerModels
                    ? normalizeSignaturePart(body.providerId) ?? targetSignature.providerId ?? resolveProvider(runtimeId, michiUserId)
                    : null;
                if (runtime.capabilities.providerModels && body.providerId !== undefined
                    && body.providerId !== previousProvider
                    && body.modelId === undefined && modelRaw === undefined) {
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
                            return res.status(400).json({ error: 'Choose a model listed for this conversation’s runtime and provider.' });
                        }
                    }
                    const effort = await getModelReasoningOptions(runtime, targetSignature.modelId, targetSignature.providerId, requestedReasoning);
                    if (validateBranchSelection && (effort.modelId !== targetSignature.modelId
                        || (body.reasoning != null && (!isReasoningLevel(body.reasoning) || !effort.levels.includes(body.reasoning))))) {
                        return res.status(400).json({ error: 'This model does not support the requested selection.' });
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

            let session: AgentSession | undefined;
            let handoffReceipt: HandoffReceipt | undefined;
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
                    ownerUserId: req.user?.id ?? null,
                    ...primaryAgentSessionOptions(primaryAgent),
                }, persistedBinding) ?? undefined;
                if (session) sessionRegistry.registerSession(session, req.user?.id ?? null);
                else {
                    resumeStrategy = "compatible";
                    resumeReason = "native_session_unavailable";
                }
            }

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
                        return res.status(409).json({ code: error.code, error: error.message });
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
                    ownerUserId: req.user?.id ?? null, ...primaryAgentSessionOptions(primaryAgent),
                }) ?? undefined : undefined;
                if (session) {
                    sessionRegistry.registerSession(session, req.user?.id ?? null);
                    resumeReason = 'native_fork';
                }
            }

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
                    ownerUserId: req.user?.id ?? null,
                    ...primaryAgentSessionOptions(primaryAgent),
                });
                sessionRegistry.registerSession(session, req.user?.id ?? null);
                if (branchContext) resumeReason = 'text_fallback';
            }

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
            return res.json({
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
            });
        } catch (err) {
            console.error("Failed to ensure session:", err);
            startupMark("ensure_session_route_failed", {
                nodeId,
                durMs: Date.now() - routeStart,
                error: (err as Error).message,
            });
            return sendAgentRouteError(res, err);
        } finally {
            releaseRestore();
        }
    }

    router.post("/nodes/:nodeId/ensure-session", requireNodeOwner, ensureNodeSession);

    router.post("/nodes/:nodeId/prewarm-session", requireNodeOwner, async (req, res) => {
        const result = await chatManager.prewarmNativeSession(req.params.nodeId, req.user?.id ?? LOCAL_AGENT_OWNER_ID);
        res.json({ ok: true, ...result });
    });

    router.post("/chats/:chatId/message", requireChatOwner, async (req, res) => {
        const requestedIdentifier = req.params.chatId;
        if (refuseCheckinNode(res, requestedIdentifier, req.body?.nodeId)) return;
        const text: string = req.body?.text || "";
        const displayText: string = typeof req.body?.displayText === 'string'
            ? req.body.displayText
            : text;
        const enableKiroSidecarTitleRaw: unknown = req.body?.enableKiroSidecarTitle;
        if (enableKiroSidecarTitleRaw !== undefined && typeof enableKiroSidecarTitleRaw !== 'boolean') {
            return res.status(400).json({ error: 'enableKiroSidecarTitle must be a boolean' });
        }
        const enableKiroSidecarTitle = enableKiroSidecarTitleRaw === true;
        // What the route decides about the message (companionTurn, the skill it ran) is the backend's to write.
        let userMetadata: Record<string, unknown> | undefined = clientUserMetadata(req.body?.userMetadata);
        const skillRequested = req.body?.skill !== undefined;
        const legacyNodeId: string | undefined = req.body?.nodeId;
        let turnId: string | undefined = typeof req.body?.turnId === 'string' && req.body.turnId.length > 0
            ? req.body.turnId
            : undefined;
        try {
            assertTurnCanStart(chatHub.isShuttingDown());
        } catch (err) {
            // An existing receipt still means this request already ran, even during shutdown.
            if (turnAlreadyBegan(turnId)) return res.status(409).json(TURN_ALREADY_BEGAN);
            sendAgentRouteError(res, err);
            return;
        }
        const routeStart = Date.now();
        const session = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
        const nodeId = session?.id ?? null;
        startupMark("stream_route_start", { chatId: requestedIdentifier, nodeId, textLen: text.length });
        // A skill may run with no text after its name.
        if (!text && !skillRequested) {
            return res.status(400).json({ error: "text is required" });
        }
        if (!session || !nodeId) {
            return res.status(404).json({ error: `unknown chat: ${requestedIdentifier}` });
        }
        if (refuseCheckinNode(res, nodeId)) return;
        let skill: SkillTurnInvocation | undefined;
        if (skillRequested) {
            try {
                const request = parseSkillInvocationRequest(req.body.skill);
                if (isAssistantNode(nodeId) || req.body?.metaAgentContext !== undefined) {
                    throw new SkillInvocationError('skill_not_found', `Couldn’t run /${request.name}: the Michi assistant runs no skills.`);
                }
                const runtime = getRuntime(session.runtimeId);
                if (!runtime) throw new SkillInvocationError('skill_not_found', `Couldn’t run /${request.name}: this chat’s runtime isn’t registered.`);
                const workspaceId = getNode(nodeId)?.workspace_id;
                const cwd = workspaceId ? workspaceSkillCwd(workspaceId, req.user?.id ?? null) : null;
                skill = await resolveSkillInvocation({ request, runtime, cwd, ownerUserId: req.user?.id ?? null, workspaceId: workspaceId ?? null });
            } catch (err) {
                if (!(err instanceof SkillInvocationError)) throw err;
                const status = err.code === 'invalid_skill' ? 400 : err.code === 'runtime_unavailable' ? 503 : 404;
                return res.status(status).json({ error: err.message, code: err.code });
            }
            userMetadata = { ...(userMetadata ?? {}), skill: skillMessageMetadata(skill, session.runtimeId) };
        }
        // A message to the agent (V, DESIGN-v2 §1.3) carries the area it was written in: the
        // Spaces fields (any area's block target goes as them) or the Scheduled one, never both.
        const assistantMain = isAssistantNode(nodeId) && assistantPurposeOf(nodeId) === 'main';
        let wireText = text;
        let turnContext: MetaAgentChatTurnContext | undefined;
        let area: AssistantTurnArea = null;
        if (req.body?.metaAgentContext !== undefined) {
            if (!assistantMain) {
                return res.status(400).json({ error: 'metaAgentContext is only accepted by the Michi assistant', code: 'invalid_meta_agent_context' });
            }
            try {
                turnContext = parseMetaAgentChatTurnContext(req.body.metaAgentContext);
            } catch (err) {
                if (!(err instanceof MetaAgentChatContextError)) throw err;
                return res.status(400).json({ error: err.message, code: 'invalid_meta_agent_context' });
            }
            if (hasSpacesTurnContext(turnContext) && turnContext.schedule !== undefined) {
                return res.status(400).json({ error: 'Send the Spaces context or the Scheduled context, not both', code: 'invalid_meta_agent_context' });
            }
            area = turnContext.schedule !== undefined
                ? { kind: 'schedule', workspace: scheduleDefaultWorkspace(turnContext.schedule.workspaceId ?? null, req.user?.id ?? null) }
                : hasSpacesTurnContext(turnContext) ? { kind: 'spaces', context: turnContext } : null;
        }
        if (getNode(nodeId)?.maintenance_job_id) {
            return res.status(409).json({ error: 'Scheduled maintenance nodes cannot accept ordinary messages', code: 'MAINTENANCE_PROFILE_LOCKED' });
        }
        if (legacyNodeId && legacyNodeId !== nodeId) {
            return res.status(409).json({
                error: "chat identifier and nodeId resolve to different nodes",
                code: "IDENTITY_MISMATCH",
            });
        }
        // A turn ID with a receipt already began. Checked before the busy
        // answers below: 409 turn_active must mean this turn never began.
        if (turnAlreadyBegan(turnId)) return res.status(409).json(TURN_ALREADY_BEGAN);
        // A queue held for a person's send holds the session for this one (ChatHub.admitsPersonTurn).
        const sessionHeld = () => chatHub.holdsSession(nodeId) && !chatHub.admitsPersonTurn(nodeId);
        if (sessionHeld()) {
            // Only an explicit Stop may wait for cancellation cleanup. A new
            // message from another window must never interrupt the active turn.
            if (chatHub.getSnapshot(nodeId)?.cancelRequestedAt != null) {
                try { await chatHub.cancelAndWait(nodeId); } catch { /* best-effort */ }
            }
            if (sessionHeld()) return waitForTurn(res, nodeId, turnId);
        }
        // A queued self-turn (e.g. a cross-thread message waiting to start)
        // means this turn provably never began; let the client wait silently.
        // Unless the queue is holding for a person's send: then this one goes.
        if (chatHub.refusesPersonTurn(nodeId)) return waitForTurn(res, nodeId, turnId);
        // Every message to the agent carries [COMPANION CONTEXT] (§3.5). Its rules unreadable, the
        // message still goes, without it, and the agent's action tools refuse this turn (§1.3).
        // A message that starts with check-in or collector material runs its turn in Ask (§2.8 T4):
        // the untrusted source is recorded before the turn starts, where the runtime reads its mode.
        // So does every later message on the same live session (w2-fix D1): what an earlier turn
        // took in is still in it, so the turn records it too, and its line says why it asks.
        let companionContext: CompanionTurnContext | null = null;
        if (assistantMain) {
            turnId ??= randomUUID();
            const composed = withAssistantTurnContext(text, { area, nodeId, session, now: Date.now() });
            companionContext = composed.companion;
            wireText = composed.text;
            const startTaint = companionStartTaint({ context: turnContext, ownerUserId: req.user?.id ?? LOCAL_AGENT_OWNER_ID });
            const carriedTaint = startTaint === 'checkin' ? null : carriedCompanionTaintOf(nodeId);
            if (startTaint) recordCompanionTaint({ nodeId, turnId }, 'companion_context', startTaint);
            if (carriedTaint) recordCompanionTaint({ nodeId, turnId }, 'companion_earlier_turn', carriedTaint);
            const companionTurn: CompanionTurnMetadata = {
                ...(companionContext.rulesUnavailable ? { rulesUnavailable: true as const } : {}),
                ...(startTaint ? { startTaint } : {}),
                // "Anything that would leave this machine asks first: this conversation read check-in material earlier."
                ...(carriedTaint && !startTaint ? { carriedTaint } : {}),
            };
            if (Object.keys(companionTurn).length > 0) userMetadata = { ...(userMetadata ?? {}), companionTurn };
        } else {
            // Any other chat whose live session took in check-in material earlier (w3-fix D17) asks for the
            // same reason, and its message says so too (TR cross-owner #3); the turn records it as it reads its mode.
            const carriedTaint = carriedCompanionTaintOf(nodeId);
            if (carriedTaint) userMetadata = { ...(userMetadata ?? {}), companionTurn: { carriedTaint } satisfies CompanionTurnMetadata };
        }

        const releaseRestore = await acquireSessionRestoreLock(nodeId);
        let started;
        try {
            // A duplicate of this request may have started it while this one waited.
            if (turnAlreadyBegan(turnId)) return res.status(409).json(TURN_ALREADY_BEGAN);
            assertTurnCanStart(chatHub.isShuttingDown());
            const currentSession = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
            if (!currentSession || currentSession.id !== nodeId) throw new Error('Session changed before turn start; retry the message');
            // Another request may have started while this one waited for the
            // restore lock, or its iterator may still be releasing the runtime.
            // The same test as startTurn's (humanOrigin below), with nothing awaited in between.
            if (chatHub.refusesPersonTurn(nodeId)) return waitForTurn(res, nodeId, turnId);
            started = await chatHub.startTurn({
                chatId: nodeId, nodeId, text: wireText, displayText, enableKiroSidecarTitle, userMetadata, session: currentSession,
                turnId,
                ownerUserId: req.user?.id ?? null,
                humanOrigin: true,
                ...(skill ? { skill } : {}),
            });
        } catch (err) {
            if (err instanceof TurnGuardError) {
                sendAgentRouteError(res, err);
                return;
            }
            return res.status(409).json({
                error: (err as Error).message,
                code: TURN_ERROR_CODES.beginFailed,
            });
        } finally {
            releaseRestore();
        }
        // The turn began: the card results and posts its context named count as told, and its
        // standing blocks count as held once the turn completes (§3.5; delivered watches the turn).
        if (companionContext) {
            try {
                companionContext.reportCards();
                companionContext.markPostsTold();
            } catch (err) {
                log.warn('chat', 'companion context not marked told', { nodeId, error: (err as Error).message });
            }
            void companionContext.delivered(started.turnId);
        }
        const observer = beginSse(res);
        let wroteTerminal = false;
        let wroteFirstEvent = false;
        // The wire copy only: the hub and its in-process subscribers keep whole tool outputs.
        const forWire = createToolOutputStreamProjector();
        const sub: HubSubscriber = {
            send: (ev) => {
                if (observer.closed) return;
                if (!wroteFirstEvent) {
                    wroteFirstEvent = true;
                    startupMark("stream_route_first_event", { chatId: nodeId, nodeId, kind: ev.event, durMs: Date.now() - routeStart });
                }
                if (ev.event === CHAT_STREAM_EVENTS.done || ev.event === CHAT_STREAM_EVENTS.error) {
                    wroteTerminal = true;
                }
                observer.write(encodeChatStreamEvent(forWire(ev)));
            },
            close: () => {
                const terminal = finalTerminalEvent({ wroteTerminal, aborted: false });
                if (terminal) observer.write(encodeChatStreamEvent(terminal));
                if (!res.writableEnded && !res.destroyed) res.end();
            },
        };
        const subscription = chatHub.subscribeTurn(nodeId, started.turnId, sub, 0);
        if (!subscription) {
            return res.status(410).json({ error: 'turn replay unavailable', code: TURN_ERROR_CODES.replayUnavailable });
        }
        observer.addCleanup(subscription);
        try {
            await started.done;
        } finally {
            startupMark("stream_route_done", { chatId: nodeId, nodeId, durMs: Date.now() - routeStart, aborted: false });
            if (!res.writableEnded && !res.destroyed) res.end();
        }
    });

    /**
     * People first, before the send (ChatHub.notePersonQueued): a window
     * renews `{ key, waiting: true }` while a person's messages wait in its
     * composer queue for the turn running here to end, and sends
     * `{ waiting: false }` when they leave the queue unsent. Owner-only like
     * POST /message; it starts and stops nothing, and the place lapses on
     * its own when the window stops renewing it.
     */
    router.post("/chats/:chatId/person-waiting", requireChatOwner, (req, res) => {
        const requestedIdentifier = req.params.chatId;
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        const key: unknown = req.body?.key;
        const waiting: unknown = req.body?.waiting;
        if (typeof key !== 'string' || typeof waiting !== 'boolean') {
            return res.status(400).json({ error: 'key (string) and waiting (boolean) are required' });
        }
        const session = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
        const nodeId = session?.id ?? resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        if (!waiting) {
            chatHub.releasePersonQueued(nodeId, key);
            return res.status(204).end();
        }
        if (!chatHub.notePersonQueued(nodeId, key)) return res.status(400).json({ error: 'key is not a window key, or the chat holds too many' });
        return res.status(204).end();
    });

    router.post("/chats/:chatId/cancel", requireChatOwner, async (req, res) => {
        const requestedIdentifier = req.params.chatId;
        // A check-in's hidden turn is the engine's to stop (DESIGN-v2 §2.5).
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        const session = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
        const nodeId = session?.id ?? resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        const turnId: string | undefined = typeof req.body?.turnId === 'string'
            ? req.body.turnId
            : undefined;
        if (!turnId?.trim()) {
            return res.status(400).json({ error: "turnId is required to stop a specific turn" });
        }
        try {
            const activeTurnMatched = chatHub.cancel(nodeId, turnId);
            // Foreground turns are cancelled through ChatHub.activeSessions.
            // Runtime self-turns are owned by ClaudeSession's idle-pump lock,
            // so cancel that live session directly.
            if (session && activeTurnMatched && !chatHub.isOwnerTurnActive(nodeId)) {
                await Promise.resolve(session.cancel());
            }
            res.json({ ok: true });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    router.post("/chats/:chatId/steer", requireChatOwner, async (req, res) => {
        const requestedIdentifier = req.params.chatId;
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        const session = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
        const nodeId = session?.id ?? resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        const text = typeof req.body?.text === "string" ? req.body.text : "";
        if (!text.trim()) {
            return res.status(400).json({ error: "text is required", accepted: false });
        }
        let userMetadata = clientUserMetadata(req.body?.userMetadata);
        // A steer into V's running turn that refers to check-in or collector material (the same refs
        // a message sends, §2.8 T4) taints that turn before the runtime reads the steered text.
        if (req.body?.metaAgentContext !== undefined) {
            if (!isAssistantNode(nodeId) || assistantPurposeOf(nodeId) !== 'main') {
                return res.status(400).json({ error: 'metaAgentContext is only accepted by the Michi assistant', code: 'invalid_meta_agent_context', accepted: false });
            }
            let steerContext: MetaAgentChatTurnContext;
            try {
                steerContext = parseMetaAgentChatTurnContext(req.body.metaAgentContext);
            } catch (err) {
                if (!(err instanceof MetaAgentChatContextError)) throw err;
                return res.status(400).json({ error: err.message, code: 'invalid_meta_agent_context', accepted: false });
            }
            try {
                const startTaint = companionStartTaint({ context: steerContext, ownerUserId: req.user?.id ?? LOCAL_AGENT_OWNER_ID });
                if (startTaint) {
                    // Without a running turn to taint, the steer could not reach one anyway.
                    const running = activeTurnTrust(nodeId);
                    if (!running) return res.status(409).json({ accepted: false, reason: 'invisible' });
                    recordCompanionTaint({ nodeId, turnId: running.turnId }, 'companion_context', startTaint);
                    userMetadata = { ...(userMetadata ?? {}), companionTurn: { startTaint } satisfies CompanionTurnMetadata };
                }
            } catch (err) {
                return res.status(500).json({ error: (err as Error).message, accepted: false });
            }
        }
        try {
            const result = await chatHub.steer(nodeId, text, {
                displayText: typeof req.body?.displayText === 'string' ? req.body.displayText : undefined,
                queueId: typeof req.body?.queueId === 'string' ? req.body.queueId : undefined,
                userMetadata,
            });
            res.status(result.accepted ? 200 : 409).json(result);
        } catch (err) {
            res.status(500).json({ error: (err as Error).message, accepted: false });
        }
    });

    // Compaction had no HTTP surface at all, so `chatHub.compact()` — and with
    // it Codex's native `thread/compact/start` and Kiro's ACP compact command —
    // was unreachable from the client. Uses the same account authorization as steer;
    // 409 means the active session's runtime cannot compact.
    router.post("/chats/:chatId/compact", requireChatOwner, async (req, res) => {
        const requestedIdentifier = req.params.chatId;
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        const session = getSessionByIdentifier(requestedIdentifier, req.user?.id ?? null);
        const nodeId = session?.id ?? resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        const instructions = typeof req.body?.instructions === "string" ? req.body.instructions : undefined;
        try {
            // Compaction is normally requested while idle, when chatHub holds
            // no active session — pass the registry-resolved one.
            const idle = !chatHub.isActive(nodeId);
            const result = await chatHub.compact(nodeId, instructions, session ?? undefined);
            // Inside a turn, that turn's own reads still count, and its events tell the context.
            if (result.started && idle) compactedOrCleared(nodeId, session ?? undefined);
            res.status(result.started ? 200 : 409).json(result);
        } catch (err) {
            res.status(500).json({ error: (err as Error).message, started: false });
        }
    });

    // What SQLite applied for each chat, to check a window against without the
    // feed (a window coming back to the foreground or opening a pane): the
    // chats it is behind on reconcile through the same path as a replay gap.
    router.post("/chats/background/cursors", (req, res) => {
        const backgroundUserId = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
        if (process.env.MICHI_CLOUD === "1" && !backgroundUserId) {
            return res.status(401).json({ error: "unauthorized" });
        }
        const raw: unknown = req.body?.chatIds;
        if (!Array.isArray(raw)) return res.status(400).json({ error: "chatIds must be an array" });
        const cursors: Record<string, BackgroundCursor & { nodeId: string }> = {};
        const chatIds = raw.slice(0, MAX_BACKGROUND_CURSORS).filter((id): id is string => typeof id === "string" && !!id);
        for (const [chatId, durable] of durableBackgroundCursors(chatIds, backgroundUserId ?? null)) {
            if (durable?.cursor) cursors[chatId] = { ...durable.cursor, nodeId: durable.nodeId };
        }
        res.json({ cursors });
    });

    router.post("/chats/background/subscribe", (req, res) => {
        const backgroundUserId = process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined;
        if (process.env.MICHI_CLOUD === "1" && !backgroundUserId) {
            return res.status(401).json({ error: "unauthorized" });
        }
        const requestedCursors = readBackgroundCursors(req.body?.cursors);
        const cursors: Record<string, BackgroundCursor> = {};
        const durableCursors: Record<string, BackgroundCursor> = {};
        const nodeIds = new Map<string, string>();
        // One feed for every chat, so a check-in's cursor is refused alone (w2-fix D13): its
        // private turns are never replayed, and no gap frame names its node or turns.
        for (const [chatId, durable] of durableBackgroundCursors(Object.keys(requestedCursors), backgroundUserId ?? null)) {
            if (process.env.MICHI_CLOUD === "1" && !durable) continue;
            cursors[chatId] = requestedCursors[chatId];
            if (!durable) continue;
            nodeIds.set(chatId, durable.nodeId);
            if (durable.cursor) durableCursors[chatId] = durable.cursor;
        }
        const observer = beginSse(res);
        // The wire copy only: the hub and its in-process subscribers keep whole tool outputs.
        const forWire = createToolOutputStreamProjector();
        try {
            // The owner's running-work list (services/runningWork): its
            // snapshot is the feed's first frame, so a window knows at once
            // whether this backend keeps the list; then each change.
            observer.addCleanup(runningWorkIndex.subscribe(backgroundUserId ?? LOCAL_AGENT_OWNER_ID, (frame) => {
                if (!observer.closed) observer.write(encodeRunningWorkFrame(frame));
            }));
            observer.addCleanup(chatHub.subscribeBackground({
            includeForeground: req.body?.includeForeground === true,
            send: (chatId, event, selfInitiated) => {
                if (observer.closed) return;
                const wireEvent = forWire(event);
                observer.write(selfInitiated === false
                    ? `event: foreground_event\ndata: ${JSON.stringify(wireEvent)}\n\n`
                    : encodeChatStreamEvent(wireEvent));
            },
            gap: (chatId, durableCursor) => {
                const nodeId = nodeIds.get(chatId)
                    ?? getNodeSessionBinding(chatId, backgroundUserId ?? null)?.nodeId;
                observer.write(`event: background_sync_required\ndata: ${JSON.stringify({ chatId, nodeId, ...durableCursor })}\n\n`);
            },
            close: () => {},
            ownerUserId: backgroundUserId,
            }, { cursors, durableCursors }));
            observer.addCleanup(subscribeSessionStates((nodeId, state) => {
                observer.write(encodeChatStreamEvent({ event: 'session_state', data: { ...sessionStateForFeed(state), nodeId, chatId: nodeId } }));
            }, backgroundUserId));
            // Scheduled runs create threads without a renderer. This control
            // frame lets every open window install the new thread and refresh
            // it when the run ends. Scheduling is desktop-only (no owners).
            if (process.env.MICHI_CLOUD !== "1") {
                observer.addCleanup(scheduledJobEvents.subscribe({
                    send: (event) => { observer.write(encodeScheduledJobEvent(event)); },
                    // Jobs created/edited elsewhere (another window, an agent tool).
                    sendChange: (event) => { observer.write(encodeScheduledJobsChangedEvent(event)); },
                }));
            }
            // Workspace/tree/thread structure changes (any window, tool or
            // scheduled run), owner-scoped. Opens with the current cursor.
            observer.addCleanup(subscribeChatSettings(backgroundUserId, (key) => {
                observer.write(`event: ${CHAT_SETTINGS_CHANGED_EVENT}\ndata: ${JSON.stringify({ key })}\n\n`);
            }));
            observer.addCleanup(botEvents.subscribe(backgroundUserId ?? LOCAL_AGENT_OWNER_ID, event => {
                observer.write(encodeBotsChangedEvent(event));
            }));
            observer.addCleanup(structureEvents.subscribe({
                ownerUserId: backgroundUserId,
                send: (event) => { observer.write(encodeWorkspaceStructureChangedEvent(event)); },
            }));
            // A command an agent left for this owner's windows (ui-commands/claim).
            // The first frame, at once, says that this backend sends them.
            const uiCommandWaiting = () => { observer.write(`event: ${UI_COMMAND_WAITING_EVENT}\ndata: {}\n\n`); };
            observer.addCleanup(urlOpenRequests.subscribe(backgroundUserId ?? null, uiCommandWaiting));
            uiCommandWaiting();
            // Server-decided notifications (services/attention): the owner's
            // active records first, then every new and resolved record.
            if (!observer.closed) {
                observer.addCleanup(attentionFeed.subscribe(
                    backgroundUserId ?? LOCAL_AGENT_OWNER_ID,
                    { send: (frame) => { observer.write(frame); } },
                ));
            }
        } catch {
            observer.close();
            if (!res.writableEnded) res.end();
            return;
        }
        observer.heartbeat(': keepalive\n\n', HEARTBEAT_INTERVAL_MS);
    });

    router.get("/chats/:chatId/stream", requireChatOwner, (req, res) => {
        const requestedIdentifier = req.params.chatId;
        // A check-in's turn is private (DESIGN-v2 §2.5): no client replays it.
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        const nodeId = resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        const fromSeqRaw = req.query.fromSeq;
        const fromTurnIdRaw = req.query.fromTurnId;
        const fromSeq = typeof fromSeqRaw === "string" ? parseInt(fromSeqRaw, 10) : 0;
        const fromTurnId = typeof fromTurnIdRaw === "string" ? fromTurnIdRaw : undefined;

        if (!fromTurnId) return res.status(400).json({ error: 'fromTurnId is required' });
        if (!canAccessRuntimeChat(requestedIdentifier, req.user?.id)) {
            return res.status(404).json({ error: 'not_found' });
        }
        // Validate the replay cursor before committing HTTP/SSE headers so a
        // gap remains an actionable 410 response rather than a hung stream.
        if (!chatReplayAvailable(chatHub, nodeId, fromTurnId, req.user?.id)) {
            return res.status(410).json(chatReplayUnavailable(nodeId, fromTurnId, chatHub.isSelfTurn(nodeId, fromTurnId)));
        }

        const observer = beginSse(res);
        // The wire copy only: the hub and its in-process subscribers keep whole tool outputs.
        const forWire = createToolOutputStreamProjector();
        const sub: HubSubscriber = {
            send: (ev) => {
                if (observer.closed || !observer.write(encodeChatStreamEvent(forWire(ev)))) return;
                if (ev.event === CHAT_STREAM_EVENTS.done || ev.event === CHAT_STREAM_EVENTS.error) {
                    // A replay/direct recovery stream is per-turn. It must
                    // release its HTTP/1.1 slot once that turn is terminal.
                    queueMicrotask(() => {
                        if (!res.writableEnded) res.end();
                    });
                }
            },
            close: () => {
                if (!res.writableEnded && !res.destroyed) res.end();
            },
        };
        const subscription = subscribeChatReplay(chatHub, nodeId, fromTurnId, sub, Number.isFinite(fromSeq) ? fromSeq : 0, req.user?.id);
        if (!subscription) return res.status(410).json({ error: 'turn replay unavailable', code: TURN_ERROR_CODES.replayUnavailable });
        observer.addCleanup(subscription);
        observer.heartbeat(': keepalive\n\n', HEARTBEAT_INTERVAL_MS);
    });

    // The saved outcome of one turn once its live replay (above) is gone. The
    // message is the stored row, so the renderer maps it as hydration does.
    router.get("/chats/:chatId/turns/:turnId", requireChatOwner, (req, res) => {
        const requestedIdentifier = req.params.chatId;
        if (refuseCheckinNode(res, requestedIdentifier)) return;
        if (!canAccessRuntimeChat(requestedIdentifier, req.user?.id)) {
            return res.status(404).json({ error: 'not_found' });
        }
        const nodeId = resolvePublicNodeId(requestedIdentifier, req.user?.id ?? null) ?? requestedIdentifier;
        if (refuseCheckinNode(res, nodeId)) return;
        const saved = getSavedTurn(nodeId, req.params.turnId, req.user?.id);
        if (!saved) return res.status(404).json({ error: 'not_found' });
        const { turn, message } = saved;
        res.json({
            turnId: turn.turn_id,
            assistantId: turn.assistant_message_id,
            status: turn.status,
            stopReason: turn.stop_reason,
            completedAt: turn.completed_at,
            lastSeq: turn.last_seq,
            // As the tree-messages routes send it, so a recovered turn matches a reloaded one.
            message: message ? projectMessageRowsForTransport([message])[0] : message,
        });
    });

    // Compatibility for older renderers: these endpoints no longer acquire
    // exclusive editing leases. Account/workspace authorization still applies.
    router.post("/chats/:chatId/claim", requireChatOwner, (_req, res) => res.json({ owner: true }));
    router.post("/chats/:chatId/heartbeat", requireChatOwner, (_req, res) => res.json({ ok: true }));
    router.post("/chats/:chatId/release", requireChatOwner, (_req, res) => res.json({ ok: true }));

    // Accept or deny a pending permission request from kiro-cli.
    // The frontend sends { requestId, optionId } to approve, or
    // { requestId, cancel: true } to deny.
    router.post("/chats/:chatId/permission-response", requireChatOwner, (req, res) => {
        // A check-in asks nobody (DESIGN-v2 §2.5): no client answers for it.
        if (refuseCheckinNode(res, req.params.chatId)) return;
        if (refuseCheckinNode(res, resolvePublicNodeId(req.params.chatId, req.user?.id ?? null))) return;
        const { requestId, optionId, cancel, interactionId } = req.body ?? {};
        if (typeof requestId !== "number") {
            return res.status(400).json({ error: "requestId (number) is required" });
        }
        if (cancel !== true && typeof optionId !== "string") {
            return res.status(400).json({ error: "optionId (string) required when not cancelling" });
        }
        if (interactionId !== undefined && typeof interactionId !== 'string') {
            return res.status(400).json({ error: 'interactionId must be a string' });
        }
        const r = answerChatPermission(req.params.chatId, req.user?.id ?? null,
            cancel === true ? { requestId, cancel: true, interactionId } : { requestId, optionId, interactionId });
        return r.ok ? res.json({ ok: true }) : res.status(r.status).json({ error: r.error });
    });

    // Respond to a pending AskUserQuestion from the agent.
    router.post("/chats/:chatId/user-input-response", requireChatOwner, (req, res) => {
        if (refuseCheckinNode(res, req.params.chatId)) return;
        const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
        if (!session) return res.status(404).json({ error: "unknown chat" });
        const nodeId = session.id;
        if (refuseCheckinNode(res, nodeId)) return;
        const { requestId, interactionId, answers, skip, inChatAnswer } = req.body ?? {};
        if (typeof requestId !== "number") {
            return res.status(400).json({ error: "requestId (number) is required" });
        }
        if (interactionId !== undefined && typeof interactionId !== 'string') {
            return res.status(400).json({ error: 'interactionId must be a string when provided' });
        }
        const pending = chatHub.getPendingUserInput(nodeId);
        // Numeric-only clients remain supported; current clients bind their
        // response to the exact durable interaction across session recreation.
        if (!pending || pending.requestId !== requestId || (interactionId !== undefined && pending.interactionId !== interactionId)) {
            return res.status(409).json({ error: 'User input request is no longer pending' });
        }
        if (skip === true) {
            if (inChatAnswer !== undefined && typeof inChatAnswer !== 'string') {
                return res.status(400).json({ error: 'inChatAnswer must be a string when provided' });
            }
            if (session.skipUserInput && typeof inChatAnswer === 'string' && inChatAnswer.trim()) {
                workRequestAnswered(pending.turnId, 'input', requestId, inChatAnswer.trim());
            }
            const result = skipSessionUserInput(session, requestId, interactionId);
            return result.ok ? res.json({ ok: true }) : res.status(result.status).json({ error: result.error });
        }
        if (!Array.isArray(answers)) {
            return res.status(400).json({ error: "answers (array) required when not skipping" });
        }
        if (!session.respondToUserInput) {
            return res.status(400).json({ error: "Session does not support user input requests" });
        }
        if (!answers.every((answer: unknown) => answer && typeof answer === 'object'
            && typeof (answer as { question?: unknown }).question === 'string'
            && typeof (answer as { answer?: unknown }).answer === 'string'
            && ((answer as { id?: unknown }).id === undefined || typeof (answer as { id?: unknown }).id === 'string')
            && ((answer as { value?: unknown }).value === undefined || isFormFieldValue((answer as { value?: unknown }).value)))) {
            return res.status(400).json({ error: 'Each answer requires question and answer strings, and a value only of a form field\'s shape' });
        }
        session.respondToUserInput(requestId, answers);
        chatHub.resolveUserInput(nodeId, requestId, answers, false);
        res.json({ ok: true });
    });

    // List always-allow permission grants for a workspace.
    router.get("/workspaces/:workspaceId/permission-grants", requireWorkspaceOwner, (req, res) => {
        const { workspaceId } = req.params;
        try {
            res.json({ grants: listGrants(workspaceId) });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    // Revoke a single grant.
    router.delete("/workspaces/:workspaceId/permission-grants/:toolName", requireWorkspaceOwner, (req, res) => {
        const { workspaceId, toolName } = req.params;
        try {
            revokePermission(workspaceId, toolName);
            res.json({ ok: true });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    const sendModeCatalog = async (req: express.Request, res: express.Response, cwd?: string) => {
        const cfg = getAgentConfig(process.env.MICHI_CLOUD === "1" ? req.user?.id : undefined);
        // A pane on another runtime asks for that runtime's catalog. The answer
        // echoes the runtime, so a gateway that predates this (and ignores the
        // query) is told apart from one that answered for it.
        const asked = typeof req.query.runtimeId === "string" && req.query.runtimeId ? req.query.runtimeId : undefined;
        const forOther = asked !== undefined && asked !== cfg.runtime;
        const echo = asked !== undefined ? { runtimeId: asked } : {};
        const runtime = getRuntime(forOther ? asked : cfg.runtime);
        if (!runtime?.capabilities.modes) {
            return res.json({ availableModes: [], defaultModeId: null, ...echo });
        }
        if (cwd !== undefined) {
            const invalid = workspaceCwdError(cwd);
            if (invalid) return res.status(400).json(invalid);
        }
        try {
            // Kiro discovers the default Agent from the same fresh ACP session
            // used to warm this cwd. Other runtimes expose their catalog only.
            if (!forOther && runtime === chatManager.getRuntime()) {
                return res.json({ ...(await chatManager.getModeCatalog(cwd)), ...echo });
            }
            const modes = await (runtime.listModes?.("") ?? Promise.resolve([]));
            return res.json({
                availableModes: modes.map((m) => ({
                    id: m.id,
                    name: m.label ?? m.id,
                    description: m.description,
                })),
                defaultModeId: null,
                ...echo,
            });
        } catch (err) {
            return res.status(500).json({ error: (err as Error).message });
        }
    };

    // Compatibility path for callers that do not yet have a workspace.
    router.get("/modes", (req, res) => sendModeCatalog(req, res));

    router.get("/workspaces/:workspaceId/modes", requireWorkspaceOwner, async (req, res) => {
        const workspace = getWorkspace(req.params.workspaceId);
        if (!workspace) return res.status(404).json({ error: "workspace not found" });
        let cwd: string;
        try {
            cwd = workspaceSessionCwd(workspace, req.user?.id, process.cwd());
        } catch (err) {
            if (err instanceof WorkspaceFolderError) return res.status(400).json({ code: err.code, error: err.message });
            throw err;
        }
        return sendModeCatalog(req, res, cwd);
    });

    router.get("/chats/:chatId/modes", requireChatOwner, (req, res) => {
        // A check-in's session state is the engine's alone (DESIGN-v2 §2.5, w2-fix D13), reads included.
        if (refuseCheckinNode(res, req.params.chatId)) return;
        const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
        if (!session) return res.status(404).json({ error: "unknown chat" });
        if (refuseCheckinNode(res, session.id)) return;
        res.json({ currentModeId: session.currentModeId ?? null, ...session.getSessionState?.() });
    });

    router.post("/chats/:chatId/set-mode", requireChatOwner, async (req, res) => {
        if (refuseCheckinNode(res, req.params.chatId)) return;
        if (refuseBotSettings(res, req.params.chatId, req.user?.id)) return;
        const modeId = req.body?.modeId;
        if (typeof modeId !== "string" || !modeId) {
            return res.status(400).json({ error: "modeId is required" });
        }
        const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
        if (!session?.setMode) {
            return res.status(400).json({ error: "Active session does not support modes" });
        }
        try {
            await session.setMode(modeId);
            res.json({ ok: true, currentModeId: modeId });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    router.get("/chats/:chatId/model", requireChatOwner, (req, res) => {
        if (refuseCheckinNode(res, req.params.chatId)) return;
        const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
        if (!session) return res.status(404).json({ error: "unknown chat" });
        if (refuseCheckinNode(res, session.id)) return;
        res.json({ currentModelId: session.currentModelId ?? null });
    });

    router.post("/chats/:chatId/set-model", requireChatOwner, async (req, res) => {
        if (refuseCheckinNode(res, req.params.chatId)) return;
        if (refuseBotSettings(res, req.params.chatId, req.user?.id)) return;
        const modelId = req.body?.modelId;
        if ((typeof modelId !== "string" || !modelId) && !(req.body?.defer === true && req.body?.reasoning !== undefined)) {
            return res.status(400).json({ error: "modelId is required" });
        }
        const nodeId = resolvePublicNodeId(req.params.chatId, req.user?.id ?? null) ?? req.params.chatId;
        const releaseRestore = await acquireSessionRestoreLock(nodeId);
        try {
            const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
            const row = getNode(nodeId);
            if (req.body?.defer === true && row) {
                await queueChatModelChange(row, {
                    ...(typeof modelId === 'string' ? { modelId } : {}),
                    ...(req.body.reasoning !== undefined ? { reasoning: req.body.reasoning } : {}),
                }, 'user', req.user?.id);
                return res.json({ ok: true, ...chatModelSelectionResponse(getNode(nodeId)!) });
            }
            if (!session?.setModel || !row) {
                return res.status(400).json({ error: "Active session does not support runtime model switching" });
            }
            if (turnBusy(nodeId)) {
                return res.status(409).json({ code: TURN_ERROR_CODES.active, error: 'Cannot change model during an active turn' });
            }
            await setChatSessionModel(row, session, modelId);
            clearPendingChatModel(row);
            res.json({ ok: true, ...chatModelSelectionResponse(getNode(nodeId)!) });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        } finally {
            releaseRestore();
        }
    });

    /**
     * Execute a runtime-native command (e.g. Kiro slash command) without
     * consuming a prompt turn. V2 uses its command RPC; V3 uses negotiated
     * extensions or session configuration. Unsupported V3 commands return
     * an explicit failure rather than becoming a model prompt.
     *
     * Side effects (e.g. compaction/clear notifications) arrive on the
     * session queue and are delivered as SSE events during the next turn
     * or via the background observer.
     */
    router.post("/chats/:chatId/execute-command", requireChatOwner, async (req, res) => {
        if (refuseCheckinNode(res, req.params.chatId)) return;
        const { command, args } = req.body ?? {};
        if (typeof command !== "string" || !command) {
            return res.status(400).json({ error: "command is required" });
        }
        if (/^\/?(model|mode|agent|runtime|provider|reasoning|permissions?|trust|yolo)(?:\s|$)/i.test(command)
            && refuseBotSettings(res, req.params.chatId, req.user?.id)) return;
        const session = getSessionByIdentifier(req.params.chatId, req.user?.id ?? null);
        if (session && refuseCheckinNode(res, session.id)) return;
        if (!session?.executeCommand) {
            return res.status(400).json({ error: "Active session does not support command execution" });
        }
        if (chatHub.holdsSession(session.id)) return res.status(409).json({ error: 'Wait for the active turn to finish before executing a command.' });
        try {
            // Where /clear replaces the native session (Kiro v3), Michi resets the chat's context.
            const clearRuntime = command === 'clear' ? getRuntime(session.runtimeId) : undefined;
            if (clearRuntime && descriptorOf(clearRuntime).topology.clearCreatesNewNativeSession === true) {
                const primaryAgent = await chatManager.resolvePrimaryAgentBinding({
                    ownerUserId: req.user?.id ?? LOCAL_AGENT_OWNER_ID,
                    workspaceId: getNode(session.id)?.workspace_id ?? null, nodeId: session.id,
                });
                const replacement = await resetKiroContext(session, req.user?.id ?? null, primaryAgentSessionOptions(primaryAgent));
                // The new native session holds nothing earlier turns read (w2-fix D1).
                clearCarriedCompanionTaint(session.id);
                return res.json({ success: true, message: 'Started a new Kiro context. Previous messages remain in Michi.', sessionState: replacement.getSessionState?.() });
            }
            // The host command changes the same durable binding as the model
            // picker, so restoring the session cannot undo a successful switch.
            if (session.runtimeId === 'claude' && command === 'model' && typeof args?.value === 'string' && args.value.trim()) {
                const nodeId = resolvePublicNodeId(req.params.chatId, req.user?.id ?? null) ?? req.params.chatId;
                const releaseRestore = await acquireSessionRestoreLock(nodeId);
                try {
                    if (getSessionByIdentifier(req.params.chatId, req.user?.id ?? null) !== session
                        || chatHub.holdsSession(nodeId)) {
                        return res.status(409).json({ error: 'Cannot change model during an active turn' });
                    }
                    const result = await session.executeCommand(command, args);
                    if (result.success) {
                        const row = getNode(nodeId);
                        await persistResumeBinding(nodeId, session, { runtimeId: session.runtimeId,
                            modelId: session.currentModelId ?? null, providerId: row?.provider_id ?? null,
                            reasoning: normalizeReasoning(row?.reasoning) }, null);
                        if (row) clearPendingChatModel(row);
                    }
                    return res.json({ ...result, sessionState: session.getSessionState?.() });
                } finally { releaseRestore(); }
            }
            // A native command (an in-place /clear, /compact) may drop the Michi Memory block and the
            // agent's standing [COMPANION CONTEXT] blocks from the context: the next turn sends them again.
            chatHub.forgetInjectedMemory(session);
            forgetCompanionContext(session);
            const result = await session.executeCommand(command, args ?? undefined);
            // What earlier turns read of check-in material is gone from it too (w2-fix D1).
            if (result.success && (command === 'clear' || command === 'compact')) clearCarriedCompanionTaint(session.id);
            res.json({ ...result, sessionState: session.getSessionState?.() });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    router.get("/models", async (_req, res) => {
        try {
            const { execFile } = await import("child_process");
            const { promisify } = await import("util");
            const { findKiroCli } = await import("michi-runtime/internal/adapters/kiro/acpClient");
            const pexec = promisify(execFile);
            const bin = process.env.KIRO_CLI_BIN || findKiroCli({ kiroCliBin: process.env.KIRO_CLI_BIN, localAppData: process.env.LOCALAPPDATA });
            const { stdout } = await pexec(bin, ["chat", "--list-models", "--format", "json"], {
                timeout: 5000,
            });
            const parsed = JSON.parse(stdout);
            res.json({ models: parsed.models || [], default_model: parsed.default_model || null });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    return router;
}
