import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCapabilities, AgentModelInfo } from '../../../../services/api/agentRuntime';
import type { DelegationPolicyV1 } from '../../../../services/api/delegationPolicies';
import { DelegationPane } from './DelegationPane';
import { forgetDelegationViews } from './delegationViewCache';
import { SettingsHeaderActionContext, type SettingsHeaderAction } from './settingsPhone';

// fetch and usage answer for one scope; view puts them together as the backend's view route does.
const api = vi.hoisted(() => ({ view: vi.fn(), fetch: vi.fn(), save: vi.fn(), remove: vi.fn(), usage: vi.fn(), confirm: vi.fn() }));
vi.mock('../../../../services/api/delegationPolicies', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/delegationPolicies')>(),
  fetchDelegationView: api.view,
  saveDelegationPolicy: api.save,
  deleteDelegationPolicy: api.remove,
}));
vi.mock('../../../ui/ConfirmDialog', () => ({ confirmDialog: api.confirm }));
const refusal = vi.hoisted(() => ({ uiOnlyRefusalMessage: vi.fn(() => 'Only the Michi app can change this. Open Michi on the computer that runs this backend.') }));
vi.mock('./uiOnlyRefusal', () => refusal);
const drafts = vi.hoisted(() => ({ requestChatDraft: vi.fn() }));
vi.mock('../../../../state/chatDraftRequests', () => drafts);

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
const WORKSPACE = { scope: 'workspace', workspaceId: 'ws-1', nodeId: null };
const policy = (patch: Partial<DelegationPolicyV1> = {}): DelegationPolicyV1 => ({
  version: 1, scope: 'user', revision: 2, nativeSubagents: 'prompt',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'high' } },
  rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'One question, nothing to change' }],
  ...patch,
});
/** Policies by scope; a scope not listed has none. */
const policies = (byScope: Partial<Record<'user' | 'workspace' | 'chat', DelegationPolicyV1>>) =>
  api.fetch.mockImplementation(async (_connection, ref: { scope: 'user' | 'workspace' | 'chat' }) => byScope[ref.scope] ?? null);

let header: SettingsHeaderAction | null = null;
const renderPane = () => render(<SettingsHeaderActionContext.Provider value={(action) => { header = action; }}><DelegationPane /></SettingsHeaderActionContext.Provider>);
const footerProblems = () => Array.from(document.querySelectorAll('.delegation-problems p')).map((line) => line.textContent);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  forgetDelegationViews('local');
  header = null;
  api.usage.mockResolvedValue({ days: 7, byTaskClass: { simple_research: [0, 2, 0, 1, 0, 3, 1] } });
  api.view.mockImplementation(async (connection: string, ref: typeof USER) => {
    const refs = [ref, ...ref.scope === 'user' ? [] : ref.scope === 'chat' ? [WORKSPACE, USER] : [USER]];
    const found = await Promise.all(refs.map((each) => api.fetch(connection, each)));
    const usage = await Promise.all(refs.map((each) => api.usage(connection, each)));
    const at = found[0] ? -1 : found.findIndex(Boolean);
    return { saved: found[0], usage: usage[0], inherited: at > 0 ? { scope: refs[at].scope, policy: found[at], usage: usage[at] } : null };
  });
  api.confirm.mockResolvedValue(true);
});

