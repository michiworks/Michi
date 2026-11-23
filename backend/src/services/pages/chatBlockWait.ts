import { CHAT_INTERACTIVE_BLOCK_TYPES, CHAT_SENT_BY_MICHI_KEYS, blockSubmissionHostKey, isBlockSubmissionHostId, isChatInteractiveBlockType, isRecord, oneLine } from 'michi-shared';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { getDb } from '../db';

/**
 * Whether a conversation waits on the user's answer to a chat block: a form,
 * poll, choice or set of buttons an agent showed in its reply (show_blocks).
 * The user answers one from its card, which stores a submission and sends a
 * message, or skips it, which stores a submission and sends nothing
 * (block_submissions, services/pages/blockSubmissions.ts). The Spaces Home
 * (homeSections.ts), Today's Michi source (companion/sources/michi.ts) and
 * the attention service read it, so a thread whose reply waits on a card is
 * Waiting on you rather than Just done; auto-continue (services/
 * autoContinue.ts) and the Companion's follow-ups (companion/sessionSend.ts)
 * read it so as not to carry the conversation on in the user's place.
 *
 * Only the conversation's latest reply counts. One of its interactive blocks
 * waits while it has no submission, whatever the signature (an answer or a
 * skip), and no message the person wrote comes after the reply: one they
 * wrote in the chat answers it there (the card then reads Answered in chat).
 * A user message Michi sent (isPersonChatMessage: an automatic continuation,
 * a follow-up, another thread's message or reply, a scheduled run's input)
 * answers nothing; a window's card reads the same rule
 * (chatBlocks/chatBlockFollowUps.ts). The agent's reply to that message is
 * the latest reply once it exists, so the card stops waiting here while its
 * window still takes the answer. A block without an id, or a reply whose
 * ids cannot name a submission host, has nowhere to keep a submission and
 * is not counted.
 * The read is the owner's: the node's workspace must be theirs, and only
 * their submissions in the node's workspace count. Callers leave out
 * conversations that cannot be answered (archived, trashed, maintenance).
 *
 * A stored answer counts as answered here even when no message carried it
 * to the thread, which the card itself shows as "Couldn’t send. Your answer
 * is saved." with Send again (its send-failed phase, frontend
 * chatBlocks/useChatBlockAnswer.ts). The backend cannot tell such an answer
 * from one on its way: a card answered while its turn still runs waits in
 * its window's queue until the turn ends, and another window may be sending
 * it. Read as waiting, both would call the user back to a card they
 * answered. The user stored it from that card, so the card is where its
 * failed send shows.
 *
 * Callers stop reading a card as waiting after CHAT_BLOCK_WAIT_MAX_AGE_MS.
 */

/**
 * How long a card nobody answered waits on the user. Older, it is
 * abandoned: Today drops a conversation that has waited this long
 * (MICHI_ABANDONED_AFTER_MS, companion/sources/michi.ts, is this), and the
 * Spaces Home and the attention service let the card go at the same age.
 */
export const CHAT_BLOCK_WAIT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

const TITLE_MAX = 160;

/** A chat block of a reply that waits on the user. */
export interface ChatBlockWaiting {
  blockId: string;
  type: string;
  /** A form's title, a poll's or choice's question, else the title of its set; '' when there is none. */
  title: string;
}

/** What a conversation's latest reply asks through chat blocks. */
export interface ChatBlockAsk {
  /** The reply. */
  messageId: string;
  /** Its first interactive block still waiting on the user; null once each has its answer or the person wrote after the reply. */
  waiting: ChatBlockWaiting | null;
}

/**
 * GLOB: `"type":"` and a card type's first three letters, a class per letter
 * (`[fpca][ohc][rlot]`). Every card type matches it, and no other type a
 * reply shows does (chatBlockWait.test.ts reads the catalog), in one scan:
 * over 600 replies of 33 KB of stats it took 31 ms, a pattern per type 85.
 */
const CARD_TYPE_GLOB = `*"type":"${[0, 1, 2].map((at) => `[${[...new Set(CHAT_INTERACTIVE_BLOCK_TYPES.map((type) => type[at]))].join('')}]`).join('')}*`;

