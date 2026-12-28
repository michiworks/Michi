import { trackSessionState, untrackSessionState, clearSessionStates, subscribeSessionStates } from './sessionStateFeed';
import type { AgentSession, ChatMessage, RuntimeSessionOwner } from "./types";
import type { NormalizedEvent } from "../services/chatEvents";
import { getRuntimeDeps } from "./runtimeDeps";
import {
    HISTORY_STUB_MAX_ENTRIES as STUB_MAX_ENTRIES,
    HISTORY_STUB_TTL_MS as STUB_TTL_MS,
    createSessionDirectory,
} from "michi-runtime/internal/core/sessionDirectory";
import { createRuntimeManager, type RuntimeManager } from "michi-runtime/internal/core/runtimeManager";
import type { RuntimeHost } from "michi-runtime/internal/contract/host";
import { interactiveOwner } from "michi-runtime/internal/contract/types";

export const HISTORY_STUB_TTL_MS = STUB_TTL_MS;
export const HISTORY_STUB_MAX_ENTRIES = STUB_MAX_ENTRIES;

let manager: RuntimeManager | undefined;

// Michi's process-wide session directory lives in its runtime manager. The
// exports below are thin accessors over it, so their callers and test stubs
// keep working unchanged.
function createMichiRuntimeManager(enforceUserOwnership: () => boolean, host?: RuntimeHost): RuntimeManager {
    const sessions = createSessionDirectory({
        enforceUserOwnership,
        // Through ./sessionStateFeed, which owns the persistence and log hooks.
        stateFeed: {
            track: (session, ownerUserId) => trackSessionState(session, ownerUserId),
            untrack: (sessionId) => untrackSessionState(sessionId),
            clear: () => clearSessionStates(),
            subscribe: (receive, ownerUserId) => subscribeSessionStates(receive, ownerUserId),
        },
    });
    return createRuntimeManager({ sessions, host });
}

/**
 * Builds Michi's runtime manager over the server's runtime host: session
 * ownership is then read from host.principal on every lookup. server.ts calls
 * it once, after configureRuntimeDeps and before the first runtime is
 * registered. A manager already in use is never replaced, since that would
 * drop its runtimes and sessions.
 */
export function configureRuntimeManager(host: RuntimeHost): RuntimeManager {
    if (manager) {
        throw new Error(
            "configureRuntimeManager: the runtime manager is already in use. Call it once, in server.ts "
            + "before anything reads agents/registry or agents/sessionRegistry, and do not call it again.",
        );
    }
    manager = createMichiRuntimeManager(() => host.principal.enforceUserOwnership(), host);
    return manager;
}

/**
 * @internal Michi's single runtime manager. Read it through ./registry and the
 * accessors below. Without configureRuntimeManager (tests, scripts), the first
 * use builds one that reads MICHI_CLOUD on every lookup, as Michi's host does;
 * not once, since tests switch MICHI_CLOUD at runtime.
 */
export function getRuntimeManager(): RuntimeManager {
    return manager ??= createMichiRuntimeManager(() => process.env.MICHI_CLOUD === '1');
}

/**
 * Test helper: drops the manager and its sessions; the next use or configureRuntimeManager builds a new one.
 * @testonly
 */
export function __resetRuntimeManager(): void {
    manager?.sessions.clear();
    manager = undefined;
}

const sessions = () => getRuntimeManager().sessions;

// What the registering caller asked to run when its session leaves the
// directory (dropSession, dropSessionForOwner, clearAllSessions).
const dropHooks = new WeakMap<AgentSession, () => void>();

function runDropHook(session: AgentSession | null | undefined): void {
    if (!session) return;
    const hook = dropHooks.get(session);
    dropHooks.delete(session);
    hook?.();
}

export function evictHistoryStubs(opts: {
    now?: number;
    maxEntries?: number;
    protectedIds?: ReadonlySet<string>;
} = {}): number {
    return sessions().evictStubs(opts);
}

/**
 * Lightweight read-only session stub used solely for ancestor-chain stitching.
 * Holds history loaded from SQLite; send() throws because this is not a live session.
 */
class HistoryStubSession implements AgentSession {
    public readonly runtimeId = "stub";
    public readonly parentChatId?: string;
    public readonly currentModeId = null;
    public readonly currentModelId = null;
    private readonly history: ChatMessage[];

