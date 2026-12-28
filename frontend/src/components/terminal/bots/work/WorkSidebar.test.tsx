import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotsSnapshot } from 'michi-shared';
import { PrefsProvider } from '../../../../state/prefs';
import { WorkSidebar, type WorkSidebarProps } from './WorkSidebar';
import { NOW, bot, fixtureSnapshot, task } from './workFixtures';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function open(snapshot: BotsSnapshot = fixtureSnapshot(), props: Partial<WorkSidebarProps> = {}) {
  const calls = { onOpenDecision: vi.fn(), onOpenBot: vi.fn(), onNewBot: vi.fn() };
  const view = render(<PrefsProvider><WorkSidebar snapshot={snapshot} now={NOW} {...calls} {...props} /></PrefsProvider>);
  return { ...calls, ...view };
}
const asks = () => within(screen.getByRole('region', { name: /^Needs you/ })).getAllByRole('button').filter((row) => row.classList.contains('work-ask'));
const botRows = () => within(screen.getByRole('region', { name: 'Bots' })).getAllByRole('button').filter((row) => row.classList.contains('bot-row'));
const described = (row: HTMLElement) => (row.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').filter(Boolean).join(', ');
const eye = () => screen.getByRole('button', { name: 'Show only Needs you' });

describe('Needs you', () => {
  it('lists what is due first with its task and its day, and marks only what is due by today', () => {
    const { container } = open();
    expect(asks().map((row) => row.getAttribute('aria-label'))).toEqual([
      'Which flight home?, Travel, Home for New Year, due today',
      'Pay Yuki a ¥8,000 deposit?, Travel, Home for New Year, due tomorrow',
      'Notes: darker sidebar, or a white ring?, Frontend, One focus ring everywhere',
    ]);
    expect([...container.querySelectorAll('[data-pressing]')].map((due) => due.textContent)).toEqual(['today']);
  });

  it('opens a question by click and by key, and marks the open one', () => {
    const { onOpenDecision } = open(undefined, { current: { kind: 'decision', id: 'd-sitter' } });
    fireEvent.click(asks()[0]);
    fireEvent.keyDown(asks()[2], { key: 'Enter' });
    expect(onOpenDecision.mock.calls.map(([decision]) => decision.id)).toEqual(['d-flight', 'd-ring']);
    expect(asks().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null]);
  });

  it('goes with its heading when nothing waits, and leaves the Bots though the eye was on', () => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ botsNeedsYouOnly: true }));
    open({ ...fixtureSnapshot(), decisions: [] });
    expect(screen.queryByText(/needs you/i)).toBeNull();
    expect(screen.getByRole('region', { name: 'Bots' })).toBeTruthy();
  });

  it('puts away the questions of a stopped task', () => {
    const snapshot = fixtureSnapshot();
    open({ ...snapshot, tasks: snapshot.tasks.map((task) => (task.id === 'flights' ? { ...task, state: 'stopped' } : task)) });
    expect(screen.queryByText('Which flight home?')).toBeNull();
  });
});

