import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BackgroundTaskInfo } from 'michi-shared';
import { ClaudeBackgroundTasks } from '../src/adapters/claude/claudeBackgroundTasks';

function tracker() {
  let clock = 1_000;
  const published: BackgroundTaskInfo[][] = [];
  const tasks = new ClaudeBackgroundTasks((list) => published.push(list), () => clock);
  return { tasks, published, tick: (ms: number) => { clock += ms; } };
}

const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const started = (taskId: string, toolUseId: string, extra: Record<string, unknown> = {}) => ({
  type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: 'local_bash',
  description: 'Full build', is_backgrounded: true, ...extra,
});
const live = (...entries: Array<{ task_id: string; task_type?: string; description?: string; ambient?: boolean }>) => ({
  type: 'system', subtype: 'background_tasks_changed',
  tasks: entries.map((entry) => ({ task_type: 'local_bash', description: '', ...entry })),
});

describe('ClaudeBackgroundTasks', () => {
  it('lists a background shell with its command, then how it ended', () => {
    const { tasks, published, tick } = tracker();
    tasks.observe(toolUse('tu1', 'Bash', { command: 'npm run build', description: 'Full build', run_in_background: true }));
    tasks.observe(started('b1', 'tu1'));
    tasks.observe(live({ task_id: 'b1' }));
    assert.deepEqual(tasks.list(), [{
      taskId: 'b1', kind: 'shell', description: 'Full build', command: 'npm run build', status: 'running', startedAt: 1_000,
    }]);
    tick(5_000);
    tasks.observe(live());
    assert.equal(tasks.list()[0].status, 'completed');
    tasks.observe({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'failed', summary: 'exit code 2', output_file: '/x' });
    assert.deepEqual(tasks.list(), [{
      taskId: 'b1', kind: 'shell', description: 'Full build', command: 'npm run build', status: 'failed',
      startedAt: 1_000, endedAt: 6_000, summary: 'exit code 2',
    }]);
    assert.ok(published.length >= 3);
  });

  it('reads the CLI\'s own order: the live set before task_started, then task_updated and the notification', () => {
    // Recorded from Claude Code 2.1.330 running one background Bash command.
    const { tasks } = tracker();
    tasks.observe(toolUse('toolu_1', 'Bash', { command: 'for i in 1 2 3; do echo tick $i; sleep 2; done', description: 'Probe sleep', run_in_background: true }));
    tasks.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b7paquxoz', run_id: 'r1', task_type: 'local_bash', description: 'Probe sleep' }] });
    tasks.observe({ type: 'system', subtype: 'task_started', task_id: 'b7paquxoz', run_id: 'r1', tool_use_id: 'toolu_1', description: 'Probe sleep', is_backgrounded: true, task_type: 'local_bash' });
    assert.equal(tasks.list()[0].command, 'for i in 1 2 3; do echo tick $i; sleep 2; done');
    tasks.observe({ type: 'system', subtype: 'task_updated', task_id: 'b7paquxoz', run_id: 'r1', patch: { status: 'completed', end_time: 7_000 } });
    tasks.observe({ type: 'system', subtype: 'task_notification', task_id: 'b7paquxoz', tool_use_id: 'toolu_1', status: 'completed', output_file: '/x', summary: 'Background command "Probe sleep" completed (exit code 0)' });
    tasks.observe({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    assert.deepEqual(tasks.list(), [{
      taskId: 'b7paquxoz', kind: 'shell', description: 'Probe sleep', command: 'for i in 1 2 3; do echo tick $i; sleep 2; done',
      status: 'completed', startedAt: 1_000, endedAt: 7_000, summary: 'Background command "Probe sleep" completed (exit code 0)',
    }]);
  });

  it('reads a Monitor started before its live-set entry the same way', () => {
    const { tasks } = tracker();
    tasks.observe(toolUse('tu9', 'Monitor', { command: 'tail -f log', description: 'Watch log' }));
    tasks.observe(live({ task_id: 'm9', description: 'Watch log' }));
    tasks.observe(started('m9', 'tu9', { description: 'Watch log' }));
    assert.deepEqual([tasks.list()[0].kind, tasks.list()[0].command], ['monitor', 'tail -f log']);
  });

  it('tells a Monitor watch from a shell by its spawning tool', () => {
    const { tasks } = tracker();
    tasks.observe(toolUse('tu2', 'Monitor', { command: 'until grep -q DONE log; do sleep 5; done', description: 'Wait for build' }));
    tasks.observe(started('m1', 'tu2', { description: 'Wait for build' }));
    tasks.observe(live({ task_id: 'm1' }));
    assert.equal(tasks.list()[0].kind, 'monitor');
  });

  it('leaves out foreground commands, ambient tasks and other task types', () => {
    const { tasks, published } = tracker();
    tasks.observe(toolUse('tu3', 'Bash', { command: 'ls' }));
    tasks.observe(started('fg', 'tu3', { is_backgrounded: false }));
    tasks.observe(live({ task_id: 'amb', ambient: true }, { task_id: 'agent', task_type: 'local_agent' }));
    assert.deepEqual(tasks.list(), []);
    assert.equal(published.length, 0);
  });

  it('lists a foreground command once it moves to the background', () => {
    const { tasks } = tracker();
    tasks.observe(toolUse('tu4', 'Bash', { command: 'npm test' }));
    tasks.observe(started('fg2', 'tu4', { is_backgrounded: false, description: 'Run tests' }));
    tasks.observe({ type: 'system', subtype: 'task_updated', task_id: 'fg2', patch: { is_backgrounded: true } });
    assert.equal(tasks.list()[0]?.command, 'npm test');
  });

  it('keeps a stop the CLI reported even if the task lingers in the live set', () => {
    const { tasks } = tracker();
    tasks.observe(started('b2', 'none'));
    tasks.observe(live({ task_id: 'b2', description: 'Watch logs' }));
    tasks.observe({ type: 'system', subtype: 'task_updated', task_id: 'b2', patch: { status: 'killed', end_time: 9_000 } });
    tasks.observe(live({ task_id: 'b2' }));
    assert.equal(tasks.list()[0].status, 'stopped');
    assert.equal(tasks.list()[0].endedAt, 9_000);
  });

  it('publishes only changes, and reset forgets the last process', () => {
    const { tasks, published } = tracker();
    tasks.observe(live({ task_id: 'b3', description: 'Build' }));
    tasks.observe(live({ task_id: 'b3', description: 'Build' }));
    assert.equal(published.length, 1);
    tasks.reset();
    assert.deepEqual(tasks.list(), []);
    assert.deepEqual(published.at(-1), []);
  });
});
