import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionCheckinChangeDto, CompanionReminderDto, CompanionRunDto } from 'michi-shared';
import { CompanionApiError } from '../../../services/api/companion';
import { getCompanionPanelState, openCompanionPanel, resetCompanionPanelForTests } from '../../../state/companion/companionPanel';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';
import { CompanionToday } from './CompanionToday';
import { ChatNodeStoreContext } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { noteEndedWaits, resetEndedWaitsForTest } from '../../../state/endedWaits';
import { noteCompanionCheck, resetCompanionCheckForTests } from '../../../state/companion/companionCheck';
import { RESOLVED_HOLD_MS } from './CompanionCheck';
import type { CompanionCheckDto, CompanionCheckSource } from 'michi-shared';

const mocks = vi.hoisted(() => ({
  seen: vi.fn(),
  act: vi.fn(),
  check: vi.fn(),
  addReminder: vi.fn(),
  setReminder: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../../state/companion/companionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/companion/companionStore')>()),
  markCompanionItemsSeen: mocks.seen,
  actOnCompanionItem: mocks.act,
}));
vi.mock('../../../services/api/companion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/companion')>()),
  checkCompanionNow: mocks.check,
  addCompanionReminder: mocks.addReminder,
  setCompanionReminderStatus: mocks.setReminder,
}));

/** Two things waiting on the user, and two Michi only read. */
const items = [
  companionItem('a', { title: 'CR-1 needs attention', summary: '2 comments · Add the retry', facts: { cr: 'CR-1', threadsAwaitingYou: 2 } }),
  companionItem('b', {
    title: 'Pipeline Checkout is blocked', source: 'pipeline', subtype: 'pipeline_blocked', status: 'seen',
    facts: { pipeline: 'Checkout', failing: true, failingProd: true },
  }),
  companionItem('c', {
    title: 'Email from Yuka', summary: 'Quarterly planning — 3 unread', source: 'email', subtype: 'email_unread',
    bucket: 'update', severity: 'digest',
  }),
  companionItem('d', { title: 'Standup in 10 minutes', source: 'calendar', subtype: 'meeting_soon', bucket: 'fyi', severity: 'digest' }),
];

const CR_ROW = 'Add the retry';

function today(overrides: Parameters<typeof companionSnapshot>[0] = {}, props: Partial<React.ComponentProps<typeof CompanionToday>> = {}) {
  const handlers = { onOpenItem: vi.fn(), onAsk: vi.fn(), onOpenSettings: vi.fn() };
  const view = render(<CompanionToday snapshot={companionSnapshot({ items, ...overrides })} arrivals={{}} {...handlers} {...props} />);
  return { ...handlers, view };
}

/** A check-in that ran, as Activity keeps it. */
function run(overrides: Partial<CompanionRunDto> = {}): CompanionRunDto {
  return { id: 'cmr-1', kind: 'heartbeat', trigger: 'schedule', outcome: 'spoke', detail: null, startedAt: Date.now() - 600_000, finishedAt: Date.now() - 590_000, ...overrides };
}

let hasFocus: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetCompanionPanelForTests();
  resetCompanionCheckForTests();
  hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  for (const mock of [mocks.seen, mocks.act, mocks.check, mocks.addReminder, mocks.setReminder, mocks.toast, mocks.toast.error]) mock.mockReset();
});
afterEach(() => { hasFocus.mockRestore(); resetEndedWaitsForTest(); });

