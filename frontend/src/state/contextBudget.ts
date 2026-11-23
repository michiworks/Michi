import { artifactNameKey } from 'michi-shared';
import { backendConnectionIdForNode } from '../config/backendConnections';
import { remoteEntityIdentity, serverEntityId } from '../config/backendIdentity';
import type { ChatNodeState, ArtifactEntry } from './chatTypes';
import { visibleMessageText } from './assistantBlocks';
import { readNodeMentionTokens, replaceNodeMentionTokens } from '../lib/nodeMentionTokens';

export interface NodeMentionScope { workspaceId: string; backendConnectionId: string }

function nodeInScope(node: ChatNodeState, scope: NodeMentionScope): boolean {
    return node.projectId === scope.workspaceId && backendConnectionIdForNode(node.nodeId) === scope.backendConnectionId;
}

/**
 * Extract @mentions from text and resolve them against project artifacts.
 * Returns deduped ArtifactEntry[] (by id). Unresolved mentions are ignored.
 */
export function resolveAtMentions(
    text: string,
    artifacts: ArtifactEntry[],
): ArtifactEntry[] {
    // Allow `.` so filenames like `report.md` are resolvable as `@report.md`.
    const re = /(?:^|\s)@([\p{L}\p{N}_.-]+)/gu;
    const seen = new Set<string>();
    const result: ArtifactEntry[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const name = artifactNameKey(m[1]);
        const entry = artifacts.find(c => artifactNameKey(c.name) === name);
        if (entry && !seen.has(entry.id)) {
            seen.add(entry.id);
            result.push(entry);
        }
    }
    return result;
}

/**
 * Extract @node:nodeId mentions from text and resolve them against a set of nodes.
 * Returns deduped ChatNodeState[] (by nodeId). Unresolved mentions are ignored.
 */
export function resolveAtNodeMentions(
    text: string,
    nodes: Record<string, ChatNodeState>,
    scope?: NodeMentionScope,
): ChatNodeState[] {
    const seen = new Set<string>();
    const result: ChatNodeState[] = [];
    for (const { nodeId, start } of readNodeMentionTokens(text)) {
        if (start > 0 && !/\s/.test(text[start - 1])) continue;
        const node = nodes[nodeId];
        if (node && (!scope || nodeInScope(node, scope)) && !seen.has(nodeId)) {
            seen.add(nodeId);
            result.push(node);
        }
    }
    return result;
}

/**
 * Approximate character threshold below which a referenced node's full
 * transcript is inlined.  Above this, only a summary + tool-call hint is
 * injected so the agent can fetch details on demand.
 *
 * ~2 KB covers a typical 3-4 turn quick Q&A.  Anything bigger usually
 * contains tool output that bloats the prompt without proportional value.
 */
const INLINE_TRANSCRIPT_THRESHOLD = 2048;

/**
 * Build an injection block for a referenced node.
 *
 * Short conversations (≤ INLINE_TRANSCRIPT_THRESHOLD chars) are inlined in
 * full so the agent can use them without a tool call.  Longer conversations
 * are summarised from the branch-overview journal (or the first user message
 * as fallback) with a hint to call `read_node` / `read_node_overview`.
 */
