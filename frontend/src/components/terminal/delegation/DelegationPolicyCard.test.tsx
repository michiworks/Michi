import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCallState } from '../../../state/chatTypes';
import type { DelegationPolicyBodyV1, DelegationPolicyDraftV1, DelegationPolicyV1 } from '../../../services/api/delegationPolicies';
import { DelegationPolicyCard, POLICY_CHANGED } from './DelegationPolicyCard';
import { DelegationPolicyReceipt } from './DelegationPolicyReceipt';

const api = vi.hoisted(() => ({ fetchDelegationDraft: vi.fn(), answerDelegationDraft: vi.fn() }));
vi.mock('../../../services/api/delegationPolicies', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/delegationPolicies')>(),
  fetchDelegationDraft: api.fetchDelegationDraft,
  answerDelegationDraft: api.answerDelegationDraft,
}));
vi.mock('../../../hooks/useRuntimeCatalog', () => ({
  useRuntimeCatalog: () => ({ models: [{ id: 'openai.gpt-6.1-sol', label: 'GPT-6.1 Sol' }], providers: [], capabilities: null, loading: false, error: null }),
}));

const SOL = { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } as const;
const POLICY: DelegationPolicyBodyV1 = {
  nativeSubagents: 'redirect',
  profiles: { 'codex-quick': SOL },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only', when: 'One clear question, nothing to change' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'git_worktree' },
  ],
  limits: { maxConcurrentPerChat: 3, maxWallTimeMs: 600_000 },
};
const draft = (patch: Partial<DelegationPolicyDraftV1> = {}): DelegationPolicyDraftV1 => ({
  version: 1, id: 'dp_1', scope: 'workspace', policy: POLICY, baseRevision: null, status: 'pending', ...patch,
});
const saved = (patch: Partial<DelegationPolicyV1> = {}): DelegationPolicyV1 => ({
  version: 1, scope: 'workspace', revision: 2, nativeSubagents: 'prompt',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'high' }, claude: { runtimeId: 'claude' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only', when: 'One clear question, nothing to change' },
    { taskClass: 'review', profile: 'claude', access: 'read_only' },
  ],
  ...patch,
});

function card(props: Partial<React.ComponentProps<typeof DelegationPolicyCard>> = {}) {
  return <DelegationPolicyCard draft={draft()} current={null} connectionId="local" onConfirm={vi.fn()} onDiscard={vi.fn()} {...props} />;
}

const texts = (root: HTMLElement, selector: string) => Array.from(root.querySelectorAll(selector)).map((node) => node.textContent);

beforeEach(() => { vi.clearAllMocks(); });

