import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCapabilities, AgentModelInfo } from '../../../../services/api/agentRuntime';
import type { DelegationPolicyV1 } from '../../../../services/api/delegationPolicies';
import { DelegationPane } from './DelegationPane';

const api = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn(), remove: vi.fn(), confirm: vi.fn() }));
vi.mock('../../../../services/api/delegationPolicies', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/delegationPolicies')>(),
  fetchDelegationPolicy: api.fetch,
  saveDelegationPolicy: api.save,
  deleteDelegationPolicy: api.remove,
}));
vi.mock('../../../ui/ConfirmDialog', () => ({ confirmDialog: api.confirm }));

const CAPS = { models: true, reasoning: true } as AgentCapabilities;
const SOL: AgentModelInfo = { id: 'openai.gpt-6.1-sol', label: 'GPT-6.1 Sol', supportsReasoning: true, supportedReasoningLevels: ['medium', 'high', 'xhigh'], serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] };
vi.mock('../../../../hooks/useRuntimeCatalog', () => ({
  useRuntimeCatalog: ({ runtime }: { runtime?: string | null }) => ({
    models: runtime === 'codex' ? [SOL] : [], providers: [], capabilities: runtime ? CAPS : null, loading: false, error: null,
  }),
}));
const store = vi.hoisted(() => ({
  nodes: { 'n-1': { nodeId: 'n-1', projectId: 'ws-1', title: 'Retry design' } } as Record<string, unknown>,
}));
vi.mock('../../../../state/chatStore', () => ({
  useChatProjects: () => ({
    activeProject: { id: 'ws-1', name: 'Payments' },
    agentStatus: { runtime: 'claude', availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }, { id: 'claude', label: 'Claude Code', available: true }] },
  }),
  useChatStore: () => ({ focusedNodeId: 'n-1' }),
  useStructuralSelector: (select: (nodes: Record<string, unknown>) => unknown) => select(store.nodes),
}));

const USER = { scope: 'user', workspaceId: null, nodeId: null };
const policy = (patch: Partial<DelegationPolicyV1> = {}): DelegationPolicyV1 => ({
  version: 1, scope: 'user', revision: 2, nativeSubagents: 'prompt',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'high' } },
  rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' }],
  ...patch,
});

