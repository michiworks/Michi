import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BotRoutineCard, routineForCard, runsLine, type BotRunOutcome } from './BotRoutineCard';
import { NOW } from './workFixtures';

const runs = (...outcomes: BotRunOutcome[]) => outcomes.map((outcome, i) => ({ id: `${i}`, at: NOW + i * 86_400_000, outcome }));

it('moves along the runs with the arrows and says what each was', () => {
  render(<BotRoutineCard routine={{ id: 'r', name: 'Fares', schedule: 'Every morning, 8:00', on: true, runs: runs('quiet', 'spoke', 'missed') }} onToggle={vi.fn()} onRun={vi.fn()} onOpen={vi.fn()} />);
  expect(screen.getByText('2 runs, spoke once, missed once')).toBeTruthy();
  const cells = screen.getAllByRole('button', { name: /^Dec \d+: / });
  expect(cells.map((cell) => cell.tabIndex)).toEqual([-1, -1, 0]);
  act(() => cells[2].focus());
  fireEvent.keyDown(cells[2], { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(cells[1]);
  expect(screen.getByText('Dec 24: Spoke', { selector: '.bot-routine__line' })).toBeTruthy();
});

it('draws a routine’s runs oldest first, whatever card they are on', () => {
  const card = routineForCard({ jobId: 'r', name: 'Tests', schedule: 'Weekdays at 09:00', enabled: true, nextRunAt: null,
    runs: [{ at: 4, outcome: 'running' }, { at: 3, outcome: 'spoke' }, { at: 2, outcome: 'nothing' }, { at: 1, outcome: 'failed' }] });
  expect(card.runs.map((run) => run.outcome)).toEqual(['missed', 'quiet', 'spoke']);
  expect(card.running).toBe(true);
});

it('runsLine', () => {
  expect(runsLine([])).toBe('No runs yet');
  expect(runsLine(runs('quiet'))).toBe('1 run, nothing new');
  expect(runsLine(runs('spoke', 'recovered', 'spoke', 'spoke'))).toBe('4 runs, spoke 3 times');
});
