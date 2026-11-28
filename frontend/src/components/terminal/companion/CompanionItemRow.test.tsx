import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionItemDto } from 'michi-shared';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { companionSnoozeTimes } from '../../../state/companion/companionView';
import { companionTodayView, type CompanionTodayEntry } from '../../../state/companion/companionToday';
import { CompanionItemLine, CompanionItemRow, companionLinesMix, type CompanionRestored } from './CompanionItemRow';
import { CompanionWorkProvider } from './CompanionItemWork';

const mocks = vi.hoisted(() => ({
  act: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../MentionEditor', () => import('../../../test/mentionEditorStub'));
vi.mock('../../../state/companion/companionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/companion/companionStore')>()),
  actOnCompanionItem: mocks.act,
}));

const NOW = 10_000_000;

/** What Today would draw for these items, so a row is tested as the panel builds it. */
function entries(items: CompanionItemDto[]) {
  const snapshot = companionSnapshot({ items });
  return companionTodayView({ items: snapshot.items, settings: snapshot.settings, activity: [] }, NOW);
}

const cr = companionItem('cmi-1', {
  title: 'CR-1 needs attention', summary: '2 unresolved comments', changedAt: NOW - 5 * 60_000,
  facts: { cr: 'CR-1', threadsAwaitingYou: 2 },
});
const CR_ROW = 'CR-1 has 2 comments waiting for your reply';

function waitingEntry(items: CompanionItemDto[] = [cr]): CompanionTodayEntry {
  return entries(items).waiting.rows[0];
}

/** What the check-ins did to the first item, as Today hands it to a row. */
function restore(change: { action: 'restore' | 'snooze'; reason: string; standing: boolean }, id = 'cmi-1'): CompanionRestored {
  return new Map([[id, change]]);
}

/** The fold state Today owns, so a group's summary line really opens its members. */
function Host({ children }: { children(open: Set<string>, toggle: (key: string) => void): React.ReactNode }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return <>{children(open, toggle)}</>;
}

function row(entry: CompanionTodayEntry, overrides: Partial<React.ComponentProps<typeof CompanionItemRow>> = {}) {
  const props = { entry, clock: NOW, onOpen: vi.fn(), onAsk: vi.fn(), ...overrides };
  render(<Host>{(open, toggle) => <CompanionItemRow {...props} open={props.open ?? open} onToggle={props.onToggle ?? toggle} />}</Host>);
  return props;
}

function line(entry: CompanionTodayEntry, overrides: Partial<React.ComponentProps<typeof CompanionItemLine>> = {}) {
  const props = { entry, clock: NOW, onOpen: vi.fn(), ...overrides };
  render(<Host>{(open, toggle) => <CompanionItemLine {...props} open={props.open ?? open} onToggle={props.onToggle ?? toggle} />}</Host>);
  return props;
}

/** The rest of an item's steps, in the submenu its menu's More opens beside it (owner, 2026-11-24; 2026-11-26). */
async function openMore(): Promise<void> {
  fireEvent.click(screen.getByRole('menuitem', { name: 'More' }));
  await screen.findByRole('menuitem', { name: 'Snooze for 1 hour' });
}

beforeEach(() => {
  mocks.act.mockReset().mockImplementation(async (id: string) => ({ ...cr, id }));
  mocks.toast.mockReset();
  mocks.toast.error.mockReset();
});

