import { fileKindForPath, type PageDirectoryEntry, type PageKind } from 'michi-shared';
import type { ArtifactEntry, ChatNodeState } from '../state/chatStore';
import { PAGE_KIND_LABEL, pageMatchesQuery } from '../state/pages/pageDirectory';
import { relativeTime } from '../lib/relativeTime';

export interface AtMentionItem {
  /** Unique key for dedup / rendering. */
  id: string;
  /** Display label shown in the popup. */
  label: string;
  /** Short description (e.g. "context · auto" or "3 messages"). */
  description?: string;
  /** What kind of mention this is: a chat, or a page (an Artifact is mentioned as its page). */
  kind: 'node' | 'page';
  /** What a `page` item is (drives the popup glyph). */
  pageKind?: PageKind;
  /** The token inserted into the input (without the leading @). */
  token: string;
}

/**
 * Whether a node has anything to mention. A thread not opened yet this
 * session is a placeholder (`messagesLoaded: false`, no bodies) that carries
 * its stored `messageCount`; it is a real conversation and must be listed.
 * Only a node with no messages at all (a blank new chat) is left out.
 */
export function hasMentionableContent(node: ChatNodeState): boolean {
  return node.messages.length > 0 || (node.messagesLoaded === false && (node.messageCount ?? 0) > 0);
}

/** The node's message count, including the bodies a placeholder has not loaded. */
function mentionMessageCount(node: ChatNodeState): number {
  return node.messagesLoaded === false ? Math.max(node.messages.length, node.messageCount ?? 0) : node.messages.length;
}

/** A group of nodes from another thread, with the thread's display title. */
export interface CrossTreeGroup {
  treeTitle: string;
  nodes: ChatNodeState[];
}

/** The conversations an @ menu lists: nodes of the thread it writes in, then other threads'. */
export interface MentionCandidates {
  sameTree: readonly ChatNodeState[];
  crossTree: readonly CrossTreeGroup[];
  /** Any conversation this window holds, by id: what a pasted thread link names (threadLinkPaste.ts). */
  node?: (nodeId: string) => ChatNodeState | undefined;
}

/** What a conversation's chip and @ row are called: its title, else the start of its first message. */
export function nodeMentionLabel(node: ChatNodeState): string {
  return node.title || node.messages.find(m => m.role === 'user')?.text.slice(0, 50) || node.nodeId;
}

export const NO_MENTION_CANDIDATES: MentionCandidates = { sameTree: [], crossTree: [] };

/** Pages the @ menu lists at most: the directory comes newest first, and typing finds the rest. */
export const PAGE_MENTION_CAP = 50;

/** Other threads' conversations the @ menu lists at most: they come newest first too, and typing finds the rest. */
export const CROSS_TREE_MENTION_CAP = 50;

function pageItem(id: string, label: string, kind: PageKind, alias: string | undefined): AtMentionItem {
  return {
    id: `page-${id}`,
    label,
    description: `${PAGE_KIND_LABEL[kind]}${alias && alias !== label ? ` · @${alias}` : ''}`,
    kind: 'page',
    pageKind: kind,
    token: `page:${id}`,
  };
}

/**
 * The pages an @ menu lists: the directory's (a backend with unified pages,
 * once read), found by title, old @name or file name, and every Artifact's
 * page the directory does not list, by its @name. An Artifact that has a page
 * is always mentioned as that page, before the directory arrives too; one
 * without a page (a system workspace's, a link that is not https) is not
 * offered.
 */
function pageMentionItems(q: string, pages: readonly PageDirectoryEntry[], artifacts: readonly ArtifactEntry[]): AtMentionItem[] {
  const items: AtMentionItem[] = [];
  const listed = new Set<string>();
  for (const page of pages) {
    listed.add(page.id);
    if (items.length >= PAGE_MENTION_CAP || !pageMatchesQuery(page, q)) continue;
    items.push(pageItem(page.id, page.title || page.aliases[0] || 'Untitled page', page.kind, page.aliases[0]));
  }
  for (const artifact of artifacts) {
    if (!artifact.pageId || listed.has(artifact.pageId) || items.length >= PAGE_MENTION_CAP) continue;
    if (q && !artifact.name.toLowerCase().includes(q) && !artifact.filePath.toLowerCase().includes(q)) continue;
    const kind: PageKind = artifact.url ? 'link' : fileKindForPath(artifact.filePath);
    items.push(pageItem(artifact.pageId, artifact.name, kind, undefined));
  }
  return items;
}

/**
 * Build the list of mentionable items from same-tree nodes + artifacts +
 * optional cross-tree nodes from other threads in the same workspace.
 * Filters by query (case-insensitive substring match).
 *
 * Order: same-tree nodes → artifacts → cross-tree nodes. Nodes from the
 * thread you are already in are the most likely reference, so they lead.
 * Artifacts stay above cross-tree nodes because the cross-tree list is the
 * longest segment (CROSS_TREE_MENTION_CAP) and would otherwise bury the handful of
 * deliberately saved documents.
 *
 * Artifacts with a page, and `pages` (a backend with unified pages, its
 * directory once read), are inserted as `@page:` mentions (pageMentionItems).
 */
export function buildAtMentionItems(
  query: string,
  artifacts: ArtifactEntry[],
  sameTreeNodes: readonly ChatNodeState[],
  currentNodeId: string,
  crossTreeNodes?: readonly CrossTreeGroup[],
  pages?: readonly PageDirectoryEntry[] | null,
): AtMentionItem[] {
  const q = query.toLowerCase();
  const items: AtMentionItem[] = [];

  for (const node of sameTreeNodes) {
    if (node.nodeId === currentNodeId) continue;
    if (!hasMentionableContent(node)) continue;
    const title = nodeMentionLabel(node);
    const token = `node:${node.nodeId}`;
    if (q && !title.toLowerCase().includes(q) && !node.nodeId.toLowerCase().includes(q)) continue;
    const msgCount = mentionMessageCount(node);
    items.push({
      id: `node-${node.nodeId}`,
      label: title,
      description: `${msgCount} message${msgCount !== 1 ? 's' : ''}`,
      kind: 'node',
      token,
    });
  }

  items.push(...pageMentionItems(q, pages ?? [], artifacts));

  // Cross-thread nodes — shown after artifacts, grouped by thread title
  if (crossTreeNodes) {
    const listedMax = items.length + CROSS_TREE_MENTION_CAP;
    for (const { treeTitle, nodes } of crossTreeNodes) {
      for (const node of nodes) {
        if (items.length >= listedMax) return items;
        if (node.nodeId === currentNodeId) continue;
        if (!hasMentionableContent(node)) continue;
        const title = nodeMentionLabel(node);
        if (q && !title.toLowerCase().includes(q) && !treeTitle.toLowerCase().includes(q)) continue;
        const msgCount = mentionMessageCount(node);
        const updatedAt = node.lastAssistantAt ?? node.messages[node.messages.length - 1]?.createdAt ?? node.releasedLastMessageAt;
        const messageCount = `${msgCount} message${msgCount !== 1 ? 's' : ''}`;
        items.push({
          id: `node-${node.nodeId}`,
          label: title,
          description: title === treeTitle
            ? `${messageCount}${updatedAt ? ` · ${relativeTime(updatedAt)}` : ''}`
            : `${treeTitle} · ${messageCount}`,
          kind: 'node',
          token: `node:${node.nodeId}`,
        });
      }
    }
  }

  return items;
}