    constructor(public readonly id: string, history: ChatMessage[], parentChatId?: string, private readonly pending?: string) {
        this.history = history;
        this.parentChatId = parentChatId;
    }

    getHistory(): ChatMessage[] { return this.history; }
    getPendingAssistant(): string | undefined { return this.pending; }
    async *send(_text: string): AsyncIterableIterator<NormalizedEvent> {
        throw new Error("HistoryStubSession is read-only");
    }
    cancel(): void {}
}

/** A stored message as a history stub reads it (the runtime deps' historyStore rows). */
type StubRow = { role: string; content: string | null; created_at: number };

/** How a history stub turns a node's stored rows into its history. */
export type HistoryStubView = (rows: readonly StubRow[]) => ChatMessage[];

/** Every user and assistant message with text, as stored. */
function storedHistory(rows: readonly StubRow[]): ChatMessage[] {
    const history: ChatMessage[] = [];
    for (const row of rows) {
        if (row.role !== "user" && row.role !== "assistant") continue;
        const text = row.content ?? "";
        if (text.length === 0) continue;
        history.push({ role: row.role, content: text });
    }
    return history;
}

let stubView: HistoryStubView = storedHistory;

/**
 * The host's view of stored rows for history stubs. Michi's chatManager sets
 * the session replay view (agents/sessionReplayView: posted check-ins as
 * facts, DESIGN-v2 §2.8 T2) when it loads, so an ancestor stub never carries
 * a post's text into a branch's preamble. null restores the stored rows.
 * Injected rather than imported: this file is part of the runtime layer.
 */
export function configureHistoryStubView(view: HistoryStubView | null): void {
    stubView = view ?? storedHistory;
}

/**
 * Walk a chatId's parent chain, loading any session missing from the in-memory
 * registry from SQLite as a read-only stub. This ensures ancestor preamble
 * stitching works even after a backend restart when sessions are no longer live.
 *
 * Safe to call repeatedly — live sessions stay registered while their durable chain is loaded.
 */
export function ensureAncestorChainLoaded(chatId: string, ownerUserId?: string | null): void {
    // Sweep before loading so the chain assembled below remains intact for the
    // runtime's immediately-following getAncestors() call.
    evictHistoryStubs();
    const userId = process.env.MICHI_CLOUD === '1' ? ownerUserId ?? sessions().peek(chatId)?.ownerUserId ?? undefined : undefined;
    const visited = new Set<string>();
    let cursor: string | undefined = chatId;
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const existing = sessions().get(cursor);
        try {
            const store = getRuntimeDeps().historyStore;
            const node = store.getNode(cursor);
            if (!node) {
                cursor = existing?.parentChatId;
                continue;
            }
            if (process.env.MICHI_CLOUD === '1' && (!userId || !node.workspace_id || !store.getWorkspace(node.workspace_id, userId))) break;
            // Durable topology also applies to live, natively restored sessions.
            const parentChatId = node.fresh_context === 1 ? undefined : node.parent_node_id ?? undefined;
            if (!existing) {
                const history = stubView(store.listMessages(cursor, userId));
                sessions().insertStub(new HistoryStubSession(cursor, history, parentChatId), interactiveOwner(cursor));
            }
            cursor = parentChatId;
        } catch (err) {
            console.warn(`[sessionRegistry] ensureAncestorChainLoaded: failed loading ${cursor}:`, err);
            break;
        }
    }
    // Keep the just-loaded chain intact for the immediately-following
    // getAncestors() call, while evicting inactive stubs. A chain deeper than
    // the normal cap is a short-lived allowance; getAncestors() trims the
    // resident cache after copying the chain into its return value.
    evictHistoryStubs({ protectedIds: visited });
}

/** Without an owner the directory uses the session's own, else the interactive owner of its id. */
export function registerSession(
    session: AgentSession,
    ownerUserId?: string | null,
    owner?: RuntimeSessionOwner,
    options?: { onDrop?: () => void },
): void {
    sessions().register(session, ownerUserId, owner);
    if (options?.onDrop) dropHooks.set(session, options.onDrop);
    else dropHooks.delete(session);
}

/**
 * Low-level lookup used by internal/runtime callers (parent-chain stitching,
 * digest generation, etc.). Does NOT enforce ownership — callers are trusted.
 */
export function getSession(chatId: string): AgentSession | undefined {
    return sessions().get(chatId);
}

