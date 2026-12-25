import React from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewSource, ThreadMessageSource } from 'michi-shared';
import type { ChatMessage } from '../../state/chatTypes';
import { MessageBlock } from './MessageBlock';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodeReviewIcon } from './icons';
import { ReviewDataContext, type ReviewDataPort } from './review/reviewDataPort';
import type { MultiModelBranchControls } from './multiModelBranch';
import { openCompanionPanel } from '../../state/companion/companionPanel';

vi.mock('../../state/companion/companionPanel', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../state/companion/companionPanel')>(),
  openCompanionPanel: vi.fn(),
}));

vi.mock('./multiModel/MultiModelReceipt', () => ({
  MultiModelReceipt: ({ readOnly }: { readOnly?: boolean }) => <div data-testid="mm-receipt" data-read-only={String(!!readOnly)} />,
}));


function renderMessage(m: Partial<ChatMessage>, props: Partial<React.ComponentProps<typeof MessageBlock>> = {}) {
  return render(
    <MessageBlock
      m={{ id: 'm1', role: 'user', text: 'hello', toolCalls: [], streaming: false, ...m } as ChatMessage}
      index={0}
      isDark={false}
      copyText={() => ''}
      showThoughts={false}
      density="comfortable"
      {...props}
    />,
  );
}

const from = (plan: ThreadMessageSource['plan'], patch: Partial<ThreadMessageSource> = {}): ThreadMessageSource => ({
  fromNodeId: 'caller', fromTitle: 'Memory timing', hop: 1, plan, ...patch,
});

const REVIEW = 'Below is the answer from Pi · Gemini 4 Argon. Evaluate their arguments and revise your conclusion if needed.\n\n### Pi · Gemini 4 Argon (Fresh)\nBatch when idle.';

