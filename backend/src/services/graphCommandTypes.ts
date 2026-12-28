export interface EnsureDurableGraphNodeInput {
  workspace: {
    id: string;
    name: string;
    cwd?: string | null;
    createdAt: number;
    activeTreeId?: string | null;
    settings?: Record<string, unknown> | null;
  };
  tree?: {
    id: string;
    rootNodeId: string;
    name?: string | null;
    archivedAt?: number | null;
    pinnedAt?: number | null;
    lastActiveAt: number;
    createdAt: number;
  };
  node: {
    id: string;
    treeId?: string | null;
    parentNodeId?: string | null;
    kind?: string;
    title?: string | null;
    spawnedByAgent?: boolean;
    /** Opaque frontend-owned draft/outbox payload. */
    composerDraft?: string | null;
    currentModeId?: string | null;
    createdAt: number;
  };
  edges: ReadonlyArray<{
    id: string;
    sourceNodeId: string;
    targetNodeId: string;
    kind: string;
    anchorMessageId?: string | null;
    createdAt?: number | null;
  }>;
  ownerUserId?: string | null;
}

/**
 * Who started a root conversation when the person did not (nodes.origin,
 * migration 0131): a scheduled job's run, or Michi on its own (a Today item's
 * prework). Server-owned; a conversation without one is the person's.
 */
export type ConversationOrigin =
  | { kind: 'scheduled'; jobId: string }
  | { kind: 'michi' };

/** What a tree upsert hands recordTreeRowChange: the stored row (null: none) and the row written. */
export interface TreeRowChange {
  before: { workspace_id: string; name: string | null; archived_at: number | null; pinned_at?: number | null; root_node_id?: string } | null;
  after: { id: string; workspace_id: string; name: string | null; archived_at: number | null; pinned_at?: number | null; root_node_id?: string };
}
