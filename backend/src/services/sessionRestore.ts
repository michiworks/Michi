/**
 * Rules shared by the paths that rebuild a node's runtime session: the
 * ensure-session and load routes (routes/michi.ts) and the backend's own
 * restore (ChatManager.ensureParentSession).
 */
import { agentRunOfChat } from 'michi-shared';
import { NativeResumeFailedError } from 'michi-runtime/internal/contract/errors';
import type { AgentSession } from '../agents/types';
import { sessionReplayTranscript } from '../agents/sessionReplayView';
import { BranchBoundaryError, renderBranchBoundary, resolveBranchBoundary, type BranchBoundary } from './branchBoundary';
import { getDb } from './db';
import { getNode, getNodeSessionBinding, getWorkspace, listMessages, type NodeRow } from './dbRepository';
import { log } from './logger';
import { buildCompatibleResumeContext } from './resumeStrategy';
import { getCompanionSettings } from './companion/settings';
import { requestAgentOwner } from './agentOwner';
import { readApplyRecord } from './agentRunActions';
import { AgentRunsRepository } from './agentRunsRepository';

/** Where the Run behind an opened chat worked and what became of its changes; null for one that worked in the workspace. */
function agentRunWorktreeLine(runId: string, userId: string | undefined): string | null {
    const owner = userId ?? requestAgentOwner(undefined);
    const run = new AgentRunsRepository().getRun(owner, runId);
    if (run?.executionEnvironment.kind !== 'git_worktree') return null;
    const { status } = readApplyRecord(owner, run.id);
    return `You worked in ${JSON.stringify(run.executionEnvironment.cwd)}; your changes there are ${status === 'conflict' ? 'pending (they conflicted when applied)' : status}.`;
}

/** The durable ancestor prefixes of a text rebuild, oldest first. */
export function rebuildInheritance(input: {
    nodeId: string;
    row: NodeRow | null | undefined;
    parentChatId: string | undefined;
    hasBranchContext: boolean;
    userId: string | undefined;
    /** Background restores omit an unavailable cut, just like multi-model forks. */
    ignoreUnavailableBoundary?: boolean;
}): { parentChatId: string | undefined; context: string | null } {
    const run = agentRunOfChat(input.row?.origin_job_id);
    if (run) return { parentChatId: undefined, context: agentRunWorktreeLine(run, input.userId) };
    if (input.row?.fresh_context === 1) return { parentChatId: undefined, context: null };
    const contexts: string[] = [];
    const visited = new Set<string>();
    let childId = input.nodeId;
    let row = input.row;
    let parentId = row?.parent_node_id ?? (input.parentChatId
        ? getNodeSessionBinding(input.parentChatId, input.userId)?.nodeId ?? input.parentChatId : undefined);
    let hasBranchContext = input.hasBranchContext;
    while (parentId && !visited.has(childId) && row?.fresh_context !== 1) {
        visited.add(childId);
        if (visited.has(parentId)) break;
        const parent = getNode(parentId);
        if (parent && input.userId && !getWorkspace(parent.workspace_id, input.userId)) break;
        try {
            const boundary = row?.multi_model_run_id
                ? multiModelForkBoundary(childId, parentId, input.userId)
                : resolveBranchBoundary({ childNodeId: childId, parentNodeId: parentId, userId: input.userId });
            if (!parent || (row?.multi_model_run_id && !boundary)) break;
            if (!hasBranchContext) {
                const context = boundary ? renderBranchBoundary(boundary, parent.title)
                    : buildCompatibleResumeContext(
                        sessionReplayTranscript(listMessages(parentId, input.userId), { name: () => getCompanionSettings().displayName }),
                        { nodeId: parentId, title: parent.title });
                if (context) contexts.unshift(context);
            }
        } catch (error) {
            // Only the node's own cut can refuse the restore; a lost cut further up ends the chain there.
            const refuses = childId === input.nodeId && !input.ignoreUnavailableBoundary && !row?.multi_model_run_id;
            if (!(error instanceof BranchBoundaryError) || refuses) throw error;
            log.warn('chat', 'branch cut unavailable; rebuilt without it', { nodeId: childId, code: error.code });
            break;
        }
        childId = parentId;
        row = parent;
        parentId = parent?.parent_node_id ?? undefined;
        hasBranchContext = false;
    }
    // branchContext suppresses live stitching while keeping first-turn parent settings.
    // Without it, the complete inherited text replaces the runtime's live chain.
    return {
        parentChatId: input.hasBranchContext ? input.parentChatId ?? input.row?.parent_node_id ?? undefined : undefined,
        context: contexts.length ? contexts.join('\n\n') : null,
    };
}

/**
 * Puts a session a restore opened in the chat's own mode (Plan, a Kiro agent)
 * before the binding is stored. A rebuilt session starts in the runtime's
 * default mode, and Claude and Pi do so on a native resume too: a chat in Plan
 * would come back able to write.
 *
 * `row` is the node as read before the session opened, because registering a
 * session stores the mode it starts in (persistSessionState). `requested`, a
 * new chat's pick or the mode its Agent names, comes before the stored one.
 */
export async function restoreSessionMode(session: AgentSession, row: NodeRow | null | undefined, requested?: string | null): Promise<void> {
    const sameRuntime = !!row && !!(row.acp_session_id || row.external_session_id) && row.runtime_id === session.runtimeId
        && (row.runtime_engine ?? 'v2') === (session.nativeEngine ?? 'v2');
    const mode = requested ?? (sameRuntime ? row.current_mode_id : null);
    if (!mode || !session.setMode || session.currentModeId === mode) return;
    try {
        await session.setMode(mode);
    } catch (error) {
        // An agent that is gone or a mode this session does not have must not
        // close the chat. A chat in Plan stays closed until Plan is back.
        if (row && !requested && mode === 'plan' && session.getSessionState?.().availableModes?.some((entry) => entry.id === 'plan')) {
            getDb().prepare('UPDATE nodes SET current_mode_id = ? WHERE id = ?').run(mode, row.id);
            throw new NativeResumeFailedError(error, 'This conversation is in Plan mode, and the agent could not return to it. Please retry.');
        }
        log.warn('chat', 'session mode not restored', { nodeId: session.id, mode, error: error instanceof Error ? error.message : String(error) });
    }
}

export function multiModelForkBoundary(nodeId: string, parentNodeId: string | undefined, userId: string | undefined): BranchBoundary | null {
    try {
        return resolveBranchBoundary({ childNodeId: nodeId, parentNodeId, userId }) ?? null;
    } catch (error) {
        if (!(error instanceof BranchBoundaryError)) throw error;
        log.warn('chat', 'multi-model branch cut unavailable; rebuilt without it', { nodeId, code: error.code });
        return null;
    }
}