describe('one row of Waiting on you', () => {
  it('says what waits, since when and where it is from, and opens it or asks about it', async () => {
    const props = row(waitingEntry(), { showNew: true });
    expect(screen.getByText(CR_ROW)).toBeTruthy();
    expect(screen.getByText('2 unresolved comments')).toBeTruthy();
    expect(screen.getByText('5m ago')).toBeTruthy();
    expect(screen.getByLabelText('New')).toBeTruthy();
    expect(screen.getByLabelText('Code review')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Open the CR: ${CR_ROW}` }));
    expect(props.onOpen).toHaveBeenCalledWith(cr);
    // Asking is in Michi's part of the menu (and the swipe tray's on a phone), not a button under the words.
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    expect(screen.getByText('Michi')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Ask Michi…/ }));
    await waitFor(() => expect(props.onAsk).toHaveBeenCalledWith(cr));
  });

  it('shows who it is from and its facts as tags, and keeps Michi’s reason behind Why', async () => {
    const mail = companionItem('mail', {
      source: 'email', subtype: 'email_unread', bucket: 'update', severity: 'digest', title: 'Email from HR', summary: 'Year-end filing — due soon', changedAt: NOW - 60_000,
      target: { kind: 'url', url: 'https://outlook.office.com' }, triageNotice: 'held',
      triage: { choice: 'keep', reason: 'A filing task that can wait until the deadline.', ask: 'What do I file?', by: 'model', due: '11/24 18:00' },
    });
    row(waitingEntry([mail]));
    expect(screen.getByText('Due 11/24 18:00').closest('.companion-tag')?.getAttribute('data-tone')).toBe('due');
    expect(screen.getByRole('img', { name: 'Didn’t notify you' })).toBeTruthy();
    expect(screen.queryByText('A filing task that can wait until the deadline.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Year-end filing' }));
    await openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Why Michi put it here' }));
    expect(await screen.findByText('A filing task that can wait until the deadline.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Year-end filing' }));
    await openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide why' }));
    await waitFor(() => expect(screen.queryByText('A filing task that can wait until the deadline.')).toBeNull());
  });

  it('opens its menu on a right click or a long press too', () => {
    row(waitingEntry());
    fireEvent.contextMenu(screen.getByText(CR_ROW), { clientX: 40, clientY: 60 });
    expect(screen.getByRole('menuitem', { name: /^Tomorrow 9:00/ })).toBeTruthy();
  });

  it('says how long ago the object itself moved, not when Michi first saw it', () => {
    // Michi saw it a minute ago; the CR was last touched two hours ago.
    row(waitingEntry([{ ...cr, changedAt: NOW - 60_000, facts: { ...cr.facts, lastTouchedAt: NOW - 2 * 3_600_000 } }]));
    expect(screen.getByText('2h ago')).toBeTruthy();
    expect(screen.queryByText('1m ago')).toBeNull();
  });

  it('offers the one step the kind of row allows: a reminder is finished here, not opened', async () => {
    row(waitingEntry([companionItem('rem', { source: 'system', subtype: 'reminder_due', title: 'Ask Casey about the launch', changedAt: NOW })]));
    fireEvent.click(screen.getByRole('button', { name: 'Done: Ask Casey about the launch' }));
    expect(mocks.act).toHaveBeenCalledWith('rem', { action: 'dismiss' });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Done', expect.objectContaining({ description: 'Ask Casey about the launch' })));
  });

  it('opens on a click anywhere on the row, but a step that finishes something stays on its button', () => {
    row(waitingEntry());
    row(waitingEntry([companionItem('rem', { source: 'system', subtype: 'reminder_due', title: 'Ask Yuka about the launch', changedAt: NOW })]));
    // companion-hit stretches over its row (companion.css); there is no button under the words.
    expect(screen.getByRole('button', { name: `Open the CR: ${CR_ROW}` }).classList).toContain('companion-hit');
    expect(screen.getByRole('button', { name: 'Done: Ask Yuka about the launch' }).classList).not.toContain('companion-hit');
    expect(screen.queryByRole('button', { name: /^Open the CR$/ })).toBeNull();
  });

  it('says a check-in brought it back, with its reason as plain text (DESIGN-v2 §2.7)', () => {
    row(waitingEntry(), { restored: restore({ action: 'restore', reason: 'a new comment\u202E came in', standing: true }) });
    const by = document.querySelector<HTMLElement>('.companion-row__by')!;
    expect(by.textContent).toBe('Brought back by Michi — a new comment⟨hidden character⟩ came in');
    expect(screen.getByTitle('Not shown on screen: U+202E')).toBeTruthy();
  });

  it('says nothing for another change a check-in made, or none', () => {
    row(waitingEntry(), { restored: restore({ action: 'snooze', reason: 'later', standing: true }) });
    expect(document.querySelector('.companion-row__by')).toBeNull();
  });

  it('says nothing for a restore that no longer stands: the item is back for another reason (W3-F3-review #1)', () => {
    row(waitingEntry(), { restored: restore({ action: 'restore', reason: 'a new comment came in', standing: false }) });
    expect(document.querySelector('.companion-row__by')).toBeNull();
  });

  it('has no step without somewhere to go, and still lets the user ask', () => {
    row(waitingEntry([{ ...cr, target: null }]));
    expect(screen.queryByRole('button', { name: /^Open the CR:/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    expect(screen.getByRole('menuitem', { name: /^Ask Michi…/ })).toBeTruthy();
  });

  it('snoozes for an hour, says so, and Undo restores it', async () => {
    row(waitingEntry());
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    // The everyday steps are on the menu; the rest are behind More….
    expect(screen.queryByRole('menuitem', { name: 'Snooze for 1 hour' })).toBeNull();
    await openMore();
    const before = Date.now();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Snooze for 1 hour' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const [id, action] = mocks.act.mock.calls[0];
    expect(id).toBe('cmi-1');
    expect(action.action).toBe('snooze');
    expect(action.until).toBeGreaterThanOrEqual(before + 3_600_000 - 1_000);
    const [text, options] = mocks.toast.mock.calls[0];
    expect(text).toBe('For an hour');
    expect(options.description).toBe(CR_ROW);
    options.action.onClick();
    expect(mocks.act).toHaveBeenLastCalledWith('cmi-1', { action: 'restore' });
  });

  it('marks it done, and says why when the backend refuses', async () => {
    mocks.act.mockRejectedValueOnce(new Error('Item not found'));
    row(waitingEntry());
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Done/ }));
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('cmi-1', { action: 'dismiss' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(`Couldn’t update “${CR_ROW}”: Item not found`));
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('marks it done on a swipe right and snoozes it until tomorrow on a swipe left', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect);
    try {
      row(waitingEntry());
      const target = screen.getByText(CR_ROW);
      const swipe = (xs: number[]) => {
        fireEvent.touchStart(target, { touches: [{ identifier: 1, clientX: xs[0], clientY: 100 }] });
        for (const x of xs.slice(1)) fireEvent.touchMove(target, { touches: [{ identifier: 1, clientX: x, clientY: 100 }] });
        fireEvent.touchEnd(target, { touches: [] });
      };
      swipe([100, 120, 250]);
      await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('cmi-1', { action: 'dismiss' }));
      // Still listed here, so it slides back in before the next swipe.
      await waitFor(() => expect(target.closest<HTMLElement>('.companion-row__host')!.dataset.swipe).toBeUndefined());

      // A long swipe left (past the tray) snoozes.
      swipe([290, 270, 60]);
      await waitFor(() => expect(mocks.act).toHaveBeenCalledTimes(2));
      expect(mocks.act).toHaveBeenLastCalledWith('cmi-1', { action: 'snooze', until: companionSnoozeTimes(Date.now()).tomorrow });
      await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith('Until tomorrow', expect.anything()));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('leaves Ask and Tomorrow open after a short swipe left', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect);
    try {
      const props = row(waitingEntry());
      const target = screen.getByText(CR_ROW);
      fireEvent.touchStart(target, { touches: [{ identifier: 1, clientX: 260, clientY: 100 }] });
      fireEvent.touchMove(target, { touches: [{ identifier: 1, clientX: 240, clientY: 100 }] });
      fireEvent.touchMove(target, { touches: [{ identifier: 1, clientX: 140, clientY: 100 }] });
      fireEvent.touchEnd(target, { touches: [] });
      const host = target.closest<HTMLElement>('.companion-row__host')!;
      expect(host.dataset.swipeOpen).toBe('');
      expect(mocks.act).not.toHaveBeenCalled();
      const tray = host.querySelector<HTMLElement>('[data-swipe-tray]')!;
      fireEvent.click(tray.querySelector<HTMLElement>('.companion-row__tray-ask')!);
      expect(props.onAsk).toHaveBeenCalledWith(cr);
      fireEvent.click(tray.querySelector<HTMLElement>('.companion-row__tray-later')!);
      await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('cmi-1', { action: 'snooze', until: companionSnoozeTimes(Date.now()).tomorrow }));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('asks why it was not helpful, and can stop showing it', async () => {
    row(waitingEntry());
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    await openMore();
    // The rest opens beside the menu, which stays: More is open, Done still there.
    expect(screen.getByRole('menuitem', { name: 'More' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menuitem', { name: /^Done/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Not helpful' }));
    expect(await screen.findByRole('menuitem', { name: 'Already handled' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Too noisy' }));
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('cmi-1', { action: 'feedback', feedback: 'down', reason: 'too_noisy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${CR_ROW}` }));
    await openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Don’t show this again' }));
    await waitFor(() => expect(mocks.act).toHaveBeenLastCalledWith('cmi-1', { action: 'mute' }));
  });

  it('names the agent, never “the Companion”: its own items’ source and the thanks for feedback (§1.5)', async () => {
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ settings: { ...companionSnapshot().settings, displayName: 'Robin' } }) });
    try {
      row(waitingEntry([companionItem('sys-1', { source: 'system', subtype: 'reminder_due', title: 'Reminder: call Sam', changedAt: NOW })]));
      expect(screen.getByTitle('Robin')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Reminder: call Sam' }));
      await openMore();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Not helpful' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Too noisy' }));
      await waitFor(() => expect(mocks.toast.mock.calls.at(-1)?.[0]).toBe('Thanks — Robin will take that into account'));
    } finally {
      resetCompanionStoreForTests();
    }
  });
});

