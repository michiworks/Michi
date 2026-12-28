import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PermissionOption } from 'michi-shared';
import { ToolApprovalButtons } from './workflows/WorkflowApprovals';
import { AgentRunInteractionCard } from './agentRuns/AgentRunInteractions';

// The phone layout draws every approval's choices as the desktop does: one order, one look (owner 2026-12-23).
const layout = vi.hoisted(() => ({ phone: true }));
vi.mock('../../hooks/usePhoneLayout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/usePhoneLayout')>()),
  usePhoneLayout: () => layout.phone,
}));

const choices = [
  { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
  { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'always', kind: 'allow_always', name: 'Always' },
] as PermissionOption[];
const interaction = { id: 'i1', kind: 'permission', status: 'pending', request: { title: 'Bash', source: 'acp_permission' } } as never;
const look = () => screen.getAllByRole('button').map((button) => [button.textContent, button.className]);

describe.each([true, false])('approval choices outside the banner (phone=%s)', (phone) => {
  it('workflow and multi-model cards', () => {
    layout.phone = phone;
    render(<ToolApprovalButtons approvalId="a1" choices={choices} busy={false} onAnswer={vi.fn()} />);
    // Whichever comes first, nothing takes focus by itself (UX-AG-02).
    expect(document.activeElement).toBe(document.body);
    expect(look()).toEqual([
      ['Allow once', 'ui-btn ui-btn--primary ui-btn--sm t-permission-decision t-permission-decision--primary'],
      ['Deny', 'ui-btn ui-btn--sm t-permission-decision t-permission-decision--secondary'],
      ['Always allow this tool in this chat', 'ui-btn ui-btn--ghost ui-btn--sm t-permission-decision t-permission-decision--lasting'],
    ]);
  });

  it('Background work', () => {
    layout.phone = phone;
    render(<AgentRunInteractionCard interaction={interaction} onRespond={vi.fn()} />);
    expect(document.activeElement).toBe(document.body);
    const named = screen.getAllByRole('button').filter((button) => /^(Deny|Allow once)$/.test(button.textContent ?? ''));
    expect(named.map((button) => [button.textContent, button.className])).toEqual([
      ['Allow once', 'ui-btn ui-btn--primary t-permission-decision t-permission-decision--primary'],
      ['Deny', 'ui-btn t-permission-decision t-permission-decision--secondary'],
    ]);
  });
});
