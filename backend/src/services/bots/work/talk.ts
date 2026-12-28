import { clipCodePoints, threadMessageBody, WORK_LIMITS, type WorkTalk, type WorkTask } from 'michi-shared';
import { getDb } from '../../db';

interface AskedRow {
  id: string; caller: string; target: string; asked: string | null; asked_at: number;
  status: string; answer: string | null; answered_at: number | null;
}

/**
 * What the Bots at work in `tasks` (whole trees) said to each other: a part
 * handed over, what the task's own Bot told it later, and ask_bot's question
 * and answer. It is read from where those are kept; nothing is written for it.
 */
export function talkOf(tasks: readonly WorkTask[]): WorkTalk[] {
  const byId = new Map(tasks.map(task => [task.id, task])), byNode = new Map(tasks.flatMap(task => (task.place === 'own' && task.nodeId ? [[task.nodeId, task] as const] : [])));
  const topOf = (task: WorkTask): WorkTask => {
    let at = task;
    for (const seen = new Set<string>(); at.parentId && byId.has(at.parentId) && !seen.has(at.id); at = byId.get(at.parentId)!) seen.add(at.id);
    return at;
  };
  const talk: WorkTalk[] = [];
  const say = (line: Omit<WorkTalk, 'text'>, text: string | null) => {
    if (text?.trim()) talk.push({ ...line, text: clipCodePoints(text.trim(), WORK_LIMITS.detail) });
  };
  for (const task of tasks) {
    const from = task.parentId ? byId.get(task.parentId)?.botId : undefined;
    if (!from || from === task.botId) continue;
    const taskId = topOf(task).id;
    say({ id: `part:${task.id}`, taskId, from, to: task.botId, at: task.createdAt }, task.detail || task.title);
    for (const word of task.words) {
      if (word.by !== 'bot') continue;
      say({ id: word.id, taskId, from, to: task.botId, at: word.at }, word.text);
      if (word.reply) say({ id: `${word.id}:reply`, taskId, from: task.botId, to: null, at: word.at }, word.reply);
    }
  }
  if (byNode.size) {
    const rows = getDb().prepare(`SELECT w.target_turn_id AS id,w.caller_node_id AS caller,b.id AS target,q.content AS asked,w.created_at AS asked_at,
        t.status,a.content AS answer,t.completed_at AS answered_at
      FROM thread_message_wakes w JOIN bots b ON b.main_node_id=w.target_node_id JOIN turns t ON t.turn_id=w.target_turn_id
      LEFT JOIN messages q ON q.id=t.user_message_id LEFT JOIN messages a ON a.id=t.assistant_message_id
      WHERE w.caller_node_id IN (${[...byNode.keys()].map(() => '?').join(',')})`).all(...byNode.keys()) as unknown as AskedRow[];
    for (const row of rows) {
      const task = byNode.get(row.caller)!, taskId = topOf(task).id;
      say({ id: `ask:${row.id}`, taskId, from: task.botId, to: row.target, at: row.asked_at }, row.asked && threadMessageBody(row.asked));
      if (row.status === 'completed') say({ id: `answer:${row.id}`, taskId, from: row.target, to: null, at: row.answered_at ?? row.asked_at }, row.answer);
    }
  }
  return talk.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}