describe('several items of one kind in one row', () => {
  const reviews = [
    companionItem('r1', { subtype: 'cr_review_requested', title: 'Review requested: CR-1', changedAt: NOW - 30 * 60_000, facts: { cr: 'CR-1', idleWorkdays: 1 } }),
    companionItem('r2', { subtype: 'cr_review_stale', title: 'CR-2 has waited', changedAt: NOW - 90 * 60_000, facts: { cr: 'CR-2', idleWorkdays: 4 } }),
  ];
  const GROUP = '2 CRs to review';

  it('reads as one row that opens the items behind it, oldest first', () => {
    const props = row(waitingEntry(reviews));
    expect(screen.getByText(GROUP)).toBeTruthy();
    expect(screen.getByText('CR-2, CR-1')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: GROUP, expanded: false });
    expect(screen.queryByText('CR-2 is waiting for your review')).toBeNull();
    fireEvent.click(toggle);
    const members = [...document.querySelectorAll<HTMLElement>('.companion-members [data-item-id]')].map((member) => member.dataset.itemId);
    expect(members).toEqual(['r2', 'r1']);
    // The group's click opens its members, never one of them.
    expect(props.onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review it: CR-2 is waiting for your review' }));
    expect(props.onOpen).toHaveBeenCalledWith(reviews[1]);
  });

  it('acts on every item at once', async () => {
    row(waitingEntry(reviews));
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${GROUP}` }));
    expect(screen.queryByRole('menuitem', { name: 'Snooze for 1 hour' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all done (2)' }));
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('r1', { action: 'dismiss' }));
    expect(mocks.act).toHaveBeenCalledWith('r2', { action: 'dismiss' });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('2 done', expect.objectContaining({ description: GROUP })));
    const [, options] = mocks.toast.mock.calls[0];
    options.action.onClick();
    expect(mocks.act).toHaveBeenCalledWith('r1', { action: 'restore' });
    expect(mocks.act).toHaveBeenCalledWith('r2', { action: 'restore' });
  });

  it('says on the item’s own row that a check-in brought it back, not on the row that counts them', () => {
    row(waitingEntry(reviews), { restored: restore({ action: 'restore', reason: 'a new comment came in', standing: true }, 'r2') });
    expect(document.querySelector('.companion-row__by')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: GROUP, expanded: false }));
    const member = document.querySelector<HTMLElement>('[data-item-id="r2"]')!;
    expect(member.textContent).toContain('Brought back by Michi — a new comment came in');
    expect(document.querySelector<HTMLElement>('[data-item-id="r1"]')!.textContent).not.toContain('Brought back');
  });

  it('never clears several on one flick: a swipe acts on a single item only', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect);
    try {
      row(waitingEntry(reviews));
      const target = screen.getByText(GROUP);
      fireEvent.touchStart(target, { touches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
      fireEvent.touchMove(target, { touches: [{ identifier: 1, clientX: 250, clientY: 100 }] });
      fireEvent.touchEnd(target, { touches: [] });
      await waitFor(() => expect(mocks.act).not.toHaveBeenCalled());
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('a folded line of On your plate or Everything else', () => {
  it('shows what it is, when it last moved and the same step in less weight', () => {
    const approved = companionItem('a1', { subtype: 'cr_approved', bucket: 'update', title: 'CR-7 is approved', summary: 'approved by Yuka · Add the retry', changedAt: NOW - 3 * 3_600_000, facts: { cr: 'CR-7' } });
    const props = line(entries([approved]).mine.folds[0].entries[0]);
    expect(screen.getByText('CR-7')).toBeTruthy();
    expect(screen.getByText('Add the retry')).toBeTruthy();
    expect(screen.getByText('3h ago')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Merge it: CR-7' }));
    expect(props.onOpen).toHaveBeenCalledWith(approved);
  });

  it('shows when a meeting starts', () => {
    const start = new Date(NOW);
    start.setMinutes(start.getMinutes() + 10, 0, 0);
    const clock = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    const meeting = companionItem('m', { source: 'calendar', subtype: 'meeting_soon', bucket: 'update', title: 'Meeting in 10 min: Standup', changedAt: NOW - 60_000, facts: { start: start.getTime() } });
    line(entries([meeting]).aside.entries[0]);
    expect(screen.getByText(clock)).toBeTruthy();
  });

  it('opens a sender’s mail in place, and clears it all from its menu', async () => {
    const mail = [
      companionItem('m1', { source: 'email', subtype: 'email_unread', bucket: 'update', title: 'Email from Yuka', summary: 'Launch date — 2 unread', changedAt: NOW - 20 * 60_000 }),
      companionItem('m2', { source: 'email', subtype: 'email_unread', bucket: 'update', title: 'Email from Yuka', summary: 'Rollback plan — 2 unread', changedAt: NOW - 40 * 60_000 }),
    ];
    line(entries(mail).aside.entries[0]);
    expect(screen.getByText('Yuka')).toBeTruthy();
    expect(screen.getByText('2 mails')).toBeTruthy();
    expect(screen.getByText('Rollback plan, Launch date')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yuka', expanded: false }));
    expect(screen.getByText('Launch date')).toBeTruthy();
    expect(screen.getByText('Rollback plan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Yuka' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all done (2)' }));
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('m1', { action: 'dismiss' }));
    expect(mocks.act).toHaveBeenCalledWith('m2', { action: 'dismiss' });
  });
});

describe('a line’s icon (owner, 2026-11-24)', () => {
  it('shows each line’s source when the lines around it come from more than one, and none where they are all one kind', () => {
    const mail = companionItem('m1', { source: 'email', subtype: 'email_unread', bucket: 'update', title: 'Email from Yuka', summary: 'Launch date', changedAt: NOW - 60_000 });
    const done = companionItem('d1', { source: 'michi', subtype: 'michi_done', bucket: 'update', title: 'Weekly audit', summary: 'Done', changedAt: NOW - 60_000 });
    const aside = entries([mail, done]).aside.entries;
    expect(companionLinesMix(aside)).toBe(true);
    line(aside[0], { withIcon: companionLinesMix(aside) });
    expect(screen.getByLabelText('Email')).toBeTruthy();
    const reviews = entries([
      companionItem('r1', { subtype: 'cr_review_requested', title: 'Review requested: CR-1', facts: { cr: 'CR-1' } }),
      companionItem('r2', { subtype: 'cr_review_stale', title: 'CR-2 has waited', facts: { cr: 'CR-2', idleWorkdays: 4 } }),
    ]).waiting.rows[0];
    expect(companionLinesMix(reviews.members ?? [])).toBe(false);
  });
});

describe('handing it to Michi (owner, 2026-11-23)', () => {
  const reviewItem = companionItem('rv', {
    source: 'cr', subtype: 'cr_review_requested', title: 'Review requested: CR-9', summary: 'casey · Parser fix', changedAt: NOW - 60_000,
    target: { kind: 'url', url: 'https://reviews.example.com/reviews/CR-9' },
    facts: { cr: 'CR-9', revision: 1, url: 'https://reviews.example.com/reviews/CR-9', author: 'casey', title: 'Parser fix' },
  });
  const workActions = () => ({
    workspaces: [{ id: 'ws-a', name: 'Chats' }, { id: 'ws-b', name: 'Project' }],
    defaultWorkspace: vi.fn(() => 'ws-a'),
    start: vi.fn(async () => {}),
    openWork: vi.fn(),
  });
  const withWork = (actions: ReturnType<typeof workActions>, overrides: Partial<React.ComponentProps<typeof CompanionItemRow>> = {}, items = [reviewItem]) => {
    const props = { entry: waitingEntry(items), clock: NOW, onOpen: vi.fn(), onAsk: vi.fn(), ...overrides };
    render(<CompanionWorkProvider value={actions}>
      <Host>{(open, toggle) => <CompanionItemRow {...props} open={open} onToggle={toggle} />}</Host>
    </CompanionWorkProvider>);
    return props;
  };
  const media = (query: string, phone = false) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: phone ? 400 : 1200 });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === query, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  });

  it('under a mouse its bar comes up with the item’s ✦, whose message the user edits before Start hands it over', async () => {
    media('(hover: hover) and (pointer: fine)');
    const actions = workActions();
    withWork(actions);
    const bar = await screen.findByRole('toolbar', { name: 'Actions' });
    fireEvent.click(within(bar).getByRole('button', { name: /Review/ }));
    // NewChatSheet's composer: "<✦ Review> in [📁 Chats ⌄]", the message, Start.
    const composer = await screen.findByRole('region', { name: 'Review' });
    const text = await within(composer).findByRole('textbox', { name: 'Message the assistant' }) as HTMLTextAreaElement;
    expect(text.value).toMatch(/^Review CR-9 \(https:\/\/reviews\.example\.com\/reviews\/CR-9\)/);
    // The row's result line is the start's to add, not the user's to edit; what stays theirs the message says itself.
    expect(text.value).not.toContain('Start your answer');
    expect(screen.queryByText(/stays yours/)).toBeNull();
    fireEvent.change(text, { target: { value: 'Only look at the parser' } });
    fireEvent.click(within(composer).getByRole('button', { name: 'Workspace: Chats' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Project' }));
    expect(within(composer).getByRole('button', { name: 'Workspace: Project' })).toBeTruthy();
    fireEvent.click(within(composer).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(actions.start).toHaveBeenCalledWith(reviewItem, expect.objectContaining({ id: 'review' }), 'Only look at the parser', 'ws-b'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Review' })).toBeNull());
  });

  it('keeps its bar in its own head, shown by CSS on hover, and up while its ⋯ menu is open', () => {
    media('(hover: hover) and (pointer: fine)');
    withWork(workActions());
    const host = document.querySelector<HTMLElement>('.companion-row__host')!;
    // companion.css: :hover on a host with data-bar shows its bar, keeps the fill and hands it the trailing slot.
    expect(host.hasAttribute('data-bar')).toBe(true);
    const bar = screen.getByRole('toolbar', { name: 'Actions' });
    expect(bar.parentElement).toBe(host.querySelector('.companion-row__head'));
    expect(host.hasAttribute('data-bar-menu')).toBe(false);
    fireEvent.click(within(bar).getByRole('button', { name: /^More actions for / }));
    expect(host.hasAttribute('data-bar-menu')).toBe(true);
  });

  it('has no bar under a finger', () => {
    media('none');
    withWork(workActions());
    expect(document.querySelector('.companion-row__host')!.hasAttribute('data-bar')).toBe(false);
    expect(screen.queryByRole('toolbar', { name: 'Actions' })).toBeNull();
  });

  it('puts its bar in the row’s trailing slot, which covers a reminder’s Done, so the bar carries it (owner, 2026-11-26)', () => {
    media('(hover: hover) and (pointer: fine)');
    const reminder = companionItem('rem', { source: 'system', subtype: 'reminder_due', title: 'Ask Casey about the launch', changedAt: NOW });
    withWork(workActions(), {}, [reminder]);
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Actions' })).getByRole('button', { name: 'Done: Ask Casey about the launch' }));
    expect(mocks.act).toHaveBeenCalledWith('rem', { action: 'dismiss' });
  });

  it('takes its keys on the row: M opens the ✦’s message, D marks it done', async () => {
    media('none');
    withWork(workActions());
    const hit = screen.getByRole('button', { name: /^Review it: / });
    fireEvent.keyDown(hit, { key: 'm' });
    const text = await screen.findByRole('textbox', { name: 'Message the assistant' });
    fireEvent.keyDown(text, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Message the assistant' })).toBeNull());
    fireEvent.keyDown(hit, { key: 'd' });
    await waitFor(() => expect(mocks.act).toHaveBeenCalledWith('rv', { action: 'dismiss' }));
  });

  it('shows what Michi found under its words, and opens that conversation; while it runs there is no ✦', () => {
    media('none');
    const actions = workActions();
    const done = { ...reviewItem, work: { id: 'w1', intent: 'review', label: 'Review', origin: 'prework' as const, workspaceId: 'ws-a', nodeId: 'n-w',
      startedAt: NOW - 1000, state: 'done' as const, summary: '2 issues, 1 nit', endedAt: NOW, stale: false } };
    withWork(actions, {}, [done]);
    fireEvent.click(screen.getByRole('button', { name: 'Michi: 2 issues, 1 nit. Open the conversation' }));
    expect(actions.openWork).toHaveBeenCalledWith(done);
  });

  it('on a phone a tap brings up its sheet: what Michi found, then Open, the ✦ and Ask', async () => {
    media('none', true);
    const actions = workActions();
    const props = withWork(actions);
    fireEvent.click(screen.getByRole('button', { name: 'Parser fix' }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('heading', { name: 'Parser fix' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Review' }));
    expect(await within(sheet).findByRole('textbox', { name: 'Message the assistant' })).toBeTruthy();
    // × leaves the message, not the sheet's item.
    fireEvent.click(within(within(sheet).getByRole('region', { name: 'Review' })).getByRole('button', { name: 'Close' }));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Review' })).toBeTruthy();
    expect(props.onOpen).not.toHaveBeenCalled();
  });
});