describe('MessageBlock: messages a multi-model plan relayed', () => {
  it('captions a branch prompt with the caller\'s runtime, the step and its context', () => {
    const onMentionClick = vi.fn();
    const { container, getByRole } = renderMessage(
      { text: 'Assess it.', threadMessage: from({ runId: 'wfr_1', step: 'answer', context: 'fork', fromLabel: 'Claude Code' }) },
      { onMentionClick },
    );
    const caption = container.querySelector('.terminal-message-thread-source')!;
    expect(caption.textContent).toBe('From Claude Code · Plan step 1 · With context');
    expect(caption.getAttribute('title')).toBe('Sent by the multi-model plan you started');
    fireEvent.click(getByRole('button', { name: 'Claude Code' }));
    expect(onMentionClick).toHaveBeenCalledWith('Memory timing', 'node', 'caller');
  });

  it('falls back to the sending thread\'s title, and numbers a review round as the card does', () => {
    const fresh = renderMessage({ text: 'Assess it.', threadMessage: from({ runId: 'wfr_1', step: 'answer', context: 'fresh' }) });
    expect(fresh.container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Memory timing · Plan step 1 · Fresh');
    fresh.unmount();
    const once = renderMessage({ text: REVIEW, threadMessage: from({ runId: 'wfr_1', step: 'review', round: 1, rounds: 1, fromLabel: 'Claude Code' }) });
    expect(once.container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Claude Code · Plan step 2 · Review');
    once.unmount();
    // The answer is step 1 and review round r step r + 1 (MultiModelRunCard).
    const first = renderMessage({ text: REVIEW, threadMessage: from({ runId: 'wfr_1', step: 'review', round: 1, rounds: 2, fromLabel: 'Claude Code' }) });
    expect(first.container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Claude Code · Plan step 2 · Review 1/2');
    first.unmount();
    const twice = renderMessage({ text: REVIEW, threadMessage: from({ runId: 'wfr_1', step: 'review', round: 2, rounds: 2, fromLabel: 'Claude Code' }) });
    expect(twice.container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Claude Code · Plan step 3 · Review 2/2');
  });

  const STEP = { runId: 'wfr_1', step: 'step', stepId: 'review-c', laneKey: 'rc', access: 'read-only', attempt: 1, context: 'fresh' } as const;

  it('captions a workflow plan\'s step prompt with the step and its lane\'s label, or its key on an older message', () => {
    const { container } = renderMessage({ text: 'Review the draft.', threadMessage: from({ ...STEP, laneLabel: 'Reviewer C' }) });
    expect(container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Memory timing · Workflow step review-c · Reviewer C');
    const older = renderMessage({ text: 'Review the draft.', threadMessage: from(STEP) });
    expect(older.container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Memory timing · Workflow step review-c · Lane rc');
  });

  it('shows a workflow step prompt\'s input blocks as written', () => {
    const open = '<<michi-input step="draft" from="Claude Code · Opus" nonce="3f9a1c07be52">>';
    const close = '<</michi-input nonce="3f9a1c07be52">>';
    const { container } = renderMessage({
      text: `Review the draft.\n\n${open}\nWritten by another model (step draft).\n\\# Retry design\n${close}`,
      threadMessage: from(STEP),
    });
    expect([...container.querySelectorAll('.terminal-message-system p')].map((p) => p.textContent)).toEqual([
      'Review the draft.',
      `${open}\nWritten by another model (step draft).\n# Retry design\n${close}`,
    ]);
  });

  it('says Fresh for a fork branch that got no history', () => {
    const { container } = renderMessage(
      { text: 'Assess it.', threadMessage: from({ runId: 'wfr_1', step: 'answer', context: 'fork', fromLabel: 'Claude Code' }) },
      { freshContext: true },
    );
    expect(container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Claude Code · Plan step 1 · Fresh');
  });

  it('shows a review prompt\'s instruction, and the peers\' answers behind Show all, opening and shutting as a height tween', async () => {
    const { container, getByRole } = renderMessage({ text: REVIEW, threadMessage: from({ runId: 'wfr_1', step: 'review', round: 1, rounds: 1 }) });
    const message = container.querySelector('.terminal-message-system')!;
    const body = message.querySelector('.t-user-text-toggle')!.previousElementSibling as HTMLElement;
    expect(message.textContent).toContain('Evaluate their arguments');
    expect(message.textContent).not.toContain('Batch when idle.');
    fireEvent.click(getByRole('button', { name: 'Show all' }));
    expect(message.textContent).toContain('Batch when idle.');
    // Its first frame lands in the click's own commit, 1px past the paragraph.
    expect(body.style.height).toBe('1px');
    await waitFor(() => expect(body.style.height).toBe(''));
    fireEvent.click(getByRole('button', { name: 'Show less' }));
    // The whole text stays until the height has come down to the paragraph's.
    expect(message.textContent).toContain('Batch when idle.');
    await waitFor(() => expect(message.textContent).not.toContain('Batch when idle.'));
  });

  it.each([
    [{ runId: 'wfr_1', step: 'synthesis', branches: 3 } as const, 'Results from 3 branches'],
    [{ runId: 'wfr_1', step: 'addendum', branches: 1 } as const, 'Late result from 1 branch'],
    [{ runId: 'wfr_1', step: 'addendum', branches: 2 } as const, 'Late results from 2 branches'],
    [{ runId: 'wfr_1', step: 'deliver', stepId: 'revise', branches: 1 } as const, 'Answer from revise'],
  ])('shows a %s wake as one line that opens its body', async (plan, caption) => {
    const { container, getByRole } = renderMessage({ text: '### Codex · GPT-6.1 Sol (Fork)\nEnqueue each turn.', threadMessage: from(plan, { hop: 2 }) });
    const row = container.querySelector('.mm-plan-result')!;
    expect(row.getAttribute('title')).toBe('Sent by the multi-model plan you started');
    // The line is the button, named by its caption; its › is the only mark.
    expect(row.textContent).toBe(caption);
    expect(container.querySelector('.terminal-message-thread-source')).toBeNull();
    const toggle = getByRole('button', { name: caption });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // A disclosure that opens from 1px in the click's own commit.
    const body = within(row as HTMLElement).getByText('Enqueue each turn.').closest('[data-reveal="disclosure"]') as HTMLElement;
    expect(body.style.height).toBe('1px');
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.textContent).toContain('Enqueue each turn.');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(row.textContent).toBe(caption));
  });

  it('scrolls a branch result below the fold down as it opens and leaves the scroll alone as it closes', () => {
    const { container, getByRole } = renderMessage({ text: 'Answer from the branch.', threadMessage: from({ runId: 'p', step: 'synthesis', branches: 1 }) });
    container.style.overflowY = 'auto';
    Object.defineProperties(container, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 500 },
      scrollBy: { value: vi.fn() },
    });
    const row = container.querySelector<HTMLElement>('.mm-plan-result')!;
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: row.contains(this) ? 200 : 0, bottom: 250 } as DOMRect;
    });
    try {
      fireEvent.click(getByRole('button', { name: 'Results from 1 branch' }));
      expect(container.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 100 }));
      vi.mocked(container.scrollBy).mockClear();
      fireEvent.click(getByRole('button', { name: 'Results from 1 branch' }));
      expect(container.scrollBy).not.toHaveBeenCalled();
    } finally {
      bounds.mockRestore();
    }
  });

  it('passes read-only to the plan receipt under a reply, also when only read-only changes', () => {
    const reply = { id: 'm1', role: 'assistant', text: 'Proposed.', toolCalls: [], streaming: false } as ChatMessage;
    const block = (readOnly: boolean) => (
      <MessageBlock m={reply} index={0} isDark={false} copyText={() => ''} showThoughts={false} density="comfortable" readOnly={readOnly} />
    );
    const { getByTestId, rerender } = render(block(true));
    expect(getByTestId('mm-receipt').getAttribute('data-read-only')).toBe('true');
    rerender(block(false));
    expect(getByTestId('mm-receipt').getAttribute('data-read-only')).toBe('false');
  });
});

