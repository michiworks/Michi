import type { ChatNodeState, Tree } from './chatTypes';

type BlankBranchFields = Pick<ChatNodeState, 'kind' | 'parentNodeId' | 'spawnedByAgent' | 'multiModelRunId'
  | 'title' | 'pinnedAt' | 'status' | 'composerDraft' | 'deferredNodeFields'
  | 'messages' | 'messagesLoaded' | 'messageCount' | 'historyBefore'>;

/**
 * A branch with nothing in it: a person made it (a Blank branch, ⇧⌘T) and it
 * has no message (none loaded, none the server counted), draft, name or pin,
 * and no turn running. It is not a conversation yet: no list shows it, and
 * closing its pane discards it (discardBlankBranch.ts). What this window does
 * not hold (a deferred draft, an unloaded count) counts as something.
 */
export function isBlankBranch(node: Partial<BlankBranchFields> | null | undefined): boolean {
  if (!node || node.kind !== 'chat' || !node.parentNodeId) return false;
  if (node.spawnedByAgent || node.multiModelRunId || node.title || node.pinnedAt || node.composerDraft) return false;
  if ((node.status ?? 'idle') !== 'idle' || node.deferredNodeFields?.includes('composer_draft')) return false;
  if (!node.messages || node.messages.length > 0 || node.historyBefore) return false;
  return node.messagesLoaded !== false || node.messageCount === 0;
}

/** Whether a hydrated node belongs in ordinary conversation surfaces.
 * Page helpers remain in authoritative workspace state for embedded rendering,
 * but are hidden until promoted (the backend clears `page_id` on promotion).
 * Meta agent maintenance transcripts stay in state too, reachable from
 * Scheduled, and are never shown among the user's conversations. So do
 * Scheduled-only runs' threads, until the user moves one to its workspace
 * (the backend clears `scheduled_only_job_id`), and blank branches, until
 * something is in them (isBlankBranch). A summary node of the removed Digest
 * feature is kept and never shown.
 * System workspace policy remains enforced by each surface as before. */
export function isVisibleConversationNode(
  node: (Pick<ChatNodeState, 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId'> & Partial<BlankBranchFields>) | null | undefined,
): boolean {
  return node?.kind !== 'digest' && !node?.pageId && !node?.maintenanceJobId && !node?.scheduledOnlyJobId && !isBlankBranch(node);
}

type ThreadRoot = Pick<ChatNodeState, 'deletedAt' | 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId'>;

/** Whether the user's thread lists show `tree`: it is not archived, and its
 * root is loaded, not in Trash, and a visible conversation. Surfaces keep
 * their own extra rules on top (the sidebar lists merge chats apart from
 * threads, Manage has an archived lane). */
export function isListedThread(
  tree: Pick<Tree, 'archivedAt'>,
  root: ThreadRoot | null | undefined,
): boolean {
  return !tree.archivedAt && !!root && !root.deletedAt && isVisibleConversationNode(root);
}

type BotFact = Partial<Pick<ChatNodeState, 'botId'>>;

/** Whether ordinary Michi (everything outside Bot mode) lists `node`: a
 * visible conversation that is not a Bot's. A Bot's main chat, its task
 * sessions and their branches (the server sets `botId`, and a branch inherits
 * it) live in Bot mode and ⌘K (owner 2026-12-18). The surfaces that ask
 * here: the sidebar (By workspace, Recent, their counts and marks, on desktop
 * and in the phone drawer), Home's Jump back in and a workspace's home, the
 * Workspaces page's counts, the landing thread (pickLandingTreeId), the map
 * and branch graph, @-mentions, the pane chooser and the phone title menu.
 * Manage, Trash and Archived, Profile activity, Export, pasted thread links,
 * attention and ⌘K keep isVisibleConversationNode: they list a Bot's
 * conversation, and opening one goes to Bot mode
 * (state/bots/botDestination.ts revealBotConversation). */
export function isSidebarConversationNode(
  node: (Parameters<typeof isVisibleConversationNode>[0] & BotFact) | null | undefined,
): boolean {
  return isVisibleConversationNode(node) && !node?.botId;
}

/** isListedThread for ordinary Michi: a Bot's thread is not listed (isSidebarConversationNode). */
export function isSidebarListedThread(
  tree: Pick<Tree, 'archivedAt'>,
  root: (ThreadRoot & BotFact) | null | undefined,
): boolean {
  return isListedThread(tree, root) && !root?.botId;
}

/** The thread to open when the open one is archived, deleted, trimmed or
 * moved away: the most recently active listed thread, the lowest id on a tie
 * (as dbRepository.moveTreeToWorkspace's SQL picks), or none. A helper's
 * thread is often the newest, and a chat opened beside it would join it,
 * out of the user's lists. A Bot's thread is never landed on either: it
 * opens in Bot mode. */
export function pickLandingTreeId(
  trees: readonly Pick<Tree, 'id' | 'rootNodeId' | 'archivedAt' | 'lastActiveAt'>[],
  nodes: Readonly<Record<string, (ThreadRoot & BotFact) | undefined>>,
): string | null {
  let best: (typeof trees)[number] | undefined;
  for (const tree of trees) {
    if (!isSidebarListedThread(tree, nodes[tree.rootNodeId])) continue;
    if (!best || tree.lastActiveAt > best.lastActiveAt || (tree.lastActiveAt === best.lastActiveAt && tree.id < best.id)) best = tree;
  }
  return best?.id ?? null;
}

/** ⌘\'s chat: the workspace's newest conversation that no pane shows, or
 * none. Not one in Trash, and not a Bot's: it opens in Bot mode. */
export function pickReopenNodeId(
  chatIds: readonly string[],
  openPaneIds: readonly string[],
  nodes: Readonly<Record<string, (Pick<ChatNodeState, 'deletedAt'> & Partial<Pick<ChatNodeState, 'kind'>> & BotFact) | undefined>>,
): string | null {
  for (let i = chatIds.length - 1; i >= 0; i -= 1) {
    const id = chatIds[i];
    if (!openPaneIds.includes(id) && !nodes[id]?.deletedAt && !nodes[id]?.botId && nodes[id]?.kind !== 'digest') return id;
  }
  return null;
}
