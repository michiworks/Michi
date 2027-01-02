import { CONTINUATION_LOOKBACK, clipCodePoints, continuedTurnId, taskMap, topTask, WORK_LIMITS, type DurableMessageMetadata, type WorkAttachment, type WorkTask } from 'michi-shared';
import { getDb } from '../../db';

/** User messages nobody typed. */
const SYNTHETIC = ['scheduledJobId', 'threadMessage', 'companionSend', 'autoContinue', 'agentRunWake', 'crWake', 'botWake', 'redoes', 'startedFrom'];
export const isTyped = (metadata: object | null | undefined): boolean =>
  !SYNTHETIC.some(key => (metadata as Record<string, unknown> | null | undefined)?.[key] != null);

/** What they said later is kept to the last ones; the message it came from always stays. The goal is rewritten only when it changes, so nothing else repeats an older one. */
const LATER = 20;

export interface Asked { text: string; at: number; attachments: WorkAttachment[] }

interface TurnRow { turn_id: string; user_message_id: string | null; started_at: number }
interface MessageRow { content: string; created_at: number; metadata: string | null }
const metadataOf = (row: MessageRow | undefined): DurableMessageMetadata | null => row?.metadata ? JSON.parse(row.metadata) as DurableMessageMetadata : null;

/** A turn's reply, as `from` names it. */
export function replyOf(nodeId: string, turnId: string): WorkTask['from'] {
  const row = getDb().prepare('SELECT assistant_message_id AS messageId FROM turns WHERE turn_id=? AND node_id=?').get(turnId, nodeId) as { messageId: string } | undefined;
  return row ? { nodeId, messageId: row.messageId } : null;
}

/**
 * What the person typed into the turn that opened a task or passed something
 * on to it, until it did: the turn's own message and what was steered into it.
 * Empty when nobody typed it: a routine's run, another Bot's question, a
 * suggestion.
 */
export function typedBehind(from: WorkTask['from'] | undefined, until: number): Asked[] {
  if (!from) return [];
  const { nodeId, messageId } = from, db = getDb();
  const message = (id: string | null) => id ? db.prepare('SELECT content,created_at,metadata FROM messages WHERE id=? AND node_id=?').get(id, nodeId) as unknown as MessageRow | undefined : undefined;
  const opened = db.prepare('SELECT turn_id,user_message_id,started_at FROM turns WHERE assistant_message_id=? AND node_id=?').get(messageId, nodeId) as unknown as TurnRow | undefined;
  let turn = opened, said = message(turn?.user_message_id ?? null);
  // A turn Michi carried on by itself was asked for by the one it continued.
  for (let back = 0; turn && back < CONTINUATION_LOOKBACK; back++) {
    const before = continuedTurnId(metadataOf(said));
    if (!before) break;
    turn = db.prepare('SELECT turn_id,user_message_id,started_at FROM turns WHERE turn_id=? AND node_id=?').get(before, nodeId) as unknown as TurnRow | undefined;
    said = message(turn?.user_message_id ?? null);
  }
  if (!turn) return [];
  const steered = db.prepare(`SELECT content,created_at,metadata FROM messages WHERE node_id=? AND role='user' AND created_at>=? AND created_at<=?
    AND json_extract(metadata,'$.steered')=1 ORDER BY created_at,seq`).all(nodeId, turn.started_at, until) as unknown as MessageRow[];
  return [...(said ? [said] : []), ...steered].flatMap(row => {
    const metadata = metadataOf(row), attachments = metadata?.attachments ?? [];
    return isTyped(metadata) && (row.content.trim() || attachments.length)
      ? [{ text: row.content, at: row.created_at, attachments: attachments.map(({ name, absPath }) => ({ name, absPath })) }] : [];
  });
}

/**
 * The person's own words behind a task, oldest first, as lines for its turn:
 * `detail` is a Bot's rewording and may have dropped a limit they set. A part
 * has those of the whole. `except`: words this turn has in front of it anyway.
 */
export function askedLines(tree: readonly WorkTask[], taskId: string, except: ReadonlySet<string>): string[] {
  const byId = taskMap(tree), top = topTask(byId, taskId);
  if (!top) return [];
  const path = new Set<string>();
  for (let at = byId.get(taskId); at && !path.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) path.add(at.id);
  const later = tree.filter(task => path.has(task.id) || (task.place === 'inline' && task.parentId !== null && path.has(task.parentId)))
    // A comment on a page is about one place in it, and is settled there.
    .flatMap(task => task.words).filter(word => !word.on).sort((a, b) => a.at - b.at)
    .flatMap((word): Asked[] => word.by === 'bot' ? typedBehind(word.from, word.at)
      : except.has(word.id) ? [] : [{ text: word.text, at: word.at, attachments: word.attachments ?? [] }]);
  const opening = typedBehind(top.from, top.createdAt), known = new Set(opening.map(asked => `${asked.at} ${asked.text}`));
  // One message can open a task and be passed on to it, or be passed on twice.
  const said = [...opening, ...later.filter(({ at, text }) => !known.has(`${at} ${text}`) && known.add(`${at} ${text}`)).slice(-LATER)];
  if (!said.length) return [];
  return [
    'What the user said about it, in their own words, oldest first. The task above is a rewording: keep to every limit they set, also one it leaves out, unless they changed it later. A message may also ask for things that are not this task; leave those.',
    ...said.map(({ text, attachments }) => {
      const whole = text.trim(), kept = clipCodePoints(whole, WORK_LIMITS.detail);
      return `- ${[JSON.stringify(kept), ...(kept === whole ? [] : ['(cut here)']), ...attachments.map(file => `[file ${JSON.stringify(file.name)}: ${file.absPath}]`)].join(' ')}`;
    }),
    ...(opening.length ? [`The conversation it was asked for in is ${top.from!.nodeId}: read it with read_node when these are not enough.`] : []),
  ];
}