describe('the Today tab', () => {
  it('counts what waits on the user and is those rows: the header can never disagree with them', () => {
    today();
    expect(screen.getByRole('heading', { name: 'Needs you, 2' })).toBeTruthy();
    const waiting = screen.getByRole('region', { name: 'Needs you' });
    expect(within(waiting).getByText('Checkout failed in production')).toBeTruthy();
    expect(within(waiting).getByText(CR_ROW)).toBeTruthy();
    // Nothing is waiting behind a fold here: the two rows are the two things.
    expect(within(waiting).queryByRole('button', { name: /more needs? you/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Today’s brief' })).toBeNull();
  });

  it('lets a conversation’s approval go as this window answers it, without waiting for a snapshot', async () => {
    const approving = { nodeId: 'n1', messages: [], pendingPermission: { requestId: 1, title: 'git push', options: [] } } as unknown as ChatNodeState;
    let nodes: Record<string, ChatNodeState> = { n1: approving };
    let version = 0;
    const listeners = new Set<() => void>();
    const store = {
      getNode: (id: string) => nodes[id], getNodes: () => nodes, getSettledNodes: () => nodes, subscribeNode: () => () => {}, subscribe: () => () => {},
      getStructureVersion: () => version,
      subscribeStructure: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const waiting = companionItem('w', { source: 'michi', subtype: 'michi_waiting', severity: 'digest', title: 'Push dev', summary: 'Waiting for your approval: git push',
      facts: { wait: 'approval', nodeId: 'n1', waitingSince: Date.now() - 8 * 60_000 } });
    render(
      <ChatNodeStoreContext.Provider value={store}>
        <CompanionToday snapshot={companionSnapshot({ items: [waiting, ...items] })} arrivals={{}} onOpenItem={vi.fn()} onAsk={vi.fn()} onOpenSettings={vi.fn()} />
      </ChatNodeStoreContext.Provider>,
    );
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Push dev')).toBeTruthy();

    // The chat store's dispatch: it notes the end, then tells structural readers.
    act(() => {
      nodes = { n1: { ...approving, pendingPermission: null } };
      noteEndedWaits('n1', approving, nodes.n1);
      version += 1;
      listeners.forEach((listener) => listener());
    });
    // The count follows in that commit; the row leaves in one frame (not the user's action: no collapse), once its presence lets go.
    expect(screen.getByRole('heading', { name: 'Needs you, 2' })).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Needs you' })).queryByText('Push dev')).toBeNull());
  });

  it('says it plainly when nothing waits', () => {
    today({ items: [] });
    expect(screen.getByRole('heading', { name: 'Nothing needs you' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
  });

  it('heads Today with a small "Needs you" and the count after it (owner 2026-12-23)', () => {
    today();
    const head = screen.getByRole('heading', { name: 'Needs you, 2' });
    // The small heading the groups have, the words first, one space, then the count.
    expect(head.className).toBe('companion-today__head t-small-heading');
    expect(head.textContent).toBe('Needs you 2');
    expect(head.querySelector('.companion-today__count')!.textContent).toBe('2');
    // Focusable from script: a row that leaves hands its focus to it.
    expect(head.tabIndex).toBe(-1);
  });

  it('keeps the same small heading, and its words, when nothing waits', () => {
    today({ items: [] });
    const head = screen.getByRole('heading', { name: 'Nothing needs you' });
    expect(head.className).toBe('companion-today__head t-small-heading');
    expect(head.hasAttribute('aria-label')).toBe(false);
    expect(head.querySelector('.companion-today__count')).toBeNull();
  });

  it('heads the phone’s Today the same way: the desktop’s small heading, words and name', () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      today();
      const head = screen.getByRole('heading', { name: 'Needs you, 2' });
      expect(head.className).toBe('companion-today__head t-small-heading');
      expect(head.innerHTML).toBe('Needs you <span class="companion-today__count">2</span>');
      expect(screen.queryByRole('heading', { name: '2 need you' })).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });

  it('folds the user’s own work and the rest away, and every folded row keeps its step', () => {
    const { onOpenItem } = today({
      items: [...items, companionItem('e', { subtype: 'cr_approved', bucket: 'update', title: 'CR-7 is approved', summary: 'approved by Yuka · Add the retry', facts: { cr: 'CR-7' } })],
    });
    const mine = screen.getByRole('region', { name: 'On your plate' });
    const fold = within(mine).getByRole('button', { name: /Approved, not merged/ });
    // What it is, and how many beside it.
    expect(fold.querySelector('.companion-fold__count')?.textContent).toBe('1');
    expect(within(mine).queryByRole('button', { name: /^Merge it/ })).toBeNull();
    fireEvent.click(fold);
    fireEvent.click(within(mine).getByRole('button', { name: 'Merge it: CR-7, urgent' }));
    expect(onOpenItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'e' }));

    const aside = screen.getByRole('region', { name: 'Everything else' });
    expect(screen.queryByText('Standup in 10 minutes')).toBeNull();
    fireEvent.click(within(aside).getByRole('button', { name: /Tucked away/ }));
    expect(within(aside).getByText('Standup in 10 minutes')).toBeTruthy();
    expect(within(aside).getByText('Yuka')).toBeTruthy();
    fireEvent.click(within(aside).getByRole('button', { name: /Tucked away/ }));
    expect(screen.queryByText('Standup in 10 minutes')).toBeNull();
  });

  it('shows a lone overflow row directly with its action', () => {
    today({
      items: [
        ...items,
        companionItem('w', { source: 'michi', subtype: 'michi_waiting', title: 'Fix the flaky test', facts: { wait: 'question' } }),
        companionItem('r', { subtype: 'cr_review_requested', title: 'Review requested: CR-9', severity: 'digest', facts: { cr: 'CR-9', idleWorkdays: 2 } }),
      ],
    });
    const waiting = screen.getByRole('region', { name: 'Needs you' });
    expect(screen.getByRole('heading', { name: 'Needs you, 4' })).toBeTruthy();
    expect(within(waiting).queryByRole('button', { name: /more needs? you/ })).toBeNull();
    expect(within(waiting).getByText('CR-9 is waiting for your review')).toBeTruthy();
    expect(within(waiting).getByRole('button', { name: 'Review it: CR-9 is waiting for your review' })).toBeTruthy();
  });

  it('opens every fold and the groups inside them at once, and closes them all again', () => {
    today({
      items: [
        ...items,
        companionItem('e', { subtype: 'cr_approved', bucket: 'update', title: 'CR-7 is approved', facts: { cr: 'CR-7' } }),
        companionItem('f', { title: 'Email from Yuka', summary: 'Offsite — 1 unread', source: 'email', subtype: 'email_unread', bucket: 'update', severity: 'digest' }),
      ],
    });
    const toggles = () => Array.from(document.querySelectorAll('.companion-fold__summary:not(.companion-reminder-add), .companion-hit[aria-expanded]'), (el) => el.getAttribute('aria-expanded'));
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    // On your plate, Tucked away, and Yuka's two mails inside it; a reminder's form is not a fold.
    expect(toggles()).toEqual(['true', 'true', 'true']);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(toggles()).toEqual(['false', 'false']);
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
  });

  it('marks seen the new items it has on screen, not the ones still folded away', () => {
    const { view } = today();
    expect(mocks.seen).toHaveBeenCalledTimes(1);
    expect(mocks.seen).toHaveBeenCalledWith([{ id: 'a', version: 'v1' }]);
    fireEvent.click(screen.getByRole('button', { name: /Tucked away/ }));
    expect(mocks.seen).toHaveBeenLastCalledWith([{ id: 'a', version: 'v1' }, { id: 'c', version: 'v1' }, { id: 'd', version: 'v1' }]);
    // Marked seen: the dot stays for this visit.
    view.rerender(<CompanionToday snapshot={companionSnapshot({ items: items.map((entry) => ({ ...entry, status: 'seen' as const })) })}
      arrivals={{}} onOpenItem={vi.fn()} onAsk={vi.fn()} onOpenSettings={vi.fn()} />);
    const row = document.querySelector('[data-item-id="a"]')!;
    expect(within(row as HTMLElement).getByLabelText('New')).toBeTruthy();
    expect(document.querySelector('[data-item-id="b"] [aria-label="New"]')).toBeNull();
  });

  it('marks a changed version even when the same ids remain on screen', () => {
    const { view } = today();
    view.rerender(<CompanionToday snapshot={companionSnapshot({ items: items.map((item) => ({ ...item, version: 'r2' })) })}
      arrivals={{}} onOpenItem={vi.fn()} onAsk={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(mocks.seen).toHaveBeenLastCalledWith([{ id: 'a', version: 'r2' }]);
  });

  it('leaves new items new while the window is in the background', () => {
    hasFocus.mockReturnValue(false);
    today();
    expect(mocks.seen).not.toHaveBeenCalled();
  });

  it('brings the item a notice is about into view, opening the fold it sits in, and highlights it briefly', async () => {
    vi.useFakeTimers();
    // jsdom has no scrollIntoView: record which rows were brought into view.
    const scrolled: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push((this as HTMLElement).dataset.itemId ?? '');
    };
    try {
      today();
      act(() => openCompanionPanel({ tab: 'today', focusItem: 'd' }));
      const row = document.querySelector('[data-item-id="d"]')!;
      expect(row).toBeTruthy();
      expect(screen.getByRole('button', { name: /Tucked away/ }).getAttribute('aria-expanded')).toBe('true');
      expect(row.hasAttribute('data-focused')).toBe(true);
      expect(scrolled).toEqual(['d']);
      // Taken once: coming back to Today later does not jump to it again.
      expect(getCompanionPanelState().focusItem).toBeNull();
      act(() => { vi.advanceTimersByTime(1_600); });
      expect(document.querySelector('[data-item-id="d"]')!.hasAttribute('data-focused')).toBe(false);
      // Asked again: highlighted again.
      act(() => openCompanionPanel({ tab: 'today', focusItem: 'd' }));
      expect(document.querySelector('[data-item-id="d"]')!.hasAttribute('data-focused')).toBe(true);
      expect(scrolled).toEqual(['d', 'd']);
    } finally {
      if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor);
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
      vi.useRealTimers();
    }
  });

  it('opens just Today for an item that is no longer open', () => {
    today();
    act(() => openCompanionPanel({ tab: 'today', focusItem: 'gone' }));
    expect(screen.getByRole('button', { name: /Tucked away/ }).getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-focused]')).toBeNull();
    expect(getCompanionPanelState()).toMatchObject({ open: true, tab: 'today', focusItem: null });
  });

  it('says how fresh the rows are: the last check by the ⟳ in the header, when a check-in last really looked under them', async () => {
    mocks.check.mockRejectedValueOnce(new CompanionApiError(409, 'not the owner', { code: 'not_owner' }));
    const looked = new Date();
    looked.setHours(9, 5, 0, 0);
    today({ activity: [run({ finishedAt: looked.getTime() })] });
    const activity = screen.getByLabelText('Activity');
    expect(activity.textContent).toContain('Michi looked at 09:05');
    expect(activity.textContent).not.toContain('turns today');
    expect(within(activity).queryByRole('button', { name: 'Check now' })).toBeNull();
    const refresh = screen.getByRole('button', { name: 'Check now' });
    expect(refresh.textContent).toBe('Check now');
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Another Michi window is doing the checking'));
    // Activity… and Settings are in the panel's ⋯ menu, not a link under the rows.
    expect(within(activity).queryByRole('button')).toBeNull();
  });

  it('says how long ago the sources were checked on the ⟳', () => {
    const base = companionSnapshot().status;
    today({ status: { ...base, lastCheckAt: Date.now() - 12 * 60_000 } });
    expect(screen.getByRole('button', { name: 'Check now' }).textContent).toBe('12m ago');
  });

  it('says nothing about looking when no check-in has looked yet', () => {
    today({ activity: [run({ outcome: 'error', detail: null, finishedAt: null })] });
    expect(screen.queryByLabelText('Activity')).toBeNull();
    expect(screen.queryByText(/looked at/)).toBeNull();
  });
});

describe('what Michi can’t do, above everything else', () => {
  const auth = companionItem('mw', { source: 'system', subtype: 'system_auth', bucket: 'needs_you', title: 'Auth session expired', target: null });

  it('says which sources a dead Auth hides, and checks again once the user refreshed credentials', async () => {
    mocks.check.mockResolvedValueOnce(undefined);
    today({ items: [...items, auth] });
    const health = screen.getByLabelText('What Michi can’t do');
    expect(health.textContent).toContain('Auth expired, so Michi can’t see your CRs, pipelines, mail and calendar. Refresh your credentials, then check again.');
    fireEvent.click(within(health).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(mocks.check).toHaveBeenCalledWith(undefined));
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('names only the sources the user kept on', () => {
    const base = companionSnapshot().settings;
    today({ items: [auth], settings: { ...base, sources: { ...base.sources, email: { ...base.sources.email, enabled: false }, calendar: { ...base.sources.calendar, enabled: false } } } });
    expect(screen.getByLabelText('What Michi can’t do').textContent).toContain('can’t see your CRs and pipelines');
  });

  it('retries the one source that failed', async () => {
    mocks.check.mockResolvedValueOnce(undefined);
    today({ items: [companionItem('se', { source: 'system', subtype: 'system_source_error', title: 'Couldn’t check your CRs', summary: 'The request timed out.', facts: { source: 'cr', error: 'timeout', failures: 2 }, target: null })] });
    const health = screen.getByLabelText('What Michi can’t do');
    expect(health.textContent).toContain('Michi can’t check your CRs right now: it took too long.');
    fireEvent.click(within(health).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(mocks.check).toHaveBeenCalledWith(['cr']));
  });

  it('says when it could not think, so the rows below are not read as its judgement', () => {
    const started = new Date();
    started.setHours(8, 30, 0, 0);
    const { onOpenSettings } = today({
      items,
      activity: [
        run({ id: 'cmr-2', outcome: 'error', detail: 'Claude needs a login. Run claude login.', startedAt: started.getTime() + 3_600_000, finishedAt: started.getTime() + 3_601_000 }),
        run({ id: 'cmr-1', outcome: 'error', detail: 'Claude needs a login.', startedAt: started.getTime(), finishedAt: started.getTime() + 1_000 }),
      ],
    });
    const health = screen.getByLabelText('What Michi can’t do');
    expect(health.textContent).toContain('Michi hasn’t been able to think since 08:30 — at least 2 check-ins failed: Claude needs a login. What follows is ranked by rule, not chosen by Michi.');
    fireEvent.click(within(health).getByRole('button', { name: 'Open settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('says nothing when Michi can see and think', () => {
    today({ activity: [run()] });
    expect(screen.queryByLabelText('What Michi can’t do')).toBeNull();
  });
});

/** "Moved by <name>" is one row of Everything else; its lines open under it. */
function openMoved(name = 'Michi'): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Moved by ${name}`) }));
  return screen.getByRole('region', { name: 'Everything else' });
}

describe('what a check-in did on Today (DESIGN-v2 §2.7)', () => {
  const change = (overrides: Partial<CompanionCheckinChangeDto>): CompanionCheckinChangeDto => ({
    id: 'crc-1', runId: 'cmr-1', targetKind: 'item', targetId: 'gone', version: 'r1', action: 'dismiss', reason: 'merged yesterday',
    title: 'CR-9 needs attention', at: Date.now() - 3_600_000, undoneAt: null, standing: true, snoozedUntil: null, ...overrides,
  });
  const snooze = (overrides: Partial<CompanionCheckinChangeDto>) => change({
    id: 'crc-2', targetId: 'later', action: 'snooze', reason: 'after the meeting', title: 'Pipeline alarm', snoozedUntil: Date.now() + 3_600_000, ...overrides,
  });

  it('lists what it took off Today, by the agent’s name with its reason, and Undo puts it back', async () => {
    mocks.act.mockResolvedValueOnce(companionItem('gone', { title: 'CR-9 needs attention', status: 'seen' }));
    today({ checkinChanges: [change({}), snooze({})] });
    const summary = screen.getByRole('button', { name: /^Moved by Michi/ });
    expect(summary.querySelector('.companion-fold__count')?.textContent).toBe('2');
    const moved = openMoved();
    const dismissed = moved.querySelector<HTMLElement>('[data-moved-item-id="gone"]')!;
    expect(dismissed.textContent).toContain('CR-9 needs attention');
    expect(dismissed.querySelector('.companion-moved__by')!.textContent).toBe('Dismissed by Michi — merged yesterday');
    // Undo and the feedback are two steps, apart.
    expect([...dismissed.querySelectorAll('.companion-moved__acts button')].map((button) => button.textContent)).toEqual(['Undo', 'Should have told me']);
    expect(moved.querySelector('[data-moved-item-id="later"]')!.textContent).toContain('Snoozed by Michi — after the meeting');
    fireEvent.click(within(dismissed).getByRole('button', { name: 'Undo: CR-9 needs attention' }));
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('gone', { action: 'restore', version: 'r1' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Put “CR-9 needs attention” back on Today'));
  });

  it('says so when Undo fails', async () => {
    mocks.act.mockRejectedValueOnce(new Error('Item not found'));
    today({ checkinChanges: [change({})] });
    openMoved();
    fireEvent.click(screen.getByRole('button', { name: 'Undo: CR-9 needs attention' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Couldn’t put it back: Item not found'));
  });

  it('leaves out what was undone, what is back on Today, what a later change replaced, and what is older than a day', () => {
    today({
      checkinChanges: [
        // Newest first: the restore replaced the earlier dismissal of the same item.
        change({ id: 'crc-new', targetId: 'twice', action: 'restore', at: Date.now() - 60_000 }),
        change({ id: 'crc-old', targetId: 'twice', action: 'dismiss', at: Date.now() - 120_000 }),
        change({ id: 'crc-undone', targetId: 'undone', undoneAt: Date.now() - 1_000 }),
        change({ id: 'crc-back', targetId: 'a', title: 'CR-1 needs attention' }),
        change({ id: 'crc-stale', targetId: 'stale', at: Date.now() - 25 * 3_600_000 }),
        change({ id: 'crc-goal', targetKind: 'goal', targetId: 'g1', action: 'remove' }),
      ],
    });
    expect(screen.queryByRole('button', { name: /^Moved by Michi/ })).toBeNull();
  });

  it('says which item on Today it brought back, and why', () => {
    today({ checkinChanges: [change({ targetId: 'a', action: 'restore', reason: 'a new comment came in', title: 'CR-1 needs attention' })] });
    const row = document.querySelector<HTMLElement>('[data-item-id="a"]')!;
    expect(row.textContent).toContain('Brought back by Michi — a new comment came in');
    expect(document.querySelector('[data-item-id="b"]')!.textContent).not.toContain('Brought back');
  });

  describe('credits it only with what still stands (W3-F3-review #1)', () => {
    it('leaves out a snooze that ran out before the user dismissed the item, and a dismissal its source resolved since', () => {
      today({
        checkinChanges: [
          // The backend's Undo-all check: the item is no longer as the change left it.
          snooze({ id: 'crc-woke', targetId: 'woke', standing: false, snoozedUntil: Date.now() - 60_000 }),
          change({ id: 'crc-resolved', targetId: 'resolved', standing: false }),
        ],
      });
      expect(screen.queryByRole('button', { name: /^Moved by Michi/ })).toBeNull();
    });

    it('says nothing on an item that is back because the user’s own snooze ran out', () => {
      today({ checkinChanges: [change({ targetId: 'a', action: 'restore', reason: 'a new comment came in', standing: false })] });
      expect(document.querySelector('[data-item-id="a"]')!.textContent).not.toContain('Brought back');
    });

    it('keeps a snooze listed until it ends, past a day, and not after', () => {
      const longAgo = Date.now() - 3 * 24 * 3_600_000;
      today({
        checkinChanges: [
          snooze({ id: 'crc-week', targetId: 'week', title: 'Quarterly review', at: longAgo, snoozedUntil: Date.now() + 4 * 24 * 3_600_000 }),
          snooze({ id: 'crc-over', targetId: 'over', title: 'Old alarm', at: longAgo, snoozedUntil: Date.now() - 60_000 }),
        ],
      });
      const moved = openMoved();
      expect(moved.querySelector('[data-moved-item-id="week"]')!.textContent).toContain('Snoozed by Michi — after the meeting');
      expect(moved.querySelector('[data-moved-item-id="over"]')).toBeNull();
    });

    it('does not say an Undo worked when the item could not come back: it resolved meanwhile', async () => {
      mocks.act.mockResolvedValueOnce(companionItem('gone', { title: 'CR-9 needs attention', status: 'resolved', resolvedAt: Date.now() }));
      today({ checkinChanges: [change({})] });
      openMoved();
      fireEvent.click(screen.getByRole('button', { name: 'Undo: CR-9 needs attention' }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('“CR-9 needs attention” is no longer open, so it can’t go back on Today'));
      expect(mocks.toast).not.toHaveBeenCalledWith('Put “CR-9 needs attention” back on Today');
    });

    it('does not say an Undo put it on Today when its source is off', async () => {
      mocks.act.mockResolvedValueOnce(companionItem('gone', { title: 'CR-9 needs attention', status: 'seen' }));
      const base = companionSnapshot().settings;
      today({ checkinChanges: [change({})], settings: { ...base, sources: { ...base.sources, cr: { ...base.sources.cr, enabled: false } } } });
      openMoved();
      fireEvent.click(screen.getByRole('button', { name: 'Undo: CR-9 needs attention' }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Put “CR-9 needs attention” back, but its source is off in Settings, so Today doesn’t show it'));
      expect(mocks.toast).not.toHaveBeenCalledWith('Put “CR-9 needs attention” back on Today');
    });
  });

  it('uses the name the user gave it', () => {
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ settings: { ...companionSnapshot().settings, displayName: 'Robin' } }) });
    try {
      today({ checkinChanges: [change({})] });
      const moved = openMoved('Robin');
      expect(moved.textContent).toContain('Dismissed by Robin — merged yesterday');
    } finally {
      resetCompanionStoreForTests();
    }
  });
});

describe('reminders on Today', () => {
  const reminder: CompanionReminderDto = {
    id: 'rem-1', kind: 'time', text: 'Send the status mail', at: null, dailyAt: '16:00', itemId: null, until: null,
    status: 'active', createdAt: 1, firedAt: null,
  };

  it('pauses a reminder and adds one for tomorrow morning', async () => {
    mocks.setReminder.mockResolvedValueOnce({ ...reminder, status: 'paused' });
    mocks.addReminder.mockResolvedValueOnce({ ...reminder, id: 'rem-2', text: 'Ping Alex', dailyAt: null, at: 5 });
    today({ reminders: [reminder] });
    const section = screen.getByRole('region', { name: 'Reminders and watches' });
    expect(within(section).getByText('Workdays at 16:00')).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Pause: Send the status mail' }));
    await waitFor(() => expect(mocks.setReminder).toHaveBeenCalledWith('rem-1', 'paused'));
    // Adding waits behind its row; the form opens in place (a sheet on a phone).
    expect(within(section).queryByRole('textbox', { name: 'Reminder' })).toBeNull();
    fireEvent.click(within(section).getByRole('button', { name: 'Remind me…', expanded: false }));
    fireEvent.change(within(section).getByRole('textbox', { name: 'Reminder' }), { target: { value: 'Ping Alex' } });
    expect(within(section).getByRole('radio', { name: 'Tomorrow 9:00' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(section).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(mocks.addReminder).toHaveBeenCalled());
    const [input] = mocks.addReminder.mock.calls[0];
    expect(input.text).toBe('Ping Alex');
    expect(new Date(input.at).getHours()).toBe(9);
    await waitFor(() => expect(within(section).queryByRole('textbox', { name: 'Reminder' })).toBeNull());
  });
});


/** A check's source as the backend sends it. */
function lane(kind: CompanionCheckSource['kind'], overrides: Partial<CompanionCheckSource> = {}): CompanionCheckSource {
  return { kind, state: 'queued', total: null, done: 0, reading: [], detail: null, changed: [], created: [], resolved: [], unchanged: [], ...overrides };
}

function check(sources: CompanionCheckSource[], overrides: Partial<CompanionCheckDto> = {}): CompanionCheckDto {
  return { id: 'check-1', seq: 1, startedAt: Date.now() - 2_000, finishedAt: null, sources, look: 'waiting', ...overrides };
}

const markOf = (title: string) => screen.getByText(title).closest('[data-item-ids]')!.getAttribute('data-check');

describe('the refresh: a Check now shown as it runs', () => {
  it('marks each row where it stands while the sources read, and the ⟳ is busy', () => {
    today();
    act(() => noteCompanionCheck(check([
      lane('cr', { state: 'running', total: 3, done: 1, reading: ['cr:a:mine'] }),
      lane('pipeline'),
      lane('email', { state: 'running' }),
      lane('calendar', { state: 'ok', unchanged: ['d'] }),
    ])));
    const refresh = screen.getByRole('button', { name: 'Checking' });
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(refresh.textContent).toBe('Checking…');
    const strip = screen.getByRole('status');
    expect(within(strip).getByLabelText('CRs: 1/3').textContent).toContain('1/3');
    expect(within(strip).getByLabelText('Pipelines: waiting')).toBeTruthy();
    expect(within(strip).getByLabelText('Calendar: done')).toBeTruthy();
    expect(within(strip).getByLabelText('Michi: looks after the sources')).toBeTruthy();
    expect(screen.getAllByLabelText('Reading'), 'one spinner for the CR read now, one for the fold the email waits in; none per email').toHaveLength(2);
    expect(markOf(CR_ROW)).toBe('reading');
    expect(within(screen.getByText(CR_ROW).closest<HTMLElement>('[data-item-ids]')!).getByLabelText('Reading')).toBeTruthy();
    expect(markOf('Checkout failed in production')).toBe('queued');
    // The email waits in the fold: its source reads every item in one call, so the fold reads with it.
    expect(screen.getByRole('button', { name: /Tucked away/ }).closest('.companion-fold')!.getAttribute('data-check')).toBe('reading');
  });

  it('sums up once the sources are done; a count lights its rows', () => {
    today();
    act(() => noteCompanionCheck(check([lane('cr', { state: 'ok', changed: ['a'] })], { finishedAt: Date.now(), look: 'waiting' })));
    expect(within(screen.getByRole('status')).queryByLabelText(/^Michi:/), 'no look said before one starts').toBeNull();
    act(() => noteCompanionCheck(check([
      lane('cr', { state: 'ok', changed: ['a'] }),
      lane('pipeline', { state: 'ok', unchanged: ['b'] }),
    ], { finishedAt: Date.now(), look: 'running', seq: 2 })));
    const strip = screen.getByRole('status');
    expect(within(strip).queryByLabelText(/CRs:/)).toBeNull();
    expect(strip.textContent).toContain('2 read');
    expect(within(strip).getByLabelText('Michi: looking')).toBeTruthy();
    expect(markOf(CR_ROW)).toBe('changed');
    expect(screen.getByText('Updated')).toBeTruthy();
    expect(markOf('Checkout failed in production')).toBe('same');
    expect(screen.getByRole('button', { name: 'Check now' }).getAttribute('aria-busy')).toBeNull();
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 0; });
    fireEvent.click(within(strip).getByRole('button', { name: '1 updated' }));
    raf.mockRestore();
    expect(screen.getByText(CR_ROW).closest('[data-item-ids]')!.hasAttribute('data-focused')).toBe(true);
  });

  it('says No changes when nothing moved, and which sources it could not read', () => {
    today();
    act(() => noteCompanionCheck(check([
      lane('cr', { state: 'error', detail: 'Auth session expired - refresh your credentials' }),
      lane('pipeline', { state: 'ok', unchanged: ['b'] }),
    ], { finishedAt: Date.now(), look: 'none' })));
    const strip = screen.getByRole('status');
    expect(strip.textContent).toContain('CRs not read');
    expect(strip.textContent).not.toContain('No changes');
    expect(within(strip).queryByLabelText(/^Michi:/)).toBeNull();
    expect(markOf(CR_ROW)).toBe('unread');
    expect(screen.getByText('Not read')).toBeTruthy();
    act(() => noteCompanionCheck(check([lane('pipeline', { state: 'ok', unchanged: ['b'] })], { id: 'check-2', startedAt: Date.now(), finishedAt: Date.now(), look: 'none' })));
    expect(screen.getByRole('status').textContent).toContain('No changes');
  });

  it('holds a row the check resolved a moment, struck through, then lets it go in one frame', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { view } = today();
      act(() => noteCompanionCheck(check([lane('pipeline', { state: 'running' })])));
      expect(markOf('Checkout failed in production'), 'read in its source\'s one call: it waits, the lane spins').toBe('batch');
      act(() => noteCompanionCheck(check([lane('pipeline', { state: 'ok', resolved: ['b'] })], { finishedAt: Date.now(), look: 'none', seq: 2 })));
      view.rerender(<CompanionToday snapshot={companionSnapshot({ items: items.filter((item) => item.id !== 'b') })} arrivals={{}} onOpenItem={vi.fn()} onAsk={vi.fn()} onOpenSettings={vi.fn()} />);
      expect(markOf('Checkout failed in production')).toBe('resolved');
      expect(screen.getByText('Resolved')).toBeTruthy();
      act(() => { vi.advanceTimersByTime(RESOLVED_HOLD_MS - 50); });
      expect(markOf('Checkout failed in production')).toBe('resolved');
      act(() => { vi.advanceTimersByTime(50); });
      // Its exit is a poll's: no collapse (TR-28); the presence settles on the next frame.
      vi.useRealTimers();
      await waitFor(() => expect(screen.queryByText('Checkout failed in production')).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows nothing for a check that never finished, long ago (a restart forgot it)', () => {
    today();
    act(() => noteCompanionCheck(check([lane('cr', { state: 'running' })], { startedAt: Date.now() - 7 * 60_000 })));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(CR_ROW).closest('[data-item-ids]')!.hasAttribute('data-check')).toBe(false);
  });
});
