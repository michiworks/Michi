import { randomUUID } from 'node:crypto';
import { WORK_LIMITS, clipCodePoints, type WorkTaskDto } from 'michi-shared';
import { getDb, runInTransaction } from '../../db';
import { BotError } from '../contract';
import type { WorkSuggestions } from './contract';
import { botRow, publishWork, requireTask, tasksOf, text, wholeTree } from './rows';
import { suggestionRows, type SuggestionRow } from './suggestionRows';
import { workTasks } from './tasks';
import { oweWork } from './wakes';

/** The same words, whatever their case, spaces and stops. */
const key = (title: string): string => title.toLocaleLowerCase().replace(/[\s\p{P}]+/gu, '');

function rowOf(owner: string, id: string): SuggestionRow {
  const row = suggestionRows(owner).find(one => one.id === id);
  if (!row) throw new BotError('not_found', 'This suggestion is gone');
  return row;
}
function settle(owner: string, id: string, status: SuggestionRow['status']): void {
  getDb().prepare('UPDATE work_suggestions SET status=?,settled_at=? WHERE id=? AND owner_user_id=?')
    .run(status, status === 'open' ? null : Date.now(), id, owner);
  publishWork(owner);
}

export const workSuggestions: WorkSuggestions = {
  add(owner, input) {
    runInTransaction(() => {
      botRow(owner, input.botId);
      text(input.title, 'title', WORK_LIMITS.title, true); text(input.why, 'why', WORK_LIMITS.suggestionWhy, true);
      text(input.detail, 'detail', WORK_LIMITS.detail, true);
      const now = Date.now(), until = input.until ?? now + WORK_LIMITS.suggestionWindowMs;
      if (until <= now) throw new BotError('invalid', 'until has passed already');
      getDb().prepare("DELETE FROM work_suggestions WHERE owner_user_id=? AND status='open' AND until_at<=?").run(owner, now);
      const tasks = tasksOf(owner), same = key(input.title);
      const taskId = 'taskId' in input.from ? wholeTree(tasks, requireTask(owner, input.from.taskId, tasks).id)[0]!.id : null;
      const mine = suggestionRows(owner).filter(row => row.botId === input.botId);
      const known = mine.find(row => row.status !== 'started' && key(row.title) === same);
      if (known?.status === 'open') return;
      if (known) throw new BotError('conflict', 'The user said no to this one. Do not suggest it again.');
      if (tasks.some(task => task.outcome === null && key(task.title) === same)) throw new BotError('conflict', 'There is a task for this already.');
      // One whose task did not get done is never shown.
      const waiting = mine.filter(row => row.status === 'open' && row.outcome !== 'failed' && row.outcome !== 'dropped');
      if (waiting.length >= WORK_LIMITS.suggestions) throw new BotError('conflict', `${WORK_LIMITS.suggestions} of your suggestions are still waiting. Suggest nothing more.`);
      getDb().prepare(`INSERT INTO work_suggestions(id,owner_user_id,bot_id,workspace_id,task_id,routine_id,title,why,detail,node_id,turn_id,until_at,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(`g-${randomUUID().slice(0, 8)}`, owner, input.botId, input.workspaceId, taskId,
        'routineId' in input.from ? input.from.routineId : null, input.title, input.why, input.detail, input.turn.nodeId, input.turn.turnId, until, now);
      publishWork(owner);
    });
  },
  refused(owner, botId) {
    return suggestionRows(owner).filter(row => row.botId === botId && row.status === 'dismissed')
      .slice(0, WORK_LIMITS.suggestionsRefused).map(row => row.title);
  },
  async start(owner, id) {
    const row = rowOf(owner, id);
    if (row.status === 'dismissed' || (row.status === 'open' && row.until <= Date.now())) throw new BotError('conflict', 'This suggestion is no longer open');
    const task = await workTasks.open(owner, {
      botId: row.botId, title: row.title, detail: row.detail, workspaceId: row.workspaceId, routineId: row.routineId, operationId: `suggestion:${id}`,
    });
    if (row.status === 'started') return task;
    settle(owner, id, 'started');
    oweWork(owner, task.id, { from: { nodeId: row.nodeId, turnId: row.turnId } });
    return workTasks.get(owner, task.id)!;
  },
  dismiss(owner, id, dismissed) {
    const row = rowOf(owner, id);
    if (row.status === 'started') throw new BotError('conflict', 'This suggestion was started');
    if ((row.status === 'dismissed') !== dismissed) settle(owner, id, dismissed ? 'dismissed' : 'open');
  },
};

/** A task its person typed into the list: named by its first line, and its Bot starts on it. */
export async function openInWords(owner: string, botId: string, words: string): Promise<WorkTaskDto> {
  const detail = words.trim(), first = detail.split('\n')[0]!.replace(/\s+/g, ' ').trim();
  const title = first.length <= WORK_LIMITS.title ? first : `${clipCodePoints(first, WORK_LIMITS.title - 1).trimEnd()}…`;
  const task = await workTasks.open(owner, { botId, title, detail, operationId: `typed:${randomUUID()}` });
  oweWork(owner, task.id);
  return workTasks.get(owner, task.id)!;
}
