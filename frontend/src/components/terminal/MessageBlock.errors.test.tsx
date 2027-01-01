import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MessageBlock } from './MessageBlock';
import type { ChatMessage } from '../../state/chatTypes';
import { rememberRuntimeLabels, resetSkillCatalogs } from '../../state/skillCatalog';

const message: ChatMessage = { id: 'answer', role: 'assistant', text: '', toolCalls: [], streaming: false };
afterEach(resetSkillCatalogs);

/** Opens the ▾ beside the line's action and presses one of the other ways to recover. */
function choose(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

describe('failed turn explanation', () => {
  it.each([
    [undefined, 'Turn failed', 'Retry'],
    ['provider_overloaded', 'Claude is overloaded · this turn', 'Retry'],
    ['provider_forbidden', 'Claude refused the request (403)', null],
    ['turn_outcome_unknown', 'Couldn’t reach Michi · the message may not have arrived', 'Check original turn'],
  ])('explains %s in one line with one action, folding raw details once the cause is named', (errorKind, words, action) => {
    const onRetry = vi.fn();
    const onRetryOnModel = vi.fn();
    const { container } = render(<MessageBlock
      m={message} index={0} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind={errorKind} errorMessage={'API Error: 529\n{"error":"raw detail"}'}
      runtimeId="claude" onRetry={onRetry} retryModels={[{ id: 'sonnet', label: 'Sonnet' }]} onRetryOnModel={onRetryOnModel}
    />);
    expect(screen.getByTestId('error-tail-words').textContent).toBe(words);
    // Red is the words' and their mark's; where the failure was is quiet.
    expect(container.querySelector('.error-tail__what')?.textContent).toBe(words.split(' · ')[0]);
    const details = screen.queryByRole('button', { name: 'Details' });
    if (errorKind === undefined) {
      // Unclassified: the message is the only explanation, so it stays in view.
      expect(details).toBeNull();
      expect(container.querySelector('.error-tail__raw')?.textContent).toContain('{"error":"raw detail"}');
    } else {
      expect(details!.getAttribute('aria-expanded')).toBe('false');
      expect(container.textContent).not.toContain('{"error":"raw detail"}');
      fireEvent.click(details!);
      expect(details!.getAttribute('aria-expanded')).toBe('true');
      expect(document.getElementById(details!.getAttribute('aria-controls')!)?.querySelector('pre')?.textContent)
        .toBe('API Error: 529\n{"error":"raw detail"}');
    }
    // One action in the line, a plain Button; the answer's meta line does not repeat it.
    const own = [...container.querySelectorAll('.error-tail__action > button:first-child')];
    expect(own.map((button) => button.textContent)).toEqual(action ? [action] : []);
    for (const button of own) expect(button.className).toBe('ui-btn ui-btn--sm');
    expect(screen.queryByRole('button', { name: /Retry this turn/ })).toBeNull();
    // The other models to retry on wait behind the one ▾.
    expect(!!screen.queryByRole('button', { name: 'More recovery actions' })).toBe(errorKind === 'provider_overloaded');
    if (errorKind === 'provider_overloaded') {
      choose('Retry on Sonnet');
      expect(onRetryOnModel).toHaveBeenCalledExactlyOnceWith('sonnet');
      expect(onRetry).not.toHaveBeenCalled();
    }
    if (action) {
      fireEvent.click(screen.getByTestId('error-tail-retry'));
      expect(onRetry).toHaveBeenCalledOnce();
    }
  });

  it('offers no ▾ without another model or without a retry action', () => {
    const props = { m: message, index: 0, showThoughts: false, density: 'comfortable' as const,
      copyText: () => '', isErrorTail: true, errorKind: 'provider_overloaded', onRetryOnModel: vi.fn() };
    const { rerender } = render(<MessageBlock {...props} onRetry={vi.fn()} retryModels={[]} />);
    expect(screen.queryByRole('button', { name: 'More recovery actions' })).toBeNull();
    rerender(<MessageBlock {...props} retryModels={[{ id: 'sonnet', label: 'Sonnet' }]} />);
    expect(screen.queryByRole('button', { name: 'More recovery actions' })).toBeNull();
    expect(screen.queryByTestId('error-tail-retry')).toBeNull();
  });

  it('keeps what an interrupted turn kept under Details, and Test connection behind the ▾ beside Resume', () => {
    const { container } = render(<MessageBlock m={{ ...message, text: 'Partial output.' }} index={0} showThoughts={false}
      density="comfortable" copyText={() => ''} isErrorTail errorKind="auth" runtimeId="claude" onRetry={() => {}}
      errorMessage="Claude authentication failed." onTestConnection={async () => ({ ok: true })} />);
    expect(screen.getByTestId('error-tail-words').textContent).toBe('Claude credentials expired · sign in again, then resume');
    expect(screen.getByTestId('error-tail-retry').textContent).toBe('Resume');
    // The line is the whole of it at rest: no paragraph, no second button.
    expect(container.querySelector('.error-tail')!.querySelectorAll('button')).toHaveLength(3);
    expect(container.textContent).not.toMatch(/tool calls may already have taken effect/);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(container.querySelector('.error-tail__body')?.textContent).toMatch(/The output above is kept and its tool calls may already have taken effect\./);
    // An interrupted turn's raw error is not shown: the line already says why.
    expect(container.querySelector('.error-tail__body pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Test connection']);
  });

  it('explains an unsupported connection test and the next action inline', async () => {
    render(<MessageBlock m={message} index={0} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind="connection" runtimeId="claude" onRetry={() => {}}
      onTestConnection={async () => ({ ok: false, code: 'unsupported' })} />);
    choose('Test connection');
    expect(await screen.findByText('Claude has no connection test. Select Retry to resend this turn.')).toBeTruthy();
  });

  it('says a connection test is running, and holds the ▾ until it answers', async () => {
    let finish!: (result: { ok: boolean }) => void;
    render(<MessageBlock m={message} index={0} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind="connection" runtimeId="claude" onRetry={() => {}}
      onTestConnection={() => new Promise((resolve) => { finish = resolve; })} />);
    choose('Test connection');
    expect((await screen.findByRole('status')).textContent).toBe('Testing the connection to Claude…');
    expect((screen.getByRole('button', { name: 'More recovery actions' }) as HTMLButtonElement).disabled).toBe(true);
    finish({ ok: true });
    expect(await screen.findByText('Connection restored — select Retry to resend.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'More recovery actions' }) as HTMLButtonElement).disabled).toBe(false);
  });

  describe('while Michi waits to continue the turn by itself', () => {
    const base = { m: message, index: 0, showThoughts: false, density: 'comfortable' as const, copyText: () => '', isErrorTail: true, runtimeId: 'claude' };
    const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    afterEach(() => { vi.useRealTimers(); });

    it('a usage limit is quiet, with a clock and its time; Don’t resume, then the plain red line', async () => {
      const at = Date.now() + 3 * 60 * 60_000;
      const onRetry = vi.fn();
      let declined!: () => void;
      const onDeclineContinuation = vi.fn(() => new Promise<void>((resolve) => { declined = resolve; }));
      const props = { ...base, errorKind: 'provider_limited', errorMessage: 'You’ve hit your limit · resets 3pm', onRetry,
        retryModels: [{ id: 'gpt-5', label: 'GPT-5' }], onRetryOnModel: vi.fn(), onDeclineContinuation };
      const { container, rerender } = render(<MessageBlock {...props} errorPlan={{ reason: 'limited', at, n: 1, of: 1, resetsAt: at - 1000 }} />);
      expect(screen.getByTestId('error-tail-words').textContent).toBe(`Usage limit reached · resumes at ${clock(at)}`);
      // Waiting, not failed: no red, a clock instead of the ×, told rather than alerted.
      expect(container.querySelector('.error-tail')?.getAttribute('data-tone')).toBe('wait');
      expect(screen.getByTestId('error-tail-words').getAttribute('role')).toBe('status');
      fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Retry now', 'Retry on GPT-5', 'Switch model…']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Retry now' }));
      expect(onRetry).toHaveBeenCalledOnce();
      const own = screen.getByTestId('error-tail-decline');
      expect(own.textContent).toBe('Don’t resume');
      fireEvent.click(own);
      expect(onDeclineContinuation).toHaveBeenCalledOnce();
      expect((own as HTMLButtonElement).disabled).toBe(true);
      declined();
      // The store drops the plan once the backend withdrew it: the line is the ordinary failure.
      rerender(<MessageBlock {...props} errorPlan={null} />);
      expect(screen.getByTestId('error-tail-words').textContent).toBe('Usage limit reached · this turn');
      expect(container.querySelector('.error-tail')?.getAttribute('data-tone')).toBeNull();
      expect(screen.getByTestId('error-tail-words').getAttribute('role')).toBe('alert');
      expect(screen.getByTestId('error-tail-retry').textContent).toBe('Retry');
    });

    it('a throttle counts down to its retry, with Retry now, and draws its five tries by shape on the line', () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      const now = Date.now();
      const onRetry = vi.fn();
      const { container } = render(<MessageBlock {...base} errorKind="provider_overloaded" errorMessage="API Error: 429" onRetry={onRetry}
        onDeclineContinuation={async () => {}} errorPlan={{ reason: 'throttled', at: now + 222_000, n: 3, of: 5 }} />);
      expect(screen.getByTestId('error-tail-words').textContent).toBe('Throttled · retrying in 3:42');
      act(() => { vi.advanceTimersByTime(2000); });
      expect(screen.getByTestId('error-tail-words').textContent).toBe('Throttled · retrying in 3:40');
      fireEvent.click(screen.getByTestId('error-tail-retry'));
      expect(onRetry).toHaveBeenCalledOnce();
      // On the line itself: two tries made, the third a ring filling as its 4m wait runs out, two to come.
      const dots = [...container.querySelectorAll('.error-tail__line .error-tail__rail > li')];
      expect(dots.map((dot) => dot.getAttribute('data-step'))).toEqual(['past', 'past', 'now', 'next', 'next']);
      expect(container.querySelector('.error-tail__rail')?.getAttribute('aria-label')).toBe('Try 3 of 5');
      expect(dots[2].getAttribute('aria-current')).toBe('step');
      expect(dots[2].getAttribute('aria-label')).toBe('4m, next try');
      expect(Number((dots[2] as HTMLElement).style.getPropertyValue('--p'))).toBeCloseTo(1 - 220 / 240, 2);
      // Details: each wait as a bar, with when the next try goes out.
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      const waits = [...container.querySelectorAll('.error-tail__waits > li')];
      expect(waits.map((row) => [row.getAttribute('data-step'), row.textContent])).toEqual([
        ['past', '1m—'], ['past', '2m—'], ['now', `4m${clock(now + 222_000)}`], ['next', '8m'], ['next', '16m'],
      ]);
      fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Switch model…', 'Don’t retry']);
    });

    it('five throttled retries that all failed are the plain red line, with how long Michi tried and its five tries', () => {
      const sent = [1, 3, 7, 15, 31].map((minutes) => new Date(2026, 11, 19, 13, 51 + minutes).getTime());
      const { container } = render(<MessageBlock {...base} errorKind="provider_overloaded" onRetry={() => {}} errorPlan={null}
        errorMessage="API Error: 429" errorSource={{ n: 5, of: 5, reason: 'throttled', fromTurnId: 't4' }} errorTrail={sent} />);
      expect(screen.getByTestId('error-tail-words').textContent).toBe('Still throttled · 31 min');
      expect(screen.getByTestId('error-tail-words').getAttribute('role')).toBe('alert');
      expect(screen.getByTestId('error-tail-retry').textContent).toBe('Retry');
      const dots = [...container.querySelectorAll('.error-tail__line .error-tail__rail > li')];
      expect(dots.map((dot) => dot.getAttribute('data-step'))).toEqual(['past', 'past', 'past', 'past', 'past']);
      expect(container.querySelector('.error-tail__rail')?.getAttribute('aria-label')).toBe('5 of 5 tries made');
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      expect([...container.querySelectorAll('.error-tail__waits > li')].map((row) => row.textContent))
        .toEqual(['1m', '2m', '4m', '8m', '16m'].map((wait, k) => `${wait}${clock(sent[k])}`));
    });

    it('a lapsed Auth names its machine and waits for the sign-in, with Resume now and Don’t resume behind the ▾', () => {
      const failedAt = new Date(2026, 11, 11, 13, 2).getTime();
      const onRetry = vi.fn();
      const { container } = render(<MessageBlock {...base} errorKind="credentials_expired" onRetry={onRetry} onDeclineContinuation={async () => {}}
        errorMessage="Run ssh-add to refresh Auth" errorFailedAt={failedAt} errorPlan={{ reason: 'auth', at: failedAt, n: 1, of: 3 }} />);
      expect(screen.getByTestId('error-tail-words').textContent).toBe('SSH expired on this computer · resumes after sign-in');
      expect(container.querySelector('.error-tail')?.getAttribute('data-tone')).toBe('wait');
      expect(screen.getByTestId('error-tail-retry').textContent).toBe('Resume now');
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      expect(container.querySelector('.error-tail__body p')?.textContent)
        .toBe(`The turn stopped when this computer’s SSH expired at ${clock(failedAt)}. It carries on by itself once this computer is signed in.`);
      fireEvent.click(screen.getByRole('button', { name: 'More recovery actions' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Don’t resume']);
      fireEvent.click(screen.getByTestId('error-tail-retry'));
      expect(onRetry).toHaveBeenCalledOnce();
    });
  });

  it.each(['connection', 'auth'])('uses the registered runtime label for %s, including the connection probe', async (errorKind) => {
    rememberRuntimeLabels('local', [{ id: 'acme', label: 'Acme Agent' }]);
    const { container } = render(<MessageBlock
      m={message} index={0} showThoughts={false} density="comfortable" copyText={() => ''}
      isErrorTail errorKind={errorKind} runtimeId="acme" onRetry={() => {}}
      onTestConnection={async () => ({ ok: false, detail: 'private diagnostic' })}
    />);
    expect(container.textContent).toContain('Acme Agent');
    expect(container.textContent).not.toContain('Kiro');
    choose('Test connection');
    expect(await screen.findByText('Connection to Acme Agent not confirmed')).toBeTruthy();
    expect(container.querySelector('details')?.open).toBe(false);
  });
});