describe('the eye', () => {
  it('keeps only Needs you and says so, remembers it, and brings all back', () => {
    const first = open();
    fireEvent.click(eye());
    expect(eye().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Only needs you')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
    fireEvent(window, new Event('beforeunload'));
    first.unmount();
    open();
    expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
    fireEvent.click(eye());
    expect(screen.getByRole('region', { name: 'Bots' })).toBeTruthy();
    expect(screen.queryByText('Only needs you')).toBeNull();
  });
});

describe('Bots', () => {
  it('lists the Bots alone: their tasks are in their own list', () => {
    const { onOpenBot } = open({ ...fixtureSnapshot(), made: [{ id: 'plan', botId: 'travel', title: 'Norway plan', workspaceId: 'w-michi', nodeId: 'n-norway', file: null, updatedAt: NOW }] });
    const rows = botRows();
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Travel', 'Builder', 'Frontend', 'Tester']);
    expect(screen.queryByText('Norway plan')).toBeNull();
    expect(screen.queryByText('Comment drafts survive a restart')).toBeNull();
    fireEvent.click(rows[1]);
    expect(onOpenBot).toHaveBeenCalledWith('builder');
  });

  it('leaves out an archived Bot', () => {
    const snapshot = fixtureSnapshot();
    open({ ...snapshot, bots: snapshot.bots.map((bot) => (bot.id === 'tester' ? { ...bot, archivedAt: NOW } : bot)) });
    expect(screen.queryByText('Tester')).toBeNull();
  });

  it('describes each with one line, and when', () => {
    open();
    expect(botRows().map(described)).toEqual([
      'Waiting for you, 1h', 'Moving old drafts', 'Waiting for you, 1h', 'Tries every change before it ships.',
    ]);
  });

  it('says of one with news what is still open with it', () => {
    const snapshot = fixtureSnapshot();
    open({ ...snapshot, decisions: [], tasks: snapshot.tasks.map((one) => (one.state === 'needs_you' ? { ...one, state: 'working' as const, wait: null } : one)) });
    expect(described(botRows()[0])).toBe('Done: Both are ready to collect from Monday., Working, 7h');
  });

  it('keeps the words of one that works for five seconds, however fast it acts, and a new state shows at once', () => {
    vi.useFakeTimers();
    const doing = (text: string) => { const snapshot = fixtureSnapshot(); return { ...snapshot, now: { move: { text, n: 1, at: NOW } } }; };
    const props = { now: NOW, onOpenDecision: vi.fn(), onOpenBot: vi.fn(), onNewBot: vi.fn() };
    const view = render(<PrefsProvider><WorkSidebar snapshot={doing('Reading a')} {...props} /></PrefsProvider>);
    const show = (snapshot: BotsSnapshot) => view.rerender(<PrefsProvider><WorkSidebar snapshot={snapshot} {...props} /></PrefsProvider>);
    const builder = () => described(botRows()[1]);
    show(doing('Reading b'));
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(builder()).toBe('Reading a');
    show(doing('Reading c'));
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(builder()).toBe('Reading c');
    show(doing('Reading d'));
    const stopped = fixtureSnapshot();
    show({ ...stopped, tasks: stopped.tasks.map((one) => (one.botId === 'builder' ? { ...one, state: 'stopped' } : one)) });
    expect(builder()).toBe('Stopped');
  });

  it('with more than six, leaves those at rest their name alone, in their places', () => {
    const many = (count: number) => ({
      ...fixtureSnapshot(), decisions: [], now: {},
      bots: Array.from({ length: count }, (_, i) => bot(`b${i}`, `Bot ${i}`, i % 5, { charter: 'Looks after it.' })),
      tasks: [{ ...task('x', 'b3', 'X'), state: 'working' as const, wait: null }],
    });
    const six = open(many(6));
    expect(botRows().every((row) => described(row) !== '')).toBe(true);
    six.unmount();
    open(many(7));
    expect(botRows().map((row) => [row.getAttribute('aria-label'), described(row)])).toEqual(
      Array.from({ length: 7 }, (_, i) => [`Bot ${i}`, i === 3 ? 'Working' : '']));
  });

  it('on another machine says the same, named with it; while that is offline, sleeps with its name alone', () => {
    const snapshot = fixtureSnapshot();
    const far = (id: string) => `remote:dev:${id}`;
    const here = { connectionId: 'local', name: 'This Mac', remote: false, offline: false };
    const dev = { connectionId: 'dev', name: 'Build box', remote: true, offline: false };
    const both = { ...snapshot, bots: [snapshot.bots[1], bot(far('dot'), 'Dot', 1)], decisions: [], now: { [far('x')]: { text: 'Running git', n: 1, at: NOW } },
      tasks: [{ ...task(far('x'), far('dot'), 'X'), state: 'working' as const, wait: null }] };
    const rows = () => within(screen.getByRole('region', { name: 'Bots on Build box' })).getAllByRole('button').map((row) => [row.getAttribute('aria-label'), described(row), row.querySelector('.bot-face')!.getAttribute('data-mood')]);
    const online = open(both, { machines: [here, dev] });
    expect(rows()).toEqual([['Dot, on Build box', 'Running git', 'working']]);
    online.unmount();
    open(both, { machines: [here, { ...dev, offline: true }] });
    expect(rows()).toEqual([['Dot, on Build box, offline', '', 'asleep']]);
    expect(document.querySelector('.bot-face__mark')).toBeNull();
  });

  it('with one alone, keeps a place for the next', () => {
    const snapshot = fixtureSnapshot();
    const { onNewBot } = open({ ...snapshot, bots: snapshot.bots.slice(0, 1) });
    expect(botRows()).toHaveLength(2);
    fireEvent.click(botRows()[1]);
    expect(onNewBot).toHaveBeenCalledOnce();
  });
});