const problems = () => Array.from(screen.getByRole('alert').querySelectorAll('p')).map((line) => line.textContent);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Settings › Delegation', () => {
  it('edits your defaults’ profile, saves over the revision it read, and keeps each rule on its own profile through a rename', async () => {
    const codex = { runtimeId: 'codex' };
    api.fetch.mockResolvedValue(policy({
      profiles: { ...policy().profiles, codex },
      rules: [...policy().rules, { taskClass: 'review', profile: 'codex', access: 'read_only' }],
    }));
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    render(<DelegationPane />);
    expect(await screen.findByText('Version 2')).toBeTruthy();
    expect(api.fetch).toHaveBeenCalledWith('local', USER, expect.anything());
    expect((screen.getByRole('button', { name: 'Save policy' }) as HTMLButtonElement).disabled).toBe(true);

    const profile = screen.getByRole('group', { name: 'Profile codex-quick' });
    fireEvent.change(within(profile).getByLabelText('Reasoning'), { target: { value: 'xhigh' } });
    fireEvent.change(within(profile).getByLabelText('Speed'), { target: { value: 'ultrafast' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Redirect' }));
    // On its way to codex-fast the name is briefly the other profile's, then empty.
    for (const name of ['codex', '', 'codex-fast']) fireEvent.change(within(profile).getByLabelText('Name'), { target: { value: name } });
    const ruleProfile = (task: string) => (within(screen.getByRole('group', { name: `Rule ${task}` })).getByLabelText('Profile') as HTMLSelectElement).selectedOptions[0].textContent;
    expect([ruleProfile('simple_research'), ruleProfile('review')]).toEqual(['codex-fast', 'codex']);
    fireEvent.change(screen.getByLabelText('Minutes per run'), { target: { value: '10' } });
    save();

    await screen.findByText('Version 3');
    expect(api.save).toHaveBeenCalledWith('local', USER, {
      nativeSubagents: 'redirect',
      profiles: { 'codex-fast': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' }, codex },
      rules: [{ taskClass: 'simple_research', profile: 'codex-fast', access: 'read_only' }, { taskClass: 'review', profile: 'codex', access: 'read_only' }],
      limits: { maxWallTimeMs: 600_000 },
    }, 2);
    expect((screen.getByRole('button', { name: 'Save policy' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a scope without a policy offers one, says what to fix before sending it, then what the backend refused', async () => {
    api.fetch.mockResolvedValue(null);
    api.save.mockResolvedValue({ ok: false, refusal: { problems: ['Speed tier "turbo" is not valid. Use the tier\'s id'] } });
    render(<DelegationPane />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create policy' }));
    save();
    expect(problems()).toEqual(['Add a profile.', 'Add a rule.']);

    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }));
    const profile = screen.getByRole('group', { name: 'New profile' });
    fireEvent.change(within(profile).getByLabelText('Name'), { target: { value: 'Quick' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    fireEvent.change(screen.getByLabelText('Tokens per run'), { target: { value: '12' } });
    save();
    expect(problems()).toEqual([
      'Name each profile in lowercase letters, digits, - and _, starting with a letter.',
      'Pick a runtime for Quick.',
      'Write each task in lowercase snake_case, such as simple_research.',
      'Tokens per run: a whole number from 1,000 to 100,000,000, or empty for none.',
    ]);
    expect(api.save).not.toHaveBeenCalled();

    fireEvent.change(within(profile).getByLabelText('Name'), { target: { value: 'quick' } });
    fireEvent.change(within(screen.getByRole('group', { name: 'Profile quick' })).getByLabelText('Runtime'), { target: { value: 'codex' } });
    const rule = screen.getByRole('group', { name: 'New rule' });
    fireEvent.change(within(rule).getByLabelText('Task'), { target: { value: 'simple_research' } });
    fireEvent.change(screen.getByLabelText('Tokens per run'), { target: { value: '' } });
    save();
    await waitFor(() => expect(problems()).toEqual(['Speed tier "turbo" is not valid. Use the tier\'s id']));
    expect(api.save).toHaveBeenCalledWith('local', USER, {
      nativeSubagents: 'prompt', profiles: { quick: { runtimeId: 'codex' } }, rules: [{ taskClass: 'simple_research', profile: 'quick', access: 'read_only' }],
    }, null);
  });

  it('reads this workspace’s policy; a change made elsewhere offers Reload, and Delete asks first', async () => {
    api.fetch.mockResolvedValueOnce(null).mockResolvedValue(policy({ scope: 'workspace', limits: { maxWallTimeMs: 90_000 } }));
    let refuse!: (value: unknown) => void;
    api.save.mockReturnValue(new Promise((resolve) => { refuse = resolve; }));
    api.confirm.mockResolvedValue(true);
    api.remove.mockResolvedValue({ ok: true, value: null });
    render(<DelegationPane />);
    await screen.findByRole('button', { name: 'Create policy' });
    expect(screen.getAllByRole('radio').filter((radio) => radio.closest('[aria-label="Applies to"]')).map((radio) => radio.parentElement?.textContent))
      .toEqual(['Your defaults', 'This workspace', 'This chat']);
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    expect(await screen.findByText('Version 2')).toBeTruthy();
    expect(screen.getByText('Payments')).toBeTruthy();
    expect(api.fetch).toHaveBeenLastCalledWith('local', { scope: 'workspace', workspaceId: 'ws-1', nodeId: null }, expect.anything());

    expect((screen.getByLabelText('Minutes per run') as HTMLInputElement).value).toBe('1.5');
    fireEvent.change(screen.getByRole('textbox', { name: 'Guidance' }), { target: { value: 'Research never edits files.' } });
    save();
    expect(screen.getByRole('button', { name: 'Delete policy' }).getAttribute('aria-disabled')).toBe('true');
    refuse({ ok: false, refusal: { changed: true } });
    expect((await screen.findByRole('alert')).textContent).toBe('It changed somewhere else since you opened it. Reload');
    // An untouched limit is sent as read, not rounded to whole minutes.
    expect(api.save.mock.calls[0][2]).toMatchObject({ limits: { maxWallTimeMs: 90_000 }, guidance: 'Research never edits files.' });
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.fetch).toHaveBeenCalledTimes(3));
    await screen.findByText('Version 2');

    fireEvent.click(screen.getByRole('button', { name: 'Delete policy' }));
    await screen.findByText('No delegation policy here yet.');
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Delete policy' }));
    expect(api.remove).toHaveBeenCalledWith('local', { scope: 'workspace', workspaceId: 'ws-1', nodeId: null }, 2);
  });
});
