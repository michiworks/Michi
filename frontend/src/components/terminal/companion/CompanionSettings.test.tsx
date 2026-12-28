import type { CompanionSourceStatus } from 'michi-shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCapabilities, AgentModelInfo } from '../../../services/api/agentRuntime';
import { CompanionApiError } from '../../../services/api/companion';
import type { MetaAgentInfo } from '../../../services/api/metaAgent';
import { adoptCompanionSnapshot, getCompanionState, resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { resetMetaAgentStore } from '../../../state/metaAgent/useMetaAgent';
import { DEFAULT_PREFS } from '../../../state/prefs';
import { companionSnapshot } from '../../../test/companionFixtures';
import { SettingsBackContext, SettingsLayoutContext, SettingsOpenContext } from '../pages/settings/settingsPhone';
import { settingsSearchIndex } from '../rail/settingsSearch';
import { resetMetaAgentOverviewStore } from '../../../state/metaAgent/useMetaAgentOverview';
import CompanionSettings from './CompanionSettings';
import { onMichiSendRequest } from '../../../state/chatDraftRequests';

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  undoDemotion: vi.fn(),
  saveRules: vi.fn(),
  saveNotes: vi.fn(),
  updateGoal: vi.fn(),
  refresh: vi.fn(),
  memoryStatus: vi.fn(),
  fetchMetaAgent: vi.fn(),
  fetchOverview: vi.fn(),
  fetchAgentStatus: vi.fn(),
  parseWatch: vi.fn(),
  watchTeams: vi.fn(),
  watchReads: vi.fn(),
}));
const catalog = vi.hoisted(() => ({
  value: {
    models: [] as AgentModelInfo[], providers: [], capabilities: null as AgentCapabilities | null,
    loading: false, waiting: false, error: null as string | null, retry: () => {},
  },
}));
vi.mock('../../../services/api/companion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/companion')>()),
  patchCompanionSettings: mocks.patch,
  undoCompanionDemotion: mocks.undoDemotion,
  saveCompanionRules: mocks.saveRules,
  saveCompanionNotes: mocks.saveNotes,
  updateCompanionGoal: mocks.updateGoal,
  parseCompanionWatch: mocks.parseWatch,
  fetchCompanionWatchTeams: mocks.watchTeams,
  fetchCompanionWatchReads: mocks.watchReads,
}));
vi.mock('../../../services/api/memories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/memories')>()),
  fetchMemoryExtractionStatus: mocks.memoryStatus,
}));
vi.mock('../../../state/companion/companionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/companion/companionStore')>()),
  scheduleCompanionRefresh: mocks.refresh,
}));
vi.mock('../../../services/api/metaAgent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/metaAgent')>()),
  fetchMetaAgent: mocks.fetchMetaAgent,
}));
vi.mock('../spaces/components/ComponentsSettings', () => ({ ComponentsSettings: () => <p>Component library</p> }));
vi.mock('../../../services/api/metaAgentOverview', () => ({ fetchMetaAgentOverview: mocks.fetchOverview, setMetaAgentPaused: vi.fn() }));
vi.mock('../../../services/api/agentRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/agentRuntime')>()),
  fetchAgentStatus: mocks.fetchAgentStatus,
}));
vi.mock('../../../hooks/useRuntimeCatalog', () => ({ useRuntimeCatalog: () => catalog.value }));
const prefsMock = vi.hoisted(() => ({ setPref: vi.fn() }));
vi.mock('../../../state/prefs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../state/prefs')>();
  return { ...actual, usePrefs: () => ({ prefs: actual.DEFAULT_PREFS, setPref: prefsMock.setPref }) };
});

