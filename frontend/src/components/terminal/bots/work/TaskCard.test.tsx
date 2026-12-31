import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkTaskDto } from 'michi-shared';
import { TaskCard, type TaskCardProps } from './TaskCard';
import { NOW, decision, fixtureSnapshot } from './workFixtures';

function open(taskId: string, change: (task: WorkTaskDto) => Partial<WorkTaskDto> = () => ({}), over: Partial<TaskCardProps> = {}) {
  const snapshot = fixtureSnapshot();
  const props = { onOpen: vi.fn(), onOpenMade: vi.fn(), onToggleQuestion: vi.fn(), onAnswer: vi.fn(async () => {}), onOpenConversation: vi.fn() };
  render(<TaskCard snapshot={{ ...snapshot, tasks: snapshot.tasks.map((task) => ({ ...task, ...change(task) })) }} taskId={taskId} now={NOW} {...props} {...over} />);
  return { ...props, rows: screen.getAllByRole('button').map((row) => row.textContent) };
}

describe('TaskCard', () => {
  it('shows how far the task is and a line for each step, with the Bot a step was given to', () => {
    const { rows } = open('drafts');
    expect(rows).toEqual([
      'Comment drafts survive a restart2 of 6',
      'Done: Reproduce itDrafts live only in memory',
      'Done: Save drafts on diskWritten on every pause in typing',
      'Working: Show the saved draft, FrontendFitting it above the composer',
      'Working: Move old draftsMoving old drafts, 96',
      'Waiting: Test on Mac and Linux, TesterAfter Show the saved draft',
      'Waiting: Put it togetherAfter Test on Mac and Linux',
    ]);
  });

  it('opens the task, and a step at that step', () => {
    const { onOpen } = open('home');
    fireEvent.click(screen.getByRole('button', { name: /^Home for New Year/ }));
    fireEvent.click(screen.getByRole('button', { name: /Gifts for the family/ }));
    expect(onOpen.mock.calls).toEqual([['home'], ['home', 'gifts']]);
  });

  it('says what a step asks in its row, which asks to open the question and not the task', () => {
    const { onOpen, onToggleQuestion } = open('home');
    const row = screen.getByRole('button', { name: /^Needs you: Flights\s*Which flight home\?/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(onToggleQuestion.mock.calls).toEqual([['d-flight']]);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('has the open question under its row, which then says the step alone', () => {
    open('home', undefined, { openQuestionId: 'd-flight' });
    const row = screen.getByRole('button', { name: /^Needs you: Flights$/ });
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(row.getAttribute('aria-controls')!)!.contains(screen.getByRole('region', { name: 'Which flight home?' }))).toBe(true);
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('shows a question of a deeper step on the step you can see', () => {
    const snapshot = fixtureSnapshot();
    open('home', undefined, { snapshot: {
      ...snapshot,
      tasks: [...snapshot.tasks, { ...snapshot.tasks.find((task) => task.id === 'gifts')!, id: 'wrap', title: 'Wrapping', parentId: 'gifts' }],
      decisions: [...snapshot.decisions, decision('d-wrap', 'travel', 'Paper or cloth?', { taskId: 'wrap' })],
    } });
    expect(screen.getByRole('button', { name: /^Needs you: Gifts for the family\s*Paper or cloth\?/ })).toBeTruthy();
  });

  it('asks in a row of its own when the task has no steps', () => {
    const { rows, onToggleQuestion } = open('ring');
    expect(rows).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Needs you: Notes: darker sidebar, or a white ring?' }));
    expect(onToggleQuestion.mock.calls).toEqual([['d-ring']]);
  });

  it('sends to the conversation that asked only for what is answered there', () => {
    const snapshot = fixtureSnapshot();
    const asked = (source: 'question' | 'approval') => {
      cleanup();
      open('ring', undefined, { openQuestionId: 'd-ring', snapshot: { ...snapshot, decisions: snapshot.decisions.map((one) => (one.id === 'd-ring' ? { ...one, source } : one)) } });
      return screen.queryAllByRole('button', { name: 'Open conversation' }).length;
    };
    expect([asked('question'), asked('approval')]).toEqual([0, 1]);
  });

  it('folds a finished task to one line with its result', () => {
    const { rows } = open('drafts', (task) => (task.id === 'drafts' ? { outcome: 'done', state: 'done', result: 'Drafts are kept now.' } : {}));
    expect(rows).toEqual(['Done: Comment drafts survive a restartDrafts are kept now.']);
  });

  it('names what the task and its steps made: up to three, else two and how many more, which opens the task', () => {
    const made = (ids: string[]) => ids.map((id, i) => ({ id, title: id, botId: 'travel', workspaceId: 'w-michi', nodeId: i ? 'n-home' : 'n-flights', file: null, updatedAt: 1 }));
    const chips = () => within(screen.getByRole('group', { name: 'Artifacts' })).getAllByRole('button').map((one) => one.textContent);
    const other = { ...made(['x'])[0], nodeId: 'n-norway' };
    const { onOpenMade } = open('home', undefined, { snapshot: { ...fixtureSnapshot(), made: [...made(['a', 'b', 'c']), other] } });
    expect(chips()).toEqual(['a', 'b', 'c']);
    fireEvent.click(screen.getByRole('button', { name: 'b' }));
    expect(onOpenMade).toHaveBeenCalledWith('b');
    cleanup();
    const { onOpen } = open('home', undefined, { snapshot: { ...fixtureSnapshot(), made: made(['a', 'b', 'c', 'd']) } });
    expect(chips()).toEqual(['a', 'b', '+2']);
    fireEvent.click(screen.getByRole('button', { name: '2 more artifacts' }));
    expect(onOpen).toHaveBeenCalledWith('home');
  });

  it('says that a task failed when it left no words', () => {
    const { rows } = open('ring', (task) => (task.id === 'ring' ? { outcome: 'failed', state: 'failed' } : {}));
    expect(rows).toEqual(['Didn’t work: One focus ring everywhereDidn’t work']);
  });

  it('says once that a task is stopped, and keeps what its steps came to', () => {
    const { rows } = open('norway', (task) => (task.outcome === null ? { state: 'stopped', wait: null } : {}));
    expect(rows).toEqual(['Norway, next summerStopped', 'Done: RouteBergen, Flåm, Lofoten', 'Done: Best weeksJune 12 to 21', 'Stopped: Huts', 'Stopped: Budget']);
  });
});
