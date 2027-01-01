import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageBlock } from './MessageBlock';
import type { ChatMessage } from '../../state/chatTypes';

const message: ChatMessage = { id: 'question', role: 'user', text: 'Original question', toolCalls: [], streaming: false };
function setup(hasLaterMessages = true) {
  const onRetry = vi.fn();
  const view = render(<MessageBlock
    m={message} index={0} showThoughts={false} density="comfortable" copyText={() => ''}
    hasLaterMessages={hasLaterMessages} onRetry={onRetry}
  />);
  const retry = screen.getByRole('button', { name: /^Retry this turn:/ });
  fireEvent.click(retry);
  return { ...view, onRetry, retry };
}

describe('Retry feed-forward', () => {
  it.each(['click', 'Enter'])('waits for %s confirmation before retrying an older message', (method) => {
    const { onRetry, container } = setup();
    expect(onRetry).not.toHaveBeenCalled();
    expect(screen.getByText('Replaces this message and everything after it')).toBeTruthy();
    expect(container.querySelector('.t-msg-actions')).toBeNull();
    const cancel = screen.getByRole('button', { name: /Cancel/ });
    expect(document.activeElement).toBe(cancel);
    if (method === 'click') fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    else fireEvent.keyDown(cancel, { key: 'Enter' });
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it.each(['Escape', 'Cancel'])('%s dismisses the footer and restores focus to Retry', (method) => {
    const { onRetry } = setup();
    const cancel = screen.getByRole('button', { name: /Cancel/ });
    if (method === 'Cancel') fireEvent.click(cancel);
    else fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(onRetry).not.toHaveBeenCalled();
    expect(screen.queryByText('Replaces this message and everything after it')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Retry this turn:/ }));
  });

  it('retries the latest turn immediately', () => {
    const { onRetry } = setup(false);
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.queryByText('Replaces this message and everything after it')).toBeNull();
  });
});

describe('while a turn runs on the conversation', () => {
  it('an open edit keeps its text and cannot Resend, and says why', () => {
    const onEditSave = vi.fn();
    const props = {
      m: message, index: 0, showThoughts: false, density: 'comfortable' as const, copyText: () => '',
      editing: true, onEditSave, onEditCancel: vi.fn(),
    };
    const view = render(<MessageBlock {...props} />);
    const area = screen.getByRole('textbox', { name: 'Edit message' });
    fireEvent.change(area, { target: { value: 'Edited question' } });
    view.rerender(<MessageBlock {...props} turnRunning />);
    const resend = screen.getByRole('button', { name: /Resend/ });
    expect(resend.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Wait for the current reply to finish')).toBeTruthy();
    expect(resend.getAttribute('aria-describedby')).toBe(screen.getByText('Wait for the current reply to finish').id);
    fireEvent.click(resend);
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true });
    expect(onEditSave).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement).value).toBe('Edited question');
    // The turn ended: Resend sends the edit.
    view.rerender(<MessageBlock {...props} />);
    expect(screen.getByRole('button', { name: /Resend/ }).getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Resend/ }));
    expect(onEditSave).toHaveBeenCalledWith('Edited question');
  });

  it('an open Retry confirmation cannot run, and says why', () => {
    const onRetry = vi.fn();
    const props = {
      m: message, index: 0, showThoughts: false, density: 'comfortable' as const, copyText: () => '',
      hasLaterMessages: true, onRetry,
    };
    const view = render(<MessageBlock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /^Retry this turn:/ }));
    view.rerender(<MessageBlock {...props} onRetry={undefined} turnRunning />);
    const retry = screen.getByRole('button', { name: /^Retry/ });
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Wait for the current reply to finish')).toBeTruthy();
    fireEvent.click(retry);
    fireEvent.keyDown(screen.getByRole('button', { name: /Cancel/ }), { key: 'Enter' });
    // Still open, so the person can run it once the turn ends.
    expect(screen.getByRole('group', { name: 'Retry this turn' })).toBeTruthy();
    view.rerender(<MessageBlock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /^Retry/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
