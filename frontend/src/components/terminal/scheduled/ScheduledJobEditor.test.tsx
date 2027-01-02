import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentProviderInfo } from 'michi-shared';
import type { AgentCapabilities } from '../../../services/api/agentRuntime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeFieldCatalog } from '../agents/AgentRuntimeProfileFields';
import { catalogKey } from '../agents/AgentRuntimeProfileFields';
import { createScheduledJob, previewScheduledJobSchedule } from '../../../services/api/scheduledJobs';
import { indexBackendProjects, setKnownBackendConnections } from '../../../config/backendConnections';
import type { Project } from '../../../state/chatTypes';
import { pickModel } from '../modelPickerTestUtils';
import { ScheduledJobEditor, formValueFromJob, type JobFormValue } from './ScheduledJobEditor';

const state = vi.hoisted(() => ({ catalog: null as RuntimeFieldCatalog | null }));
vi.mock('../agents/useRuntimeFieldCatalog', () => ({ useRuntimeFieldCatalog: () => state.catalog }));
vi.mock('../../../services/api/agentRuntime', async (original) => ({ ...(await original<object>()),
  fetchRuntimeCatalog: vi.fn(async () => ({ models: [{ id: 'sonnet', label: 'Sonnet' }], providers: [], capabilities: { models: true } })) }));
vi.mock('../../../services/api/scheduledJobs', () => ({
  previewScheduledJobSchedule: vi.fn(() => new Promise(() => {})),
  createScheduledJob: vi.fn(),
  updateScheduledJob: vi.fn(),
}));

const provider = (id: string, label: string): AgentProviderInfo => ({ id, label, keyLabel: label, envVars: [], defaultModel: '', supportsReasoning: false });
const RUNTIMES = [{ id: 'claude', label: 'Claude Code', available: true }, { id: 'pi', label: 'Pi', available: true }];
const catalog = (): RuntimeFieldCatalog => ({
  // The machine's Settings: what Default from Settings runs on, and where Custom starts.
  status: { runtime: 'claude', label: 'Claude Code', model: 'sonnet', reasoning: 'high', capabilities: { models: true }, availableRuntimes: RUNTIMES } as unknown as RuntimeFieldCatalog['status'],
  runtimes: RUNTIMES,
  providersFor: { pi: [provider('anthropic', 'Anthropic'), provider('openai', 'OpenAI')] },
  modelsFor: { [catalogKey('pi', 'anthropic')]: [{ id: 'opus', label: 'Opus' }] } as RuntimeFieldCatalog['modelsFor'],
  capabilitiesFor: { pi: { models: true, providerModels: true } as AgentCapabilities },
  request: vi.fn(),
});

function editor(patch: Partial<JobFormValue>, projects: Project[] = []) {
  const initial = { ...formValueFromJob(null, { workspaceId: 'ws' }), name: 'Digest', prompt: 'Summarize', ...patch };
  const onClose = vi.fn();
  render(<ScheduledJobEditor job={null} initial={initial} projects={projects} defaultWorkspaceId="ws" onClose={onClose} onSaved={vi.fn()} />);
  return { onClose };
}
/** A settings row's button, which reads "<label> <value>". */
const row = (label: string) => screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(`^${label} `) });
const runsOn = () => row('Runs on');
/** Opens a row's menu: what it offers. */
const openMenu = (label: string) => {
  fireEvent.click(row(label));
  return within(screen.getByRole('menu', { name: label }));
};
const pick = (label: string, option: RegExp) => fireEvent.click(openMenu(label).getByRole('menuitemradio', { name: option }));
/** Choose a model… opens the composer's model picker on the row. */
const openPicker = () => {
  // Reduced motion confirms menu picks without the blink delay.
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  fireEvent.click(openMenu('Runs on').getByRole('menuitem', { name: 'Choose a model…' }));
  return screen.getByRole('dialog', { name: 'Model settings' });
};
/** What Create job sends for the agent. */
const savedAgent = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
  await waitFor(() => expect(createScheduledJob).toHaveBeenCalled());
  const { runtimeId, providerId, modelId, reasoning } = vi.mocked(createScheduledJob).mock.calls.at(-1)![0];
  return { runtimeId, providerId, modelId, reasoning };
};

