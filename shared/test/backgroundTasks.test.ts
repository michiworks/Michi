import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKGROUND_TASK_LIMITS,
  boundBackgroundTasks,
  parseBackgroundTaskOutput,
  parseBackgroundTasksUpdate,
  parseWorkflowRunSseEnvelope,
  type BackgroundTaskInfo,
} from '../src/index';

const task = (taskId: string, patch: Partial<BackgroundTaskInfo> = {}): BackgroundTaskInfo => ({
  taskId, kind: 'shell', description: taskId, status: 'running', startedAt: 10, ...patch,
});

describe('background tasks', () => {
  it('parses a feed update, dropping malformed and repeated tasks', () => {
    const update = parseBackgroundTasksUpdate({
      snapshot: false,
      nodes: { n1: [task('a'), { ...task('b'), kind: 'agent' }, task('a'), { taskId: 'c', kind: 'monitor', status: 'stopped', description: 'w', endedAt: 5 }] },
    });
    assert.deepEqual(update, { snapshot: false, nodes: { n1: [{ taskId: 'c', kind: 'monitor', status: 'stopped', description: 'w', endedAt: 5 }, task('a')] } });
    assert.equal(parseBackgroundTasksUpdate({ nodes: {} }), null);
    assert.equal(parseWorkflowRunSseEnvelope({ version: 1, event: 'background_tasks', run: null, backgroundTasks: { snapshot: true, nodes: {} }, emittedAt: 1 })?.event, 'background_tasks');
  });

  it('keeps every running task and the latest ended ones within the bound', () => {
    const ended = Array.from({ length: 5 }, (_, index) => task(`e${index}`, { status: 'completed', startedAt: index, endedAt: 100 + index }));
    const kept = boundBackgroundTasks([task('r1', { startedAt: 50 }), ...ended], 3);
    assert.deepEqual(kept.map((entry) => entry.taskId), ['e3', 'e4', 'r1']);
  });

  it('cuts output to its end', () => {
    const output = parseBackgroundTaskOutput({ output: 'x'.repeat(BACKGROUND_TASK_LIMITS.output + 5), totalBytes: 99_999, truncated: false });
    assert.equal(output?.output.length, BACKGROUND_TASK_LIMITS.output);
    assert.equal(output?.truncated, true);
    assert.equal(parseBackgroundTaskOutput({}), null);
  });
});
