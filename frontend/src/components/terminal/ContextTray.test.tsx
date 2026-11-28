import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDraftRecord } from 'michi-shared';
import type { PendingComment } from '../../state/chatTypes';
import { ContextTray, type ContextTrayProps } from './ContextTray';

const comment = (id: string, quotedText: string, body: string, createdAt = 1): PendingComment => ({ id, quotedText, body, createdAt });

function mount(overrides: Partial<ContextTrayProps> = {}) {
  const props: ContextTrayProps = {
    comments: [comment('c1', 'the first passage', 'tighten this'), comment('c2', 'the second passage', 'and this')],
    quotedText: null,
    quoteMeta: null,
    quoteMaxLines: 2,
    afterMount: { current: false },
    onEditComment: vi.fn(),
    onRemoveComment: vi.fn(),
    onDismissQuote: vi.fn(),
    ...overrides,
  };
  // The pane and its composer: where the keyboard goes once nothing is left.
  const ui = (next: ContextTrayProps) => (
    <div className="terminal-pane">
      <div className="terminal-composer">
        <ContextTray {...next} />
        <div role="textbox" aria-label="Message" contentEditable suppressContentEditableWarning tabIndex={0} />
      </div>
    </div>
  );
  const view = render(ui(props));
  return { props, rerender: (next: Partial<ContextTrayProps>) => view.rerender(ui({ ...props, ...next })) };
}

const tray = () => screen.getByRole('group', { name: 'Sent with your message' });
const row = () => tray().querySelector('.t-ctx-tray-row') as HTMLElement;
const card = () => screen.getByRole('dialog', { name: 'Sent with your message' });

/** jsdom lays nothing out: give the row a scroll width past its own. */
function overflowRow(el: HTMLElement, { scrollWidth, clientWidth }: { scrollWidth: number; clientWidth: number }) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
}

afterEach(() => {
  // Unmount first: the card is portaled to <body>.
  cleanup();
  document.body.innerHTML = '';
});

