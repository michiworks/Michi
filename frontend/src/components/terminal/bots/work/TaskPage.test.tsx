import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { withWorkState, type BotsSnapshot, type WorkFacts, type WorkTask } from 'michi-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskPage, type TaskPageProps } from './TaskPage';
import { NOW, fixtureSnapshot } from './workFixtures';

const intoView = vi.fn<(this: Element) => void>();
beforeEach(() => {
  intoView.mockReset();
  Element.prototype.scrollIntoView = function scrollIntoView() { intoView.call(this); };
});

/** The fixture with some of its rows changed, its states computed again. */
function snapshot(changes: Record<string, Partial<WorkTask>> = {}, facts: Partial<WorkFacts> = {}): BotsSnapshot {
  const base = fixtureSnapshot();
  return {
    ...base,
    tasks: withWorkState(base.tasks.map((task) => ({ ...task, ...changes[task.id] })), {
      openDecision: new Map(base.decisions.filter((one) => one.status === 'open' && one.taskId).map((one) => [one.taskId!, one.id])),
      busyNodes: new Set(['n-show']), activeTurns: new Set(['t-gifts', 't-move']), ...facts,
    }),
  };
}

function page(first: BotsSnapshot, over: Partial<TaskPageProps> = {}) {
  const calls = { onHalt: vi.fn(), onResume: vi.fn(), onBranch: vi.fn(), onClose: vi.fn(), onOpenConversation: vi.fn(), onOpenMade: vi.fn(), onAnswer: vi.fn(() => Promise.resolve()) };
  const draw = (shown: BotsSnapshot, more: Partial<TaskPageProps> = {}) => <TaskPage {...shown} at={NOW} taskId="home" composer={<input aria-label="Say" />} {...calls} {...over} {...more} />;
  const view = render(draw(first));
  return { ...calls, container: view.container, show: (next: BotsSnapshot, more?: Partial<TaskPageProps>) => view.rerender(draw(next, more)) };
}
const row = (name: RegExp) => screen.getByRole('button', { name });
const opened = () => screen.getAllByRole('button', { expanded: true }).map((one) => one.querySelector('.task-step__title')?.textContent).filter(Boolean);
const tinted = (container: HTMLElement) => [...container.querySelectorAll('[data-changed] .task-step__title')].map((one) => one.textContent);

