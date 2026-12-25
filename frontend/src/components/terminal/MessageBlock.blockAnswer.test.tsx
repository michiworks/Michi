import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../state/chatTypes';
import { MessageBlock } from './MessageBlock';

afterEach(cleanup);

function renderMessage(m: Partial<ChatMessage>) {
  return render(
    <MessageBlock
      m={{ id: 'u-2', role: 'user', text: 'Plan the trip\n\n{"city":"Kyoto"}', toolCalls: [], streaming: false, ...m } as ChatMessage}
      index={0}
      isDark={false}
      copyText={() => ''}
      showThoughts={false}
      density="comfortable"
    />,
  );
}

describe('MessageBlock: an answer to a reply\'s block', () => {
  it('is one line naming the block, and its sent text opens on demand', () => {
    const { container } = renderMessage({ blockAnswer: { messageId: 'a-1', blockId: 'cb-form', title: 'Trip details' } });
    expect(screen.getByText('Answered “Trip details”')).toBeTruthy();
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(screen.queryByText(/"city":"Kyoto"/)).toBeNull();
    // The line is the button: named by what it says, its › the only mark that it opens.
    const toggle = screen.getByRole('button', { name: 'Answered “Trip details”' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const body = container.querySelector('.terminal-message-user')!;
    expect(body.textContent).toContain('"city":"Kyoto"');
    expect(toggle.getAttribute('aria-controls')).toBe(body.id);
    fireEvent.click(toggle);
    expect(container.querySelector('.terminal-message-user')).toBeNull();
  });

  it('stays English for a title the agent wrote in Chinese', () => {
    renderMessage({ text: '这是我下周出差的参数\n\n{"city":"上海"}', blockAnswer: { messageId: 'a-1', blockId: 'cb-form', title: '出差信息' } });
    expect(screen.getByText('Answered “出差信息”')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Answered “出差信息”' })).toBeTruthy();
  });

  it('says it answered a block when the block had no title', () => {
    renderMessage({ blockAnswer: { messageId: 'a-1', blockId: 'cb-actions', title: '' } });
    expect(screen.getByText('Answered a block')).toBeTruthy();
  });

  it('leaves an ordinary message a bubble', () => {
    const { container } = renderMessage({});
    expect(container.querySelector('.terminal-message-user')).toBeTruthy();
    expect(screen.queryByText(/^Answered/)).toBeNull();
  });
});