/**
 * User-facing lookup that enforces ownership in cloud mode.
 *
 * In cloud mode (MICHI_CLOUD=1):
 *   - Returns null if the entry is absent.
 *   - Returns null if ownerUserId doesn't match (including null-owner entries).
 *
 * In desktop mode:
 *   - Returns the session regardless of ownerUserId (single-user process).
 */
export function getSessionForUser(chatId: string, userId: string | null): AgentSession | null {
    return sessions().getForUser(chatId, userId);
}

/** Owner-aware lookup used by Run coordinators. It prevents a delayed action
 * for an old Attempt from reaching a replacement session. */
export function getSessionForOwner(
    sessionId: string,
    owner: RuntimeSessionOwner,
    userId: string | null,
): AgentSession | null {
    return sessions().getForOwner(sessionId, owner, userId);
}

export function dropSession(chatId: string): void {
    runDropHook(sessions().peek(chatId)?.session);
    sessions().drop(chatId);
}

/** Live sessions with their owners, without refreshing their idle retention (getSession does). */
export function listLiveSessions(): Array<{ session: AgentSession; ownerUserId: string | null; owner: RuntimeSessionOwner }> {
    return sessions().entries()
        .filter((entry) => entry.kind === "live")
        .map(({ session, ownerUserId, owner }) => ({ session, ownerUserId, owner }));
}

/** The live session registered under an id, without refreshing its idle retention. */
export function peekLiveSession(chatId: string): AgentSession | undefined {
    const entry = sessions().peek(chatId);
    return entry?.kind === "live" ? entry.session : undefined;
}

export function dropSessionForOwner(sessionId: string, owner: RuntimeSessionOwner): boolean {
    const session = sessions().getForOwner(sessionId, owner, sessions().peek(sessionId)?.ownerUserId ?? null);
    runDropHook(session);
    return sessions().dropForOwner(sessionId, owner);
}

/**
 * Read durable ancestor history oldest-first, cut at each child's saved fork.
 * includeSelf lets a new child's runtime read its parent through the same view.
 * Live sessions stay registered; only their eligible pending text is borrowed.
 */
export function getAncestors(chatId: string, includeSelf = false, ownerUserId?: string | null): AgentSession[] {
    const out: AgentSession[] = [];
    const visited = new Set<string>();
    let store: ReturnType<typeof getRuntimeDeps>['historyStore'] | undefined;
    try { store = getRuntimeDeps().historyStore; } catch { /* Hosts without durable history use live sessions. */ }
    const userId = process.env.MICHI_CLOUD === '1' ? ownerUserId ?? sessions().peek(chatId)?.ownerUserId ?? undefined : undefined;
    let childId = chatId;
    const node = store?.getNode(chatId);
    let cursor = includeSelf ? chatId : node
        ? node.fresh_context === 1 ? undefined : node.parent_node_id ?? undefined
        : sessions().get(chatId)?.parentChatId;
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const session = sessions().get(cursor);
        const current = store?.getNode(cursor);
        if (current && store) {
            if (process.env.MICHI_CLOUD === '1' && (!userId || !current.workspace_id || !store.getWorkspace(current.workspace_id, userId))) break;
            let boundaryRows: ReturnType<NonNullable<typeof store.getBranchHistory>>;
            try {
                boundaryRows = childId === cursor ? undefined : store.getBranchHistory?.(childId, cursor, userId);
            } catch (err) {
                // The saved cut is gone: inherit nothing from here up rather than text past the fork.
                console.warn(`[sessionRegistry] getAncestors: no branch cut from ${cursor} to ${childId}:`, err);
                break;
            }
            const history = stubView(boundaryRows ?? store.listMessages(cursor, userId));
            const parentChatId = current.fresh_context === 1 ? undefined : current.parent_node_id ?? undefined;
            // A saved cut cannot include text still being produced after that cut.
            const pendingSession = userId ? sessions().getForUser(cursor, userId) : session;
            const pending = boundaryRows === undefined ? pendingSession?.getPendingAssistant() : undefined;
            out.unshift(new HistoryStubSession(cursor, history, parentChatId, pending));
            childId = cursor;
            cursor = parentChatId;
        } else {
            if (store || !session) break;
            out.unshift(session);
            childId = cursor;
            cursor = session.parentChatId;
        }
    }
    evictHistoryStubs();
    return out;
}

export function clearAllSessions(): void {
    for (const { session } of sessions().entries()) runDropHook(session);
    sessions().clear();
}
