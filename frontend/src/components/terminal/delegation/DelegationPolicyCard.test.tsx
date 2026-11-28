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
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'One clear question, nothing to change' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'write' },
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
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'One clear question, nothing to change' },
    { taskClass: 'review', profile: 'claude', access: 'read' },
  ],
  ...patch,
});

function card(props: Partial<React.ComponentProps<typeof DelegationPolicyCard>> = {}) {
  return <DelegationPolicyCard draft={draft()} current={null} connectionId="local" onConfirm={vi.fn()} onDiscard={vi.fn()} {...props} />;
}

const texts = (root: HTMLElement, selector: string) => Array.from(root.querySelectorAll(selector)).map((node) => node.textContent);

beforeEach(() => { vi.clearAllMocks(); });

describe('DelegationPolicyCard', () => {
  it('says where a new policy applies, each rule as a route, the limits and what built-in subagents do', () => {
    const onConfirm = vi.fn();
    const onDiscard = vi.fn();
    render(card({ onConfirm, onDiscard }));
    const root = screen.getByTestId('delegation-policy-card');
    // The kind is the article's name and the icon's tip, not an eyebrow; "Needs you" is the chip and the left bar.
    expect(root.getAttribute('aria-label')).toBe('Delegation policy for this workspace, needs you');
    expect(root.querySelector('.eb')).toBeNull();
    expect(root.querySelector('.title')?.textContent).toBe('Delegation · This workspace');
    expect(root.querySelector('.run-chip')?.textContent).toBe('Needs you');
    expect(root.querySelector('.gmeta')).toBeNull();
    // Each rule is a route: the task as a tag, then the model's avatar and name, then a pill for what is not default.
    const routes = within(root).getAllByTestId('delegation-rule');
    expect(routes.map((route) => route.querySelector('.dp-tag')?.textContent)).toEqual(['Simple research', 'Simple exec']);
    expect(routes.map((route) => route.querySelector('.dp-model')?.textContent)).toEqual(['GPT-6.1 Sol', 'GPT-6.1 Sol']);
    expect(routes.map((route) => route.querySelector('.dp-target')?.getAttribute('title'))).toEqual(['Codex GPT-6.1 Sol', 'Codex GPT-6.1 Sol']);
    expect(routes.every((route) => route.querySelector('.dp-target .mm-avatar'))).toBe(true);
    expect(routes.map((route) => texts(route as HTMLElement, '.dp-line .mm-pill'))).toEqual([
      ['Extra high', 'Ultrafast', 'Read-only'],
      ['Extra high', 'Ultrafast', 'worktree'],
    ]);
    expect(texts(root, '.dp-when')).toEqual(['One clear question, nothing to change']);
    // The limits and the built-in subagents' mode are pills at the foot; Claude's own subagents are not a default here.
    const defaults = root.querySelector('[data-testid="delegation-defaults"]') as HTMLElement;
    expect(texts(defaults, '.mm-pill')).toEqual(['3 at once per chat', '10 min per run', 'Built-in subagents: Use routes']);
    expect(defaults.querySelector('.is-default')).toBeNull();
    expect(within(root).queryByText('Changes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save rules' }).className).toContain('ui-btn--primary');
    expect(screen.getByRole('button', { name: 'Discard' }).className).toContain('ui-btn--ghost');
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect([onConfirm.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([
    { writable: ['docs'], label: '1 folder' },
    { writable: ['docs', 'e2e/specs'], label: '2 folders' },
  ])('lists the paths in the $label pill', ({ writable, label }) => {
    const policy: DelegationPolicyBodyV1 = { ...POLICY, rules: [{ ...POLICY.rules[0], access: 'scoped_write', writable }] };
    render(card({ draft: draft({ policy }), current: saved({ ...policy, rules: [{ ...policy.rules[0], writable: ['src'] }] }) }));
    expect(screen.getByTitle(writable.join(', ')).textContent).toBe(label);
    expect(screen.queryByText('Same as the saved policy')).toBeNull();
  });

  it('quotes the guidance and shows the defaults as dashed pills', () => {
    const plain: DelegationPolicyBodyV1 = { ...POLICY, nativeSubagents: 'prompt', limits: {}, guidance: 'Prefer Codex for anything that needs a shell.' };
    render(card({ draft: draft({ policy: plain }) }));
    const root = screen.getByTestId('delegation-policy-card');
    expect(root.querySelector('blockquote.dp-guidance')?.textContent).toBe('Prefer Codex for anything that needs a shell.');
    const defaults = root.querySelector('[data-testid="delegation-defaults"]') as HTMLElement;
    expect(texts(defaults, '.mm-pill.is-default')).toEqual(['No limits', 'Built-in subagents allowed']);
  });

  it('lists what it changes in the saved policy; while answering both buttons wait, and a transcript only shows it', () => {
    const over = draft({ baseRevision: 2 });
    const { rerender } = render(card({ draft: over, current: saved(), pending: 'confirm', error: 'Could not save. Try again.' }));
    const root = screen.getByTestId('delegation-policy-card');
    expect(root.querySelector('.gmeta')?.textContent).toBe('Replaces version 2');
    expect(Array.from(root.querySelectorAll('.dp-changes li')).map((item) => [item.getAttribute('data-kind'), item.textContent])).toEqual([
      ['changed', 'ChangedSimple research → Codex GPT-6.1 Sol · Extra high · Ultrafast · Read-only (was Codex GPT-6.1 Sol · High · Read-only)'],
      ['added', 'AddedSimple exec → Codex GPT-6.1 Sol · Extra high · Ultrafast · Whole workspace'],
      ['removed', 'RemovedReview → Claude · Read-only'],
      ['native', 'ChangedBuilt-in subagents: Allowed → Use routes'],
      ['limits', 'ChangedLimits: None → 3 at once per chat · 10 min per run'],
    ]);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Could not save. Try again.');
    rerender(card({ draft: over, current: saved({ ...POLICY }) }));
    expect(within(screen.getByTestId('delegation-policy-card')).getByText('Same as the saved policy')).toBeTruthy();
    rerender(card({ draft: over, current: saved({ ...POLICY, rules: [{ ...POLICY.rules[0], when: 'Lookups' }, POLICY.rules[1]] }) }));
    expect(screen.getByTestId('delegation-policy-card').querySelector('.dp-changes')?.textContent).toBe('ChangedWhen simple research applies');
    // The user turned the saved one off: confirming turns delegation back on.
    rerender(card({ draft: over, current: saved({ ...POLICY, enabled: false }) }));
    expect(screen.getByTestId('delegation-policy-card').querySelector('.dp-changes')?.textContent).toBe('OnTurns delegation back on');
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
    const profiles = within(root()).getAllByTestId('delegation-profile');
    expect(profiles.map((profile) => [profile.querySelector('.dp-tag')?.textContent, profile.querySelector('.dp-model')?.textContent, texts(profile as HTMLElement, '.mm-pill')])).toEqual([['big', 'Claude', ['High']]]);
    expect(texts(root(), '.dp-changes li')).toEqual(['AddedProfile big → Claude · High']);
    rerender(card({ draft: draft({ policy, baseRevision: 2 }), current: saved({ ...POLICY, profiles: { ...policy.profiles, big: { runtimeId: 'claude', reasoning: 'low' }, old: { runtimeId: 'codex' } } }) }));
    expect(texts(root(), '.dp-changes li')).toEqual(['ChangedProfile big → Claude · High (was Claude · Low)', 'RemovedProfile old → Codex']);
  });

  it('is one row once saved, discarded or proposed again', () => {
    const row = () => screen.getByTestId('delegation-policy-card');
    const { rerender } = render(card({ draft: draft({ status: 'confirmed', baseRevision: 2 }) }));
    expect(row().querySelector('.title')?.textContent).toBe('Delegation saved · Simple research → Codex GPT-6.1 Sol +1');
    expect(row().querySelector('.gone')?.textContent).toBe('v3');
    expect(row().getAttribute('aria-label')).toBe('Delegation policy for this workspace, confirmed');
    expect(row().className).toContain('is-compact');
    rerender(card({ draft: draft({ status: 'discarded', scope: 'user' }) }));
    expect(row().querySelector('.title')?.textContent).toBe('Delegation discarded · Simple research → Codex GPT-6.1 Sol +1');
    expect(row().querySelector('.gone')?.textContent).toBe('Not saved');
    rerender(card({ draft: draft({ status: 'superseded', scope: 'chat' }) }));
    expect(row().querySelector('.title')?.textContent).toBe('Delegation replaced · Simple research → Codex GPT-6.1 Sol +1');
    expect(row().querySelector('.gone')?.textContent).toBe('Newer draft below');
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
    fireEvent.click(await screen.findByRole('button', { name: 'Save rules' }));
    expect(api.answerDelegationDraft).toHaveBeenCalledWith('remote-a', 'dp_1', 'confirm');
    await waitFor(() => expect(screen.getByTestId('delegation-policy-card').getAttribute('data-state')).toBe('confirmed'));
    expect(api.fetchDelegationDraft).toHaveBeenCalledTimes(1);
  });

  it('shows the answer another window gave, says when the saved policy changed since, and offers Retry when the draft won’t load', async () => {
    api.fetchDelegationDraft.mockResolvedValueOnce({ draft: draft(), current: null });
    api.answerDelegationDraft.mockResolvedValueOnce({ ok: false, refusal: { changed: true } })
      .mockResolvedValueOnce({ ok: false, refusal: { answered: draft({ status: 'discarded' }) } });
    const { unmount } = render(<DelegationPolicyReceipt tools={[proposed()]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save rules' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The policy here changed since this was proposed. Discard this one and ask again.');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('delegation-policy-card').getAttribute('data-state')).toBe('discarded'));
    unmount();

    api.fetchDelegationDraft.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ draft: draft(), current: null });
    render(<DelegationPolicyReceipt tools={[proposed()]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Save rules' })).toBeTruthy();
  });

  it('says why a remote machine a Michi app forked did not take the answer', async () => {
    api.fetchDelegationDraft.mockResolvedValue({ draft: draft(), current: null });
    api.answerDelegationDraft.mockResolvedValue({ ok: false, refusal: { uiOnly: true } });
    render(<DelegationPolicyReceipt tools={[proposed()]} backendConnectionId="remote-a" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save rules' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Only the Michi app on that machine can change this. Change it there.');
  });
});
