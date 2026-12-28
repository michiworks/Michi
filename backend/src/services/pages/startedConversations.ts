import { isSystemWorkspaceSettings } from 'michi-shared';
import { getDb } from '../db';
import { workspaceOwnerMatches } from '../agentOwner';
import { PageWriteError, pagesTransaction } from './core';
import { pageRecord } from './repository';
import { homeHiddenJoin, workspaceShownOnHome } from './homeVisibility';

type CardRow = {
  owner_user_id: string; thread_node_id: string; started_from_page_id: string;
  created_at: number; seen_at: number | null; dismissed_at: number | null;
};
type NodeRow = {
  id: string; title: string | null; workspace_id: string; deleted_at: number | null; purged_at: number | null;
  workspace_name: string; workspace_owner: string | null; workspace_settings: string | null; workspace_deleted_at: number | null;
  workspace_purged_at: number | null; workspace_archived_at: number | null; home_hidden_at: number | null;
};

const db = () => getDb();

function threadNode(nodeId: string, ownerUserId: string): NodeRow | undefined {
  return db().prepare(`SELECT n.id,n.title,n.workspace_id,n.deleted_at,n.purged_at,
      w.name AS workspace_name,w.owner_user_id AS workspace_owner,w.settings AS workspace_settings,
      w.deleted_at AS workspace_deleted_at,w.purged_at AS workspace_purged_at,w.archived_at AS workspace_archived_at,hp.hidden_at AS home_hidden_at
    FROM nodes n JOIN workspaces w ON w.id=n.workspace_id ${homeHiddenJoin('w')}
    WHERE n.id=? AND n.kind='chat'`).get(ownerUserId, nodeId) as NodeRow | undefined;
}

function liveFor(node: NodeRow | undefined, ownerUserId: string): node is NodeRow {
  return !!node && node.deleted_at === null && node.purged_at === null && node.workspace_deleted_at === null &&
    node.workspace_purged_at === null && workspaceOwnerMatches(node.workspace_owner, ownerUserId);
}

/** Records that a conversation was started from a page, for Space activity. Repeating it for the same page is a no-op. */
export function recordStartedConversation(input: { ownerUserId: string; threadNodeId: string; startedFromPageId: string; now?: number }): void {
  const now = input.now ?? Date.now();
  pagesTransaction(() => {
    pageRecord(input.startedFromPageId, input.ownerUserId);
    const node = threadNode(input.threadNodeId, input.ownerUserId);
    if (!liveFor(node, input.ownerUserId) || isSystemWorkspaceSettings(node.workspace_settings)) {
      throw new PageWriteError(404, 'not_found', 'Conversation not found');
    }
    const existing = db().prepare('SELECT started_from_page_id FROM page_progress_cards WHERE owner_user_id=? AND thread_node_id=?')
      .get(input.ownerUserId, input.threadNodeId) as { started_from_page_id: string } | undefined;
    if (existing && existing.started_from_page_id !== input.startedFromPageId) {
      throw new PageWriteError(409, 'invalid', 'This conversation was started from another page');
    }
    if (!existing) {
      db().prepare('INSERT INTO page_progress_cards(owner_user_id,thread_node_id,started_from_page_id,created_at) VALUES(?,?,?,?)')
        .run(input.ownerUserId, input.threadNodeId, input.startedFromPageId, now);
    }
  });
}

/** Conversations started from a page, newest first, for Space activity (dismissed and expired ones included). */
export function startedConversations(ownerUserId: string, limit: number): Array<{ card: CardRow; node: NodeRow; pageTitle: string | null }> {
  const rows = db().prepare(`SELECT c.*,p.title AS page_title FROM page_progress_cards c LEFT JOIN pages p ON p.id=c.started_from_page_id AND p.deleted_at IS NULL
      WHERE c.owner_user_id=? ORDER BY c.created_at DESC,c.thread_node_id LIMIT ?`)
    .all(ownerUserId, limit) as unknown as Array<CardRow & { page_title: string | null }>;
  const result: Array<{ card: CardRow; node: NodeRow; pageTitle: string | null }> = [];
  for (const row of rows) {
    const node = threadNode(row.thread_node_id, ownerUserId);
    if (node && node.deleted_at === null && node.purged_at === null && workspaceShownOnHome({ owner_user_id: node.workspace_owner,
      settings: node.workspace_settings, deleted_at: node.workspace_deleted_at, archived_at: node.workspace_archived_at,
      purged_at: node.workspace_purged_at, home_hidden_at: node.home_hidden_at }, ownerUserId)) {
      result.push({ card: row, node, pageTitle: row.page_title });
    }
  }
  return result;
}
