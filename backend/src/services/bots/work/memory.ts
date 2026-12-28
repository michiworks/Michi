import { WORK_LIMITS, type BotMemory, type BotMemoryLine } from 'michi-shared';
import { getDb } from '../../db';
import { NOT_EXPIRED_SQL } from '../../memory/validity';
import { botRow } from './rows';

const NO_TOPIC = 'Other';
interface Note { id: string; body: string; topic: string | null; said: number; node_id: string; version: number; at: number; used: number }

/**
 * What the notes from a Bot's conversations come to (rule C12): the topics
 * in use now, a few sentences each. However many notes there are, the page
 * stays this long; the rest are named or counted.
 */
export function botMemory(owner: string, botId: string, now = Date.now()): BotMemory {
  botRow(owner, botId);
  const notes = getDb().prepare(`SELECT m.id,m.body,m.topic,(m.origin='explicit' OR m.user_edited_at IS NOT NULL) AS said,
      m.source_node_id AS node_id,m.version,m.updated_at AS at,MAX(m.updated_at,COALESCE(m.last_used_at,0),COALESCE(m.last_confirmed_at,0)) AS used
    FROM general_memories m JOIN nodes n ON n.id=m.source_node_id
    WHERE m.owner_user_id=? AND n.bot_id=? AND m.status='active' AND ${NOT_EXPIRED_SQL} ORDER BY used DESC,m.id`)
    .all(owner, botId, now) as unknown as Note[];
  const topics = new Map<string, Note[]>();
  for (const note of notes) {
    const name = note.topic?.trim() ?? '', topic = topics.get(name);
    if (topic) topic.push(note); else topics.set(name, [note]);
  }
  // What is about nothing in particular comes after what is.
  const all = [...topics].sort(([a], [b]) => Number(a === '') - Number(b === '')).map(([name, of]) => ({ name: name || NO_TOPIC, notes: of }));
  return {
    topics: all.slice(0, WORK_LIMITS.memoryTopics).map(topic => ({
      name: topic.name,
      // The latest ones, what the person said first.
      lines: topic.notes.slice(0, WORK_LIMITS.memoryLines).sort((a, b) => b.said - a.said).map(lineOf),
    })),
    also: all.slice(WORK_LIMITS.memoryTopics).map(topic => topic.name),
    notes: notes.length,
  };
}

const lineOf = (note: Note): BotMemoryLine => ({ id: note.id, text: note.body, said: note.said === 1, nodeId: note.node_id, version: note.version, at: note.at });