describe('Settings › Delegation', () => {
  it('opens again with what it read last time, then shows the scope as it is now and keeps edits made meanwhile', async () => {
    policies({ user: policy() });
    const first = renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    first.unmount();
    const later = (view: unknown) => {
      let answer!: () => void;
      api.view.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(view); }));
      return () => answer();
    };
    const changed = { saved: policy({ revision: 3, rules: [{ ...policy().rules[0], when: 'Changed elsewhere' }] }), usage: null, inherited: null };
    let answer = later(changed);
    const shown = renderPane();
    expect(screen.getByRole('button', { name: 'Simple research' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
    answer();
    expect(await screen.findByText('Changed elsewhere')).toBeTruthy();
    shown.unmount();

    answer = later({ ...changed, saved: { ...changed.saved, revision: 4 } });
    renderPane();
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    await act(async () => { answer(); });
    click('Save');
    // The edit stays, over the revision it was made on.
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ nativeSubagents: 'redirect' }), 3));
  });

  it('lists each route with where it goes and its last 7 days of Runs, and a route saves from its own level', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    renderPane();
    const row = await screen.findByRole('button', { name: 'Simple research' });
    expect(api.view).toHaveBeenCalledWith('local', USER, expect.anything());
    expect(screen.getByRole('img', { name: '7 runs in the last 7 days' })).toBeTruthy();
    expect(document.getElementById(row.getAttribute('aria-describedby')!)?.textContent).toBe('Codex GPT-6.1 Sol · High · Read-only');
    expect(screen.getByText('One question, nothing to change')).toBeTruthy();
    expect(screen.getByText('Anything else stays with the chat’s agent.')).toBeTruthy();
    // Nothing changed yet: no footer.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.click(row);
    expect(screen.getByRole('heading', { level: 1, name: 'Simple research' })).toBeTruthy();
    expect(screen.getByText('Your defaults · 7 runs in the last 7 days')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Extra high' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Ultrafast' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Whole workspace' }));
    click('Save');

    await screen.findByRole('button', { name: 'Simple research' });
    expect(api.save).toHaveBeenCalledWith('local', USER, {
      nativeSubagents: 'prompt',
      profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
      rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'write', when: 'One question, nothing to change' }],
    }, 2);
    expect(screen.queryByRole('heading', { level: 1, name: 'Simple research' })).toBeNull();
  });

  it('edits selected folders and saves normalized paths', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    const tier = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    expect(screen.getByRole('radio', { name: 'Read-only' })).toBeTruthy();
    tier('Selected folders');
    const input = () => screen.getByRole('textbox', { name: 'Folders' });
    const enter = (value: string) => {
      fireEvent.change(input(), { target: { value } });
      fireEvent.keyDown(input(), { key: 'Enter' });
    };
    enter('../docs');
    expect(screen.getByRole('alert').textContent).toContain('leaves the workspace');
    enter('./docs/guide/');
    enter('docs/');
    expect(screen.queryByRole('button', { name: 'Remove docs/guide' })).toBeNull();
    enter('./docs');
    expect(screen.getByRole('alert').textContent).toBe('docs is already listed.');
    enter('docs/guide');
    expect(screen.getByRole('alert').textContent).toBe('docs already includes docs/guide.');
    enter('temporary');
    click('Remove temporary');
    fireEvent.change(input(), { target: { value: 'e2e/specs/' } });
    click('Add folder');
    tier('Whole workspace');
    expect(screen.queryByLabelText('Folders')).toBeNull();
    tier('Selected folders');
    expect(screen.getByRole('button', { name: 'Remove docs' })).toBeTruthy();
    click('Save');
    await screen.findByRole('button', { name: 'Simple research' });
    expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ rules: [{ ...policy().rules[0],
      access: 'scoped_write', writable: ['docs', 'e2e/specs'] }] }), 2);
  });

  it('Back keeps a route’s edits for the list’s Save; Cancel puts the route back', async () => {
    policies({ user: policy() });
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Quick research' } });
    expect(screen.getByText('quick_research')).toBeTruthy();
    click('Delegation');
    expect(await screen.findByRole('button', { name: 'Quick research' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Quick research' }));
    fireEvent.change(screen.getByLabelText('When'), { target: { value: 'Anything' } });
    click('Cancel');
    // Cancel restores the route as it was when opened, its new name included.
    expect(await screen.findByRole('button', { name: 'Quick research' })).toBeTruthy();
    expect(screen.getByText('One question, nothing to change')).toBeTruthy();
    click('Discard');
    expect(await screen.findByRole('button', { name: 'Simple research' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });

  it('a new route names its problems, then the backend’s, and the first one creates the policy', async () => {
    policies({});
    api.usage.mockResolvedValue(null);
    api.save.mockResolvedValueOnce({ ok: false, refusal: { problems: ['Speed tier "turbo" is not valid. Use the tier\'s id'] } })
      .mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 1 } }));
    renderPane();
    expect(await screen.findByText('No routes')).toBeTruthy();
    expect(screen.getByText('Tasks stay with the chat’s agent.')).toBeTruthy();
    click('Add route');
    expect(screen.getByRole('heading', { level: 1, name: 'New route' })).toBeTruthy();
    click('Add route');
    expect(footerProblems()).toEqual(['Name the route.', 'Pick a runtime for the route.']);
    expect(api.save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Small change' } });
    fireEvent.change(screen.getByLabelText('Runtime'), { target: { value: 'codex' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'openai.gpt-6.1-sol' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Whole workspace' }));
    click('Add route');
    await waitFor(() => expect(footerProblems()).toEqual(['Speed tier "turbo" is not valid. Use the tier\'s id']));
    click('Add route');

    expect(await screen.findByRole('button', { name: 'Small change' })).toBeTruthy();
    expect(api.save).toHaveBeenLastCalledWith('local', USER, {
      nativeSubagents: 'prompt',
      profiles: { 'codex-gpt-6-1-sol': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol' } },
      rules: [{ taskClass: 'small_change', profile: 'codex-gpt-6-1-sol', access: 'write' }],
    }, null);
    // Without the backend's usage, the rows show none.
    expect(screen.queryByRole('img', { name: /in the last 7 days/ })).toBeNull();
  });

  it('a workspace without a policy shows the one it follows; Customize copies it here', async () => {
    policies({ user: policy() });
    api.usage.mockImplementation(async (_connection, ref: typeof USER) => ({ days: 7, byTaskClass: ref.scope === 'user' ? { simple_research: [0, 2, 0, 1, 0, 3, 1] } : {} }));
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, scope: 'workspace', revision: 1 } }));
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    expect(await screen.findByText('Payments · Follows your defaults.')).toBeTruthy();
    expect(api.view).toHaveBeenCalledWith('local', WORKSPACE, expect.anything());
    // Another scope's routes don't open, and its usage is what they did there.
    expect(screen.queryByRole('button', { name: 'Simple research' })).toBeNull();
    expect(screen.getByText('Simple research')).toBeTruthy();
    expect(screen.getByRole('img', { name: '7 runs in the last 7 days' })).toBeTruthy();
    expect(screen.queryByText('Built-in subagents')).toBeNull();
    expect(header).toBeNull();

    click('Customize');
    expect(await screen.findByRole('button', { name: 'Simple research' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    click('Save');
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', WORKSPACE, expect.objectContaining({ rules: policy().rules }), null));
  });

  it('Delegate tasks turns the policy off at once, keeping its routes and the page’s other edits', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    renderPane();
    const toggle = await screen.findByRole('switch', { name: 'Delegate tasks' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ enabled: false, nativeSubagents: 'prompt', rules: policy().rules }), 2));
    expect((await screen.findByText('Routes are kept; tasks stay with the chat’s agent.'))).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Delegate tasks' }).getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('.delegation-settings')?.hasAttribute('data-off')).toBe(true);
    expect(screen.getByRole('button', { name: 'Simple research' })).toBeTruthy();
    // The other edit is still the page's to save, now over the new revision.
    click('Save');
    await waitFor(() => expect(api.save).toHaveBeenLastCalledWith('local', USER, expect.objectContaining({ enabled: false, nativeSubagents: 'redirect' }), 3));
  });

  it('turning off a policy a workspace follows saves a copy of it here, off', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, scope: 'workspace', revision: 1 } }));
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    expect(await screen.findByText('Payments · Follows your defaults.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Delegate tasks' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', WORKSPACE, expect.objectContaining({ enabled: false, rules: policy().rules }), null));
    expect(await screen.findByText('Payments')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Simple research' })).toBeTruthy();
  });

  it('Built-in subagents, Limits and Notes save over the revision read; a change made elsewhere offers Reload', async () => {
    policies({ user: policy({ limits: { maxWallTimeMs: 90_000 } }) });
    api.save.mockResolvedValueOnce({ ok: false, refusal: { changed: true } });
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    expect(screen.getByText('Agents are told the routes and may still use their runtime’s own subagents.')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    expect(screen.getByText('Claude Code’s own subagents are stopped; Codex and Kiro are told to use the routes.')).toBeTruthy();

    expect(screen.getByText('1.5 min')).toBeTruthy();
    click('Limits');
    expect(screen.getByRole('heading', { level: 1, name: 'Limits' })).toBeTruthy();
    // A saved time between the choices stays one of them.
    expect((screen.getByLabelText('Time per run') as HTMLSelectElement).selectedOptions[0].textContent).toBe('1.5 min');
    fireEvent.change(screen.getByLabelText('Runs at once'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Tokens per run'), { target: { value: '400000' } });
    click('Delegation');
    expect(await screen.findByText('4 at once · 1.5 min · 400k tokens')).toBeTruthy();

    click('Notes for the agent');
    fireEvent.change(screen.getByLabelText('Notes for the agent'), { target: { value: '  Research never edits files.  ' } });
    click('Save');
    expect((await screen.findByRole('alert')).textContent).toBe('It changed somewhere else since you opened it. Reload');
    expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({
      nativeSubagents: 'redirect', limits: { maxWallTimeMs: 90_000, maxConcurrentPerChat: 4, maxTokens: 400_000 }, guidance: 'Research never edits files.',
    }), 2);
    click('Reload');
    await waitFor(() => expect(api.view).toHaveBeenCalledTimes(2));
  });

  it('a route goes once confirmed; the last route takes the policy with it', async () => {
    policies({ workspace: policy({ scope: 'workspace', rules: [...policy().rules, { taskClass: 'review', profile: 'codex-quick', access: 'read' }] }) });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, scope: 'workspace', revision: 3 } }));
    api.remove.mockResolvedValue({ ok: true, value: null });
    renderPane();
    fireEvent.click(await screen.findByRole('radio', { name: 'This workspace' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    click('Delete…');
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete this route?', message: 'Review stops taking tasks.' }));
    expect(api.save.mock.calls[0][2].rules).toEqual([policy().rules[0]]);

    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    click('Delete…');
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('local', WORKSPACE, 3));
    // One question for both: the route, and the policy it leaves empty.
    expect(api.confirm).toHaveBeenCalledTimes(2);
    expect(api.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      confirmLabel: 'Delete route', message: 'It is the only route, so the policy goes too. Chats here go back to your defaults.',
    }));
  });

  it('while Workflows is on, says why the backend did not take a save or a delete as the Michi app’s', async () => {
    policies({ user: policy() });
    api.save.mockResolvedValue({ ok: false, refusal: { uiOnly: true } });
    api.remove.mockResolvedValue({ ok: false, refusal: { uiOnly: true } });
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    click('Save');
    expect((await screen.findByRole('alert')).textContent).toBe('Only the Michi app can change this. Open Michi on the computer that runs this backend.');
    click('Discard');
    click('Delete this policy…');
    await waitFor(() => expect(api.remove).toHaveBeenCalled());
    expect((await screen.findByRole('alert')).textContent).toBe('Only the Michi app can change this. Open Michi on the computer that runs this backend.');
    expect(refusal.uiOnlyRefusalMessage).toHaveBeenCalledWith({ remote: false });
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });

  it('hands the scope to a chat’s agent: a new chat for your defaults, this chat’s own for its policy, never over unsaved edits', async () => {
    policies({ chat: policy({ scope: 'chat' }) });
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Create with agent' }));
    expect(drafts.requestChatDraft).toHaveBeenLastCalledWith({ text: 'Set up delegation for every workspace: ', nodeId: null });

    fireEvent.click(screen.getByRole('radio', { name: 'This chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change with agent' }));
    expect(drafts.requestChatDraft).toHaveBeenLastCalledWith({ text: 'Change delegation for this chat: ', nodeId: 'n-1' });
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    expect(screen.queryByRole('button', { name: 'Change with agent' })).toBeNull();
    expect(drafts.requestChatDraft).toHaveBeenCalledTimes(2);

    // The page's Add route opens a new route.
    header!.onClick();
    expect(await screen.findByRole('heading', { level: 1, name: 'New route' })).toBeTruthy();
  });
});
