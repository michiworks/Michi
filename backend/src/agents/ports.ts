// backend/src/agents/ports.ts
import type { RuntimeId, AgentReasoning } from "./types";
import type { PlanEntry } from "michi-shared";

/** Minimal structural shapes the runtime layer reads. Michi's richer DB rows
 *  are structurally assignable to these. `parent_node_id` / `owner_user_id`
 *  are optional (`?: string | null`) to mirror Michi's NodeRow / WorkspaceRow,
 *  where those columns may be absent; consumers already guard with
 *  `?? undefined` / `!==`. */
export interface NodeRowLike {
  parent_node_id?: string | null;
  workspace_id: string | null;
  /** 1: a fresh multi-model branch, which inherits nothing from its parent. */
  fresh_context?: number | null;
}
export interface MessageRowLike {
  role: string;
  content: string | null;
  created_at: number;
}
export interface WorkspaceRowLike {
  owner_user_id?: string | null;
}

/** Read/persist access to conversation + workspace state. Consumer supplies
 *  the implementation (Michi: SQLite; a new project: memory/JSON/etc.). */
export interface HistoryStore {
  getNode(id: string): NodeRowLike | null;
  listMessages(nodeId: string): MessageRowLike[];
  getWorkspace(id: string, userId?: string): WorkspaceRowLike | null;
  getWorkspaceInstructions(workspaceId: string): string | null;
  /**
   * The persisted plan a node's session starts from: the node's own latest,
   * else its branch parent's at the cut (`branch`, when the host resolved it).
   * Read-only. null when there is none; optional for embedders without plans.
   */
  getPlanSnapshot?(input: PlanSnapshotQuery): PlanEntry[] | null;
}

export interface PlanSnapshotQuery {
  nodeId: string;
  userId?: string | null;
  branch?: { parentNodeId: string; boundaryMessageId?: string };
}

/**
 * Optional: what a runtime's native-storage sweep asks of the host before it
 * removes a session's files. Absent, a sweep treats every chat as live and
 * every Run Attempt as active, and removes neither.
 */
export interface NativeStorageLookups {
  /** A chat node: a trashed one is `live` (it can be restored); a purged or missing one is `gone`. */
  chatNodeState(nodeId: string): 'live' | 'gone';
  runAttemptState(attemptId: string): 'active' | 'terminal' | 'gone';
  /** A Run: `terminal` once it has finished. Its Attempts may share native files, which then are of no use. */
  runState(runId: string): 'active' | 'terminal' | 'gone';
}

/** Result shape returned by the Pi read-only global-context tools. */
export interface GlobalContextResultLike {
  status: string;
  text: string;
}

/** Optional: backs Pi's list_threads / search_messages / read_node /
 *  read_node_overview tools. When omitted, Pi does not register those tools. */
export interface GlobalContextProvider {
  listThreads(sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
              targetWorkspaceId?: string, currentNodeId?: string,
              options?: { includeScheduledRuns?: boolean }): GlobalContextResultLike;
  searchMessages(sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
                 query: string, scope?: "current" | "all", limit?: number,
                 options?: { includeScheduledRuns?: boolean }): GlobalContextResultLike | Promise<GlobalContextResultLike>;
  /** `readerNodeId`: the calling conversation, the one temporary chat it may read. */
  readNode(sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
           nodeId: string, opts?: {
             role?: "user" | "assistant";
             from?: "head" | "tail";
             offset?: number;
             limit?: number;
             messageId?: string;
             charOffset?: number;
           }, readerNodeId?: string | null): GlobalContextResultLike;
  readNodeOverview(sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
                   nodeId: string, readerNodeId?: string | null): GlobalContextResultLike;
}

/** Resolves provider API keys. Default impl reads env only. */
export interface ProviderKeyStore {
  getProviderApiKey(provider: string, userId?: string): string | null;
}

/** The runtime/provider/model config the Pi runtime consults. */
export interface AgentConfigLike {
  runtime: RuntimeId;
  provider: string;
  modelByRuntime: Record<string, string>;
  reasoningByRuntime: Record<string, AgentReasoning>;
}
export interface AgentConfigResolver {
  getAgentConfig(userId?: string): AgentConfigLike;
  resolveProvider?(runtimeId: string, userId?: string): string;
  resolveModel(runtimeId: string, userId?: string): string;
  resolveReasoning(runtimeId: string, userId?: string): AgentReasoning | undefined;
}