describe('MessageBlock: a failed plan step\'s error tail', () => {
  const reply = { id: 'a1', role: 'assistant' as const, text: '', toolCalls: [], streaming: false };
  const controls = (patch: Partial<MultiModelBranchControls> = {}): MultiModelBranchControls => ({
    openPlan: vi.fn(), retrying: false, busy: false, ...patch,
  });

  it('waits while a command runs, says when the step runs again, and why a Retry was refused', () => {
    const busy = renderMessage(reply, { isErrorTail: true, planStep: controls({ retry: vi.fn(), busy: true, error: 'The run is settling' }) });
    expect((busy.getByTestId('error-tail-retry') as HTMLButtonElement).disabled).toBe(true);
    // The line announces the failure; why the Retry was refused is a second alert under it.
    expect(busy.getAllByRole('alert').map((el) => el.textContent)).toEqual(['Turn failed', 'Retry failed: The run is settling']);
    busy.unmount();
    const retrying = renderMessage(reply, { isErrorTail: true, planStep: controls({ retrying: true }) });
    const button = retrying.getByTestId('error-tail-retry') as HTMLButtonElement;
    expect(button.textContent).toBe('Retrying…');
    expect(button.disabled).toBe(true);
  });

  it('points to the plan when the run cannot retry it here', () => {
    const planStep = controls();
    const { getByTestId, queryByTestId } = renderMessage(reply, { isErrorTail: true, errorKind: 'backend_restarted', onRetry: vi.fn(), planStep });
    expect(queryByTestId('error-tail-retry')).toBeNull();
    fireEvent.click(getByTestId('error-tail-open-plan'));
    expect(planStep.openPlan).toHaveBeenCalledTimes(1);
  });

  it('shows an empty failed reply as its error tail alone, without a label over nothing', () => {
    const { container, getByText } = renderMessage(reply, { isErrorTail: true, errorMessage: 'Codex exited', planStep: controls({ retry: vi.fn() }) });
    expect(container.textContent).not.toContain('> michi');
    expect(container.querySelector('.terminal-message-assistant')).toBeNull();
    expect(getByText('Codex exited')).toBeTruthy();
    const written = renderMessage({ ...reply, text: 'Partial answer' }, { isErrorTail: true, errorMessage: 'Codex exited' });
    expect(written.container.querySelector('.terminal-message-assistant')).not.toBeNull();
  });
});

