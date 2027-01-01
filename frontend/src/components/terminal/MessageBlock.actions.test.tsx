import { expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageBlock } from './MessageBlock';
import type { ChatMessage } from '../../state/chatTypes';

it('names each icon action through HoverTip instead of native title', () => {
  const m: ChatMessage = { id: 'user', role: 'user', text: 'Question', toolCalls: [], streaming: false };
  render(<MessageBlock m={m} index={0} showThoughts={false} density="comfortable"
    copyText={() => m.text} onRetry={() => {}} onEdit={() => {}} onBranch={() => {}} />);
  for (const label of ['Copy message', 'Retry this turn', 'Edit and resend', 'Branch from here']) {
    const button = screen.getByRole('button', { name: new RegExp(`^${label}:`) });
    expect(button.hasAttribute('title')).toBe(false);
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toBe(label);
    fireEvent.blur(button);
  }
});