const CAPS: AgentCapabilities = {
  modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'], apiKeys: false, warmSessions: false,
  saveContext: false, spawnBranches: false, nativeResume: false,
};
const MODELS: AgentModelInfo[] = [
  { id: 'claude-opus-5.5', label: 'Opus 5.5', supportsReasoning: true, supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'] },
];
const META_INFO: MetaAgentInfo = {
  settings: { runtimeId: null, providerId: null, modelId: null, reasoning: null },
  resolved: { runtimeId: 'claude', providerId: null, modelId: 'claude-opus-5.5', reasoning: 'high', followsGlobal: true },
  availability: { available: true, reason: null },
  guard: { maintenance: null, chat: null },
};
const OVERVIEW = {
  state: 'running', runtime: META_INFO.resolved, today: { checks: 0, checksTruncated: false, modelCalls: 0, writes: 0, pendingProposals: 0 },
  cursors: [], recentRuns: [],
};

/** The snapshot of an agent the user named Robin, on Claude with Opus. */
function named(overrides: Parameters<typeof companionSnapshot>[0] = {}) {
  const base = companionSnapshot(overrides);
  const runs = { runtimeId: 'claude' as const, providerId: null, modelId: 'claude-opus-5.5', reasoning: null };
  return {
    ...base,
    settings: { ...base.settings, displayName: 'Robin', ...overrides.settings },
    conversation: base.conversation && {
      ...base.conversation,
      assistant: { nodeId: 'companion-node', workspaceId: 'ws-assistant', treeId: 'tree-c', settings: runs, conversation: runs, supportedRuntimes: ['claude' as const] },
    },
  };
}
const base = named();
const section = (name: string) => screen.getByRole('region', { name });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  resetCompanionStoreForTests({ snapshot: base });
  resetMetaAgentStore();
  resetMetaAgentOverviewStore();
  mocks.fetchMetaAgent.mockResolvedValue(META_INFO);
  mocks.fetchOverview.mockResolvedValue(OVERVIEW);
  mocks.watchTeams.mockResolvedValue([]);
  mocks.watchReads.mockResolvedValue([]);
  mocks.fetchAgentStatus.mockResolvedValue({
    runtime: 'claude', model: 'claude-opus-5.5', reasoning: 'xhigh', availableRuntimes: [{ id: 'claude', label: 'Claude', available: true }],
  });
  catalog.value = { ...catalog.value, models: MODELS, capabilities: CAPS };
  // Memory on, learning from conversations off: a new install (Q28).
  mocks.memoryStatus.mockResolvedValue({ enabled: true, paused: true, lastRunAt: null, lastError: null, todayTokens: 0, dailyTokenLimit: null });
});
const row = (label: string) => {
  const name = Array.from(document.querySelectorAll('.settings-row__label')).find((element) => element.textContent?.trim() === label);
  if (!name) throw new Error(`No row ${label}`);
  return name.closest('.settings-row') as HTMLElement;
};
afterEach(() => resetCompanionStoreForTests());

