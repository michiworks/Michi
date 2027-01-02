import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCapabilities, AgentModelInfo } from '../../../../services/api/agentRuntime';
import type { DelegationPolicyV1 } from '../../../../services/api/delegationPolicies';
import { pickModel } from '../../modelPickerTestUtils';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { settingsSearchIndex } from '../../rail/settingsSearch';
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
vi.mock('../../../../services/api/agentRuntime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/agentRuntime')>(),
  // The picker's own reads of the runtimes the route is not on.
  fetchRuntimeCatalog: async (runtime: string) => ({ models: runtime === 'codex' ? [SOL] : [], providers: [], capabilities: CAPS }),
}));
vi.mock('../../../../services/api/modelPicker', async () => (await import('../../modelPickerTestUtils')).modelPickerApiMock());
const store = vi.hoisted(() => ({
  nodes: { 'n-1': { nodeId: 'n-1', projectId: 'ws-1', title: 'Retry design' } } as Record<string, unknown>,
}));
const switches = vi.hoisted(() => ({ prefs: {} as Record<string, unknown>, saveServerPref: vi.fn(), saveUiOnlyServerPref: vi.fn(), refreshAgentStatus: vi.fn() }));
vi.mock('../../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../state/prefs')>(),
  usePrefs: () => ({ prefs: switches.prefs, setPref: vi.fn(), saveServerPref: switches.saveServerPref, saveUiOnlyServerPref: switches.saveUiOnlyServerPref }),
}));
vi.mock('../../../../state/chatStore', () => ({
  useChatProjects: () => ({
    activeProject: { id: 'ws-1', name: 'Payments' },
    agentStatus: { runtime: 'claude', availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }, { id: 'claude', label: 'Claude Code', available: true }] },
  }),
  useChatStore: () => ({ focusedNodeId: 'n-1', refreshAgentStatus: switches.refreshAgentStatus }),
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
const pane = () => <SettingsHeaderActionContext.Provider value={(action) => { header = action; }}><DelegationPane /></SettingsHeaderActionContext.Provider>;
const renderPane = () => render(pane());
const footerProblems = () => Array.from(document.querySelectorAll('.delegation-problems p')).map((line) => line.textContent);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** Renames the open route in place: the name opens as a field, Enter keeps it. */
const rename = (name: string) => {
  if (!screen.queryByRole('textbox', { name: 'Name' })) click('Rename');
  const field = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: 'Enter' });
};
/** Opens what the route runs on: the composer's model picker. */
const openTarget = () => fireEvent.click(screen.getByRole('button', { name: /^Runs on/ }));

