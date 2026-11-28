import fs from "fs";
import { assertWorkspaceRealpath, resolveWorkspaceRegularFile } from "../services/workspaceFiles";
import path from "path";
import { log } from "../services/logger";
import type {
    AgentRunToolInvoker,
    AgentRunToolInvokerFactory,
    AgentToolBridge,
    BridgeSaveContextArgs,
    BridgeSaveContextResult,
    BridgeSpawnBranchesArgs,
    BridgeUpdateContextArgs,
    BridgeUpdateContextResult,
    SpawnedBranch,
} from "michi-runtime/internal/contract/tools";

// The tool bridge contract lives in michi-runtime (runtime/src/contract/tools.ts);
// re-exported so existing imports of this module keep working. The implementation stays here.
export type {
    AgentRunToolSessionBinding,
    AgentRunToolInvokerFactory,
    SpawnedBranch,
    BridgeSpawnBranchesArgs,
    BridgeSaveContextArgs,
    BridgeContextResult,
    BridgeSaveContextResult,
    BridgeUpdateContextResult,
    BridgeUpdateContextArgs,
    AgentToolBridge,
} from "michi-runtime/internal/contract/tools";
export { resolveAgentRunToolsForSession } from "michi-runtime/internal/contract/tools";

/**
 * Default implementation. The `createChild` callback is provided at
 * construction time so the bridge stays decoupled from ChatManager
 * implementation details — the wiring of "create a new chat with
 * parent X, cwd Y" is provided by the caller.
 */
export interface AgentToolBridgeDeps {
    createChild: (args: {
        parentChatId: string;
        cwd: string;
        enableFollowUps: boolean;
        ownerUserId?: string | null;
        /** Durable node title — survives an expired parent replay frame. */
        title: string;
        /** The child's first turn, which the backend starts. */
        prompt: string;
        /** A delegation policy taskClass or profile whose runtime and model the child runs on. */
        role?: { taskClass?: string; profile?: string };
    }) => Promise<{ chatId: string; nodeId: string }>;
    /**
     * Why a topic's taskClass or profile cannot pick the child's runtime
     * under the spawning chat's delegation policy (services/spawnChild.ts
     * branchRoleRefusal), or null. Checked for every topic before any child
     * is made, so a bad name refuses the whole call with its fix.
     */
    branchRoleRefusal?: (args: { parentChatId: string; ownerUserId?: string | null; role: { taskClass?: string; profile?: string } }) => string | null;
    /**
     * Why the spawning chat may not have `requested` more children now
     * (services/spawnChild.ts spawnRefusal), or null. Every runtime's
     * spawn_branches, and spawn_agent with surface "thread", reaches this
     * bridge, so a tool list a runtime cached before the chat was too deep
     * cannot get past it. Absent in isolated tests: only the five per call apply.
     */
    spawnRefusal?: (args: { parentChatId: string; ownerUserId?: string | null; requested: number }) => string | null;
    /**
     * Records agent-owned context metadata immediately after the file write:
     * the row's id, with the Artifact's page when it has one (unified pages).
     * Optional so isolated runtime/unit tests can use the filesystem-only bridge.
     */
    persistContext?: (context: {
        chatId: string;
        ownerUserId?: string | null;
        name: string;
        filePath: string;
        size: number;
    }) => string | { id: string; pageId?: string } | false | null | void;
    agentRuns?: AgentRunToolInvoker;
    agentRunToolsForSession?: AgentRunToolInvokerFactory;
    agentRunToolsEnabled?: () => boolean;
}

function isValidContextName(name: unknown): name is string {
    return typeof name === "string" && /^[A-Za-z0-9_-]+$/.test(name);
}

function contextFilePath(name: string): string {
    return `.contexts/${name}.md`;
}

/**
 * Writes an artifact's file in cwd's own `.contexts` folder, never through a
 * symlink: a repository can commit `.contexts/notes.md` linking to
 * `~/.bashrc`, and Michi's backend writes outside any agent's sandbox.
 * False when the folder or the file is a symlink.
 */
