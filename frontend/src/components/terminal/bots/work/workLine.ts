import type { WorkNow, WorkTaskDto } from 'michi-shared';

/**
 * The few words beside a task or a step: what it came to, what it is at, or
 * who it waits for. One place, so a card, a page and the graph say the same.
 */
export function workLine(task: WorkTaskDto, { tasks, now, at }: {
  tasks: ReadonlyMap<string, WorkTaskDto>;
  /** Its last action, while it works. */
  now?: WorkNow | null;
  /** The clock, for "asks again". */
  at: number;
}): string {
  switch (task.state) {
    case 'done':
    case 'failed': return task.result ?? '';
    case 'dropped': return task.why ?? '';
    case 'stopped': return 'Stopped';
    case 'needs_you': return 'Needs you';
    case 'working': {
      const doing = now ? `${now.text}${now.n > 1 ? `, ${now.n}` : ''}` : '';
      return task.why && !doing ? `Again: ${task.why}` : doing;
    }
    case 'waiting': {
      const wait = task.wait;
      if (wait?.on === 'outside') return `Waiting for ${wait.who}${wait.checkAt ? `, asks again ${dayWord(wait.checkAt, at)}` : ''}`;
      if (task.why) return `Again: ${task.why}`;
      if (wait?.on !== 'task') return '';
      const names = wait.taskIds.filter((id) => tasks.get(id)?.parentId !== task.id).map((id) => tasks.get(id)?.title).filter(Boolean);
      return names.length ? `After ${names[0]}` : '';
    }
  }
}

const startOfDay = (at: number) => { const day = new Date(at); day.setHours(0, 0, 0, 0); return day.getTime(); };

/** "today", "tomorrow", "yesterday", then a date: for what is due and what is asked again. `weekday`: where there is little room, "Mon". */
export function dayWord(at: number, now: number, weekday: 'long' | 'short' = 'long'): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return new Date(at).toLocaleDateString('en-US', days > 1 && days < 7 ? { weekday } : { month: 'short', day: 'numeric' });
}
