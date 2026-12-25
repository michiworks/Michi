import type { AgentSession } from "../agents/types";
import { AgentRunChatSession } from "../agents/runs/agentRunChatSession";
import type { ResumeSignature } from "./resumeStrategy";
import { getNode, updateNodeResumeBinding } from "./dbRepository";
import { normalizeResumeBinding } from "./nodeResumeBinding";
import { dbWorker, isDbWorkerReady } from "./dbWorkerClient";
import { recordStructureChange } from "./structureEvents";

export async function persistResumeBinding(
    nodeId: string,
    session: AgentSession,
    signature: ResumeSignature,
    fingerprint: string | null,
    skipUnchanged = false,
): Promise<void> {
    // A view of a running Agent Run: resuming it by this id later would find no conversation.
    if (session instanceof AgentRunChatSession) return;
    const fields = {
        nodeId,
        acp_session_id: session.nativeSessionId ?? session.id,
        runtime_id: signature.runtimeId,
        runtime_engine: session.nativeEngine ?? null,
        provider_id: signature.providerId ?? null,
        model_id: signature.modelId ?? null,
        reasoning: signature.reasoning ?? null,
        resume_fingerprint: fingerprint ?? null,
        current_mode_id: session.currentModeId ?? null,
    };
    const row = getNode(nodeId);
    const binding = normalizeResumeBinding(nodeId, fields);
    // A committed live binding needs no new write. Avoid waiting behind unrelated
    // worker writes on every follow-up; new/changed bindings still await commit.
    if (skipUnchanged && row
        && row.acp_session_id === binding.acp_session_id
        && (row.external_session_id ?? null) === binding.external_session_id
        && row.runtime_id === binding.runtime_id
        && (row.runtime_engine ?? null) === binding.runtime_engine
        && (row.provider_id ?? null) === binding.provider_id
        && (row.model_id ?? null) === binding.model_id
        && (row.reasoning ?? null) === binding.reasoning
        && (row.resume_fingerprint ?? null) === binding.resume_fingerprint
        && (binding.current_mode_id === null || row.current_mode_id === binding.current_mode_id)) return;
    if (isDbWorkerReady()) {
        // The next ensure-session may arrive immediately after cancel. It must
        // observe this binding rather than manufacture another fresh session.
        await dbWorker.persistResumeBinding(fields);
    } else {
        // Fallback: synchronous on main thread
        try {
            updateNodeResumeBinding(nodeId, fields);
        } catch (err) {
            console.warn(`Failed to persist resume binding for ${nodeId}:`, err);
            throw err;
        }
    }
    if (row && (row.runtime_id !== binding.runtime_id
        || (row.provider_id ?? null) !== binding.provider_id
        || (row.model_id ?? null) !== binding.model_id
        || (row.reasoning ?? null) !== binding.reasoning)) {
        recordStructureChange({ entity: 'node', op: 'updated', workspaceId: row.workspace_id,
            treeId: row.tree_id ?? undefined, nodeId });
    }
}
