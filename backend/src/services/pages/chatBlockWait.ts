import { CHAT_INTERACTIVE_BLOCK_TYPES, CHAT_SENT_BY_MICHI_KEYS, blockSubmissionHostKey, isBlockSubmissionHostId, isChatInteractiveBlockType, isRecord, oneLine } from 'michi-shared';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { getDb } from '../db';

/**
 * Whether a conversation waits on the user's answer to a chat block: a form,
 * poll or choice an agent showed in its reply (show_blocks). Next-step buttons
 * (`actions`) are an offer, not a question (owner 2026-12-24: no Skip, no
 * Needs you): only a reader that would carry on in the user's place holds for them.
 * The user answers one from its card, which stores a submission and sends a
 * message, or skips it, which stores a submission and sends nothing
 * (block_submissions, services/pages/blockSubmissions.ts). The Spaces Home
 * (homeSections.ts), Today's Michi source (companion/sources/michi.ts) and
 * the attention service read it, so a thread whose reply waits on a card is
 * Waiting on you rather than Just done; auto-continue (services/
 * autoContinue.ts) and the Companion's follow-ups (companion/sessionSend.ts)
 * read it so as not to carry the conversation on in the user's place.
 *
 * Replies since the person's last message are checked newest first. The
 * newest reply with an unanswered card waits, even after a background reply
 * without a card. A submission (including Skip) answers only its own card;
 * a message the person wrote answers every earlier card. Automatic messages
 * identified by CHAT_SENT_BY_MICHI_KEYS answer none. A withdrawn block is
 * absent from its reply, so it cannot wait. A card of a turn that did not
 * complete asks only while that reply is the newest (callers read the
 * turn's state with it); a reply after it leaves it behind.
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

/** The newest reply since the person's last message that still asks through chat blocks, else the newest that did. */
export interface ChatBlockAsk {
  /** The reply. */
  messageId: string;
  /** Its turn, and when that turn ended: what a reader of an older reply's card shows and keys it by. */
  turnId: string | null;
  at: number;
  /** Its first block still waiting on the user, buttons only for a reader that asks for `offers`; null once each has its answer or the person wrote after the reply. */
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
export const PERSON_MESSAGE_SQL = `(metadata IS NULL OR NOT json_valid(metadata) OR (${CHAT_SENT_BY_MICHI_KEYS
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

/** The seq of the last message the person wrote in the node, or -1. */
function lastPersonSeqSql(node: string): string {
  return `COALESCE((SELECT seq FROM messages INDEXED BY idx_messages_node_seq_id WHERE node_id=${node}.id
    AND role='user' AND ${PERSON_MESSAGE_SQL} ORDER BY seq DESC LIMIT 1),-1)`;
}

/** Whether chatBlockAsk has a card to read for the node, answered or not: a cheap test for a list of conversations. */
export function conversationShowsCardSql(node: string): string {
  return `EXISTS(SELECT 1 FROM messages c INDEXED BY idx_messages_node_seq_id WHERE c.node_id=${node}.id
    AND c.seq>${lastPersonSeqSql(node)} AND c.role='assistant' AND ${replyShowsCardSql('c')})`;
}

/**
 * What the node asks through chat blocks; null when no reply since the person's
 * last message shows an interactive block, or the node is not the owner's.
 * `offers`: next-step buttons nobody pressed wait too, for auto-continue and
 * the Companion's follow-ups, which must not pick a step for the user.
 */
export function chatBlockAsk(ownerUserId: string, nodeId: string, { offers = false }: { offers?: boolean } = {}): ChatBlockAsk | null {
  const db = getDb();
  const node = db.prepare(`SELECT n.workspace_id,${lastPersonSeqSql('n')} AS last_person FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    WHERE n.id=? AND ${ownerMatchSql()}`).get(nodeId, ...ownerMatchParams(ownerUserId)) as { workspace_id: string; last_person: number } | undefined;
  if (!node || !isBlockSubmissionHostId(nodeId)) return null;
  const replies = db.prepare(`SELECT a.id,a.blocks,t.turn_id,COALESCE(t.completed_at,a.created_at) AS at
    FROM messages a INDEXED BY idx_messages_node_seq_id LEFT JOIN turns t ON t.assistant_message_id=a.id
    WHERE a.node_id=? AND a.seq>? AND a.role='assistant' AND ${replyShowsCardSql('a')}
      AND (t.turn_id IS NULL OR t.status='completed'
        OR NOT EXISTS(SELECT 1 FROM messages later WHERE later.node_id=a.node_id AND later.seq>a.seq AND later.role='assistant'))
    ORDER BY a.seq DESC`)
    .all(nodeId, node.last_person) as Array<{ id: string; blocks: string | null; turn_id: string | null; at: number }>;
  let newest: ChatBlockAsk | null = null;
  for (const reply of replies) {
    if (!isBlockSubmissionHostId(reply.id)) continue;
    const blocks = interactiveBlocks(reply.blocks);
    if (blocks.length === 0) continue;
    const submitted = new Set((db.prepare('SELECT block_id FROM block_submissions WHERE owner_user_id=? AND workspace_id=? AND host_key=?')
      .all(ownerUserId, node.workspace_id, blockSubmissionHostKey({ kind: 'chat', nodeId, messageId: reply.id })) as Array<{ block_id: string }>)
      .map((row) => row.block_id));
    const waiting = blocks.find((block) => !submitted.has(block.blockId) && (offers || block.type !== 'actions')) ?? null;
    const ask = { messageId: reply.id, turnId: reply.turn_id, at: reply.at, waiting };
    if (waiting) return ask;
    newest ??= ask;
  }
  return newest;
}

/** How the Home and Today word it: a poll or choice by its question, as a reply that asks one; a form by its title. */
export function chatBlockWaitSummary(waiting: ChatBlockWaiting): string {
  const title = oneLine(waiting.title, TITLE_MAX);
  if (!title) return 'Waiting for your answer';
  return waiting.type === 'poll' || waiting.type === 'choice' ? `Asked: ${title}` : `Waiting for your answer: ${title}`;
}
