import type { PlanEntry } from '../../contract/events';

const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList']);

type Status = PlanEntry['status'];
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const status = (v: unknown): Status => v === 'completed' ? 'completed' : v === 'in_progress' ? 'in_progress' : 'pending';
const text = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v : undefined;

/**
 * The checklist Claude keeps with its todo tools, as a plan. Newer CLIs give a
 * chat TaskCreate/TaskUpdate/TaskList (one task per call); TodoWrite, which
 * sends the whole list, appears with CLAUDE_CODE_ENABLE_TASKS=false or an
 * older CLI. State lives as long as the translator, i.e. one CLI process: a
 * respawn is re-seeded by the next TaskList, and an update to a task not
 * known yet shows nothing rather than a truncated list. The CLI keeps a
 * session's tasks across a resume and numbers on, so a TaskCreate that gets
 * a number above 1 before this process has seen the list shows nothing too.
 */
export function createClaudeTaskPlan() {
  const tasks = new Map<string, { subject: string; status: Status }>();
  const pending = new Map<string, { name: string; input: Record<string, unknown> }>();
  /** This process has the whole list: from TodoWrite or TaskList, or from a TaskCreate that began it (#1). */
  let listKnown = false;
  const entries = (): PlanEntry[] =>
    [...tasks.values()].map((t) => ({ content: t.subject, status: t.status, priority: 'medium' as const }));

  return {
    /** An assistant tool_use whose input is complete. */
    onToolUse(id: string, name: string, input: Record<string, unknown>): void {
      if (id && PLAN_TOOLS.has(name)) pending.set(id, { name, input });
    },
    /** A tool_result; the plan to show now, or undefined when nothing changed. */
    onToolResult(env: Record<string, unknown>, id: string, isError: boolean, resultText: string): PlanEntry[] | undefined {
      const call = pending.get(id);
      if (!call) return undefined;
      pending.delete(id);
      if (isError) return undefined;
      const structured = isRecord(env['tool_use_result']) ? env['tool_use_result'] : {};
      const { name, input } = call;

      if (name === 'TodoWrite') {
        if (!Array.isArray(input['todos'])) return undefined;
        tasks.clear();
        listKnown = true;
        input['todos'].filter(isRecord).forEach((todo, i) => {
          const subject = text(todo['content']);
          if (subject) tasks.set(String(i), { subject, status: status(todo['status']) });
        });
        return entries();
      }
      if (name === 'TaskCreate') {
        const task = isRecord(structured['task']) ? structured['task'] : undefined;
        const taskId = text(task?.['id']) ?? /#(\d+)/.exec(resultText)?.[1];
        const subject = text(input['subject']) ?? text(task?.['subject']);
        if (!taskId || !subject) return undefined;
        if (!listKnown) {
          // Earlier tasks exist that this process never saw: a one-item plan would hide them.
          if (Number(taskId) > 1) return undefined;
          listKnown = true;
        }
        tasks.set(taskId, { subject, status: 'pending' });
        return entries();
      }
      if (name === 'TaskUpdate') {
        const taskId = text(input['taskId']);
        const known = taskId ? tasks.get(taskId) : undefined;
        if (!taskId || !known || structured['success'] === false) return undefined;
        if (input['status'] === 'deleted') tasks.delete(taskId);
        else tasks.set(taskId, {
          subject: text(input['subject']) ?? known.subject,
          status: input['status'] === undefined ? known.status : status(input['status']),
        });
        return entries();
      }
      if (name === 'TaskList') {
        if (!Array.isArray(structured['tasks'])) return undefined;
        tasks.clear();
        listKnown = true;
        for (const t of structured['tasks'].filter(isRecord)) {
          const taskId = text(t['id']);
          const subject = text(t['subject']);
          if (taskId && subject) tasks.set(taskId, { subject, status: status(t['status']) });
        }
        return entries();
      }
      return undefined;
    },
  };
}
