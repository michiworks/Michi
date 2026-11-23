import { fileKindForPath, type PageDirectoryEntry, type PageKind } from 'michi-shared';
import type { ArtifactEntry, ChatNodeState } from '../state/chatStore';
import { PAGE_KIND_LABEL, pageMatchesQuery } from '../state/pages/pageDirectory';

export interface AtMentionItem {
  /** Unique key for dedup / rendering. */
  id: string;
  /** Display label shown in the popup. */
  label: string;
  /** Short description (e.g. "context · auto" or "node · 3 msgs"). */
  description?: string;
  /** What kind of mention this is. */
  kind: 'context' | 'node' | 'page';
  /** Artifact type for `context` items (drives the popup glyph). */
  artifactType?: 'doc' | 'file' | 'image' | 'link';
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
}

export const NO_MENTION_CANDIDATES: MentionCandidates = { sameTree: [], crossTree: [] };

/** Pages the @ menu lists at most: the directory comes newest first, and typing finds the rest. */
export const PAGE_MENTION_CAP = 50;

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
 * The pages an @ menu lists on a backend with unified pages: the directory's,
 * found by title, old @name or file name, and an Artifact's page the
 * directory does not list yet (by its @name). Artifacts without a page stay
 * context mentions.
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
 * longest segment (capped at ~50) and would otherwise bury the handful of
 * deliberately saved documents.
 *
 * `pages` (a backend with unified pages, its directory once read): pages take
 * the artifacts' place, inserted as `@page:` mentions (pageMentionItems).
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
    const title = node.title || node.messages.find(m => m.role === 'user')?.text.slice(0, 50) || node.nodeId;
    const token = `node:${node.nodeId}`;
    if (q && !title.toLowerCase().includes(q) && !node.nodeId.toLowerCase().includes(q)) continue;
    const msgCount = mentionMessageCount(node);
    items.push({
      id: `node-${node.nodeId}`,
      label: title,
      description: `node · ${msgCount} msg${msgCount !== 1 ? 's' : ''}`,
      kind: 'node',
      token,
    });
  }

  if (pages) items.push(...pageMentionItems(q, pages, artifacts));
  for (const ctx of artifacts) {
    if (pages && ctx.pageId) continue;
    const label = ctx.name;
    if (q && !label.toLowerCase().includes(q)) continue;
    // Legacy rows have no `type`; infer it the way ArtifactEntry documents (url → link, else doc).
    const artifactType = ctx.type ?? (ctx.url ? 'link' : 'doc');
    items.push({
      id: `ctx-${ctx.id}`,
      label,
      description: `${artifactType}${ctx.pinnedAt ? ' · pinned' : ''}`,
      kind: 'context',
      artifactType,
      token: ctx.name,
    });
  }

  // Cross-thread nodes — shown after artifacts, grouped by thread title
  if (crossTreeNodes) {
    for (const { treeTitle, nodes } of crossTreeNodes) {
      for (const node of nodes) {
        if (node.nodeId === currentNodeId) continue;
        if (!hasMentionableContent(node)) continue;
        const title = node.title || node.messages.find(m => m.role === 'user')?.text.slice(0, 50) || node.nodeId;
        if (q && !title.toLowerCase().includes(q) && !treeTitle.toLowerCase().includes(q)) continue;
        const msgCount = mentionMessageCount(node);
        items.push({
          id: `node-${node.nodeId}`,
          label: title,
          description: `${treeTitle} · ${msgCount} msg${msgCount !== 1 ? 's' : ''}`,
          kind: 'node',
          token: `node:${node.nodeId}`,
        });
      }
    }
  }

  return items;
}