export function buildNodeTranscriptBlock(node: ChatNodeState, scope?: NodeMentionScope): string {
    if (scope && !nodeInScope(node, scope)) return 'Referenced node is unavailable in this workspace.';
    const title = node.title || node.messages.find(m => m.role === 'user')?.text.slice(0, 80) || 'thread';
    const canReadWithTools = scope !== undefined || remoteEntityIdentity(node.nodeId) === null;
    const nodeId = scope ? serverEntityId(node.nodeId, scope.backendConnectionId) : node.nodeId;

    // Build the full transcript — we need it to measure length anyway.
    const transcript = node.messages
        .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${visibleMessageText(m)}`)
        .join('\n\n');
    const fullBlock = `=== Referenced node: ${title} ===\n${transcript}`;

    // Short conversation — inline everything.
    if (fullBlock.length <= INLINE_TRANSCRIPT_THRESHOLD || !canReadWithTools) {
        return fullBlock;
    }

    // Long conversation — compact reference with summary.
    const msgCount = node.messages
        .filter(m => m.role === 'user' || m.role === 'assistant').length;
    const entries = node.branchOverviewEntries ?? [];
    const summary = entries.length > 0
        ? entries.map(e => e.text).join(' ')
        : node.messages.find(m => m.role === 'user')?.text.slice(0, 200) || '(no summary)';

    return [
        `=== Referenced node: ${title} (${nodeId}, ${msgCount} messages) ===`,
        `Summary: ${summary}`,
        `To read the full conversation, use: read_node_overview(${JSON.stringify(nodeId)}) for the journal, or read_node(${JSON.stringify(nodeId)}) for the transcript.`,
    ].join('\n');
}

/**
 * How much of a mentioned saved page's notes rides along with the message
 * (docs/features/unified-pages.md), the same budget as a short conversation's
 * transcript. The page's file never does: the agent reads it with read_page.
 */
export const PAGE_NOTES_INLINE_CHARS = INLINE_TRANSCRIPT_THRESHOLD;

/** What a message that mentions a page says about it: its identity, where it lives, and its notes within the budget. */
export interface PageReference {
    /** Renderer identity; the block names the backend's own id. */
    pageId: string;
    title: string;
    /** pageKindOf: html, markdown, image, file, link or page. */
    kind: string;
    path?: string;
    url?: string;
    aliases?: readonly string[];
    /** A saved page's notes, as text, in order; null when they could not be read (or a native page, which has none). */
    notes: readonly string[] | null;
    /** How many notes the page has, when known without reading them. */
    notesCount?: number;
}

const PAGE_KIND_WORD: Record<string, string> = {
    html: 'HTML page', markdown: 'Markdown document', image: 'Image', file: 'File', link: 'Link', page: 'Page',
};

/**
 * The injection block for one mentioned page: never the file itself, only
 * what finds it (pageId, path or url) and the notes people added, cut at
 * PAGE_NOTES_INLINE_CHARS, with read_page named for the rest.
 */
export function buildPageReferenceBlock(page: PageReference, backendConnectionId: string): string {
    const pageId = serverEntityId(page.pageId, backendConnectionId);
    const lines = [`=== Referenced page: ${page.title} (pageId ${JSON.stringify(pageId)}) ===`];
    const where = page.path ? `Path: ${page.path}` : page.url ? `Link: ${page.url}` : null;
    lines.push([`Kind: ${PAGE_KIND_WORD[page.kind] ?? page.kind}`, where].filter(Boolean).join(' · '));
    if (page.aliases?.length) lines.push(`Also known as: ${page.aliases.map((alias) => `@${alias}`).join(', ')}`);
    if (page.notes && page.notes.length > 0) {
        const all = page.notes.map((note) => `- ${note.replace(/\n+/g, ' ').trim()}`).join('\n');
        const cut = all.length > PAGE_NOTES_INLINE_CHARS;
        lines.push(`Notes (${page.notes.length}):`, cut ? `${all.slice(0, PAGE_NOTES_INLINE_CHARS).trimEnd()}…` : all);
        if (cut) lines.push('The notes go on; read_page has all of them.');
    } else if (page.notes === null && page.notesCount) {
        lines.push(`It has ${page.notesCount} note${page.notesCount === 1 ? '' : 's'}; read_page shows them.`);
    }
    lines.push(`Its content is not included here: call read_page with pageId ${JSON.stringify(pageId)} when you need it.`);
    return lines.join('\n');
}

/**
 * Strip @node:xxx tokens from user text so the raw tokens don't appear
 * in the displayed message or get sent verbatim to kiro.
 */
export function stripNodeMentionTokens(text: string): string {
    return replaceNodeMentionTokens(text, () => '');
}

/**
 * Rewrite @node:<id> tokens to @<title> for display in the user message.
 * Unresolved ids fall back to plain strip so stale tokens don't leak through.
 */
export function rewriteNodeMentionsForDisplay(
    text: string,
    nodes: Record<string, ChatNodeState>,
): string {
    return replaceNodeMentionTokens(text, (id, trailing) => {
        const node = nodes[id];
        if (!node) return '';
        const title = node.title || node.messages.find(m => m.role === 'user')?.text.slice(0, 40) || 'thread';
        return `@${title}${trailing}`;
    });
}