describe('TaskPage', () => {
  it('shows a task at work by its name and steps, not by what its Bot wrote for the work', () => {
    const { show } = page(snapshot());
    expect(screen.getByRole('heading', { name: 'Home for New Year' })).toBeTruthy();
    expect(screen.queryByText(/Two people/)).toBeNull();
    show(snapshot({ home: { haltedAt: NOW } }));
    expect(screen.queryByText(/Two people/)).toBeNull();
  });

  it('never tints a step that changed while nobody asked here', () => {
    const { words } = fixtureSnapshot().tasks[0];
    const { container, show } = page(snapshot());
    show(snapshot({ home: { words: [...words, { id: 'w9', text: 'Mum comes too', at: NOW, by: 'user', turnId: 't9' }] }, gifts: { why: 'three of you now' } }));
    expect(tinted(container)).toEqual([]);
  });

  it('tints the steps that words said here changed, once and only for a moment', () => {
    vi.useFakeTimers();
    try {
      const { words } = fixtureSnapshot().tasks[0];
      const heard = [{ id: 'h', text: 'Mum comes too', at: NOW, how: null }];
      const read = { words: [...words, { id: 'w9', text: 'Mum comes too', at: NOW, by: 'user' as const, turnId: 't9' }] };
      const { container, show } = page(snapshot(), { heard });
      show(snapshot({ home: read }));
      expect(tinted(container)).toEqual([]);
      show(snapshot({ home: read, gifts: { why: 'three of you now' } }));
      expect(tinted(container)).toEqual(['Gifts for the family']);
      act(() => { vi.advanceTimersByTime(1500); });
      expect(tinted(container)).toEqual([]);
      show(snapshot({ home: read, gifts: { why: 'three of you now' }, dates: { why: 'again' } }));
      expect(tinted(container)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('shows a word as soon as it is said, and still once it was read without an answer', () => {
    const { words } = fixtureSnapshot().tasks[0];
    const heard = [{ id: 'h', text: 'Mum comes too', at: NOW, how: null }];
    const read = { words: [...words, { id: 'w9', text: 'Mum comes too', at: NOW, by: 'user' as const, turnId: 't9' }] };
    const said = () => screen.queryByRole('list', { name: 'What you said' })?.textContent;
    const { show } = page(snapshot());
    expect(said()).toBeUndefined();
    show(snapshot(), { heard });
    expect(said()).toBe('YouMum comes tooReading…');
    show(snapshot({ home: read }), { heard });
    expect(said()).toBe('YouMum comes too');
    show(snapshot({ home: { ...read, outcome: 'done', result: 'Booked.' } }), { heard });
    expect(said()).toBeUndefined();
  });

  it('opens everything that was said from a finished task’s text', () => {
    page(snapshot({ home: { outcome: 'done', result: 'Booked.' } }));
    fireEvent.click(row(/5 steps/));
    fireEvent.click(row(/Two people/));
    expect(screen.getByRole('list', { name: 'What you said' }).textContent).toBe('YouGet us home for New Year. The cat stays.12/22 15:00');
  });

  it('says where on a page something was said, and opens that page', () => {
    const on = { pageId: 'pg-home', title: 'Kettle home', noteId: 'n1', anchor: { kind: 'text' as const, exact: 'Tea, reimagined' } };
    const said = { id: 'c1', text: 'Too clever', at: NOW, by: 'user' as const, turnId: null };
    const { onOpenMade } = page(snapshot({ home: { words: [{ ...said, on }, { ...said, id: 'c2', text: 'Shorter', on: { ...on, noteId: 'n2', anchor: null } }] } }));
    fireEvent.click(row(/^“Tea, reimagined”$/));
    expect(onOpenMade).toHaveBeenCalledWith('pg-home');
    expect(row(/^Kettle home$/)).toBeTruthy();
  });

  it('offers Go on in place of Stop while stopped, puts its questions away, and neither once done', () => {
    const { onHalt, onResume, show } = page(snapshot());
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    show(snapshot({ home: { haltedAt: NOW } }));
    fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
    expect([onHalt, onResume].map((one) => one.mock.calls.length)).toEqual([1, 1]);
    expect(screen.queryByText('Which flight home?')).toBeNull();
    show(snapshot({ home: { outcome: 'done', result: 'Everything is booked.' } }));
    expect(screen.queryByRole('button', { name: /^(Stop|Go on)$/ })).toBeNull();
    expect(screen.getByText('Everything is booked.')).toBeTruthy();
  });

  it('opens a finished task with its whole answer and what it made, and puts the text and the steps away', () => {
    const made = [
      { id: 'pg-plan', botId: 'travel', workspaceId: 'w-michi', title: 'New Year plan', nodeId: 'n-home', file: 'plan.html', updatedAt: NOW },
      { id: 'pg-list', botId: 'travel', workspaceId: 'w-michi', title: 'Packing list', nodeId: 'n-home', file: null, updatedAt: NOW },
    ];
    const { onOpenMade, show } = page(snapshot(), { made });
    // While it works, what it made is there and the steps stay.
    expect(within(screen.getByRole('group', { name: 'Artifacts' })).getByText('HTML · Updated just now')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy();

    const done = { outcome: 'done' as const, result: 'Everything is booked.', answer: '**All booked.** See [the fare](https://fares.example/1).' };
    show(snapshot({ home: done }));
    expect(screen.getByText('All booked.').tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: 'the fare' }).getAttribute('href')).toBe('https://fares.example/1');
    expect(screen.queryByText('Everything is booked.')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
    expect(screen.queryByText(/^Two people/)).toBeNull();
    fireEvent.click(row(/Packing list/));
    expect(onOpenMade).toHaveBeenCalledWith('pg-list');
    fireEvent.click(row(/5 steps/));
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy();
    expect(screen.getByText(/^Two people/)).toBeTruthy();

    // Open again, the steps are what there is to read.
    show(snapshot({ home: { ...done, outcome: null } }));
    expect(screen.queryByText('All booked.')).toBeNull();
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy();
  });

  it('shows the newest thing it made that can be shown, large, then two rows and how many more', () => {
    const made = ['deck.pdf', 'plan.html', 'a.png', 'b.png', 'c.csv', 'd.md'].map((file, i) => (
      { id: file, botId: 'travel', workspaceId: 'w-michi', title: file, nodeId: 'n-home', file, updatedAt: NOW - i }));
    const { container, onOpenMade } = page(snapshot({ home: { outcome: 'done', result: 'Booked.' } }), { made });
    const names = () => within(screen.getByRole('group', { name: 'Artifacts' })).getAllByRole('button').map((one) => one.textContent);
    expect(container.querySelector('.made-preview button')?.textContent).toBe('plan.html');
    expect(names()).toEqual(['plan.html', 'deck.pdf', 'a.png', '3 more']);
    fireEvent.click(row(/3 more/));
    expect(names()).toEqual(['plan.html', 'deck.pdf', 'a.png', 'b.png', 'c.csv', 'd.md']);
    fireEvent.click(row(/plan.html/));
    expect(onOpenMade).toHaveBeenCalledWith('plan.html');
  });

  it('keeps the last thing said and its reply over the answer', () => {
    const said = { id: 'w8', text: 'How much was it?', at: NOW, by: 'user' as const, turnId: 't8', reply: '¥104,800 for both.' };
    page(snapshot({ home: { outcome: 'done', result: 'Booked.', answer: 'All booked.', words: [said] } }));
    expect(screen.getByRole('list', { name: 'What you said' }).textContent).toContain('¥104,800 for both.');
    fireEvent.click(row(/5 steps/));
    expect(screen.getAllByText('¥104,800 for both.', { selector: '.task-goal__reply' })).toHaveLength(1);
  });

  it('shows the whole answer of a task without steps in place of its line', () => {
    page(snapshot({ passports: { detail: 'They run out in spring.', answer: 'Pick them up at **window 3**.' } }), { taskId: 'passports' });
    expect(screen.getByText('window 3')).toBeTruthy();
    expect(screen.queryByText('Both are ready to collect from Monday.')).toBeNull();
    expect(screen.queryByText('They run out in spring.')).toBeNull();
    fireEvent.click(row(/Done: Task/));
    expect(screen.getByText('They run out in spring.')).toBeTruthy();
  });

  it('says a task did not work and why, and drops its old end once it is open again', () => {
    const { show } = page(snapshot({ home: { outcome: 'failed', result: 'No seats left.' } }));
    expect(screen.getByText('Didn’t work')).toBeTruthy();
    expect(screen.getByText('No seats left.')).toBeTruthy();
    show(snapshot({ home: { result: 'No seats left.', why: 'a day later' } }));
    expect(screen.queryByText('No seats left.')).toBeNull();
    expect(screen.getByText('Again: a day later')).toBeTruthy();
  });

  it('shows a task without steps by where it stands and its own question', () => {
    page(snapshot(), { taskId: 'ring' });
    expect(screen.getByRole('radiogroup', { name: 'Notes: darker sidebar, or a white ring?' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
  });
});

describe('the steps of a page', () => {
  it('opens the steps that need the person and no other', () => {
    page(snapshot());
    expect(opened()).toEqual(['Flights', 'Cat sitter']);
  });

  it('opens a step when its question comes, and leaves alone a row the person closed', () => {
    const calm = snapshot({}, { openDecision: new Map() });
    const { show } = page({ ...calm, decisions: [] });
    expect(screen.queryAllByRole('button', { expanded: true }).filter((one) => one.matches('.task-step__head'))).toEqual([]);
    show(snapshot());
    expect(opened()).toEqual(['Flights', 'Cat sitter']);
    fireEvent.click(row(/Flights/));
    show(snapshot());
    expect(opened()).toEqual(['Cat sitter']);
  });

  it('opens the step in focus and brings it into view once', () => {
    const { show } = page(snapshot(), { focusStepId: 'dates' });
    expect(opened()).toEqual(['Agree on the dates', 'Flights', 'Cat sitter']);
    show(snapshot());
    expect(intoView.mock.contexts.map((one) => (one as Element).querySelector('.task-step__title')?.textContent)).toEqual(['Agree on the dates']);
    fireEvent.click(row(/Agree on the dates/));
    show(snapshot());
    expect(opened()).toEqual(['Flights', 'Cat sitter']);
  });

  it('does not open the focused row again when a question comes elsewhere', () => {
    const calm = snapshot({}, { openDecision: new Map() });
    const { show } = page({ ...calm, decisions: [] }, { focusStepId: 'dates' });
    fireEvent.click(row(/Agree on the dates/));
    show(snapshot());
    expect(opened()).toEqual(['Flights', 'Cat sitter']);
  });

  it('waits for a focused step that is not in the data yet', () => {
    const all = snapshot();
    const { show } = page({ ...all, tasks: all.tasks.filter((task) => task.id !== 'dates') }, { focusStepId: 'dates' });
    expect(intoView).not.toHaveBeenCalled();
    show(all);
    expect(opened()).toContain('Agree on the dates');
    expect(intoView).toHaveBeenCalledTimes(1);
  });

  it('keeps focus on a row when the steps are read again in another order', () => {
    const { show } = page(snapshot());
    row(/Gifts|Agree on the dates/).focus();
    const held = document.activeElement;
    show(snapshot({ dates: { position: 4 }, gifts: { position: 0 } }));
    expect(document.activeElement).toBe(held);
  });

  it('keeps focus in the question while its answer lands and the step moves on', async () => {
    const { show } = page(snapshot());
    const card = screen.getByRole('region', { name: 'Which flight home?' });
    fireEvent.click(within(card).getByRole('radio', { name: /07:15/ }));
    within(card).getByRole('button', { name: 'Book it' }).focus();
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Book it' })); });
    const next = snapshot({}, { openDecision: new Map([['sitter', 'd-sitter']]) });
    show({ ...next, decisions: next.decisions.map((one) => (one.id === 'd-flight' ? { ...one, status: 'answered', answeredBy: 'user', answer: '07:15 → 12:10', answeredAt: NOW } : one)) });
    expect(screen.getByText('You chose this')).toBeTruthy();
    expect(document.activeElement).toBe(card);
  });

  it('says why a step is done again, and keeps a dropped one in its place with its reason', () => {
    page(snapshot({ dates: { outcome: null, why: 'three of you now' }, sitter: { outcome: 'dropped', why: 'Mum stays with the cat' } }));
    expect(screen.getByText('Again: three of you now')).toBeTruthy();
    const items = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem').filter((one) => one.matches('.task-step'));
    expect(items[2].textContent).toContain('Not needed: Cat sitter, Mum stays with the cat');
  });

  it('shows what a step tried, and opens its conversation', () => {
    const tried = snapshot({ gifts: { parentId: 'route', title: 'Four huts, by mail', outcome: 'failed', result: 'Two are full' } });
    const { onOpenConversation, show } = page(tried, { taskId: 'norway', focusStepId: 'gifts' });
    expect(opened()).toEqual(['Route']);
    expect(screen.getByText('Four huts, by mail')).toBeTruthy();
    show(snapshot({ route: { place: 'own', nodeId: 'n-route' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    expect(onOpenConversation).toHaveBeenCalledWith('n-route');
  });
});

describe('the page of a task several Bots work on', () => {
  it('draws the graph, and reads as the same list of steps', () => {
    const { container } = page(snapshot(), { taskId: 'drafts', messages: [{ id: 'm', from: 'builder', to: 'front', text: 'Can you show them?' }] });
    const items = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem').filter((one) => one.matches('.task-step'));
    expect(items.map((one) => one.querySelector('.task-step__head')!.textContent)).toEqual([
      'Done: Reproduce it, Builder, Drafts live only in memory',
      'Done: Save drafts on disk, Builder, Written on every pause in typing',
      'Working: Show the saved draft, Frontend, Fitting it above the composer',
      'Working: Move old drafts, Builder, Moving old drafts, 96',
      'Waiting: Test on Mac and Linux, Tester, After Show the saved draft',
      'Waiting: Put it together, Builder, After Test on Mac and Linux',
    ]);
    expect(container.querySelectorAll('.task-room__gutter:not([aria-hidden])')).toHaveLength(0);
    expect(screen.getByRole('list', { name: 'Between the Bots' }).textContent).toBe('Builder to Frontend: Can you show them?');
    fireEvent.click(row(/Move old drafts/));
    expect(screen.getByText('Builder chose this')).toBeTruthy();
  });

  it('stays a plain list for one Bot', () => {
    const { container } = page(snapshot());
    expect(container.querySelector('.task-room')).toBeNull();
  });
});