beforeEach(() => {
  vi.clearAllMocks();
  switches.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true };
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

describe('Settings › Agents', () => {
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
    expect(row.closest('li')?.querySelector('.delegation-route__runs')?.textContent).toMatch(/GPT-6\.1 Sol· High$/);
    // At the top, the same Runs by route.
    expect(screen.getByRole('region', { name: 'Runs by route' }).textContent).toMatch(/7 runs in 7 days.*Simple research 7/);
    expect(screen.getByText('One question, nothing to change')).toBeTruthy();
    expect(screen.getByText('Anything else stays with the chat’s agent.')).toBeTruthy();
    // Nothing changed yet: no footer.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.click(row);
    expect(screen.getByRole('heading', { level: 1, name: 'Simple research' })).toBeTruthy();
    expect(screen.getByText('simple_research')).toBeTruthy();
    expect(screen.getByRole('img', { name: '7 runs in the last 7 days' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Runs on Codex GPT-6.1 Sol · High' }).querySelector('[data-glyph-slot] svg[data-effort]')).toBeTruthy();
    // Nothing changed yet: as on the list, no footer.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.pointerDown(screen.getByRole('button', { name: /Runs on/ }));
    openTarget();
    fireEvent.change(screen.getByRole('slider', { name: 'Thinking effort' }), { target: { value: '2' } });
    const footer = (await screen.findByRole('button', { name: 'Save' })).closest<HTMLElement>('.settings-form-footer')!;
    expect(footer.style.opacity).not.toBe('');
    expect(footer.style.transform).toBe('');
    // The picker stays open after an effort (owner 2026-12-23).
    fireEvent.click(screen.getByRole('switch', { name: 'Ultrafast' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Runs on Codex GPT-6.1 Sol · Extra high · Ultrafast' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Runs on Codex GPT-6.1 Sol · Extra high · Ultrafast' }).querySelector('svg[data-effort]')?.getAttribute('data-effort')).toBe('1');
    fireEvent.click(screen.getByRole('radio', { name: 'Git worktree' }));
    click('Save');

    await screen.findByRole('button', { name: 'Simple research' });
    expect(api.save).toHaveBeenCalledWith('local', USER, {
      nativeSubagents: 'prompt',
      profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
      rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'worktree', when: 'One question, nothing to change' }],
    }, 2);
    expect(screen.queryByRole('heading', { level: 1, name: 'Simple research' })).toBeNull();
  });

  it('Access is a ladder of four tiers, lowest first, each with its figure and one line; the rows under the chosen one are within it', async () => {
    policies({ user: policy() });
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    const ladder = screen.getByRole('radiogroup', { name: 'Access' });
    const rows = Array.from(ladder.querySelectorAll<HTMLElement>('.settings-radio__option'));
    expect(rows.map((row) => [row.querySelector('.settings-radio__label')?.textContent, row.querySelector('.settings-radio__description')?.textContent])).toEqual([
      ['Read-only', 'Reads the workspace folder. Changes nothing.'],
      ['Git worktree', 'Edits a copy without ignored files. Changes land after review.'],
      ['Workspace folder', 'Edits in place, ignored files too. Changes land at once.'],
      ['Full access', 'Edits your home folder and temp files. Changes land at once.'],
    ]);
    expect(rows.map((row) => row.querySelector('svg.delegation-access__figure')?.getAttribute('data-tier'))).toEqual(['read', 'worktree', 'folder', 'full']);
    const radios = within(ladder).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((radio) => radio.checked)).toEqual([true, false, false, false]);
    // Each line describes its radio; none is greyed while the page cannot tell whether a workspace has Git.
    expect(radios.map((radio) => document.getElementById(radio.getAttribute('aria-describedby')!)?.textContent)).toEqual(rows.map((row) => row.querySelector('.settings-radio__description')?.textContent));
    expect(radios.some((radio) => radio.disabled)).toBe(false);
    expect(ladder.querySelector('[data-unavailable]')).toBeNull();
    fireEvent.click(radios[2]);
    expect(rows.map((row) => row.classList.contains('is-active'))).toEqual([false, false, true, false]);
    // No copy says a tier writes somewhere else than its line says.
    expect(screen.queryByText(/Without Git/)).toBeNull();
  });

  it('Limit to folders shows only under Git worktree and Workspace folder; Full access says what still asks', async () => {
    policies({ user: policy() });
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    const tier = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    const limit = () => screen.queryByRole<HTMLInputElement>('checkbox', { name: 'Limit to folders' });
    const note = () => screen.queryByText('Sending, pushing, publishing and deleting still ask you.');
    const shown = () => [!!limit(), !!note()];
    expect(shown()).toEqual([false, false]);
    tier('Git worktree');
    expect(shown()).toEqual([true, false]);
    expect(limit()!.checked).toBe(false);
    // Off, there is no folder to enter.
    expect(screen.queryByRole('textbox', { name: 'Folders' })).toBeNull();
    // What the chosen tier asks for sits under its own row.
    expect(limit()!.closest('.settings-radio__detail')?.previousElementSibling?.querySelector('.settings-radio__label')?.textContent).toBe('Git worktree');
    tier('Workspace folder');
    expect(shown()).toEqual([true, false]);
    expect(limit()!.closest('.settings-radio__detail')?.previousElementSibling?.querySelector('.settings-radio__label')?.textContent).toBe('Workspace folder');
    tier('Full access');
    expect(shown()).toEqual([false, true]);
    // A note in the page's quiet ink with the shield, not an alert.
    expect(note()!.closest('p')?.className).toBe('settings-row__note delegation-access__note');
    expect(note()!.closest('p')?.querySelector('svg')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    tier('Read-only');
    expect(shown()).toEqual([false, false]);
  });

  it('limits a tier to folders and saves normalized paths; the list waits while another tier is picked', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    const tier = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
    tier('Workspace folder');
    // The box and its name are one target.
    fireEvent.click(screen.getByText('Limit to folders'));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Limit to folders' }).checked).toBe(true);
    const input = () => screen.getByRole('textbox', { name: 'Folders' });
    const enter = (value: string) => {
      fireEvent.change(input(), { target: { value } });
      fireEvent.keyDown(input(), { key: 'Enter' });
    };
    // On with no folder yet: Save names it, until there is one.
    click('Save');
    expect(footerProblems()).toEqual(['Add at least one folder.']);
    enter('./docs/guide/');
    expect(footerProblems()).toEqual([]);
    enter('../docs');
    expect(screen.getByRole('alert').textContent).toContain('leaves the workspace');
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
    // The figure of a narrowed tier fills only a part of the folder: the folder's own outline is read, one box in it written.
    const filled = (name: string) => screen.getByRole('radio', { name }).closest('label')!.querySelectorAll('.delegation-access__figure rect[fill-opacity]').length;
    expect([filled('Workspace folder'), filled('Git worktree')]).toEqual([1, 1]);
    tier('Full access');
    expect(screen.queryByRole('textbox', { name: 'Folders' })).toBeNull();
    tier('Git worktree');
    expect(screen.getByRole('button', { name: 'Remove docs' })).toBeTruthy();
    click('Save');
    await screen.findByRole('button', { name: 'Simple research' });
    expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ rules: [{ ...policy().rules[0],
      access: 'worktree', writable: ['docs', 'e2e/specs'] }] }), 2);
    // The list says the tier and how far it is narrowed.
    const row = screen.getByRole('button', { name: 'Simple research' });
    expect(document.getElementById(row.getAttribute('aria-describedby')!)?.textContent).toBe('Codex GPT-6.1 Sol · High · Git worktree · 2 folders');
  });

  it('a route saved before the four tiers opens as Workspace folder with its folders, and saves as that', async () => {
    // The backend's own answer, read by the real parser: write and scoped_write are what older policies hold.
    const actual = await vi.importActual<typeof import('../../../../services/api/delegationPolicies')>('../../../../services/api/delegationPolicies');
    const legacy = { ...policy(), rules: [
      { taskClass: 'docs_update', profile: 'codex-quick', access: 'scoped_write', writable: ['docs', 'e2e/specs'] },
      { taskClass: 'small_change', profile: 'codex-quick', access: 'write' },
    ] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      version: 1, policy: legacy, usage: { version: 1, days: 7, byTaskClass: {} }, inherited: null,
    }), { status: 200 })));
    api.view.mockImplementation(actual.fetchDelegationView);
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    try {
      renderPane();
      const scoped = await screen.findByRole('button', { name: 'Docs update' });
      const summary = (row: HTMLElement) => document.getElementById(row.getAttribute('aria-describedby')!)?.textContent;
      expect(summary(scoped)).toBe('Codex GPT-6.1 Sol · High · Workspace folder · 2 folders');
      expect(summary(screen.getByRole('button', { name: 'Small change' }))).toBe('Codex GPT-6.1 Sol · High · Workspace folder');
      // Reading changes nothing to save.
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Small change' }));
      expect((screen.getByRole('radio', { name: 'Workspace folder' }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Limit to folders' }).checked).toBe(false);
      click('Agents');

      fireEvent.click(await screen.findByRole('button', { name: 'Docs update' }));
      expect((screen.getByRole('radio', { name: 'Workspace folder' }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Limit to folders' }).checked).toBe(true);
      expect(screen.getByRole('button', { name: 'Remove docs' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Remove e2e/specs' })).toBeTruthy();
      fireEvent.change(screen.getByLabelText('When'), { target: { value: 'Docs only' } });
      click('Save');
      await screen.findByRole('button', { name: 'Docs update' });
      expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ rules: [
        { taskClass: 'docs_update', profile: 'codex-quick', access: 'folder', writable: ['docs', 'e2e/specs'], when: 'Docs only' },
        { taskClass: 'small_change', profile: 'codex-quick', access: 'folder' },
      ] }), 2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('in a workspace known to have no Git, Git worktree stays in place, greyed, with the reason; a route that has it keeps it', async () => {
    const worktree = policy({ scope: 'workspace', rules: [
      { taskClass: 'code_change', profile: 'codex-quick', access: 'worktree', writable: ['docs'] },
      { taskClass: 'simple_research', profile: 'codex-quick', access: 'read' },
    ] });
    policies({ user: policy(), workspace: worktree });
    const view = api.view.getMockImplementation()!;
    // The backend's view says whether the scope's workspace is a Git repository; your defaults have no workspace.
    api.view.mockImplementation(async (connection: string, ref: typeof USER) => ({ ...await view(connection, ref), workspaceIsGit: false }));
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    fireEvent.click(screen.getByRole('button', { name: 'Simple research' }));
    // Your defaults reach every workspace: nothing is said there.
    expect(screen.getByRole('radiogroup', { name: 'Access' }).querySelector('[data-unavailable]')).toBeNull();
    click('Agents');

    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Code change' }));
    const row = () => screen.getByRole('radio', { name: 'Git worktree' }) as HTMLInputElement;
    const line = () => document.getElementById(row().getAttribute('aria-describedby')!)?.textContent;
    const labels = () => Array.from(screen.getByRole('radiogroup', { name: 'Access' }).querySelectorAll('.settings-radio__label')).map((label) => label.textContent);
    // The route has it: it stays chosen and can be chosen again, and its line says what its Runs do here.
    expect(labels()).toEqual(['Read-only', 'Git worktree', 'Workspace folder', 'Full access']);
    expect([row().checked, row().disabled, row().closest('label')!.hasAttribute('data-unavailable')]).toEqual([true, false, true]);
    expect(line()).toBe('Not a Git repository: runs on this route stay read-only here.');
    // Its Runs read only here: there are no folders to limit.
    expect(screen.queryByRole('checkbox', { name: 'Limit to folders' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Workspace folder' }));
    expect(line()).toBe('Needs a Git repository.');
    expect(row().disabled).toBe(false);
    fireEvent.click(row());
    expect(row().checked).toBe(true);
    click('Agents');

    // A route on another tier cannot take it here.
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    expect(labels()).toEqual(['Read-only', 'Git worktree', 'Workspace folder', 'Full access']);
    expect([row().checked, row().disabled, row().closest('label')!.hasAttribute('data-unavailable')]).toEqual([false, true, true]);
    expect(line()).toBe('Needs a Git repository.');
  });

  it('Back keeps a route’s edits for the list’s Save; Cancel puts the route back', async () => {
    policies({ user: policy() });
    renderPane();
    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    rename('Quick research');
    expect(screen.getByRole('heading', { level: 1, name: 'Quick research' })).toBeTruthy();
    expect(screen.getByText('quick_research')).toBeTruthy();
    click('Agents');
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
    // A new route opens with its name to type.
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }));
    click('Add route');
    expect(footerProblems()).toEqual(['Name the route.', 'Pick a runtime for the route.']);
    expect(screen.getByRole('textbox', { name: 'Name' }).getAttribute('aria-invalid')).toBe('true');
    expect(api.save).not.toHaveBeenCalled();

    rename('Small change');
    expect(screen.getByRole('heading', { level: 1, name: 'Small change' })).toBeTruthy();
    openTarget();
    await pickModel('Codex', 'GPT-6.1 Sol');
    // The picker saves the effort it shows with the model.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Runs on Codex GPT-6.1 Sol · Medium' })).toBeTruthy());
    fireEvent.click(screen.getByRole('radio', { name: 'Full access' }));
    click('Add route');
    await waitFor(() => expect(footerProblems()).toEqual(['Speed tier "turbo" is not valid. Use the tier\'s id']));
    click('Add route');

    expect(await screen.findByRole('button', { name: 'Small change' })).toBeTruthy();
    expect(api.save).toHaveBeenLastCalledWith('local', USER, {
      nativeSubagents: 'prompt',
      profiles: { 'codex-gpt-6-1-sol': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'medium' } },
      rules: [{ taskClass: 'small_change', profile: 'codex-gpt-6-1-sol', access: 'full' }],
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
    expect(within(screen.getByRole('region', { name: /^Routes/ })).getByText('Simple research')).toBeTruthy();
    expect(screen.getByRole('img', { name: '7 runs in the last 7 days' })).toBeTruthy();
    expect(screen.queryByText('Built-in subagents')).toBeNull();
    expect(header).toBeNull();

    click('Customize');
    expect(await screen.findByRole('button', { name: 'Simple research' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    click('Save');
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', WORKSPACE, expect.objectContaining({ rules: policy().rules }), null));
  });

  it('Use these routes turns a workspace’s policy off at once, keeping its routes and the page’s other edits', async () => {
    policies({ workspace: policy({ scope: 'workspace' }) });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy({ scope: 'workspace' }), ...body, revision: 3 } }));
    renderPane();
    fireEvent.click(await screen.findByRole('radio', { name: 'This workspace' }));
    const toggle = await screen.findByRole('switch', { name: 'Use these routes' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Use routes' }));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', WORKSPACE, expect.objectContaining({ enabled: false, nativeSubagents: 'prompt', rules: policy().rules }), 2));
    expect((await screen.findByText('Routes are kept; tasks stay with the chat’s agent.'))).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Use these routes' }).getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('.delegation-settings')?.hasAttribute('data-off')).toBe(true);
    expect(screen.getByRole('button', { name: 'Simple research' })).toBeTruthy();
    // The other edit is still the page's to save, now over the new revision.
    click('Save');
    await waitFor(() => expect(api.save).toHaveBeenLastCalledWith('local', WORKSPACE, expect.objectContaining({ enabled: false, nativeSubagents: 'redirect' }), 3));
  });

  it('shows Use these routes for a workspace and a chat, and for your defaults only while they are saved as off', async () => {
    policies({ user: policy() });
    const first = renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    const row = () => screen.queryByRole('switch', { name: 'Use these routes' });
    expect(row()).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    await screen.findByText('Payments · Follows your defaults.');
    expect(row()).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'This chat' }));
    await waitFor(() => expect(row()).toBeTruthy());
    first.unmount();
    forgetDelegationViews('local');

    policies({ user: policy({ enabled: false }) });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, revision: 3 } }));
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    expect(row()!.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(row()!);
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('local', USER, expect.objectContaining({ rules: policy().rules }), 2));
    // On again, Use agents is their only switch.
    await waitFor(() => expect(row()).toBeNull());
  });

  it('turning off a policy a workspace follows saves a copy of it here, off', async () => {
    policies({ user: policy() });
    api.save.mockImplementation(async (_connection, _ref, body) => ({ ok: true, value: { ...policy(), ...body, scope: 'workspace', revision: 1 } }));
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }));
    expect(await screen.findByText('Payments · Follows your defaults.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Use these routes' }));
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
    fireEvent.change(screen.getByLabelText('Agents at once'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Tokens per run'), { target: { value: '400000' } });
    click('Agents');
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
    click('Delete route…');
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete this route?', message: 'Review stops taking tasks.' }));
    expect(api.save.mock.calls[0][2].rules).toEqual([policy().rules[0]]);

    fireEvent.click(await screen.findByRole('button', { name: 'Simple research' }));
    click('Delete route…');
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('local', WORKSPACE, 3));
    // One question for both: the route, and the policy it leaves empty.
    expect(api.confirm).toHaveBeenCalledTimes(2);
    expect(api.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      confirmLabel: 'Delete route', message: 'It is the only route, so the policy goes too. Chats here go back to your defaults.',
    }));
  });

  it('says why the backend did not take a save or a delete as the Michi app’s', async () => {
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
    expect(await screen.findByRole('textbox', { name: 'Name' })).toBeTruthy();
  });

  it('with agents off shows its two switches alone and reads no policy', async () => {
    switches.prefs = { ...DEFAULT_PREFS };
    renderPane();
    expect(screen.getAllByRole('switch').map((item) => [item.getAttribute('aria-label'), item.getAttribute('aria-checked'), (item as HTMLButtonElement).disabled]))
      .toEqual([['Use agents', 'false', false], ['Ask before multi-step work', 'false', true]]);
    expect(screen.getByText('Needs Use agents')).toBeTruthy();
    expect(document.querySelectorAll('.settings-row')).toHaveLength(2);
    expect(screen.queryByText('Applies to')).toBeNull();
    await act(async () => {});
    expect(api.view).not.toHaveBeenCalled();
    expect(header).toBeNull();
  });

  it('keeps its switches in place while the policy appears, loads and lands, and hides them while a level is open', async () => {
    policies({ user: policy() });
    switches.prefs = { ...DEFAULT_PREFS };
    const { rerender } = renderPane();
    const use = screen.getByRole('switch', { name: 'Use agents' });
    const ask = screen.getByRole('switch', { name: 'Ask before multi-step work' });
    use.focus();
    let answer!: () => void;
    api.view.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ saved: policy(), usage: null, inherited: null }); }));
    switches.prefs = { ...DEFAULT_PREFS, enableAgentRuns: true };
    rerender(pane());
    expect(await screen.findByRole('status', { name: 'Loading' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Use agents' })).toBe(use);
    await act(async () => { answer(); });
    const route = await screen.findByRole('button', { name: 'Simple research' });
    expect(screen.getByRole('switch', { name: 'Use agents' })).toBe(use);
    expect(document.activeElement).toBe(use);
    expect(use.getAttribute('aria-checked')).toBe('true');
    expect((ask as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(route);
    expect(screen.queryByRole('switch', { name: 'Use agents' })).toBeNull();
    click('Agents');
    expect(await screen.findByRole('switch', { name: 'Use agents' })).toBeTruthy();
  });

  it('saves each switch as one only the Michi app may change, then reads the agent status again', async () => {
    policies({ user: policy() });
    switches.saveUiOnlyServerPref.mockResolvedValue('saved');
    renderPane();
    fireEvent.click(screen.getByRole('switch', { name: 'Ask before multi-step work' }));
    await waitFor(() => expect(switches.refreshAgentStatus).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('switch', { name: 'Use agents' }));
    await waitFor(() => expect(switches.refreshAgentStatus).toHaveBeenCalledTimes(2));
    expect(switches.saveUiOnlyServerPref.mock.calls).toEqual([['workflowsNeedApproval', true], ['enableAgentRuns', false]]);
    expect(switches.saveServerPref).not.toHaveBeenCalled();
  });

  it('says under its row why a switch was refused or not saved, and Retry saves it again', async () => {
    switches.prefs = { ...DEFAULT_PREFS };
    switches.saveUiOnlyServerPref.mockResolvedValueOnce('refused').mockResolvedValueOnce('failed').mockResolvedValueOnce('saved');
    renderPane();
    fireEvent.click(screen.getByRole('switch', { name: 'Use agents' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Only the Michi app can change this. Open Michi on the computer that runs this backend.');
    expect(alert.closest('.settings-row')?.textContent).toContain('Use agents');
    click('Retry');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Couldn’t save.'));
    expect(switches.refreshAgentStatus).not.toHaveBeenCalled();
    click('Retry');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(switches.saveUiOnlyServerPref.mock.calls).toEqual([['enableAgentRuns', true], ['enableAgentRuns', true], ['enableAgentRuns', true]]);
  });

  it('shows every setting Settings search finds here, by the name it finds it', async () => {
    policies({ user: policy() });
    renderPane();
    await screen.findByRole('button', { name: 'Simple research' });
    // As SettingsMain finds them: a row's label, a section's title, or a list's title before its count.
    const shown = Array.from(document.querySelectorAll('.settings-row__label, .settings-section__title, .settings-history__group-title'))
      .map((item) => (item.matches('.settings-history__group-title') ? item.firstChild : item)?.textContent?.trim());
    const entries = settingsSearchIndex('Michi').filter((entry) => entry.page === 'delegation').map((entry) => entry.label);
    expect(entries.filter((label) => !shown.includes(label))).toEqual([]);
  });
});
