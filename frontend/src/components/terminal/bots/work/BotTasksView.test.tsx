/** Every task of a Bot in one list, on the window's data: what it groups, what is answered, started and refused in it. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { withWorkState, type BotRoutine, type BotsSnapshot } from 'michi-shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOT_ROUTE_STORAGE_KEY, dispatchBotRoute, forgetBotRouteForTests, getBotRoute } from '../../../../state/bots/botRoute';
import { openWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { BotDetails } from '../BotDetails';
import { NOW, fixtureSnapshot, suggestion } from './workFixtures';

const shell = vi.hoisted(() => ({ recordUndo: vi.fn(), toastError: vi.fn() }));
vi.mock('../../../../state/undoStack', () => ({ recordUndo: shell.recordUndo }));
vi.mock('sonner', () => ({ toast: { error: shell.toastError } }));

interface Request { line: string; body: unknown; answer: (body: unknown, status?: number) => Promise<void> }
let requests: Request[];
const last = (line: string) => {
  const found = requests.filter((request) => request.line === line).at(-1);
  if (!found) throw new Error(`Not sent: ${line}. Sent: ${requests.map((request) => request.line).join(', ')}`);
  return found;
};
const answer = (line: string, body: unknown, status?: number) => act(async () => { await last(line).answer(body, status); });
const SEATS = suggestion('s1', 'travel', 'Book the seats', { why: 'They open tomorrow.', detail: 'Two seats together, near the front.' });

let release = () => {};
async function open(change: Partial<BotsSnapshot> = {}) {
  dispatchBotRoute({ type: 'bot', botId: 'travel' });
  dispatchBotRoute({ type: 'details' });
  release = openWork();
  render(<BotDetails botId="travel" tab="tasks" settings={null} />);
  await answer('GET /bots/snapshot', { ...fixtureSnapshot(), ...change });
}
const groups = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
const group = (name: string) => within(screen.getByRole('region', { name: new RegExp(`^${name}`) }));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  window.sessionStorage.removeItem(BOT_ROUTE_STORAGE_KEY);
  forgetBotRouteForTests();
  resetWorkStoreForTests();
  shell.recordUndo.mockReset();
  shell.toastError.mockReset();
  requests = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise((resolve) => {
    requests.push({
      line: `${init?.method ?? 'GET'} ${String(url).replace(/^.*?\/api/, '')}`, body: init?.body ? JSON.parse(String(init.body)) : undefined,
      answer: async (body, status = 200) => { resolve(new Response(JSON.stringify(body), { status })); await new Promise((done) => setTimeout(done)); },
    });
  }));
});
afterEach(() => {
  release();
  resetWorkStoreForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the list', () => {
  it('has only the groups with something in them, and shuts what is done', async () => {
    await open({ suggestions: [SEATS] });
    expect(groups()).toEqual(['Needs you1', 'Waiting1', 'Suggested1', 'Done1']);
    expect(screen.queryByText('Renew the passports')).toBeNull();
    press('Done 1');
    expect(group('Done').getByText('Renew the passports')).toBeTruthy();
  });

  it('unfolds a task’s steps in place, and opens it at the step pressed', async () => {
    await open();
    press('2 of 4 steps');
    fireEvent.click(group('Waiting').getByRole('button', { name: /^Waiting: Huts/ }));
    expect(getBotRoute().side).toEqual([{ kind: 'details', tab: 'tasks' }, { kind: 'task', taskId: 'norway', stepId: 'huts' }]);
  });

  it('of every Bot, says whose each task is, and takes no new one', async () => {
    await open();
    expect(screen.getByRole('textbox', { name: 'Add a task' })).toBeTruthy();
    press('Every Bot');
    expect(group('Working').getByRole('button', { name: /Comment drafts survive a restart.*Builder/ })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Add a task' })).toBeNull();
  });

  it('starts a task on the words typed, and keeps them when it could not', async () => {
    await open();
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Add a task' });
    fireEvent.change(field, { target: { value: 'Find a pet hotel' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(last('POST /bots/travel/tasks').body).toEqual({ text: 'Find a pet hotel' });
    await answer('POST /bots/travel/tasks', { error: 'Travel is archived.' }, 409);
    expect(screen.getByRole('alert').textContent).toBe('Travel is archived.');
    expect(field.value).toBe('Find a pet hotel');
    press('Start');
    await answer('POST /bots/travel/tasks', { task: withWorkState([{ ...fixtureSnapshot().tasks[0], id: 'pet', title: 'Find a pet hotel' }], { openDecision: new Map(), busyNodes: new Set(), activeTurns: new Set() })[0] });
    expect(field.value).toBe('');
    expect(group('Working').getByText('Find a pet hotel')).toBeTruthy();
  });
});

describe('a question', () => {
  const card = () => document.querySelector<HTMLElement>('.decision-card');

  it('is answered in its line, and then the next one is open', async () => {
    await open();
    press(/Which flight home/);
    fireEvent.click(within(card()!).getByRole('radio', { name: /10:20/ }));
    await act(async () => { fireEvent.click(within(card()!).getByRole('button', { name: 'Book it' })); });
    // The line stays until the answer is taken.
    expect(screen.getByRole('button', { name: /Which flight home/ })).toBeTruthy();
    await answer('POST /bots/decisions/d-flight/answer', { decision: { ...fixtureSnapshot().decisions[0], status: 'answered', answeredBy: 'user', answer: '10:20 → 13:05' } });
    expect(screen.queryByRole('button', { name: /Which flight home/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Pay Yuki/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(card());
  });

  it('stays open with the reason when its answer was not taken', async () => {
    await open();
    press(/Which flight home/);
    fireEvent.click(within(card()!).getByRole('radio', { name: /10:20/ }));
    await act(async () => { fireEvent.click(within(card()!).getByRole('button', { name: 'Book it' })); });
    await answer('POST /bots/decisions/d-flight/answer', { error: 'That flight is gone.' }, 409);
    expect(within(card()!).getByRole('alert').textContent).toContain('That flight is gone.');
    expect(screen.getByRole('button', { name: /Which flight home/ }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('what the Bot suggests', () => {
  it('says what it would do and opens the task it came from', async () => {
    await open({ suggestions: [SEATS] });
    press(/^Book the seats/);
    expect(screen.getByText('Two seats together, near the front.')).toBeTruthy();
    press('Renew the passports');
    expect(getBotRoute().side.at(-1)).toMatchObject({ kind: 'task', taskId: 'passports' });
  });

  it('goes with Not this, and Undo takes it back', async () => {
    await open({ suggestions: [SEATS] });
    press('Not this: Book the seats');
    expect(screen.queryByText('Book the seats')).toBeNull();
    await answer('POST /bots/suggestions/s1/dismiss', {});
    const [{ label, undo }] = shell.recordUndo.mock.calls[0];
    expect(label).toBe('Won’t suggest it again');
    await act(async () => { void undo(); });
    expect(last('POST /bots/suggestions/s1/dismiss').body).toEqual({ dismissed: false });
  });

  it('comes back with the reason when it could not start', async () => {
    await open({ suggestions: [SEATS] });
    press('Start “Book the seats”');
    await answer('POST /bots/suggestions/s1/start', { error: 'Travel is archived.' }, 409);
    expect(shell.toastError).toHaveBeenCalledWith('Travel is archived.');
    expect(screen.getByText('Book the seats')).toBeTruthy();
  });
});

describe('what runs by itself', () => {
  const FARES: BotRoutine = { jobId: 'j1', name: 'Morning fares', schedule: 'Every day at 8', enabled: true, runs: [], said: 'Tokyo fell to ¥48,000.' } as unknown as BotRoutine;

  it('is a group of its own, and a row opens to what it last said, Run now and its switch', async () => {
    await open();
    expect(groups()).not.toContain('Scheduled1');
    await answer('GET /bots/travel/routines', { routines: [FARES] });
    expect(groups()).toContain('Scheduled1');
    expect(screen.queryByText('Tokyo fell to ¥48,000.')).toBeNull();
    press(/^Morning fares/);
    expect(screen.getByText('Tokyo fell to ¥48,000.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Morning fares' }));
    expect(last('PATCH /bots/travel/routines/j1').body).toEqual({ enabled: false });
    await answer('PATCH /bots/travel/routines/j1', { routines: [{ ...FARES, enabled: false }] });
    expect(group('Scheduled').getByText('Paused · Every day at 8')).toBeTruthy();
    press('Run now');
    await answer('POST /bots/travel/routines/j1/run', { error: 'It runs already.' }, 409);
    expect(group('Scheduled').getByRole('alert').textContent).toBe('It runs already.');
  });

  it('opens there from a suggestion one of its runs left', async () => {
    // jsdom has neither.
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    Element.prototype.scrollIntoView = vi.fn();
    await open({ suggestions: [{ ...SEATS, from: { kind: 'routine', id: 'j1', title: 'Fares' } }] });
    await answer('GET /bots/travel/routines', { routines: [FARES] });
    press(/^Book the seats/);
    press('Fares');
    expect(screen.getByText('Tokyo fell to ¥48,000.')).toBeTruthy();
  });

  it('says it could not be read', async () => {
    await open();
    await answer('GET /bots/travel/routines', { error: 'no' }, 500);
    expect(group('Scheduled').getByRole('alert')).toBeTruthy();
  });
});