/**
 * SQL: the stored reply `alias` (a messages row) shows a card, a chat block
 * that asks (CHAT_INTERACTIVE_BLOCK_TYPES, whose answer comes back as the
 * user's next message), 0 or 1. A cheap test of the raw JSON for
 * narrowing candidates before chatBlockAsk parses one: each set is stored as
 * `{"id":…,"kind":"blocks","blocks":[{…,"type":"form",…}]}`, so a reply that
 * only shows figures (a stat, a chart) is neither a candidate nor parsed. It
 * may say 1 for a reply that asks nothing (the same letters in a tool call's
 * input), never 0 for one that asks. GLOB, not instr, which scans about
 * twice as slowly: over the 1,343 latest replies of a real data.db (18 MB of
 * blocks) GLOB took 24 ms, instr 52 ms. The type test scans only the replies
 * that show a set.
 */
export function replyShowsCardSql(alias: string): string {
  const blocks = `COALESCE(${alias}.blocks,'')`;
  return `(${blocks} GLOB '*"kind":"blocks"*' AND ${blocks} GLOB '${CARD_TYPE_GLOB}')`;
}

/**
 * SQL on a messages row: a message the person wrote (isPersonChatMessage),
 * by its stored metadata. Metadata that is not JSON reads as theirs, as a
 * window, which maps nothing from it, reads it.
 */
const PERSON_MESSAGE_SQL = `(metadata IS NULL OR NOT json_valid(metadata) OR (${CHAT_SENT_BY_MICHI_KEYS
  .map((key) => `json_extract(metadata,'$.${key}') IS NULL`).join(' AND ')}))`;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** The interactive blocks a stored reply shows (messages.blocks), in the order it shows them. */
function interactiveBlocks(json: string | null): ChatBlockWaiting[] {
  if (!json) return [];
  let stored: unknown;
  try { stored = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(stored)) return [];
  const found: ChatBlockWaiting[] = [];
  for (const entry of stored) {
    if (!isRecord(entry) || entry.kind !== 'blocks' || !Array.isArray(entry.blocks)) continue;
    for (const block of entry.blocks) {
      if (!isRecord(block) || typeof block.type !== 'string' || !isChatInteractiveBlockType(block.type)) continue;
      if (typeof block.id !== 'string' || !block.id) continue;
      found.push({ blockId: block.id, type: block.type, title: text(block.title) || text(block.question) || text(entry.title) });
    }
  }
  return found;
}

/** What the node's latest reply asks through chat blocks; null when it shows no interactive block, or the node is not the owner's. */
export function chatBlockAsk(ownerUserId: string, nodeId: string): ChatBlockAsk | null {
  const db = getDb();
  const reply = db.prepare(`SELECT a.id,a.seq,a.blocks,n.workspace_id FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
      JOIN messages a ON a.node_id=n.id AND a.role='assistant'
    WHERE n.id=? AND ${ownerMatchSql()} ORDER BY a.seq DESC LIMIT 1`)
    .get(nodeId, ...ownerMatchParams(ownerUserId)) as { id: string; seq: number; blocks: string | null; workspace_id: string } | undefined;
  if (!reply || !isBlockSubmissionHostId(nodeId) || !isBlockSubmissionHostId(reply.id)) return null;
  const blocks = interactiveBlocks(reply.blocks);
  if (blocks.length === 0) return null;
  if (db.prepare(`SELECT 1 FROM messages WHERE node_id=? AND role='user' AND seq>? AND ${PERSON_MESSAGE_SQL} LIMIT 1`).get(nodeId, reply.seq)) {
    return { messageId: reply.id, waiting: null };
  }
  const submitted = new Set((db.prepare('SELECT block_id FROM block_submissions WHERE owner_user_id=? AND workspace_id=? AND host_key=?')
    .all(ownerUserId, reply.workspace_id, blockSubmissionHostKey({ kind: 'chat', nodeId, messageId: reply.id })) as Array<{ block_id: string }>)
    .map((row) => row.block_id));
  return { messageId: reply.id, waiting: blocks.find((block) => !submitted.has(block.blockId)) ?? null };
}

/** How the Home and Today word it: a poll or choice by its question, as a reply that asks one; a form or buttons by their title. */
export function chatBlockWaitSummary(waiting: ChatBlockWaiting): string {
  const title = oneLine(waiting.title, TITLE_MAX);
  if (!title) return 'Waiting for your answer';
  return waiting.type === 'poll' || waiting.type === 'choice' ? `Asked: ${title}` : `Waiting for your answer: ${title}`;
}
