import React from 'react';
import { render, screen, fireEvent, act, waitFor, within, cleanup } from '@testing-library/react';
import { vi, describe, it, expect, afterEach } from 'vitest';
import UserInputBanner, { ResolvedUserInput, questionLayout } from './UserInputBanner';
import type { UserInputRequest } from '../../state/chatTypes';
import type { UserInputAnswer } from '../../services/chatStreamEvents';

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: false } }),
  useDiffViewPrefs: () => ({ layout: 'split', wrap: false, ignoreWhitespace: true }),
}));

function req(overrides: Partial<UserInputRequest> = {}): UserInputRequest {
  return {
    requestId: 1,
    questions: [
      {
        question: 'Which auth approach?',
        header: 'AUTH',
        options: [{ label: 'Cookies' }, { label: 'JWT' }],
        multiSelect: false,
      },
    ],
    answers: [],
    ...overrides,
  };
}

function multiReq(): UserInputRequest {
  return req({
    questions: [
      { question: 'Q1?', options: [{ label: 'A1' }, { label: 'B1' }], multiSelect: false },
      { question: 'Q2?', options: [{ label: 'A2' }, { label: 'B2' }], multiSelect: false },
    ],
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** jsdom lays nothing out; the hand-off needs the live card's height. */
function layOutCards() {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(180);
}

/**
 * What MessageBlock does: the receipt replaces the live card once the request
 * resolves, which the store does after the response round trip (async).
 * `extraReceipts` mounts more receipts for the same request in the same commit.
 */
function Swap({ userInput, extraReceipts = 0 }: { userInput: UserInputRequest; extraReceipts?: number }) {
  const [answers, setAnswers] = React.useState<UserInputAnswer[] | null>(null);
  const resolveLater = (next: UserInputAnswer[]) => { void Promise.resolve().then(() => setAnswers(next)); };
  if (!answers) return <UserInputBanner userInput={userInput} onSubmit={resolveLater} onSkip={() => resolveLater([])} />;
  const resolved = { ...userInput, resolved: true, answers };
  return <>
    <ResolvedUserInput userInput={resolved} />
    {Array.from({ length: extraReceipts }, (_, i) => <ResolvedUserInput key={i} userInput={resolved} />)}
  </>;
}

async function landAnswer() {
  await act(async () => { await Promise.resolve(); });
}

interface GhostSighting {
  ghost: HTMLElement;
  receipt: HTMLElement;
  receiptHeight: string;
  fades: number;
  fills: number;
  /** Findable text (text nodes only) of the receipt and of the copy. */
  receiptText: string;
  ghostText: string;
  labelled: boolean;
  receipts: number;
  liveCards: number;
}

/**
 * The copy lives for a few frames; with animations skipped its exit can finish
 * inside the same act, so look at it the moment the receipt takes it in.
 */
function watchGhosts(): GhostSighting[] {
  const seen: GhostSighting[] = [];
  const append = Node.prototype.appendChild;
  vi.spyOn(Node.prototype, 'appendChild').mockImplementation(function appendChild<T extends Node>(this: Node, node: T): T {
    const result = append.call(this, node) as T;
    if (node instanceof HTMLElement && node.classList.contains('ask-card-ghost')) {
      const receipt = this as HTMLElement;
      seen.push({
        ghost: node,
        receipt,
        receiptHeight: receipt.style.height,
        fades: node.querySelectorAll('[data-ask-fade]').length,
        fills: node.querySelectorAll('[data-ask-fill]').length,
        receiptText: receipt.textContent ?? '',
        ghostText: node.textContent ?? '',
        labelled: !!node.querySelector('[aria-label], [aria-live], [placeholder], [id]'),
        receipts: document.querySelectorAll('.ask-resolved').length,
        liveCards: document.querySelectorAll('.ask-card:not(.ask-resolved)').length,
      });
    }
    return result;
  });
  return seen;
}

async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('UserInputBanner answering', () => {
  it('fills the chosen option, fades the others and sends once', () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    render(<UserInputBanner userInput={req()} onSubmit={onSubmit} onSkip={onSkip} />);
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(document.querySelector('.ask-card')?.getAttribute('data-answering')).toBe('true');
    const cookies = screen.getByRole('radio', { name: /Cookies/ });
    expect(cookies.querySelector('[data-ask-fill]')).not.toBeNull();
    expect(cookies.hasAttribute('data-ask-fade')).toBe(false);
    expect(screen.getByRole('radio', { name: /JWT/ }).hasAttribute('data-ask-fade')).toBe(true);
    expect(document.querySelector('.ask-card-opt-other')?.hasAttribute('data-ask-fade')).toBe(true);
    // The controls tell AT they are not taking input; the primary says it is sending (ST-13).
    const sending = screen.getByRole('button', { name: 'Sending…' });
    expect(sending.getAttribute('aria-disabled')).toBe('true');
    expect(sending.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Skip' }).getAttribute('aria-disabled')).toBe('true');
    expect(cookies.getAttribute('aria-disabled')).toBe('true');

    // Until the receipt takes over, the card is settled on the sent answer.
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    fireEvent.click(sending);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
    expect(cookies.getAttribute('aria-checked')).toBe('true');
  });

  it('takes input again as soon as the send reports it did not land', async () => {
    const onSubmit = vi.fn()
      .mockImplementationOnce(() => Promise.resolve(false))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockImplementationOnce(() => Promise.resolve(true));
    render(<UserInputBanner userInput={req()} onSubmit={onSubmit} onSkip={() => {}} />);
    const card = () => document.querySelector('.ask-card') as HTMLElement;
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flush();
    expect(card().hasAttribute('data-answering')).toBe(false);
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('aria-disabled')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flush();
    expect(card().hasAttribute('data-answering')).toBe(false);

    // Landed: stays answered while the receipt is on its way.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flush();
    expect(card().getAttribute('data-answering')).toBe('true');
    expect(onSubmit).toHaveBeenCalledTimes(3);
  });

  it('falls back to giving the card back when the send returns nothing to wait on', () => {
    vi.useFakeTimers();
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={req()} onSubmit={onSubmit} onSkip={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    act(() => { vi.advanceTimersByTime(2999); });
    expect(document.querySelector('.ask-card')?.getAttribute('data-answering')).toBe('true');
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.querySelector('.ask-card')?.hasAttribute('data-answering')).toBe(false);
    expect(screen.getByRole('radio', { name: /JWT/ }).hasAttribute('data-ask-fade')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('collapses the answered card into its receipt under a fading, unfindable copy of the card', async () => {
    layOutCards();
    const ghosts = watchGhosts();
    render(<Swap userInput={req({ interactionId: 'turn:input:handoff' })} />);
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(document.querySelector('.ask-resolved')).toBeNull();
    await landAnswer();

    const receipt = document.querySelector('.ask-resolved') as HTMLElement;
    expect(ghosts).toHaveLength(1);
    const [seen] = ghosts;
    expect(seen.receipt).toBe(receipt);
    expect(seen.ghost.getAttribute('aria-hidden')).toBe('true');
    expect(seen.ghost.hasAttribute('inert')).toBe(true);
    expect(seen.ghost.style.height).toBe('180px');
    expect(seen.receiptHeight).toBe('180px');
    // The copy carries the marking: JWT filled, the rest fading.
    expect(seen.fills).toBe(1);
    expect(seen.fades).toBe(2);
    // The copy is drawn, not text: only the receipt's answer is findable, and
    // it is neither a card, a receipt, a label nor a placeholder to lookups.
    expect(seen.ghost.querySelector('[data-ask-ghost-text="JWT"]')).not.toBeNull();
    expect(seen.ghostText.trim()).toBe('');
    expect(seen.receiptText.split('JWT')).toHaveLength(2);
    expect(seen.receiptText).not.toContain('Which auth approach?');
    expect(seen.labelled).toBe(false);
    expect(seen.receipts).toBe(1);
    expect(seen.liveCards).toBe(0);
    expect(screen.queryByRole('radio')).toBeNull();

    await waitFor(() => expect(receipt.querySelector('.ask-card-ghost')).toBeNull());
    await waitFor(() => expect(receipt.style.height).toBe(''));
    expect(within(receipt).getAllByText('JWT')).toHaveLength(1);
  });

  it('takes the receipt height at once under reduced motion, with no copy over it', async () => {
    layOutCards();
    const ghosts = watchGhosts();
    document.documentElement.dataset.reduceMotion = 'on';
    try {
      render(<Swap userInput={req({ interactionId: 'turn:input:reduced' })} />);
      fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await landAnswer();
      const receipt = document.querySelector('.ask-resolved') as HTMLElement;
      expect(ghosts).toHaveLength(0);
      expect(receipt.style.height).toBe('');
      expect(within(receipt).getAllByText('JWT')).toHaveLength(1);
    } finally {
      delete document.documentElement.dataset.reduceMotion;
    }
  });

  it('copies what is on screen: running fades are committed before the copy is taken', async () => {
    layOutCards();
    const commitStyles = vi.fn();
    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      value() { return [{ commitStyles }]; },
    });
    try {
      render(<Swap userInput={req({ interactionId: 'turn:input:commit' })} />);
      fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(commitStyles).not.toHaveBeenCalled();
      await landAnswer();
      expect(commitStyles).toHaveBeenCalled();
    } finally {
      delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
    }
  });

  it('hands off a skip the same way', async () => {
    layOutCards();
    const ghosts = watchGhosts();
    render(<Swap userInput={req({ interactionId: 'turn:input:skip' })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await landAnswer();
    const receipt = document.querySelector('.ask-resolved') as HTMLElement;
    expect(within(receipt).getByText('Skipped')).toBeTruthy();
    // Nothing was chosen: every option fades.
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].fades).toBe(3);
    expect(ghosts[0].fills).toBe(0);
    await waitFor(() => expect(receipt.querySelector('.ask-card-ghost')).toBeNull());
  });

  it('gives the copy to the first receipt only', async () => {
    layOutCards();
    const ghosts = watchGhosts();
    render(<Swap userInput={req({ interactionId: 'turn:input:twice' })} extraReceipts={1} />);
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await landAnswer();
    const receipts = document.querySelectorAll<HTMLElement>('.ask-resolved');
    expect(receipts).toHaveLength(2);
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].receipt).toBe(receipts[0]);
    expect(receipts[1].getAttribute('style')).toBeNull();
  });

  it('keeps hand-offs to their own conversation', async () => {
    layOutCards();
    // No interaction id: the same request id in two panes must not mix.
    const userInput = req();
    function TwoPanes() {
      const [answers, setAnswers] = React.useState<UserInputAnswer[] | null>(null);
      const resolved = answers ? { ...userInput, resolved: true, answers } : null;
      return <>
        <div data-node-id="other">{resolved && <ResolvedUserInput userInput={resolved} />}</div>
        <div data-node-id="asking">{resolved
          ? <ResolvedUserInput userInput={resolved} />
          : <UserInputBanner userInput={userInput} onSubmit={(next) => { void Promise.resolve().then(() => setAnswers(next)); }} onSkip={() => {}} />}
        </div>
      </>;
    }
    const ghosts = watchGhosts();
    render(<TwoPanes />);
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await landAnswer();
    // The other pane's receipt mounts first in the commit but has its own key.
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].receipt.closest('[data-node-id]')?.getAttribute('data-node-id')).toBe('asking');
    expect(document.querySelector('[data-node-id="other"] .ask-resolved')?.getAttribute('style')).toBeNull();
  });

  it('renders a receipt settled when the live card left for another reason', () => {
    layOutCards();
    const userInput = req({ interactionId: 'turn:input:stale' });
    const live = render(<UserInputBanner userInput={userInput} onSubmit={() => {}} onSkip={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    live.unmount(); // e.g. the pane closed before the answer landed
    const later = Date.now() + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    const resolved = { ...userInput, resolved: true, answers: [{ question: 'Which auth approach?', answer: 'Cookies' }] };
    render(<ResolvedUserInput userInput={resolved} />);
    const receipt = document.querySelector('.ask-resolved') as HTMLElement;
    expect(receipt.getAttribute('style')).toBeNull();
    // No frozen copy of the live card (its own marks are aria-hidden too, so look for the copy itself).
    expect(receipt.querySelector('.ask-card-ghost')).toBeNull();
  });

  it('draws a resolved request as one row a question in one card: a check, the question → the answer; an unanswered one muted', () => {
    const two = req({
      resolved: true,
      questions: [
        { question: 'Which auth approach?', header: 'Auth', options: [], multiSelect: false },
        { question: 'Ship it?', options: [], multiSelect: false },
      ],
      answers: [{ question: 'Which auth approach?', answer: 'Cookies' }, { question: 'Ship it?', answer: '' }],
    });
    render(<ResolvedUserInput userInput={two} />);
    const receipt = document.querySelector('.ask-resolved') as HTMLElement;
    const rows = [...receipt.querySelectorAll('.t-cb-qa')];
    expect(rows.map((row) => [row.textContent, row.getAttribute('data-mark')])).toEqual([['Auth → Cookies', 'done'], ['Ship it? → Skipped', 'stopped']]);
    expect(rows.map((row) => row.querySelector('.t-cb-row__a')!.hasAttribute('data-quiet'))).toEqual([false, true]);
  });

  it('heads the question with no mark, read as Needs you once', () => {
    const { container } = render(<UserInputBanner userInput={req()} onSubmit={() => {}} onSkip={() => {}} />);
    expect(container.querySelector('.ask-card [data-mark], .ask-card .work-row__glyph')).toBeNull();
    expect(container.querySelector('.t-cb-ask > .sr-only')!.textContent).toBe('Needs you: ');
    expect(container.textContent!.match(/Needs you/g)).toHaveLength(1);
  });

  it('plays the entrance only for a request that just arrived', () => {
    const now = Date.now();
    const live = req({ interactionId: 'turn:input:entrance', receivedAt: now });
    const first = render(<UserInputBanner userInput={live} onSubmit={() => {}} onSkip={() => {}} />);
    const card = () => document.querySelector('.ask-card') as HTMLElement;
    expect(card().style.opacity).toBe('0');
    first.unmount();

    // Remounted later (pane or thread switch): settled.
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
    const again = render(<UserInputBanner userInput={live} onSubmit={() => {}} onSkip={() => {}} />);
    expect(card().style.opacity).toBe('1');
    again.unmount();

    // Hydrated (no stamp): settled.
    render(<UserInputBanner userInput={req({ interactionId: 'turn:input:hydrated' })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(card().style.opacity).toBe('1');
  });
});

describe('UserInputBanner', () => {
  it('preserves native question IDs when wording is duplicated', () => {
    const onSubmit = vi.fn();
    const userInput = req({ questions: ['first', 'second'].map((id) => ({
      id, question: 'Same question?', options: [{ label: 'Yes' }, { label: 'No' }], multiSelect: false,
    })) });
    render(<UserInputBanner userInput={userInput} onSubmit={onSubmit} onSkip={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Yes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    fireEvent.click(screen.getByRole('radio', { name: /No/ }));
    fireEvent.click(screen.getByRole('button', { name: /Send all/ }));
    expect(onSubmit).toHaveBeenCalledWith([
      { id: 'first', question: 'Same question?', answer: 'Yes' },
      { id: 'second', question: 'Same question?', answer: 'No' },
    ]);
  });

  it('joins multiSelect selections and Other text, in either order', () => {
    const onSubmit = vi.fn();
    const r = req({
      questions: [
        {
          question: 'Pick some',
          options: [{ label: 'One' }, { label: 'Two' }],
          multiSelect: true,
        },
      ],
    });
    render(<UserInputBanner userInput={r} onSubmit={onSubmit} onSkip={() => {}} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /One/ }));
    fireEvent.change(screen.getByPlaceholderText(/Other/), { target: { value: 'custom' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Two/ }));
    expect((screen.getByPlaceholderText(/Other/) as HTMLInputElement).value).toBe('custom');
    fireEvent.click(screen.getByRole('button', { name: /Send/ }));
    const answer = onSubmit.mock.calls[0][0][0].answer as string;
    expect(answer.split(', ').sort()).toEqual(['One', 'Two', 'custom'].sort());
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])('sends no Other answer on the Enter that ends an IME composition (%o)', (ime) => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={req({ questions: [{ question: 'Pick one', options: [{ label: 'One' }], multiSelect: false }] })} onSubmit={onSubmit} onSkip={() => {}} />);
    const other = screen.getByPlaceholderText(/Other/);
    fireEvent.change(other, { target: { value: '自己' } });
    fireEvent.keyDown(other, { key: 'Enter', ...ime });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(other, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('keeps a single-select Other and the options mutually exclusive', () => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={req()} onSubmit={onSubmit} onSkip={() => {}} />);
    const other = screen.getByPlaceholderText(/Other/) as HTMLInputElement;
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    fireEvent.change(other, { target: { value: 'Sessions' } });
    expect(screen.getByRole('radio', { name: /Cookies/ }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    // Picking an option turns Other off but keeps what was typed.
    expect(other.value).toBe('Sessions');
    expect(document.querySelector('.ask-card-opt-other')?.hasAttribute('data-on')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(onSubmit.mock.calls[0][0][0].answer).toBe('JWT');
  });

  it('chooses the kept single-select Other text again when it is clicked', () => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={req()} onSubmit={onSubmit} onSkip={() => {}} />);
    const other = screen.getByPlaceholderText(/Other/) as HTMLInputElement;
    fireEvent.change(other, { target: { value: 'Sessions' } });
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    fireEvent.click(other);
    expect(screen.getByRole('radio', { name: /JWT/ }).getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('.ask-card-opt-other')?.hasAttribute('data-on')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(onSubmit.mock.calls[0][0][0].answer).toBe('Sessions');
  });

  it('drops a pending single-select advance when Other is typed', () => {
    vi.useFakeTimers();
    render(<UserInputBanner userInput={multiReq()} onSubmit={() => {}} onSkip={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /A1/ }));
    const [firstOther] = screen.getAllByPlaceholderText(/Other/);
    fireEvent.change(firstOther, { target: { value: 'mine' } });
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /A1/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('auto-advances to the next question 320ms after a single-select pick', () => {
    vi.useFakeTimers();
    render(<UserInputBanner userInput={multiReq()} onSubmit={() => {}} onSkip={() => {}} />);
    expect(screen.getByText('1 / 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /A1/ }));
    expect(screen.getByText('1 / 2')).toBeTruthy(); // not yet
    act(() => { vi.advanceTimersByTime(320); });
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });

  it('navigates back and forth with the arrow buttons', () => {
    render(<UserInputBanner userInput={multiReq()} onSubmit={() => {}} onSkip={() => {}} />);
    const prev = screen.getByRole('button', { name: 'Previous question' });
    const next = screen.getByRole('button', { name: 'Next question' });
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect((next as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(prev);
    expect(screen.getByText('1 / 2')).toBeTruthy();
  });

  it('lays out an approval question as a title and labelled facts', () => {
    expect(questionLayout([
      'Create scheduled job “Digest”?',
      'Permissions: Ask: tool approvals wait for you',
      'Permissions (unchanged): Trust',
      'Name → Nightly',
      'Removes the job and its run history.',
      'Prompt: “Summarize 18:00 changes…”',
    ].join('\n'))).toEqual({
      title: 'Create scheduled job “Digest”?',
      details: [
        { label: 'Permissions', value: 'Ask: tool approvals wait for you' },
        { label: 'Permissions (unchanged)', value: 'Trust' },
        { label: 'Name', value: 'Nightly' },
        { value: 'Removes the job and its run history.' },
        { label: 'Prompt', value: 'Summarize 18:00 changes…', quoted: true },
      ],
    });
  });

  it('reads `Label: before → after` as a change and shows both values', () => {
    const text = [
      'Change scheduled job “Digest”?',
      'Schedule: Every hour → Every day',
      'Prompt: “Summarize → old.” → “Summarize the archive.”',
      'Permissions (unchanged): Trust: tools run without asking for approval',
    ].join('\n');
    expect(questionLayout(text)?.details).toEqual([
      { label: 'Schedule', before: 'Every hour', value: 'Every day' },
      { label: 'Prompt', before: 'Summarize → old.', value: 'Summarize the archive.', quoted: true },
      { label: 'Permissions (unchanged)', value: 'Trust: tools run without asking for approval' },
    ]);
    render(<UserInputBanner userInput={req({ questions: [{ question: text, options: [{ label: 'Save changes' }, { label: 'Cancel' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(document.querySelectorAll('.ask-change-before')[0]?.textContent).toBe('Every hour');
    expect(document.querySelectorAll('.ask-change-after')[0]?.textContent).toBe('Every day');
    expect(document.querySelector('[data-kind="del"] .diff-view__code')?.textContent).toBe('Summarize → old.');
    expect(document.querySelector('[data-kind="add"] .diff-view__code')?.textContent).toBe('Summarize the archive.');
  });

  it('reads a full prompt over several lines as the last fact, collapsed until opened', () => {
    const prompt = [
      // Its first line closes a quote of its own; the blank lines say it goes on.
      'You are the unattended job “sync dev”',
      '',
      'Rules:',
      '- Never force push.',
      '  - Not even after a rejected push.',
      '',
      '**Step 1:** check the branch.',
      'Step 2: report.',
    ].join('\n');
    const text = ['Create scheduled job “Sync”?', 'Thread: New thread each run', `Prompt: “${prompt}”`].join('\n');
    expect(questionLayout(text)?.details).toEqual([
      { label: 'Thread', value: 'New thread each run' },
      { label: 'Prompt', value: prompt, quoted: true },
    ]);
    render(<UserInputBanner userInput={req({ questions: [{ question: text, options: [{ label: 'Create' }, { label: 'Cancel' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    const value = document.querySelector('.ask-card-detail.is-quoted .ask-card-detail-value');
    expect(value?.textContent).toBe(prompt);
    expect(value?.classList.contains('is-clamped')).toBe(true);
    const toggle = screen.getByRole('button', { name: 'Show all 8 lines' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(value?.classList.contains('is-clamped')).toBe(false);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    // The options are named by the title, not the whole prompt.
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe('Create scheduled job “Sync”?');
  });

  it('reads a changed multi-line prompt as one diff with both sides intact', () => {
    const before = 'Old rules.\n\nKeep them.';
    const after = Array.from({ length: 8 }, (_, i) => `Rule ${i + 1}.`).join('\n');
    const text = [
      'Change scheduled job “Sync”?',
      'Permissions (unchanged): Trust',
      `Prompt: “${before}” → “${after}”`,
    ].join('\n');
    expect(questionLayout(text)?.details).toEqual([
      { label: 'Permissions (unchanged)', value: 'Trust' },
      { label: 'Prompt', before, value: after, quoted: true },
    ]);
    render(<UserInputBanner userInput={req({ questions: [{ question: text, options: [{ label: 'Save changes' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect([...document.querySelectorAll('[data-kind="del"] .diff-view__code')].map((el) => el.textContent).join('\n')).toBe(before);
    expect([...document.querySelectorAll('[data-kind="add"] .diff-view__code')].map((el) => el.textContent).join('\n')).toBe(after);
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('keeps one-line quoted facts apart when no blank line follows', () => {
    expect(questionLayout('Rename?\nOld: “a”\nNew: “b”')?.details).toEqual([
      { label: 'Old', value: 'a', quoted: true },
      { label: 'New', value: 'b', quoted: true },
    ]);
  });

  it('reads a question with a blank line as a question, not as facts or a message', () => {
    expect(questionLayout('Which auth approach?')).toBeNull();
    expect(questionLayout('Send this message to "A"?\n\nStatus: done\nNext: review')).toBeNull();
    expect(questionLayout('Pick one\nsee https://example.com/a:b')).toBeNull();
    const text = 'Send this message?\n\nStatus: done';
    render(<UserInputBanner userInput={req({ questions: [{ question: text, header: 'Send', options: [{ label: 'Send' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    const title = document.querySelector('.ask-card-qtitle');
    expect([...title!.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Send this message?', 'Status: done']);
    expect(document.querySelector('.ask-card-details')).toBeNull();
    expect(document.querySelector('.ask-card-msg')).toBeNull();
  });

  it('renders a question snippet as code and copies its exact source', async () => {
    const code = 'JSON.stringify({ height: 320, total: 640 })';
    const text = `请在 \`Console\` 运行下面这段代码：\n\n\`\`\`js\n${code}\n\`\`\``;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    const onSubmit = vi.fn();
    const { container } = render(
      <UserInputBanner
        userInput={req({ questions: [{ question: text, header: '页面尺寸', options: [{ label: 'Done' }], multiSelect: false }] })}
        onSubmit={onSubmit}
        onSkip={() => {}}
      />,
    );
    const body = container.querySelector('.ask-card-qmarkdown');
    expect(body?.querySelector('p code')?.textContent).toBe('Console');
    expect(body?.querySelector('.michi-code-block')?.getAttribute('data-language')).toBe('js');
    expect(body?.querySelector('pre code')?.textContent).toBe(code);
    expect(body?.textContent).not.toContain('```');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy code' })); });
    expect(writeText).toHaveBeenCalledWith(code);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Done' }).getAttribute('aria-checked')).toBe('false');
  });

  it.each(['```', '~~~'])('keeps %s code with labelled-looking lines out of the approval layout', (fence) => {
    const text = `Inspect these dimensions:\n${fence}json\nheight: 320\ntotal: 640\n${fence}`;
    expect(questionLayout(text)).toBeNull();
    const { container } = render(
      <UserInputBanner userInput={req({ questions: [{ question: text, options: [], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />,
    );
    expect([...container.querySelectorAll('.michi-code-line')].map((line) => line.textContent)).toEqual(['height: 320', 'total: 640']);
    expect(container.querySelector('.ask-card-details')).toBeNull();
  });

  it('keeps fenced code inside a quoted approval prompt as literal text', () => {
    const prompt = 'Run this:\n```js\nconst value = 1;\n```';
    const text = `Create scheduled job?\nPrompt: “${prompt}”`;
    expect(questionLayout(text)?.details).toEqual([{ label: 'Prompt', value: prompt, quoted: true }]);
    const { container } = render(
      <UserInputBanner userInput={req({ questions: [{ question: text, options: [], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />,
    );
    expect(container.querySelector('.ask-card-detail-value')?.textContent).toBe(prompt);
    expect(container.querySelector('.michi-code-block')).toBeNull();
  });

  it('makes code controls in an inactive question inert until that step opens', () => {
    const text = 'Inspect:\n```text\nheight: 320\n```';
    const { container } = render(
      <UserInputBanner userInput={req({ questions: [
        { question: 'First?', options: [{ label: 'Yes' }], multiSelect: false },
        { question: text, options: [{ label: 'Done' }], multiSelect: false },
      ] })} onSubmit={() => {}} onSkip={() => {}} />,
    );
    const second = container.querySelectorAll('.ask-question')[1];
    expect(second?.hasAttribute('inert')).toBe(true);
    expect(second?.querySelector('[aria-label="Copy code"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(second?.hasAttribute('inert')).toBe(false);
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
  });

  it('renders resolved answers read-only', () => {
    const r = req({
      resolved: true,
      answers: [{ question: 'Which auth approach?', answer: 'Cookies' }],
    });
    render(<ResolvedUserInput userInput={r} />);
    expect(screen.getByText('Cookies')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    // From history: settled, with no hand-off to play.
    expect(document.querySelector('.ask-resolved')?.getAttribute('style')).toBeNull();
  });
});

describe('UserInputBanner question layout', () => {
  const longQuestion = 'The chat-blocks e2e test fails about one run in twenty. Rerunning it in CI hides the failure; fixing the race in `useChatBlockAnswer` takes longer but stops it for good. Which should I do?';

  it('leads with the ask over its context', () => {
    const { container } = render(<UserInputBanner userInput={req({ questions: [{
      question: longQuestion, header: 'Flaky test', options: [{ label: 'Fix the race' }, { label: 'Add a CI retry' }], multiSelect: false,
    }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(container.querySelector('.ask-card-qtitle')?.textContent).toBe('Which should I do?');
    const context = container.querySelector('.t-q-context')!;
    expect(context.textContent).toContain('fails about one run in twenty.');
    expect(context.querySelector('code')?.textContent).toBe('useChatBlockAnswer');
    expect(context.textContent).not.toContain('Which should I do?');
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe('Which should I do?');
  });

  it('draws inline code and bold in titles and options without a redundant Question label', () => {
    const { container } = render(<UserInputBanner userInput={req({ questions: [{
      question: 'Run `npm test` **now**?',
      options: [{ label: 'Run `test:file`', description: 'Only **this** file.' }, { label: 'Skip it' }],
      multiSelect: false,
    }] })} onSubmit={() => {}} onSkip={() => {}} />);
    const title = container.querySelector('.ask-card-qtitle')!;
    expect(title.querySelector('code')?.textContent).toBe('npm test');
    expect(title.querySelector('strong')?.textContent).toBe('now');
    const first = screen.getByRole('radio', { name: /Run test:file/ });
    expect(first.querySelector('.ask-card-opt-name code')?.textContent).toBe('test:file');
    expect(first.querySelector('.ask-card-opt-desc strong')?.textContent).toBe('this');
    expect(first.textContent).not.toContain('`');
  });

  it('reads a long question with no ask as prose', () => {
    const text = 'I merged the branch into dev, ran the focused tests and the typecheck, and pushed nothing; the release job is idle until you start it from the dashboard.';
    const { container } = render(<UserInputBanner userInput={req({ questions: [{ question: text, options: [{ label: 'OK' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(container.querySelector('.ask-card-qprose')?.textContent).toBe(text);
    expect(container.querySelector('.ask-card-qtitle')).toBeNull();
  });

  it('shows Recommended after the name and still sends the label as written', async () => {
    const onSubmit = vi.fn();
    const userInput = req({ questions: [{
      question: 'Which fix?',
      options: [{ label: 'Fix the race (recommended)', description: 'About an hour.' }, { label: 'Add a CI retry', description: 'Five minutes.' }],
      multiSelect: false,
    }] });
    const { container } = render(<UserInputBanner userInput={userInput} onSubmit={onSubmit} onSkip={() => {}} />);
    const fix = screen.getByRole('radio', { name: /Fix the race/ });
    expect(fix.querySelector('.ask-card-opt-name')?.textContent).toBe('Fix the race');
    expect(fix.querySelector('.t-cb-rec')?.textContent).toBe('Recommended');
    expect(fix.textContent).not.toMatch(/\(recommended\)/i);
    expect(container.querySelectorAll('.t-cb-rec')).toHaveLength(1);
    fireEvent.click(fix);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which fix?', answer: 'Fix the race (recommended)' }]);

    // The receipt names the pick as the card showed it.
    render(<ResolvedUserInput userInput={{ ...userInput, resolved: true, answers: [{ question: 'Which fix?', answer: 'Fix the race (recommended)' }] }} />);
    expect(document.querySelector('.ask-resolved .t-cb-row__a')?.textContent).toBe('Fix the race');
  });

  it('lays every option in the card\'s columns, short ones too, with Other counted (owner 2026-12-24)', () => {
    const short = render(<UserInputBanner userInput={req()} onSubmit={() => {}} onSkip={() => {}} />);
    // Two short options and Other: two a row where two fit, three where three do.
    const row = short.container.querySelector('.ask-card-options') as HTMLElement;
    expect([row.style.getPropertyValue('--cb-at2'), row.style.getPropertyValue('--cb-at3')]).toEqual(['2', '3']);
    short.unmount();

    const long = render(<UserInputBanner userInput={req({ questions: [{
      question: 'Which layout?',
      options: ['Groups', 'Two columns', 'Search first'].map((label) => ({ label, description: `${label}, and what it costs on a phone.` })),
      multiSelect: false,
    }] })} onSubmit={() => {}} onSkip={() => {}} />);
    const grid = long.container.querySelector('.ask-card-options') as HTMLElement;
    // Three options and Other: 2 × 2 where two or three fit, one row of four where four fit.
    expect(grid.style.getPropertyValue('--cb-at2')).toBe('2');
    expect(grid.style.getPropertyValue('--cb-at3')).toBe('2');
    expect(grid.style.getPropertyValue('--cb-at4')).toBe('4');
    // Other is the list's last tile.
    expect(grid.lastElementChild?.classList.contains('ask-card-opt-other')).toBe(true);
  });

  it('types Other in place in its own row, chosen while it is the answer', () => {
    render(<UserInputBanner userInput={req()} onSubmit={() => {}} onSkip={() => {}} />);
    const tile = () => document.querySelector('.ask-card-opt-other') as HTMLElement;
    expect(tile().hasAttribute('data-on')).toBe(false);
    fireEvent.change(screen.getByPlaceholderText('Other…'), { target: { value: 'Sessions' } });
    expect(tile().hasAttribute('data-on')).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /JWT/ }));
    expect(tile().hasAttribute('data-on')).toBe(false);
  });

  it('shows Michi\'s own message approval whole in a box that names its recipient, never folded', () => {
    const message = [
      'The wake test passed on all three runtimes.',
      '',
      'Changes:',
      '- Drop the SubAgent row',
      '- Keep the run list',
      '',
      '```ts',
      'const showSubagentRow = false;',
      '```',
      '',
      ...Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the report, long enough to fold anywhere else.`),
    ].join('\n');
    const question = `Send this message to "Delegation wake test" in Michi?\nIt runs in Trust: its tools run without asking.\n\n${message}`;
    const { container } = render(<UserInputBanner userInput={req({ questions: [{
      question, header: 'Send msg', options: [{ label: 'Send' }, { label: "Don't send" }], multiSelect: false,
    }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(container.querySelector('.ask-card-qtitle')?.textContent).toBe('Send this message to "Delegation wake test" in Michi?');
    expect(container.querySelector('.t-q-context')?.textContent).toBe('It runs in Trust: its tools run without asking.');
    const box = container.querySelector('.ask-card-msg')!;
    expect(box.querySelector('.ask-card-msg-to')?.textContent).toBe('To Delegation wake test in Michi');
    const body = box.querySelector('.ask-card-msg-body')!;
    expect(body.querySelector('pre code')?.textContent).toBe('const showSubagentRow = false;');
    expect([...body.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Drop the SubAgent row', 'Keep the run list']);
    expect(body.textContent).toContain('Line 12 of the report');
    expect(body.querySelector('[data-folded], .is-clamped')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe('Send this message to "Delegation wake test" in Michi?');

    // The same words under another header are a question, not a message.
    cleanup();
    const other = render(<UserInputBanner userInput={req({ questions: [{ question, header: 'Relay', options: [{ label: 'Send' }], multiSelect: false }] })} onSubmit={() => {}} onSkip={() => {}} />);
    expect(other.container.querySelector('.ask-card-msg')).toBeNull();
  });

  it('keeps the step count left, Skip and the primary right, without glyphs, the primary at one width', () => {
    const { container } = render(<UserInputBanner userInput={multiReq()} onSubmit={() => {}} onSkip={() => {}} />);
    const footer = container.querySelector('.ask-card-footer')!;
    expect(footer.firstElementChild?.classList.contains('ask-card-steps')).toBe(true);
    const actions = footer.querySelector('.ask-card-actions')!;
    expect([...actions.querySelectorAll('button')].map((button) => button.querySelector('[data-on]')?.textContent)).toEqual(['Skip all', 'Next']);
    const primary = screen.getByRole('button', { name: 'Next' });
    // Its other labels hold the width, unseen and unread.
    expect([...primary.querySelectorAll('[aria-hidden="true"]')].map((label) => label.textContent)).toEqual(['Send all', 'Sending…']);
    expect(footer.textContent).not.toMatch(/[✓→]/);
    expect(footer.querySelector('svg')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(screen.getByRole('button', { name: 'Send all' })).toBe(primary);
  });

  it('names a long receipt question by its ask when it has no header', () => {
    render(<ResolvedUserInput userInput={req({
      resolved: true,
      questions: [{ question: longQuestion, options: [], multiSelect: false }],
      answers: [{ question: longQuestion, answer: 'Fix the race' }],
    })} />);
    expect(document.querySelector('.t-cb-row__q')?.textContent).toBe('Which should I do?');
  });
});


it('returns a sent question to its composer only while the question has focus', () => {
  const view = render(<div className="terminal-pane"><div className="terminal-composer"><div role="textbox" contentEditable /></div>
    <UserInputBanner userInput={req()} onSubmit={() => {}} onSkip={() => {}} />
  </div>);
  fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
  const send = screen.getByRole('button', { name: 'Send' }); send.focus(); fireEvent.click(send);
  expect(document.activeElement).toBe(view.container.querySelector('[contenteditable]'));
});


it.each(['phone', 'elsewhere'])('does not pull focus after Send when focus belongs %s', (kind) => {
  const oldWidth = window.innerWidth;
  if (kind === 'phone') Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  const view = render(<div className="terminal-pane"><div className="terminal-composer"><div role="textbox" contentEditable /></div>
    <UserInputBanner userInput={req()} onSubmit={() => {}} onSkip={() => {}} />
  </div>);
  const outside = document.createElement('input'); document.body.append(outside);
  try {
    fireEvent.click(screen.getByRole('radio', { name: /Cookies/ }));
    const send = screen.getByRole('button', { name: 'Send' });
    const holder = kind === 'phone' ? send : outside; holder.focus(); fireEvent.click(send);
    expect(document.activeElement).toBe(holder);
  } finally {
    view.unmount(); outside.remove();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: oldWidth });
  }
});
