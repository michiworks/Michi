import type { PermissionPolicyPort } from 'michi-runtime';
import {
    ApprovalCoordinator, approvalCoversTool as coordinatorCoversTool, chatApprovalOptions,
} from 'michi-runtime/internal/core/approvals';
import { getRuntimeDeps } from './runtimeDeps';
import {
    grantChatPermission, resolveChatPolicy, permissionOwnerUserId, permissionNodeId, michiGrantKey, chatPermissionMode, chatApproveForMe,
    noteChatToolApproval, forcedChatDecision, chatTurnGuard,
} from './permissionPolicy';

// Michi's side of the package ApprovalCoordinator: its permission policy as
// the host port, and the sessions' ChatApprovalState over it.

/**
 * Michi's chat permission policy (permissionPolicy.ts and the runtime deps'
 * chat permission store) as the runtime host's permission port.
 */
export const michiPermissionPolicy: PermissionPolicyPort = {
    mode: (...args) => chatPermissionMode(...args),
    approveForMe: (...args) => chatApproveForMe(...args),
    resolveOwnerUserId: (...args) => permissionOwnerUserId(...args),
    decide: (request) => resolveChatPolicy(request.owner, request.ownerUserId, request.toolName, request.nativeRequest, request.mode, request.hostTool,
        request.call ?? {}),
    // D19, Q26: in a guarded turn what leaves the machine asks, whatever the mode, grants or session trust say.
    forced: (request) => {
        const forced = forcedChatDecision(request.owner, request.toolName, request.call ?? {}, request.nativeRequest === true, request.hostTool === true);
        return forced ? { reason: forced.reason } : null;
    },
    turnGuard: (owner) => {
        const guard = chatTurnGuard(owner);
        if (!guard) return 'none';
        // A read-only workflow step: Codex runs it in a read-only sandbox, Kiro on its guarded copy.
        if (guard.workflowStep?.access === 'read-only') return 'readonly';
        return guard.michiDriven ? 'work' : 'egress';
    },
    grant: (request) => grantChatPermission(request.owner, request.toolName, request.ownerUserId),
    // The user approved this call through Michi's prompt: Michi's own tool, when the call reaches its
    // MCP dispatch, does not ask again in a guarded turn (taintedToolGate.ts, w3-fix D23).
    approved: (request) => noteChatToolApproval(request.owner, request.toolName),
    // Only chats have one, and an unconfigured runtime layer has none. Session
    // trust holds in a guarded turn too: forced asks come before it (D19).
    // A workflow step's token is its own, so trust for the session taken
    // before it (in the user's own turn in that branch) never answers for its
    // lane, whose asks are single-use (permissionPolicy.forcedChatDecision).
    resetToken: (owner, ownerUserId) => {
        const nodeId = permissionNodeId(owner);
        if (nodeId === undefined) return undefined;
        let token: string | undefined;
        try { token = getRuntimeDeps().chatPermissions?.resetToken?.(nodeId, permissionOwnerUserId(owner, ownerUserId)); }
        catch { token = undefined; }
        const step = chatTurnGuard(owner)?.workflowStep;
        return step ? `${token ?? ''}|step:${step.runId}:${step.stepId}` : token;
    },
    grantKey: (toolName) => michiGrantKey(toolName),
};

/** Grant keys are Michi's canonical permission tool names. */
export function approvalCoversTool(choice: string | null, approvedTool?: string, pendingTool?: string): boolean {
    return coordinatorCoversTool(choice, approvedTool, pendingTool, michiGrantKey);
}

export { chatApprovalOptions };

/** The ApprovalCoordinator over Michi's permission policy. One instance per
 * runtime session. Recreating a session drops its all-tools grant. Explicit
 * permission changes revoke it even during the current turn. */
export class ChatApprovalState extends ApprovalCoordinator {
    constructor() {
        super({ permissions: michiPermissionPolicy, canonicalize: (toolName) => michiGrantKey(toolName) });
    }
}

// Moved to the Kiro adapter; re-exported for existing callers.
export { acpPermissionToolName } from 'michi-runtime/internal/adapters/kiro/kiroToolNames';