describe('MessageBlock: who sent the input', () => {
  it.each<[Partial<ChatMessage>, string]>([
    [{ autoContinue: { n: 2, of: 3, reason: 'max_tokens', fromTurnId: 't1' } }, 'Automatic continuation 2/3'],
    [{ autoContinue: { n: 1, of: 1, reason: 'limited', fromTurnId: 't1' } }, 'Resumed after usage limit reset'],
    [{ autoContinue: { n: 3, of: 5, reason: 'throttled', fromTurnId: 't1' } }, 'Retried after throttling · try 3'],
    [{ autoContinue: { n: 1, of: 3, reason: 'auth', fromTurnId: 't1' } }, 'Resumed after SSH sign-in'],
    [{ id: 'u-self-n1-agent-watch-watch-123' }, 'Michi started this turn'],
  ])('opens a system input as plain text without a user edit action', (source, caption) => {
    const { container, getByRole, getByText, queryByRole } = renderMessage({ text: 'Continue the work.', ...source }, { onEdit: vi.fn() });
    expect(getByText(caption)).toBeTruthy();
    fireEvent.click(getByRole('button', { name: caption }));
    expect(getByText('Continue the work.').closest('.terminal-message-system')).toBeTruthy();
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(queryByRole('button', { name: /Edit and resend/ })).toBeNull();
  });

  it('shows a scheduled prompt as plain text from the start, and folds it from its line', async () => {
    const { container, getByRole, getByText, queryByRole, queryByText } = renderMessage({ text: 'Send the CR digest.', scheduledJobId: 'job-1' }, { onEdit: vi.fn() });
    expect(getByText('Scheduled prompt')).toBeTruthy();
    expect(getByText('Send the CR digest.').closest('.terminal-message-system')).toBeTruthy();
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(queryByRole('button', { name: /Edit and resend/ })).toBeNull();
    const toggle = getByRole('button', { name: 'Scheduled prompt' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(queryByText('Send the CR digest.')).toBeNull());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('names Today for a step Michi took on its own, shows what it was asked, and opens Today on that item', async () => {
    const { container, getByRole, getByText, queryByText } = renderMessage(
      { id: 'u-self-n1-t1', text: 'Review CR-1.', startedFrom: { kind: 'today', itemId: 'cmi-1', auto: true } },
      { onEdit: vi.fn() },
    );
    expect(container.querySelector('.mm-plan-result__line')?.textContent).toContain('From Today · Automatic');
    expect(container.textContent).not.toContain('Michi started this turn');
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(getByText('Review CR-1.').closest('.terminal-message-system')).toBeTruthy();
    // Named by its caption, link and all; the link is a button of its own beside it.
    const toggle = getByRole('button', { name: 'From Today · Automatic' });
    fireEvent.click(toggle);
    await waitFor(() => expect(queryByText('Review CR-1.')).toBeNull());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(getByRole('button', { name: 'Today' }));
    expect(openCompanionPanel).toHaveBeenLastCalledWith({ focusItem: 'cmi-1' });
  });

  it('names the CR a follow\'s wake is about, by its name, and unfolds the prompt from its line', async () => {
    const { container, getByRole, getByText, queryByText } = renderMessage(
      { id: 'u-self-n1-crw-1', text: 'CR-123456 changed.', crWake: { cr: 'CR-123456', events: ['comment'] } },
      { onEdit: vi.fn() },
    );
    expect(container.textContent).toContain('From CR-123456');
    expect(container.querySelector('.mm-plan-result__line svg')?.outerHTML).toBe(renderToStaticMarkup(<CodeReviewIcon />));
    expect(container.textContent).not.toContain('Michi started this turn');
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    const link = getByText('CR-123456');
    expect(link.tagName).toBe('SPAN');
    // Folded at first, like Michi's other prompts. The label is plain text in this build; the line's toggle unfolds the prompt.
    expect(queryByText('CR-123456 changed.')).toBeNull();
    expect(queryByText('CR-123456 changed.')).toBeNull();
    // A wake recorded before its comments were named: why, without a count, and the prompt when unfolded.
    fireEvent.click(getByRole('button', { name: 'From CR-123456 · ↩ Replied' }));
    await waitFor(() => expect(getByText('CR-123456 changed.').closest('.terminal-message-system')).toBeTruthy());
  });

  it('says why a CR wake came, in Today’s words, and unfolds to its comments read from the CR, not the prompt', async () => {
    const source: ReviewSource = {
      ref: { kind: 'cr', crId: 'CR-24816', pair: { from: 'base', to: 3 } },
      files: [],
      threads: [
        { id: 'r3p1', resolved: false, anchor: { path: 'Pkg/src/net/reconnect.ts', side: 'new', startLine: 44, endLine: 44, lineText: '', contextBefore: [], contextAfter: [] },
          comments: [{ id: 'r3p1', author: 'ann', createdAt: 1, published: true, body: 'This **retry** never backs off. Use the jittered helper.' }] },
        { id: 'r3p2', resolved: false, anchor: null, comments: [{ id: 'r3p2', author: 'bob', createdAt: 2, published: true, body: 'Ship it after that' }] },
        { id: 'r2p9', resolved: false, anchor: null, comments: [{ id: 'r2p9', author: 'cy', createdAt: 0, published: true, body: 'An older one' }] },
      ],
    };
    const loadSource = vi.fn(async () => source);
    const port: ReviewDataPort = { loadSource, loadFileDiff: vi.fn() };
    const { container, getByRole, queryByText } = render(
      <ReviewDataContext.Provider value={port}>
        <MessageBlock
          m={{ id: 'u-self-n1-crw-2', role: 'user', text: 'CR-24816 changed.', toolCalls: [], streaming: false,
            crWake: { cr: 'CR-24816', events: ['comment', 'analyzer'], comments: ['r3p1', 'r3p2'], analyzers: ['Dry Run Build'] } } as ChatMessage}
          index={0} isDark={false} copyText={() => ''} showThoughts={false} density="comfortable"
        />
      </ReviewDataContext.Provider>,
    );
    const line = container.querySelector('.mm-plan-result__line')!;
    expect(line.textContent).toContain('From CR-24816 · ↩ Replied · 2 comments · ✕ Dry Run Build failed');
    expect(loadSource).not.toHaveBeenCalled();
    fireEvent.click(getByRole('button', { name: /^From CR-24816/ }));
    const list = await within(container).findByTestId('cr-wake-comments');
    expect(loadSource).toHaveBeenCalledWith({ kind: 'cr', crId: 'CR-24816' }, expect.anything());
    const rows = [...list.querySelectorAll('li')].map((row) => row.textContent);
    expect(rows).toEqual(['ANreconnect.ts:44This retry never backs off.', 'BOShip it after that']);
    expect(within(list).getByRole('img', { name: 'ann' })).toBeTruthy();
    expect(queryByText('CR-24816 changed.')).toBeNull();
  });

  it('draws what the user handed over with ✦ as their message from Today, without Edit', () => {
    const { container, getByRole, getByText, queryByRole } = renderMessage(
      { id: 'u-self-n1-t2', text: 'Review CR-2.', startedFrom: { kind: 'today', itemId: 'cmi-2', auto: false } },
      { onEdit: vi.fn() },
    );
    expect(getByText('Review CR-2.').closest('.terminal-message-user')).toBeTruthy();
    expect(container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Today');
    expect(queryByRole('button', { name: 'Show' })).toBeNull();
    expect(queryByRole('button', { name: /Edit and resend/ })).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Today' }));
    expect(openCompanionPanel).toHaveBeenLastCalledWith({ focusItem: 'cmi-2' });
  });

  it('names the chat that spawned a child thread, and opens it', () => {
    const onMentionClick = vi.fn();
    const { container, getByRole } = renderMessage(
      { id: 'u-self-n2-t1', text: 'Draft the storyboards.', startedFrom: { kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Demo video plan' } },
      { onMentionClick },
    );
    expect(container.querySelector('.mm-plan-result__line')?.textContent).toContain('From Demo video plan');
    fireEvent.click(getByRole('button', { name: 'Demo video plan' }));
    expect(onMentionClick).toHaveBeenCalledWith('Demo video plan', 'node', 'n-parent');
  });

  it('shows the task of an agent opened as a chat as its first message, under the chat it came from', () => {
    const onMentionClick = vi.fn();
    const { container, getByRole, getByText, queryByRole } = renderMessage(
      { id: 'u-self-n3-t1', text: 'Count the notes.', startedFrom: { kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Notes', agentRun: true } },
      { onEdit: vi.fn(), onMentionClick },
    );
    expect(getByText('Count the notes.').closest('.terminal-message-user')).toBeTruthy();
    expect(container.querySelector('.terminal-message-thread-source')?.textContent).toBe('From Notes');
    expect(queryByRole('button', { name: /Edit and resend/ })).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Notes' }));
    expect(onMentionClick).toHaveBeenCalledWith('Notes', 'node', 'n-parent');
  });

  it('keeps the same handoff text in a bubble when the person sends it', () => {
    const text = 'Background Agent work reached its Watch condition.';
    const { getByText, getByRole } = renderMessage({ text }, { onEdit: vi.fn() });
    expect(getByText(text).closest('.terminal-message-user')).toBeTruthy();
    expect(getByRole('button', { name: /Edit and resend/ })).toBeTruthy();
  });
});