describe('DelegationPolicyCard', () => {
  it('says where a new policy applies, each rule in words, the limits and what Claude’s subagents do', () => {
    const onConfirm = vi.fn();
    const onDiscard = vi.fn();
    render(card({ onConfirm, onDiscard }));
    const root = screen.getByTestId('delegation-policy-card');
    expect(root.querySelector('.title')?.textContent).toBe('This workspace');
    expect(root.querySelector('.gmeta')?.textContent).toBe('New policy');
    expect(texts(root, '.dp-line')).toEqual([
      'Simple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only',
      'Simple exec → Codex GPT-6.1 Sol · Extra high · Ultrafast · Git worktree',
    ]);
    expect(texts(root, '.dp-when')).toEqual(['One clear question, nothing to change']);
    expect(within(root).getByText('3 at once per chat · 10 min per run')).toBeTruthy();
    expect(within(root).getByText('Redirect')).toBeTruthy();
    expect(within(root).queryByText('Changes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect([onConfirm.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 1]);
  });

  it('lists what it changes in the saved policy; while answering both buttons wait, and a transcript only shows it', () => {
    const over = draft({ baseRevision: 2 });
    const { rerender } = render(card({ draft: over, current: saved(), pending: 'confirm', error: 'Could not save. Try again.' }));
    const root = screen.getByTestId('delegation-policy-card');
    expect(root.querySelector('.gmeta')?.textContent).toBe('Replaces version 2');
    expect(Array.from(root.querySelectorAll('.dp-changes li')).map((item) => [item.getAttribute('data-kind'), item.textContent])).toEqual([
      ['changed', 'ChangedSimple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only (was Codex GPT-6.1 Sol · High · Read-only)'],
      ['added', 'AddedSimple exec → Codex GPT-6.1 Sol · Extra high · Ultrafast · Git worktree'],
      ['removed', 'RemovedReview → Claude · Read-only'],
      ['native', 'ChangedClaude subagents: Prompt only → Redirect'],
      ['limits', 'ChangedLimits: None → 3 at once per chat · 10 min per run'],
    ]);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Could not save. Try again.');
    rerender(card({ draft: over, current: saved({ ...POLICY }) }));
    expect(within(screen.getByTestId('delegation-policy-card')).getByText('Same as the saved policy')).toBeTruthy();
    rerender(card({ draft: over, current: saved({ ...POLICY, rules: [{ ...POLICY.rules[0], when: 'Lookups' }, POLICY.rules[1]] }) }));
    expect(screen.getByTestId('delegation-policy-card').querySelector('.dp-changes')?.textContent).toBe('ChangedWhen simple research applies');
    // Saved again since it was proposed: the backend would refuse Confirm.
    rerender(card({ draft: over, current: saved({ revision: 3 }) }));
    expect(screen.getByTestId('delegation-policy-card').querySelector('.gmeta')?.textContent).toBe(POLICY_CHANGED);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Discard']);
    rerender(card({ readOnly: true }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the profiles no rule uses, which spawn_agent can run by name, and counts them as changes', () => {
    const policy = { ...POLICY, profiles: { ...POLICY.profiles, big: { runtimeId: 'claude', reasoning: 'high' } } } as const;
    const { rerender } = render(card({ draft: draft({ policy, baseRevision: 2 }), current: saved({ ...POLICY }) }));
    const root = () => screen.getByTestId('delegation-policy-card');
    expect(texts(root(), '[data-testid="delegation-profile"]')).toEqual(['big → Claude · High']);
    expect(texts(root(), '.dp-changes li')).toEqual(['AddedProfile big → Claude · High']);
    rerender(card({ draft: draft({ policy, baseRevision: 2 }), current: saved({ ...POLICY, profiles: { ...policy.profiles, big: { runtimeId: 'claude', reasoning: 'low' }, old: { runtimeId: 'codex' } } }) }));
    expect(texts(root(), '.dp-changes li')).toEqual(['ChangedProfile big → Claude · High (was Claude · Low)', 'RemovedProfile old → Codex']);
  });

  it('is one line once saved, discarded or proposed again', () => {
    const { rerender } = render(card({ draft: draft({ status: 'confirmed', baseRevision: 2 }) }));
    expect(screen.getByTestId('delegation-policy-card').textContent).toBe('Delegation policyThis workspaceSaved (version 3)');
    rerender(card({ draft: draft({ status: 'discarded', scope: 'user' }) }));
    expect(screen.getByTestId('delegation-policy-card').textContent).toBe('Delegation policyYour defaultsNot saved');
    rerender(card({ draft: draft({ status: 'superseded', scope: 'chat' }) }));
    expect(screen.getByTestId('delegation-policy-card').textContent).toBe('Delegation policyThis chatReplaced by a newer draft below');
  });
});

describe('DelegationPolicyReceipt', () => {
  const proposed = (status: ToolCallState['status'] = 'completed'): ToolCallState => ({
    id: 'call-1', title: 'mcp____michi_internal____propose_delegation_policy', status, inputJson: '{}',
    output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ version: 1, status: 'delegation_policy_proposed', draftId: 'dp_1', scope: 'workspace' }) }] }),
  });

  it('fetches the draft a completed propose call names, and Confirm saves it in place', async () => {
    api.fetchDelegationDraft.mockResolvedValue({ draft: draft(), current: null });
    api.answerDelegationDraft.mockResolvedValue({ ok: true, value: draft({ status: 'confirmed' }) });
    const { rerender } = render(<DelegationPolicyReceipt tools={[proposed('in_progress')]} backendConnectionId="remote-a" />);
    expect(api.fetchDelegationDraft).not.toHaveBeenCalled();
    rerender(<DelegationPolicyReceipt tools={[proposed()]} backendConnectionId="remote-a" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(api.answerDelegationDraft).toHaveBeenCalledWith('remote-a', 'dp_1', 'confirm');
    await waitFor(() => expect(screen.getByTestId('delegation-policy-card').getAttribute('data-state')).toBe('confirmed'));
    expect(api.fetchDelegationDraft).toHaveBeenCalledTimes(1);
  });

  it('shows the answer another window gave, says when the saved policy changed since, and offers Retry when the draft won’t load', async () => {
    api.fetchDelegationDraft.mockResolvedValueOnce({ draft: draft(), current: null });
    api.answerDelegationDraft.mockResolvedValueOnce({ ok: false, refusal: { changed: true } })
      .mockResolvedValueOnce({ ok: false, refusal: { answered: draft({ status: 'discarded' }) } });
    const { unmount } = render(<DelegationPolicyReceipt tools={[proposed()]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The policy here changed since this was proposed. Discard this one and ask again.');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('delegation-policy-card').getAttribute('data-state')).toBe('discarded'));
    unmount();

    api.fetchDelegationDraft.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ draft: draft(), current: null });
    render(<DelegationPolicyReceipt tools={[proposed()]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
  });
});