beforeEach(() => { state.catalog = catalog(); vi.mocked(createScheduledJob).mockReset().mockResolvedValue({} as never); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Scheduled job agent fields', () => {
  it('runs a new job on Default from Settings: no runtime of its own', async () => {
    editor({});
    expect(runsOn().textContent).toBe('Default from Settings');
    const menu = openMenu('Runs on');
    expect(menu.getAllByRole('menuitemradio', { checked: true }).map((item) => item.textContent)).toEqual(['Default from Settings']);
    expect(menu.getAllByRole('menuitemradio')).toHaveLength(1);
    expect(menu.getByRole<HTMLButtonElement>('menuitem', { name: 'Choose a model…' }).disabled).toBe(false);
    expect(await savedAgent()).toEqual({ runtimeId: null, providerId: null, modelId: null, reasoning: null });
  });

  it('starts a model of its own from what Settings runs on that machine, drawn as the New chats chip', async () => {
    editor({});
    openPicker();
    expect(runsOn().textContent).toContain('Claude');
    expect(screen.queryByRole('combobox', { name: /Model|Reasoning|Provider/ })).toBeNull();
    expect(await savedAgent()).toEqual({ runtimeId: 'claude', providerId: null, modelId: 'sonnet', reasoning: 'high' });
  });

  it('goes back to Default from Settings with nothing of its own', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: 'high' });
    expect(openMenu('Runs on').getByRole('menuitemradio', { checked: true }).textContent).toBe('Pi Opus');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default from Settings' }));
    expect(runsOn().textContent).toBe('Default from Settings');
    expect(await savedAgent()).toEqual({ runtimeId: null, providerId: null, modelId: null, reasoning: null });
  });

  it('shows a saved provider the runtime no longer lists, rather than Runtime default', () => {
    editor({ runtimeId: 'pi', providerId: 'retired' });
    expect(within(openPicker()).getByRole('button', { name: 'retired · Pi' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the saved agent while the runtime list is unavailable', () => {
    state.catalog = null;
    editor({ runtimeId: 'claude' });
    expect(runsOn().textContent).toContain('Claude');
  });

  it('drops the old agent\'s provider and reasoning when a model of another agent is picked', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: 'high' });
    openPicker();
    await pickModel('Claude Code', 'Sonnet');
    await waitFor(() => expect(runsOn().textContent).toContain('Sonnet'));
    expect(await savedAgent()).toEqual({ runtimeId: 'claude', providerId: null, modelId: 'sonnet', reasoning: null });
  });

  it('keeps a model picked in the picker', async () => {
    editor({ runtimeId: 'pi', providerId: 'anthropic' });
    const picker = openPicker();
    fireEvent.click(within(picker).getByRole('menuitemradio', { name: 'Opus' }));
    await waitFor(() => expect(runsOn().textContent).toContain('Opus'));
    expect(await savedAgent()).toEqual({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus', reasoning: null });
  });
});

describe('Scheduled job schedule fields', () => {
  const time = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Time of day' });
  const days = () => within(screen.getByRole('group', { name: 'Days of the week' })).getAllByRole('button');
  const savedSchedule = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createScheduledJob).toHaveBeenCalled());
    return vi.mocked(createScheduledJob).mock.calls.at(-1)![0].schedule;
  };

  it('starts every day at 09:00 and saves the days left on', async () => {
    editor({});
    expect(days().map((day) => [day.textContent, day.getAttribute('aria-label'), day.getAttribute('aria-pressed')])).toEqual([
      ['M', 'Monday', 'true'], ['T', 'Tuesday', 'true'], ['W', 'Wednesday', 'true'], ['T', 'Thursday', 'true'],
      ['F', 'Friday', 'true'], ['S', 'Saturday', 'true'], ['S', 'Sunday', 'true'],
    ]);
    expect(time().value).toBe('09:00');
    for (const day of ['Saturday', 'Sunday']) fireEvent.click(screen.getByRole('button', { name: day }));
    expect(await savedSchedule()).toMatchObject({ kind: 'cron', expression: '0 9 * * 1-5' });
  });

  it('asks for a day when none is on, and says so on the days', () => {
    editor({});
    for (const day of days()) fireEvent.click(day);
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    const error = screen.getByRole('alert');
    expect(error.textContent).toBe('Pick at least one day');
    expect(screen.getByRole('group', { name: 'Days of the week' }).getAttribute('aria-describedby')).toBe(error.id);
    expect(time().getAttribute('aria-invalid')).toBeNull();
    expect(createScheduledJob).not.toHaveBeenCalled();
  });

  it('writes a typed time in 24 hours on leaving the field, and refuses one that is not', async () => {
    editor({});
    fireEvent.change(time(), { target: { value: '7:05' } });
    expect(time().value).toBe('7:05');
    fireEvent.blur(time());
    expect(time().value).toBe('07:05');
    fireEvent.change(time(), { target: { value: '25:00' } });
    fireEvent.blur(time());
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect(screen.getByRole('alert').textContent).toBe('Pick a time');
    expect(time().getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(time(), { target: { value: '18:30' } });
    expect(await savedSchedule()).toMatchObject({ expression: '30 18 * * *' });
  });

  it('shows one coming run for days and three for an interval', async () => {
    const at = (hour: number) => new Date(2027, 0, 2, hour, 45).getTime();
    vi.mocked(previewScheduledJobSchedule).mockResolvedValue({ valid: true, nextRuns: [at(2), at(10), at(18)] } as never);
    editor({});
    expect((await screen.findByText(/02:45/)).textContent).not.toContain('10:45');
    fireEvent.click(screen.getByRole('radio', { name: 'Interval' }));
    expect((await screen.findByText(/02:45 · 10:45 · 18:45$/)).closest('[aria-live="polite"]')).toBeTruthy();
    vi.mocked(previewScheduledJobSchedule).mockImplementation(() => new Promise(() => {}));
  });
});