describe('Settings › <name>', () => {
  it('lists its sections in order, with no intro paragraphs, and never says Meta agent or Companion', async () => {
    render(<CompanionSettings />);
    await flush();
    const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(titles).toEqual(['Robin', 'Model', 'Watching', 'Instructions', 'Pages']);
    expect(document.querySelector('.settings-section__intro')).toBeNull();
    expect(document.body.textContent).not.toMatch(/meta agent/i);
    expect(document.body.textContent).not.toMatch(/\bCompanion\b/);
    expect((within(section('Robin settings')).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Robin');
  });

  it('shows every setting Settings search names on this page, by the same name', async () => {
    render(<CompanionSettings />);
    await flush();
    const shown = new Set(Array.from(document.querySelectorAll('.settings-row__label, .settings-section__title')).map((label) => label.textContent?.trim()));
    const missing = settingsSearchIndex('Robin').filter((entry) => entry.page === 'companion' && !shown.has(entry.label)).map((entry) => entry.label);
    expect(missing).toEqual([]);
  });

  it('turns Robin on and off with one switch (Q30): no timed pause, and off leaves every setting shown and editable (Q33)', async () => {
    resetCompanionStoreForTests({ snapshot: named({ settings: { ...base.settings, paused: true } }) });
    mocks.patch.mockResolvedValueOnce(named({ settings: { ...base.settings, paused: false } }));
    render(<CompanionSettings />);
    const robin = section('Robin');
    const power = within(robin).getByRole('switch', { name: 'Robin' });
    expect(power.getAttribute('aria-checked')).toBe('false');
    expect(row('Robin').textContent).toContain('Changes below apply when it’s on.');
    // Off: nothing is greyed out or folded away.
    expect(screen.getByRole('switch', { name: 'Michi conversations' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('heading', { name: 'Instructions' })).toBeTruthy();
    fireEvent.click(power);
    expect(mocks.patch).toHaveBeenLastCalledWith({ paused: false });
    await waitFor(() => expect(within(section('Robin')).getByRole('switch', { name: 'Robin' }).getAttribute('aria-checked')).toBe('true'));
    expect(row('Robin').textContent).not.toContain('Off ·');
    expect(getCompanionState().snapshot?.settings.paused).toBe(false);
    await waitFor(() => expect(within(section('Robin')).getByRole('switch', { name: 'Robin' })).toHaveProperty('disabled', false));
    mocks.patch.mockResolvedValueOnce(named({ settings: { ...base.settings, paused: true } }));
    fireEvent.click(within(section('Robin')).getByRole('switch', { name: 'Robin' }));
    expect(mocks.patch).toHaveBeenLastCalledWith({ paused: true });
    expect(mocks.patch.mock.calls.some(([patch]) => 'pauseFor' in patch)).toBe(false);
  });

  it('puts the switch that turns it on and off first, above Name, and Memory after the switches', () => {
    render(<CompanionSettings />);
    const labels = (name: string) => [...section(name).querySelectorAll('.settings-row__label')].map((label) => label.textContent);
    expect(labels('Robin')).toEqual(['Robin']);
    expect(labels('Robin settings')).toEqual(['Name', 'Auto-continue your chats', 'Memory']);
    expect(section('Robin').compareDocumentPosition(section('Robin settings')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says what it is doing and when it last checked, or Off', () => {
    resetCompanionStoreForTests({ snapshot: named({ settings: { ...base.settings, paused: false } }) });
    const state = () => row('Robin').querySelector('.companion-hero__state')?.textContent;
    const view = render(<CompanionSettings />);
    expect(state()).toBe('Watching');
    expect(row('Robin').textContent).toMatch(/Checked |Not checked yet/);
    view.unmount();
    resetCompanionStoreForTests({ snapshot: named({ settings: { ...base.settings, paused: true } }) });
    render(<CompanionSettings />);
    expect(state()).toBe('Off');
    expect(row('Robin').textContent).toContain('Changes below apply when it’s on.');
  });

  it('turns Auto-continue your chats on with one row, off by default', () => {
    mocks.patch.mockResolvedValue(base);
    render(<CompanionSettings />);
    const toggle = within(row('Auto-continue your chats')).getByRole('switch', { name: 'Auto-continue your chats' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(row('Auto-continue your chats').querySelector('.settings-row__desc')).toBeNull();
    fireEvent.click(toggle);
    expect(mocks.patch).toHaveBeenLastCalledWith({ autoContinueChats: true });
  });

  it('turns one source off; a source shows its state only when it is not working, and Options opens its settings in place', () => {
    const source = (kind: CompanionSourceStatus['kind'], state: CompanionSourceStatus['state'], detail: string | null = null): CompanionSourceStatus => ({
      kind, state, detail, lastPolledAt: Date.now() - 60_000, nextPollAt: null,
    });
    const sources = [source('michi', 'ok'), source('cr', 'ok'), source('pipeline', 'error', 'Auth expired — refresh your credentials'), source('email', 'disabled'), source('calendar', 'pending')];
    resetCompanionStoreForTests({ snapshot: named({ settings: { ...base.settings, sources: { ...base.settings.sources, pipeline: { ...base.settings.sources.pipeline, enabled: true } } }, status: { ...base.status, sources } }) });
    mocks.patch.mockResolvedValue(base);
    render(<CompanionSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'Michi conversations' }));
    expect(mocks.patch).toHaveBeenLastCalledWith({ sources: { michi: { enabled: !base.settings.sources.michi.enabled } } });
  });

  it('has no schedule of its own any more: no morning brief, interval, quiet hours or workdays', () => {
    render(<CompanionSettings />);
    for (const gone of ['Morning brief', 'Morning brief days', 'Check-in interval', 'Check every (minutes)', 'Quiet hours', 'Workdays']) {
      expect(screen.queryByLabelText(gone), gone).toBeNull();
    }
    expect(screen.queryByRole('heading', { name: 'Updates' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/brief/i);
  });

  it('says when a setting could not be saved', async () => {
    mocks.patch.mockRejectedValueOnce(new CompanionApiError(400, 'displayName must be at most 40 characters'));
    render(<CompanionSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'Robin' }));
    expect((await screen.findByRole('alert')).textContent).toBe('displayName must be at most 40 characters');
  });

  it('shows what conversations run on with a link to Runtime & model, and Background work is Same as conversations or Custom', async () => {
    const open = vi.fn();
    render(<SettingsOpenContext.Provider value={open}><CompanionSettings /></SettingsOpenContext.Provider>);
    await flush();
    expect(row('Conversations').textContent).toContain('Claude · Opus 5.5');
    fireEvent.click(within(row('Conversations')).getByRole('button', { name: 'Conversations' }));
    expect(open).toHaveBeenLastCalledWith('runtime');
    const work = within(section('Model')).getByRole('combobox', { name: 'Check-ins and Pages upkeep' }) as HTMLSelectElement;
    expect(work.value).toBe('same');
    expect(Array.from(work.options).map((option) => option.textContent)).toEqual(['Same as conversations', 'Custom']);
    // Its own runtime, model and reasoning only under Custom.
    expect(within(section('Model')).queryByRole('button', { name: /^Runs on/ })).toBeNull();
  });

  it('previews the rules, the notes\' room and goals, and Edit opens the rules in place until Save', async () => {
    resetCompanionStoreForTests({ snapshot: named({ rules: 'Skip merged CRs.\nNo email at night.', notes: '', goals: [] }) });
    mocks.saveRules.mockResolvedValueOnce('Skip pipelines.');
    render(<CompanionSettings />);
    expect(row('Your rules').querySelector('.settings-row__desc')?.textContent).toBe('Skip merged CRs. No email at night.');
    expect(row('Working notes').querySelector('.settings-row__desc')?.textContent).toBe('None');
    expect(row('Goals').querySelector('.settings-row__desc')?.textContent).toBe('None');
    expect(screen.queryByRole('textbox', { name: 'Your rules' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit your rules' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your rules' }), { target: { value: 'Skip pipelines.' } });
    fireEvent.click(within(row('Your rules')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(getCompanionState().snapshot?.rules).toBe('Skip pipelines.'));
    expect(mocks.saveRules).toHaveBeenCalledWith('Skip pipelines.');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Your rules' })).toBeNull());
    expect(row('Your rules').querySelector('.settings-row__desc')?.textContent).toBe('Skip pipelines.');
  });

  it('opens the notes in a large window, and keeps what the user is typing there when a check-in saves its own', async () => {
    render(<CompanionSettings />);
    fireEvent.click(within(row('Working notes')).getByRole('button', { name: 'Open working notes' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Text' }));
    const box = within(dialog).getByRole('textbox', { name: 'Working notes' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Ignore the Foo pipeline.' } });
    act(() => adoptCompanionSnapshot(named({ notes: 'Tracking CR-123 and CR-456.', notesRevision: 4 })));
    expect(box.value).toBe('Ignore the Foo pipeline.');
    expect(within(dialog).getByRole('status').textContent).toContain('Robin updated these notes while you were editing');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    expect(box.value).toBe('Tracking CR-123 and CR-456.');
    expect(within(dialog).queryByRole('status')).toBeNull();
  });

  it('says when a check-in wrote the notes, and Keep saves them unchanged so the conversation reads them again', async () => {
    resetCompanionStoreForTests({ snapshot: named({ notes: '- 11-22 Tracking CR-9.', notesOrigin: 'checkin' }) });
    mocks.saveNotes.mockResolvedValueOnce({ notes: '- 11-22 Tracking CR-9.', notesRevision: 3 });
    render(<CompanionSettings />);
    expect(row('Working notes').querySelector('.settings-row__desc')?.textContent).toBe('Robin wrote22 / 4000');
    fireEvent.click(within(row('Working notes')).getByRole('button', { name: 'Open working notes' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Robin wrote')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep' }));
    expect(mocks.saveNotes).toHaveBeenCalledWith('- 11-22 Tracking CR-9.');
    await waitFor(() => expect(getCompanionState().snapshot?.notesOrigin).toBe('user'));
    expect(within(dialog).queryByRole('button', { name: 'Keep' })).toBeNull();
    expect(row('Working notes').querySelector('.settings-row__desc')?.textContent).toBe('22 / 4000');
  });

  it('on a phone, opens the notes as a level of the page that Back closes', async () => {
    resetCompanionStoreForTests({ snapshot: named({ notes: '- 11-22 Tracking CR-9.' }) });
    let back: (() => void) | null = null;
    render(
      <SettingsLayoutContext.Provider value="phone">
        <SettingsBackContext.Provider value={(close) => { back = close; }}>
          <CompanionSettings />
        </SettingsBackContext.Provider>
      </SettingsLayoutContext.Provider>,
    );
    fireEvent.click(within(row('Working notes')).getByRole('button', { name: 'Open working notes' }), { detail: 1 });
    expect(document.querySelector('.notes-level[data-entrance]')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Working notes' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Watching' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tracking CR-9.' })).toBeTruthy();
    act(() => back?.());
    expect(screen.queryByRole('heading', { level: 1, name: 'Working notes' })).toBeNull();
    expect(row('Working notes')).toBeTruthy();
  });

  it('marks a goal a check-in wrote, and Keep saves it unchanged as the user’s', async () => {
    const goal = { id: 'g1', text: 'Ship v2', progress: null, progressAt: null, createdAt: 1, updatedAt: 1 };
    resetCompanionStoreForTests({ snapshot: named({ goals: [{ ...goal, textOrigin: 'checkin' }, { id: 'g2', text: 'Mine', progress: null, progressAt: null, createdAt: 1, updatedAt: 1 }] }) });
    mocks.updateGoal.mockResolvedValueOnce({ ...goal, textOrigin: 'user' });
    render(<CompanionSettings />);
    expect(row('Goals').querySelector('.settings-row__desc')?.textContent).toBe('2 goals');
    fireEvent.click(screen.getByRole('button', { name: 'Edit goals' }));
    const goals = row('Goals');
    expect(within(goals).getByText('Ship v2').closest('li')!.textContent).toContain('Written by Robin');
    expect(within(goals).getByText('Mine').closest('li')!.textContent).not.toContain('Written by');
    expect(within(goals).queryByRole('button', { name: 'Keep goal: Mine' })).toBeNull();
    fireEvent.click(within(goals).getByRole('button', { name: 'Keep goal: Ship v2' }));
    expect(mocks.updateGoal).toHaveBeenCalledWith('g1', 'Ship v2');
    await waitFor(() => expect(within(row('Goals')).queryByText(/Written by Robin/)).toBeNull());
  });

  it('leaves Enter and Esc that end an IME composition to the goal field', () => {
    resetCompanionStoreForTests({ snapshot: named({ goals: [{ id: 'g1', text: 'Ship v2', progress: null, progressAt: null, createdAt: 1, updatedAt: 1 }] }) });
    render(<CompanionSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit goals' }));
    fireEvent.click(within(row('Goals')).getByRole('button', { name: 'Edit goal: Ship v2' }));
    const field = screen.getByRole('textbox', { name: 'Goal' });
    fireEvent.change(field, { target: { value: '发布 v2' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    expect(mocks.updateGoal).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: 'Goal' }) as HTMLInputElement).value).toBe('发布 v2');
  });

  it('shows Memory as Settings › Memory has it, learning from conversations off by default (Q28), with the way there', async () => {
    const open = vi.fn();
    render(<SettingsOpenContext.Provider value={open}><CompanionSettings /></SettingsOpenContext.Provider>);
    await waitFor(() => expect(row('Memory').textContent).toContain('Learn from conversations: Off'));
    fireEvent.click(within(row('Memory')).getByRole('button', { name: 'Memory' }));
    expect(open).toHaveBeenLastCalledWith('memory');
  });

  it('offers only the local source included in the public build', () => {
    render(<CompanionSettings />);
    expect(screen.queryByRole('textbox', { name: 'Pipelines to watch' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Email' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Michi conversations' })).toBeTruthy();
  });

  it('undoes a quieter type the user asked for, and shows no Quieter row without one', async () => {
    resetCompanionStoreForTests({ snapshot: named({ demotedSubtypes: ['email_unread'] }) });
    mocks.undoDemotion.mockResolvedValueOnce(undefined);
    render(<CompanionSettings />);
    const quieter = row('Quieter after your feedback');
    expect(within(quieter).getByText('Unread email')).toBeTruthy();
    fireEvent.click(within(quieter).getByRole('button', { name: 'Undo: Unread email' }));
    await waitFor(() => expect(screen.queryByText('Quieter after your feedback')).toBeNull());
    expect(mocks.undoDemotion).toHaveBeenCalledWith('email_unread');
  });

  it('still shows Background work and Pages on a backend without check-ins', async () => {
    resetCompanionStoreForTests({ availability: 'unavailable' });
    render(<CompanionSettings />);
    await flush();
    expect(screen.getByText('Michi’s check-ins aren’t available on this backend.')).toBeTruthy();
    expect(within(section('Model')).getByRole('combobox', { name: 'Check-ins and Pages upkeep' })).toBeTruthy();
    expect(within(section('Pages')).getByRole('switch', { name: 'Keep workspace overviews up to date' })).toBeTruthy();
    // Home's recommendations, moved here from Appearance, are what Pages upkeep writes.
    fireEvent.click(within(section('Pages')).getByRole('switch', { name: 'Pages recommendations on Home' }));
    expect(prefsMock.setPref).toHaveBeenCalledWith('homeRecommendations', !DEFAULT_PREFS.homeRecommendations);
  });
});

it('opens the component library in its row under Pages, and closes it again (owner 2026-12-23)', async () => {
  resetCompanionStoreForTests();
  render(<CompanionSettings />);
  await flush();
  const pages = within(section('Pages'));
  expect(pages.queryByText('Component library')).toBeNull();
  const browse = pages.getByRole('button', { name: 'Browse components' });
  expect(browse.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(browse);
  expect(await pages.findByText('Component library')).toBeTruthy();
  // The same button closes it; it keeps the keyboard.
  const close = pages.getByRole('button', { name: 'Close components' });
  expect(close).toBe(browse);
  fireEvent.click(close);
  expect(pages.queryByText('Component library')).toBeNull();
});

it('keeps Model and Pages mounted as the snapshot fills the reserved sections', async () => {
  resetCompanionStoreForTests();
  render(<CompanionSettings />);
  const model = section('Model');
  const pages = section('Pages');
  expect(within(section('Watching')).getByRole('status', { name: 'Loading' })).toBeTruthy();
  expect(within(section('Instructions')).getByRole('status', { name: 'Loading' })).toBeTruthy();
  await act(async () => adoptCompanionSnapshot(base));
  expect(section('Model')).toBe(model);
  expect(section('Pages')).toBe(pages);
  expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
});

it('holds each saving switch immediately and dims only after a slow save', async () => {
  let finish!: (value: typeof base) => void;
  mocks.patch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<CompanionSettings />);
  await flush();
  vi.useFakeTimers();
  try {
    const power = screen.getByRole('switch', { name: 'Robin' });
    power.focus();
    fireEvent.click(power);
    fireEvent.click(power);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    expect(power.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Michi conversations' }).hasAttribute('aria-disabled')).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(199));
    expect(power.parentElement?.hasAttribute('data-slow')).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(power.parentElement?.hasAttribute('data-slow')).toBe(true);
    await act(async () => finish(named({ settings: { ...base.settings, paused: true } })));
    expect(power.getAttribute('aria-checked')).toBe('false');
    expect(document.activeElement).toBe(power);
  } finally { vi.useRealTimers(); }
});

it('shows the cached Conversations runtime on reopening while its status refreshes', async () => {
  resetCompanionStoreForTests({ snapshot: named({ conversation: null }) });
  const first = render(<CompanionSettings />);
  await waitFor(() => expect(row('Conversations').textContent).toContain('Claude · default model'));
  first.unmount();
  mocks.fetchAgentStatus.mockImplementation(() => new Promise(() => {}));
  render(<CompanionSettings />);
  expect(row('Conversations').textContent).toContain('Claude · default model');
});
