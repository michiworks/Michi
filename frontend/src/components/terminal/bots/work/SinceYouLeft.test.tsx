import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotsSnapshot } from 'michi-shared';
import { SEEN_AFTER_MS, SinceYouLeft } from './SinceYouLeft';
import { NOW, fixtureSnapshot } from './workFixtures';

let report: (entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>) => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report) { report = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function open(botId: string, snapshot: BotsSnapshot = fixtureSnapshot()) {
  const calls = { onOpenTask: vi.fn(), onChange: vi.fn(), onSeen: vi.fn() };
  const at = (next: BotsSnapshot) => <SinceYouLeft snapshot={next} botId={botId} now={NOW} {...calls} />;
  const view = render(at(snapshot));
  return { ...calls, ...view, update: (next: BotsSnapshot) => view.rerender(at(next)) };
}
const show = (on: boolean) => act(() => {
  report([...document.querySelectorAll('[data-news]')].map((target) => ({ target, isIntersecting: on, intersectionRatio: on ? 1 : 0 })));
});
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const seen = (snapshot: BotsSnapshot): BotsSnapshot => ({
  ...snapshot,
  tasks: snapshot.tasks.map((task) => ({ ...task, seenAt: NOW })),
  decisions: snapshot.decisions.map((decision) => ({ ...decision, seenAt: NOW })),
});

describe('SinceYouLeft', () => {
  it('says what ended, what it came to and when, and what did not work', () => {
    const snapshot = fixtureSnapshot();
    const failed = { ...snapshot.tasks.find((task) => task.id === 'norway')!, outcome: 'failed' as const, state: 'failed' as const, closedAt: NOW - 8 * 3_600_000 };
    const { onOpenTask } = open('travel', { ...snapshot, tasks: snapshot.tasks.map((task) => (task.id === 'norway' ? failed : task)) });
    expect(screen.getAllByRole('button').map((row) => row.textContent)).toEqual([
      'Done: Renew the passports7h agoBoth are ready to collect from Monday.',
      'Didn’t work: Norway, next summer8h agoDidn’t work',
    ]);
    fireEvent.click(screen.getByRole('button', { name: /passports/ }));
    expect(onOpenTask).toHaveBeenCalledWith('passports');
  });

  it('is not there without news', () => {
    expect(open('tester').container.innerHTML).toBe('');
  });

  it('opens the other options in place, and the one taken goes back by its own number', () => {
    const snapshot = fixtureSnapshot();
    const { onChange } = open('builder', { ...snapshot, decisions: snapshot.decisions.map((one) => (one.id === 'd-steps' ? { ...one, answer: 'One step', pick: 0 } : one)) });
    expect(screen.getByText('Picked for you: One step')).toBeTruthy();
    const change = screen.getByRole('button', { name: /^Change/ });
    fireEvent.click(change);
    expect(screen.queryByRole('button', { name: 'One step' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Two steps' }));
    expect(onChange.mock.calls).toEqual([['d-steps', 1]]);
    expect(screen.queryByRole('button', { name: 'Two steps' })).toBeNull();
    expect(document.activeElement).toBe(change);
  });

  it('reports a row once, after it has stayed on screen for a moment', () => {
    const { onSeen, update } = open('travel');
    show(true);
    pass(SEEN_AFTER_MS - 1);
    show(false);
    pass(SEEN_AFTER_MS * 2);
    expect(onSeen).not.toHaveBeenCalled();
    show(true);
    pass(SEEN_AFTER_MS);
    expect(onSeen.mock.calls).toEqual([[{ taskIds: ['passports'], decisionIds: [] }]]);
    show(false);
    show(true);
    update(seen(fixtureSnapshot()));
    pass(SEEN_AFTER_MS * 2);
    expect(onSeen).toHaveBeenCalledTimes(1);
  });

  it('stays under the reader once seen, and is gone the next time', () => {
    const { update, unmount } = open('travel');
    update(seen(fixtureSnapshot()));
    expect(screen.getByText('Renew the passports')).toBeTruthy();
    unmount();
    expect(open('travel', seen(fixtureSnapshot())).container.innerHTML).toBe('');
  });

  it('says who picked once the user took another option', () => {
    const { update } = open('builder');
    const snapshot = fixtureSnapshot();
    update({ ...snapshot, decisions: snapshot.decisions.map((one) => (one.id === 'd-steps' ? { ...one, answer: 'One step', answeredBy: 'user' } : one)) });
    expect(screen.getByText('You picked: One step')).toBeTruthy();
  });
});