describe('Scheduled job settings rows', () => {
  it('keeps what Unattended fixes in place, disabled, with the values it saves', () => {
    editor({ permissionMode: 'ask', sessionMode: 'persistent', visibility: 'workspace' });
    expect(['Permissions', 'Thread', 'Runs show'].map((label) => row(label).disabled)).toEqual([false, false, false]);
    pick('Run mode', /^Unattended/);
    expect(['Permissions', 'Thread', 'Runs show'].map((label) => [row(label).textContent, row(label).disabled])).toEqual([
      ['Trust', true], ['New thread each run', true], ['Only in Scheduled', true],
    ]);
  });

  it('says what each choice means in the open menu only', () => {
    editor({});
    expect(screen.queryByText('Can ask you for input and approvals.')).toBeNull();
    expect(openMenu('Run mode').getByRole('menuitemradio', { name: 'Interactive Can ask you for input and approvals.' }).getAttribute('aria-checked')).toBe('true');
  });

  it('closes only the open menu on Escape', () => {
    const { onClose } = editor({});
    openMenu('Permissions');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Permissions' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('groups workspaces by machine, and goes back to the default agent on another machine', async () => {
    const projects = [
      { id: 'ws', name: 'Here', chatIds: [] },
      { id: 'ws-far', name: 'There', chatIds: [], backendConnectionId: 'lab' },
    ] as unknown as Project[];
    setKnownBackendConnections([{ id: 'lab', name: 'Lab', transport: 'direct', hasToken: false, createdAt: 1, updatedAt: 1 }]);
    indexBackendProjects(projects);
    try {
      editor({ runtimeId: 'pi', providerId: 'anthropic', modelId: 'opus' }, projects);
      expect(row('Workspace').textContent).toBe('Here');
      const menu = openMenu('Workspace');
      expect(menu.getAllByRole('group').map((group) => [group.getAttribute('aria-label'), within(group).getAllByRole('menuitemradio').map((item) => item.textContent)]))
        .toEqual([['Local', ['Here']], ['Remote · Lab', ['There']]]);
      fireEvent.click(menu.getByRole('menuitemradio', { name: 'There' }));
      expect(row('Workspace').textContent).toBe('There');
      expect(runsOn().textContent).toBe('Default from Settings');
      expect(await savedAgent()).toEqual({ runtimeId: null, providerId: null, modelId: null, reasoning: null });
    } finally {
      indexBackendProjects([]);
      setKnownBackendConnections([]);
    }
  });
});

describe('Scheduled job notifications', () => {
  it('is a box the form saves: ticking it saves nothing until Create job', async () => {
    editor({ notify: true });
    // A switch reads as already applied; this choice waits for the form.
    expect(screen.queryByRole('switch')).toBeNull();
    const notify = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Notify me when a run finishes' });
    expect(notify.checked).toBe(true);
    // The whole row ticks it.
    fireEvent.click(screen.getByText('Notify'));
    expect(notify.checked).toBe(false);
    expect(createScheduledJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createScheduledJob).toHaveBeenCalledWith(expect.objectContaining({ notify: false })));
  });
});
