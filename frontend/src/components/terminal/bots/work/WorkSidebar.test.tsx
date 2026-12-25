import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotsSnapshot } from 'michi-shared';
import { PrefsProvider } from '../../../../state/prefs';
import { WorkSidebar, type WorkSidebarProps } from './WorkSidebar';
import { NOW, fixtureSnapshot } from './workFixtures';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});
afterEach(() => { vi.unstubAllGlobals(); });

function open(snapshot: BotsSnapshot = fixtureSnapshot(), props: Partial<WorkSidebarProps> = {}) {
  const calls = { onOpenDecision: vi.fn(), onOpenBot: vi.fn(), onNewBot: vi.fn() };
  const view = render(<PrefsProvider><WorkSidebar snapshot={snapshot} now={NOW} {...calls} {...props} /></PrefsProvider>);
  return { ...calls, ...view };
}
const asks = () => within(screen.getByRole('region', { name: /^Needs you/ })).getAllByRole('button').filter((row) => row.classList.contains('work-ask'));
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
    const rows = within(screen.getByRole('region', { name: 'Bots' })).getAllByRole('button').filter((row) => row.classList.contains('bot-row'));
    expect(rows.map((row) => row.textContent)).toEqual(['Travel', 'Builder', 'Frontend', 'Tester']);
    fireEvent.click(rows[1]);
    expect(onOpenBot).toHaveBeenCalledWith('builder');
  });

  it('leaves out an archived Bot', () => {
    const snapshot = fixtureSnapshot();
    open({ ...snapshot, bots: snapshot.bots.map((bot) => (bot.id === 'tester' ? { ...bot, archivedAt: NOW } : bot)) });
    expect(screen.queryByText('Tester')).toBeNull();
  });
});