describe('ContextTray row', () => {
  it('shows one chip per comment, then the quote, each with its start: no +N folding', () => {
    const many = Array.from({ length: 6 }, (_, i) => comment(`c${i + 1}`, `passage ${i + 1}`, `note ${i + 1}`));
    mount({ comments: many, quotedText: 'a warm cache\ncuts the build', quoteMeta: 'notes.md' });
    const chips = [...tray().querySelectorAll('.t-ctx-chip')];
    expect(chips).toHaveLength(7);
    expect(screen.queryByText(/^\+\d/)).toBeNull();
    // A comment: its bubble mark (no number), its passage, the person's note.
    expect(chips[0].querySelector('.t-ctx-chip-mark')!.textContent).toBe('');
    expect(chips[0].querySelector('.t-ctx-chip-mark svg')).toBeTruthy();
    expect(chips[0].classList.contains('is-comment')).toBe(true);
    expect(chips[6].querySelector('.t-ctx-chip-mark svg')).toBeTruthy();
    expect(chips[0].querySelector('.t-ctx-chip-excerpt')!.textContent).toBe('passage 1');
    expect(chips[0].querySelector('.t-ctx-chip-text')!.textContent).toBe('note 1');
    // The quote: what it is, where it came from, the passage on one flow.
    expect(chips[6].classList.contains('is-quote')).toBe(true);
    expect(chips[6].querySelector('.t-ctx-chip-label')!.textContent).toBe('Replying to · notes.md');
    expect(chips[6].querySelector('.t-ctx-chip-text')!.textContent).toBe('a warm cache cuts the build');
    expect(screen.getByRole('button', { name: 'Comment: note 1' }).getAttribute('aria-haspopup')).toBe('dialog');
    expect(screen.getByRole('button', { name: 'Quote: a warm cache cuts the build' })).toBeTruthy();
  });

  it('shows nothing when nothing waits on the send', () => {
    const { container } = render(<ContextTray comments={[]} quotedText={null} quoteMeta={null} quoteMaxLines={2}
      afterMount={{ current: true }} onEditComment={vi.fn()} onRemoveComment={vi.fn()} onDismissQuote={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('fades in only chips that are new; a quote is new when it appears after mount', () => {
    const now = Date.now();
    const afterMount = { current: false };
    const { rerender } = mount({ comments: [comment('c1', 'old', 'old note', 1)], afterMount });
    const fresh = () => [...tray().querySelectorAll('.t-ctx-chip[data-fresh]')].map((el) => el.getAttribute('data-ctx-key'));
    expect(fresh()).toEqual([]);
    afterMount.current = true;
    rerender({ comments: [comment('c1', 'old', 'old note', 1), comment('c2', 'new', 'new note', now)], quotedText: 'picked later', afterMount });
    expect(fresh()).toEqual(['c2', 'quote']);
  });

  it('marks the ends that have chips scrolled past them', () => {
    mount();
    const el = row();
    overflowRow(el, { scrollWidth: 900, clientWidth: 600 });
    fireEvent.scroll(el);
    expect(tray().getAttribute('data-overflow')).toBe('end');
    el.scrollLeft = 150;
    fireEvent.scroll(el);
    expect(tray().getAttribute('data-overflow')).toBe('start end');
    el.scrollLeft = 300;
    fireEvent.scroll(el);
    expect(tray().getAttribute('data-overflow')).toBe('start');
  });

  it('turns a mouse wheel into sideways scrolling while chips are out of view', () => {
    mount();
    const el = row();
    overflowRow(el, { scrollWidth: 900, clientWidth: 600 });
    const wheel = (deltaY: number, deltaX = 0) => {
      const event = new WheelEvent('wheel', { deltaY, deltaX, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(wheel(120)).toBe(true);
    expect(el.scrollLeft).toBe(120);
    // A sideways swipe is the browser's own.
    expect(wheel(0, 40)).toBe(false);
    el.scrollLeft = 300;
    // At the end the wheel goes back to whatever it scrolled.
    expect(wheel(120)).toBe(false);
  });

  it('removes a chip with its revealed ×, handing the keyboard to the chip that took its place', () => {
    const { props, rerender } = mount();
    const remove = screen.getByRole('button', { name: 'Remove comment: tighten this' });
    expect(remove.classList.contains('t-reveal')).toBe(true);
    expect(remove.closest('.t-ctx-chip')!.classList.contains('t-reveal-host')).toBe(true);
    fireEvent.click(remove);
    expect(props.onRemoveComment).toHaveBeenCalledWith('c1');
    rerender({ comments: [props.comments[1]] });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Comment: and this' }));
  });

  it('removing the last chip hands the keyboard to the composer', () => {
    const { props } = mount({ comments: [], quotedText: 'the passage' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss quote' }));
    expect(props.onDismissQuote).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
  });
});

describe('ContextTray card', () => {
  it('one click on a comment chip opens the full list with the caret in its own note', () => {
    mount({ quotedText: 'a warm cache' });
    const chip = screen.getByRole('button', { name: 'Comment: and this' });
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const dialog = card();
    expect(chip.getAttribute('aria-controls')).toBe(dialog.querySelector('.t-ctx-card-body')!.id);
    expect(within(dialog).getByText('2 comments and a quote · sent with your message')).toBeTruthy();
    expect(dialog.querySelectorAll('.t-ctx.is-comment')).toHaveLength(2);
    expect(dialog.querySelector('.t-ctx.is-quote')).toBeTruthy();
    expect([...dialog.querySelectorAll('[data-target]')].map((el) => el.getAttribute('data-ctx-key'))).toEqual(['c2']);
    const field = within(dialog).getByRole('textbox', { name: 'Edit comment' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('and this');
    expect([field.selectionStart, field.selectionEnd]).toEqual([field.value.length, field.value.length]);
  });

  it('another chip moves the card to its item; the open chip closes it', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Comment: tighten this' }));
    fireEvent.click(screen.getByRole('button', { name: 'Comment: and this' }));
    expect([...card().querySelectorAll('[data-target]')].map((el) => el.getAttribute('data-ctx-key'))).toEqual(['c2']);
    const chip = screen.getByRole('button', { name: 'Comment: and this' });
    fireEvent.click(chip);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(chip);
  });

  it('edits a note in the card and hands the keyboard back to it (ST-10)', () => {
    const { props } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Comment: tighten this' }));
    const field = within(card()).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(field, { target: { value: 'tighten this a lot' } });
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    expect(props.onEditComment).toHaveBeenCalledWith('c1', 'tighten this a lot');
    expect(document.activeElement).toBe(within(card()).getByRole('button', { name: 'Edit comment: tighten this' }));
  });

  it('opens a quote for reading and lets the quoted passage of any comment enter its editor', () => {
    const { props } = mount({ quotedText: 'a warm cache' });
    fireEvent.click(screen.getByRole('button', { name: 'Quote: a warm cache' }));
    expect(within(card()).queryByRole('textbox')).toBeNull();
    fireEvent.click(within(card()).getByText('the first passage'));
    const first = within(card()).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(first, { target: { value: 'first revised' } });
    fireEvent.click(within(card()).getByText('the second passage'));
    expect(props.onEditComment).toHaveBeenCalledExactlyOnceWith('c1', 'first revised');
    const second = within(card()).getByRole('textbox', { name: 'Edit comment' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(second);
    expect(second.value).toBe('and this');
  });

  it('Esc in a note cancels the edit and keeps the card; the next Esc closes it on the chip', async () => {
    const { props } = mount();
    const chip = screen.getByRole('button', { name: 'Comment: tighten this' });
    fireEvent.click(chip);
    const field = within(card()).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(field, { target: { value: 'discard me' } });
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, keyCode: 229 });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(props.onEditComment).not.toHaveBeenCalled();
    expect(card()).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(chip);
  });

  it('a press outside closes it, saving a note being edited', async () => {
    const { props } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Comment: tighten this' }));
    const field = within(card()).getByRole('textbox', { name: 'Edit comment' });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'kept on the way out' } });
    fireEvent.pointerDown(document.body);
    expect(props.onEditComment).toHaveBeenCalledWith('c1', 'kept on the way out');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a press on the tray is not outside', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Comment: tighten this' }));
    fireEvent.pointerDown(row());
    expect(card()).toBeTruthy();
  });

  it('removes and dismisses from the card; the last item closes it on the composer', async () => {
    const { props, rerender } = mount({ comments: [comment('c1', 'the passage', 'tighten this')], quotedText: 'a warm cache' });
    fireEvent.click(screen.getByRole('button', { name: 'Comment: tighten this' }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Remove comment: tighten this' }));
    expect(props.onRemoveComment).toHaveBeenCalledWith('c1');
    rerender({ comments: [] });
    expect(within(card()).getByText('Quote · sent with your message')).toBeTruthy();
    expect(card().contains(document.activeElement)).toBe(true);
    fireEvent.click(within(card()).getByRole('button', { name: 'Dismiss quote' }));
    expect(props.onDismissQuote).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
    rerender({ comments: [], quotedText: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('stays above an on-screen keyboard that covers the composer, wherever iOS pans the page', () => {
    // jsdom's layout viewport is 768px tall; the keyboard shortens the visual one.
    const viewport = Object.assign(new EventTarget(), { height: 768, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      mount();
      const composer = document.querySelector('.terminal-composer') as HTMLElement;
      composer.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 700, width: 360, height: 60 });
      fireEvent.click(screen.getByRole('button', { name: 'Comment: and this' }));
      const style = () => [card().style.bottom, card().style.maxHeight];
      // No keyboard: on the composer.
      expect(style()).toEqual(['76px', '684px']);
      // The keyboard covers the bottom 400px and iOS has not panned.
      scrolled.mockClear();
      viewport.height = 368;
      act(() => { viewport.dispatchEvent(new Event('resize')); });
      expect(style()).toEqual(['408px', '352px']);
      expect(scrolled.mock.contexts).toContain(card().querySelector('[data-ctx-key="c2"]'));
      // iOS pans the page 150px up: the card follows what is still covered and stays below the visible top.
      viewport.offsetTop = 150;
      act(() => { viewport.dispatchEvent(new Event('scroll')); });
      expect(style()).toEqual(['258px', '352px']);
    } finally {
      delete (window as { visualViewport?: unknown }).visualViewport;
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe('ContextTray review drafts', () => {
  const anchor = { path: 'PkgA/src/time.ts', side: 'new' as const, startLine: 42, endLine: 42, lineText: 'x', contextBefore: [], contextAfter: [] };
  const reviewDraft = (id: string, kind: ReviewDraftRecord['kind'], patch: Partial<ReviewDraftRecord> = {}): ReviewDraftRecord => ({
    id, kind, sourceKey: 'cr:CR-100:base..3', chatNodeId: 'chat', workspaceId: 'w', createdAt: 1, updatedAt: 1, state: 'pending', ...patch,
  });

  it('shows each draft as a chip in the tone of where it goes, before the comments', () => {
    mount({
      reviewDrafts: [
        reviewDraft('r1', 'reply', { threadId: 'r2p6', anchor, text: 'Fixed in r3.' }),
        reviewDraft('r2', 'fix', { threadId: 'r2p6', anchor }),
        reviewDraft('r3', 'dismiss', { findingId: 'f1', anchor }),
      ],
      onRemoveReviewDraft: vi.fn(),
      reviewSend: <button type="button">Send 3</button>,
    });
    const chips = [...tray().querySelectorAll('.t-ctx-chip')];
    expect(chips.map((chip) => chip.getAttribute('data-ctx-key'))).toEqual(['r1', 'r2', 'r3', 'c1', 'c2']);
    expect(chips.slice(0, 3).map((chip) => chip.getAttribute('data-tone'))).toEqual(['cr', 'michi', 'local']);
    // Its kind's glyph, where it sits, its words; nothing to open.
    expect(chips[0].querySelector('.t-ctx-chip-mark svg')).toBeTruthy();
    expect(chips[0].querySelector('.t-ctx-chip-excerpt')!.textContent).toBe('time.ts:42');
    expect(chips[0].querySelector('.t-ctx-chip-text')!.textContent).toBe('Fixed in r3.');
    expect(chips[1].querySelector('.t-ctx-chip-text')!.textContent).toBe('Let Michi fix');
    expect(chips[0].querySelector('.t-ctx-chip-open')).toBeNull();
    expect(chips[0].getAttribute('title')).toContain('Fixed in r3.');
    // The one Send sits at the tray's end.
    expect(within(tray()).getByRole('button', { name: 'Send 3' }).closest('.t-ctx-tray-send')).toBeTruthy();
  });

  it('× takes a draft back and hands the keyboard to the next chip', () => {
    const onRemoveReviewDraft = vi.fn();
    const { rerender } = mount({ comments: [], reviewDrafts: [reviewDraft('r1', 'resolve', { threadId: 'r2p6' }), reviewDraft('r2', 'ask', { text: 'Why?' })], onRemoveReviewDraft });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Resolve' }));
    expect(onRemoveReviewDraft).toHaveBeenCalledWith('r1');
    rerender({ comments: [], reviewDrafts: [reviewDraft('r2', 'ask', { text: 'Why?' })], onRemoveReviewDraft });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Ask Michi: Why?' }));
  });

  it('a draft whose write may have landed cannot be taken back', () => {
    const onRemoveReviewDraft = vi.fn();
    mount({ comments: [], reviewDrafts: [reviewDraft('r1', 'reply', { threadId: 'r2p6', text: 'Fixed.', state: 'unknown' })], onRemoveReviewDraft });
    const x = screen.getByRole('button', { name: 'Remove Reply: Fixed.' });
    expect(x.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(x);
    expect(onRemoveReviewDraft).not.toHaveBeenCalled();
    expect(tray().querySelector('.t-ctx-chip')!.getAttribute('title')).toContain('Not confirmed in review service yet');
  });

  it('no review drafts: no Send', () => {
    mount({ reviewDrafts: [], reviewSend: <button type="button">Send 0</button> });
    expect(screen.queryByRole('button', { name: 'Send 0' })).toBeNull();
    expect(tray().classList.contains('has-review-send')).toBe(false);
  });
});
