import { setImmediate as yieldToServer } from 'node:timers/promises';
import {
  closesFence, ellipsize, firstSentence, openingFence, parseBranchOverviewEntries, plainText, storedFinalAnswerText,
  type MarkdownFence, type ThreadLinesResponse,
} from 'michi-shared';
import { getDb } from './db';
import { getWorkspace } from './repository/workspaces';

const LINE_CHARACTERS = 200;
/** What is read of one source line: the inline patterns take quadratic time on a very long one. */
const SOURCE_LINE_CHARACTERS = 2000;
/** An opening shorter than this ("No.", "可以。") says nothing by itself: the next sentence comes with it. */
const SHORT_OPENING = 8;
const BLOCK_PREFIX = /^(?:>\s*|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)+/;
const IMAGE = /!\[((?:[^\[\]]|\[[^\[\]]*\])*)\](?:\[[^\[\]]*\]|\((?:[^()]|\([^()]*\))*\))/g;
const TABLE_SEPARATOR = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/;

function inlineText(line: string): string {
  return plainText(line.slice(0, SOURCE_LINE_CHARACTERS).replace(IMAGE, '').replace(BLOCK_PREFIX, '').replace(/^#{1,6}\s+|\s+#+$/g, '')).trim();
}

function sentence(text: string): string | null {
  const flat = text.replace(/\s+/g, ' ').trim();
  const first = firstSentence(flat);
  if (!first) return null;
  const next = first.length < SHORT_OPENING ? firstSentence(flat.slice(first.length)) : null;
  // CJK sentences follow each other without a space.
  const gap = /[。！？]$/.test(first) ? '' : ' ';
  return ellipsize(next ? `${first}${gap}${next}` : first, LINE_CHARACTERS);
}

/** The first prose line of an answer, as plain text. */
export function replyResultLine(answer: string): string | null {
  const lines = answer.split(/\r?\n/);
  let fence: MarkdownFence | null = null;
  let table = false;
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const line = rawLine.trim().replace(BLOCK_PREFIX, '');
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    fence = openingFence(line);
    if (fence) { table = false; continue; }
    if (!line) { table = false; continue; }
    if (/^(?: {4}|\t)/.test(rawLine) || /^\[[^\]]+\]:/.test(line)) continue;
    if (TABLE_SEPARATOR.test(lines[index + 1]?.trim() ?? '')) table = true;
    if (table && line.includes('|')) continue;
    table = false;
    if (/^\|.*\|$/.test(line) || /^(?:[-*_]\s*){3,}$/.test(line) || /^=+$/.test(line)) continue;
    const text = inlineText(line);
    // Standalone headings/bold labels without sentence punctuation introduce the prose below.
    if ((/^#{1,6}\s/.test(line) || /^(?:\*\*.*\*\*|__.*__)$/.test(line) || /:$/.test(text))
      && !/[.!?。！？](?:\s|$)/.test(text)) continue;
    if (/^(?:=+|-+)\s*$/.test(lines[index + 1] ?? '') && !/[.!?。！？](?:\s|$)/.test(text)) continue;
    const result = sentence(text);
    if (result) return result;
  }
  return null;
}

function overviewResultLine(raw: string | null): string | null {
  const newest = parseBranchOverviewEntries(raw).reduce<{ at: number; text: string } | null>(
    (best, entry) => entry.text.trim() && (!best || entry.at >= best.at) ? entry : best, null,
  );
  return newest ? sentence(newest.text.split(/\r?\n/).map(inlineText).join(' ')) : null;
}

interface StoredReply { content: string; blocks: string | null; tool_calls: string | null }

const NODE_SQL = `SELECT branch_overview FROM nodes
  WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND purged_at IS NULL`;
const REPLY_SQL = `SELECT a.content, a.blocks, a.tool_calls
  FROM messages a INDEXED BY idx_messages_node_seq_id
  LEFT JOIN turns t ON t.assistant_message_id = a.id
  WHERE a.node_id = ? AND a.role = 'assistant' AND (t.turn_id IS NULL OR t.status = 'completed')
  ORDER BY a.seq DESC, a.id DESC`;

/**
 * What each conversation last came to: its newest overview entry, else its last completed answer.
 * The answer is the text after the reply's last work (finishedTurn.ts), so its blocks and tool calls
 * are read too: about 2 ms a conversation, a turn of the event loop each.
 */
export async function loadThreadLines(workspaceId: string, nodeIds: readonly string[], userId?: string): Promise<ThreadLinesResponse | null> {
  if (!getWorkspace(workspaceId, userId)) return null;
  const db = getDb();
  const readNode = db.prepare(NODE_SQL);
  const readReplies = db.prepare(REPLY_SQL);
  const lines: Record<string, string> = Object.create(null);
  for (const nodeId of new Set(nodeIds)) {
    const node = readNode.get(nodeId, workspaceId) as { branch_overview: string | null } | undefined;
    if (!node) continue;
    let line = overviewResultLine(node.branch_overview);
    if (!line) {
      // Legacy messages have no turn row. Linked replies count only after successful completion.
      for (const reply of readReplies.iterate(nodeId) as Iterable<StoredReply>) {
        line = replyResultLine(storedFinalAnswerText(reply.content, reply.blocks, reply.tool_calls));
        if (line) break;
      }
      await yieldToServer();
    }
    if (line) lines[nodeId] = line;
  }
  return { lines };
}
