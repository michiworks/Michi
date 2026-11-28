import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunInteractionDtoV1 } from 'michi-shared';

import { AgentRunInteractionCard } from './AgentRunInteractions';

const pending = {
  version: 1, id: 'i-1', runId: 'run-ask', attemptId: 'a', kind: 'permission', status: 'pending',
  request: { title: 'Write outside the worktree', detail: 'write ../notes.md' }, response: null, createdAt: 1, resolvedAt: null,
} as AgentRunInteractionDtoV1;

describe('AgentRunInteractionCard', () => {
  it('shows a legacy parent-approval label as an ordinary request the user answers', () => {
    const respond = vi.fn();
    const approval = { version: 1, approver: 'parent', parentDeadline: new Date(Date.now() + 161_000).toISOString() };
    render(<AgentRunInteractionCard interaction={{ ...pending, request: { ...pending.request as object, approval } }} onRespond={respond} />);
    expect(screen.getByText('Needs you')).toBeTruthy();
    expect(screen.queryByText(/Parent agent/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(respond).toHaveBeenCalled();
  });

  it('says who answered a permission', () => {
    const answered = (response: AgentRunInteractionDtoV1['response']) => ({ ...pending, status: 'resolved' as const, response, resolvedAt: 5 });
    const { rerender } = render(<AgentRunInteractionCard interaction={answered({ decision: 'allow' })} />);
    expect(screen.getByText('Allowed by you')).toBeTruthy();
    rerender(<AgentRunInteractionCard interaction={answered({ version: 1, text: 'no', decision: 'deny', answeredBy: { kind: 'parent_agent', nodeId: 'chat-a' } })} />);
    expect(screen.getByText('Denied by the parent agent')).toBeTruthy();
  });
});