function writeContextFile(cwd: string, filePath: string, body: string, create: boolean): boolean {
    const dir = path.join(cwd, ".contexts");
    if (create) fs.mkdirSync(dir, { recursive: true });
    const target = path.join(cwd, filePath);
    if (fs.lstatSync(dir).isSymbolicLink() || fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    const { O_WRONLY, O_TRUNC, O_CREAT, O_NOFOLLOW } = fs.constants;
    const fd = fs.openSync(target, O_WRONLY | O_TRUNC | (create ? O_CREAT : 0) | (O_NOFOLLOW ?? 0), 0o666);
    try { fs.writeFileSync(fd, body, "utf-8"); } finally { fs.closeSync(fd); }
    return true;
}

/** Branches one spawn_branches call (or spawn_agent with surface "thread") opens at most; later topics are left out. */
export const MAX_BRANCHES_PER_CALL = 5;

/** Michi's bridge has every business effect, so every adapter offers all of their tools. */
export type MichiAgentToolBridge = AgentToolBridge
    & Required<Pick<AgentToolBridge, "spawnBranches" | "saveContext" | "updateContext">>;

export function createAgentToolBridge(deps: AgentToolBridgeDeps): MichiAgentToolBridge {
    /** The durable ids a result carries ({} without a durable row), or null when persisting failed. */
    const persistContext = (args: { chatId?: string; ownerUserId?: string | null; name: string; filePath: string; size: number }): { id?: string; pageId?: string } | null => {
        if (!args.chatId || !deps.persistContext) return {};
        try {
            const persisted = deps.persistContext({
                chatId: args.chatId,
                ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                name: args.name,
                filePath: args.filePath,
                size: args.size,
            });
            if (persisted === false || persisted === null) return null;
            if (typeof persisted === "string") return { id: persisted };
            if (!persisted) return {};
            return { id: persisted.id, ...(persisted.pageId ? { pageId: persisted.pageId } : {}) };
        } catch (err) {
            log.error("bridge", "context metadata persistence failed", { chatId: args.chatId, name: args.name, err: (err as Error).message });
            return null;
        }
    };
    return {
        ...(deps.agentRuns ? { agentRuns: deps.agentRuns } : {}),
        ...(deps.agentRunToolsForSession ? { agentRunToolsForSession: deps.agentRunToolsForSession } : {}),
        ...(deps.agentRunToolsEnabled ? { agentRunToolsEnabled: deps.agentRunToolsEnabled } : {}),
        // The one implementation of branch chats: spawn_branches, and spawn_agent with
        // surface "thread", whose session hands this to the Agent Run tools (runToolBridge.ts).
        async spawnBranches(args: BridgeSpawnBranchesArgs): Promise<SpawnedBranch[]> {
            const capped = args.topics.slice(0, MAX_BRANCHES_PER_CALL);
            const refusal = (requested: number) => deps.spawnRefusal?.({
                parentChatId: args.parentChatId,
                ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                requested,
            }) ?? null;
            const refused = refusal(capped.filter((t) => t?.title && t?.prompt).length);
            if (refused) throw new Error(refused);
            const roleOf = (t: (typeof capped)[number]) => {
                const taskClass = typeof t?.taskClass === "string" && t.taskClass.trim() ? t.taskClass.trim() : undefined;
                const profile = typeof t?.profile === "string" && t.profile.trim() ? t.profile.trim() : undefined;
                return taskClass || profile ? { ...(taskClass ? { taskClass } : {}), ...(profile ? { profile } : {}) } : undefined;
            };
            for (const t of capped) {
                const role = t?.title && t?.prompt ? roleOf(t) : undefined;
                if (!role) continue;
                const roleRefused = deps.branchRoleRefusal
                    ? deps.branchRoleRefusal({ parentChatId: args.parentChatId, ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}), role })
                    : "spawn_branches: taskClass and profile are unavailable here. Fix: leave them out";
                if (roleRefused) throw new Error(roleRefused);
            }
            const result: SpawnedBranch[] = [];
            let attempted = 0;
            for (const t of capped) {
                if (!t?.title || !t?.prompt) continue;
                // Another chat's spawn can take the last places while this call awaits its children.
                const late = attempted++ > 0 ? refusal(1) : null;
                if (late) {
                    log.warn("bridge", "branch children stopped at the spawn limit", { parentChatId: args.parentChatId, created: result.length });
                    break;
                }
                try {
                    const child = await deps.createChild({
                        parentChatId: args.parentChatId,
                        cwd: args.cwd,
                        enableFollowUps: args.enableFollowUps,
                        ...(args.ownerUserId !== undefined ? { ownerUserId: args.ownerUserId } : {}),
                        title: t.title,
                        prompt: t.prompt,
                        ...(roleOf(t) ? { role: roleOf(t) } : {}),
                    });
                    result.push({ title: t.title, prompt: t.prompt, chatId: child.chatId, nodeId: child.nodeId });
                    log.info("bridge", "branch child created", { parentChatId: args.parentChatId, childChatId: child.chatId, nodeId: child.nodeId, title: t.title });
                } catch (err) {
                    log.error("bridge", "branch child create failed", { parentChatId: args.parentChatId, title: t.title, err: (err as Error).message });
                }
            }
            return result;
        },
        saveContext(args: BridgeSaveContextArgs): BridgeSaveContextResult | null {
            // Path traversal protection — same regex as old ChatManager.handleSaveContext.
            if (!isValidContextName(args.name) || (typeof args.body === "string") === (typeof args.path === "string")) {
                log.warn("bridge", "saveContext rejected (invalid name or source)", { name: args.name });
                return null;
            }
            if (typeof args.path === "string") {
                try {
                    const root = fs.realpathSync(args.cwd);
                    const source = assertWorkspaceRealpath(path.resolve(args.cwd, args.path), root);
                    const { realPath, stat } = resolveWorkspaceRegularFile(path.relative(root, source), root);
                    const filePath = path.relative(root, realPath).split(path.sep).join('/');
                    const result = { name: args.name, filePath, size: stat.size };
                    const ids = persistContext({ chatId: args.chatId, ownerUserId: args.ownerUserId, ...result });
                    return ids === null ? null : { ...result, ...ids };
                } catch {
                    return null;
                }
            }
            if (typeof args.body !== "string") return null;
            const filePath = contextFilePath(args.name);
            if (!writeContextFile(args.cwd, filePath, args.body, true)) {
                log.warn("bridge", "saveContext rejected (symlink in .contexts)", { name: args.name, cwd: args.cwd });
                return null;
            }
            log.info("bridge", "context saved", { name: args.name, size: args.body.length, cwd: args.cwd });
            const result = { name: args.name, filePath, size: args.body.length };
            const ids = persistContext({ chatId: args.chatId, ownerUserId: args.ownerUserId, ...result });
            if (ids === null) return null;
            return { ...result, ...ids };
        },
        updateContext(args: BridgeUpdateContextArgs): BridgeUpdateContextResult | null {
            if (!isValidContextName(args.name) || typeof args.body !== "string") {
                log.warn("bridge", "updateContext rejected (invalid name)", { name: args.name });
                return null;
            }
            const filePath = contextFilePath(args.name);
            const absolutePath = path.join(args.cwd, filePath);
            if (!fs.existsSync(absolutePath)) {
                log.warn("bridge", "updateContext rejected (missing context)", { name: args.name, cwd: args.cwd });
                return null;
            }
            if (!writeContextFile(args.cwd, filePath, args.body, false)) {
                log.warn("bridge", "updateContext rejected (symlink in .contexts)", { name: args.name, cwd: args.cwd });
                return null;
            }
            log.info("bridge", "context updated", { name: args.name, size: args.body.length, cwd: args.cwd });
            const result = { name: args.name, filePath, size: args.body.length };
            const ids = persistContext({ chatId: args.chatId, ownerUserId: args.ownerUserId, ...result });
            if (ids === null) return null;
            return { ...result, ...ids };
        },
    };
}
