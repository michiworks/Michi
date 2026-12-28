import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_COMPANION_SETTINGS, type MetaAgentOverview, type ScheduledJobBlockedExecution, type ScheduledJobDto, type ScheduledJobRunDto } from 'michi-shared';
import type { Project } from '../../../state/chatTypes';
import { StatusDot } from '../scheduled/ScheduledJobDetail';
import { ScheduledRunPage } from '../scheduled/ScheduledRunPage';
import { SCHEDULED_JOB_RUN_WINDOW_EVENT } from '../../../state/scheduledRunNotice';
import TerminalScheduled, { JOB_CELL_MIN_PAGE_WIDTH } from './Scheduled';
import { openScheduledHome, requestScheduledJobDetail, requestScheduledRun } from '../scheduled/scheduledNav';
import { requestNewScheduledJob, takeNewScheduledJobRequest } from '../../../state/newScheduledJob';
import { getCompanionPanelState, resetCompanionPanelForTests, takeCompanionRequests } from '../../../state/companion/companionPanel';
import { companionSnapshot } from '../../../test/companionFixtures';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { companionScheduleWorkspace, resetCompanionScreenForTests } from '../../../state/companion/companionScreen';
import { resetScheduledJobsStore } from '../scheduled/useScheduledJobs';
import { setKnownBackendConnections } from '../../../config/backendConnections';
import { ScheduledSidebar } from '../rail/AreaSidebars';

const state = vi.hoisted(() => ({
  projects: [] as Project[],
  jobs: [] as ScheduledJobDto[],
  runs: [] as ScheduledJobRunDto[],
  serviceMode: false,
  blockedExecutions: [] as ScheduledJobBlockedExecution[],
  confirmStopped: vi.fn(),
  defaults: vi.fn(async () => ({ sessionMode: 'persistent' })),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  runNow: vi.fn(),
  cancel: vi.fn(),
  listRuns: vi.fn(),
  preview: vi.fn(),
  applyCommands: vi.fn(),
  workspaceWrites: undefined as string | undefined,
  reveal: vi.fn(),
  getRun: vi.fn(),
  move: vi.fn(),
  refreshWorkspace: vi.fn(),
  confirm: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  notice: vi.fn(),
}));

const meta = vi.hoisted(() => ({ load: { kind: 'unavailable' } as unknown, nav: vi.fn() }));
// The page's measured width (jsdom lays nothing out): room for the open job's cell beside the list unless a test narrows it.
const layout = vi.hoisted(() => ({ width: 1280 }));
vi.mock('../review/useElementWidth', () => ({ useElementWidth: () => layout.width }));
// Machines unreachable for longer than the recovery grace.
const recovery = vi.hoisted(() => ({ issues: [] as Array<{ connectionId: string }> }));
vi.mock('../../../state/remoteRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/remoteRecovery')>()),
  useVisibleRemoteRecoveryIssues: () => recovery.issues,
}));
vi.mock('../../../state/metaAgent/useMetaAgentOverview', () => ({
  useMetaAgentOverview: () => meta.load,
}));
vi.mock('../../../state/appEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/appEvents')>()),
  navPageEvent: { dispatch: (...args: unknown[]) => meta.nav(...args) },
}));
vi.mock('../../../state/chatStore', () => ({
  useChatProjects: () => ({ projects: state.projects, activeProject: state.projects[0] ?? null, hydrated: true }),
  useChatActions: () => ({ revealBackendNode: (...args: unknown[]) => state.reveal(...args) }),
  // The run's thread is held in its workspace.
  useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({ 'n-1': { nodeId: 'n-1', projectId: 'ws-1' } }),
}));
vi.mock('../../../services/api/scheduledJobs', () => ({
  getScheduledJobSettings: () => state.defaults(),
  listScheduledJobs: (...args: unknown[]) => state.list(...args),
  createScheduledJob: (...args: unknown[]) => state.create(...args),
  updateScheduledJob: (...args: unknown[]) => state.update(...args),
  deleteScheduledJob: (...args: unknown[]) => state.remove(...args),
  runScheduledJobNow: (...args: unknown[]) => state.runNow(...args),
  cancelScheduledJobRun: (...args: unknown[]) => state.cancel(...args),
  confirmScheduledExecutionStopped: (...args: unknown[]) => state.confirmStopped(...args),
  listScheduledJobRuns: (...args: unknown[]) => state.listRuns(...args),
  previewScheduledJobSchedule: (...args: unknown[]) => state.preview(...args),
  getScheduledJobRun: (...args: unknown[]) => state.getRun(...args),
  moveScheduledRunToWorkspace: (...args: unknown[]) => state.move(...args),
}));
/** The run viewer shows the thread as a read-only pane (TPane has its own tests). */
vi.mock('../TPane', () => ({
  default: ({ nodeId, readOnly }: { nodeId: string; readOnly?: boolean }) => <div data-testid="run-thread" data-node={nodeId} data-readonly={String(!!readOnly)} />,
}));
vi.mock('../../../state/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/prefs')>()),
  usePrefs: () => ({ prefs: { singlePaneContentWidth: 676 } }),
}));
vi.mock('../../../state/useEmbeddedChatNode', () => ({
  useEmbeddedChatNode: () => ({ state: 'ready', retry: () => {}, refreshWorkspace: (...args: unknown[]) => state.refreshWorkspace(...args) }),
}));
vi.mock('../../../services/api/persistence', () => ({
  applyWorkspaceCommands: (...args: unknown[]) => state.applyCommands(...args),
  fetchPersistenceCapabilities: async () => ({ workspaceWrites: state.workspaceWrites }),
  supportsWorkspaceWrites: (capabilities: { workspaceWrites?: string } | null) => capabilities?.workspaceWrites === 'v2',
}));
vi.mock('../agents/useRuntimeFieldCatalog', () => ({
  useRuntimeFieldCatalog: () => ({
    runtimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'pi', label: 'Pi', available: true }],
    providersFor: {}, modelsFor: {}, request: () => {},
  }),
}));
vi.mock('../../ui/ConfirmDialog', () => ({ confirmDialog: (...args: unknown[]) => state.confirm(...args) }));
vi.mock('sonner', () => ({ toast: Object.assign((...args: unknown[]) => state.notice(...args), {
  success: (...args: unknown[]) => state.success(...args), error: (...args: unknown[]) => state.error(...args),
}) }));
// "Create with agent" opens the agent's one conversation (Q14): it never starts a new one.
const assistantApi = vi.hoisted(() => ({ reset: vi.fn() }));
vi.mock('../../../services/api/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/assistant')>()),
  resetAssistant: (...args: unknown[]) => assistantApi.reset(...args),
}));

const now = Date.now();

function project(id: string, name: string): Project {
  return { id, name, chatIds: [], edges: [], trees: [], activeTreeId: null, createdAt: 1, cwd: `/tmp/${name}` };
}

function job(overrides: Partial<ScheduledJobDto> = {}): ScheduledJobDto {
  return {
    id: 'job-1', workspaceId: 'ws-1', name: 'Morning digest', prompt: 'Summarize overnight changes',
    schedule: { kind: 'cron', expression: '0 9 * * 1-5', timezone: null },
    runtimeId: null, providerId: null, modelId: null, reasoning: null, permissionMode: 'trust',
    sessionMode: 'fresh', notify: true, enabled: true, autoPaused: false, timeoutSeconds: 1800,
    nextRunAt: now + 3 * 3_600_000, lastRunAt: now - 3_600_000, lastStatus: 'succeeded', lastError: null,
    consecutiveFailures: 0, activeRunId: null, persistentNodeId: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  openScheduledHome();
  takeNewScheduledJobRequest();
  layout.width = 1280;
  vi.clearAllMocks();
  state.projects = [project('ws-1', 'michi'), project('ws-2', 'research')];
  state.jobs = [job(), job({ id: 'job-2', workspaceId: 'ws-2', name: 'Paper watch', enabled: false, nextRunAt: null, lastStatus: null, lastRunAt: null })];
  state.runs = [{
    id: 'run-1', jobId: 'job-1', workspaceId: 'ws-1', nodeId: 'n-1', treeId: 't-1', trigger: 'scheduled',
    status: 'succeeded', scheduledFor: now - 3_600_000, startedAt: now - 3_600_000, finishedAt: now - 3_590_000,
    summary: 'Nothing unusual overnight.', error: null,
  }];
  state.serviceMode = false;
  state.blockedExecutions = [];
  state.confirmStopped.mockReset();
  state.list.mockImplementation(async () => ({ jobs: state.jobs, scheduler: { active: true, serviceMode: state.serviceMode, timezone: 'UTC', blockedExecutions: state.blockedExecutions } }));
  state.listRuns.mockImplementation(async () => state.runs);
  state.preview.mockResolvedValue({ valid: true, nextRuns: [now + 86_400_000] });
  state.confirm.mockResolvedValue(true);
  state.reveal.mockResolvedValue(true);
  meta.load = { kind: 'unavailable' };
  meta.nav.mockReset();
  resetCompanionPanelForTests();
  resetCompanionStoreForTests();
  resetCompanionScreenForTests();
  assistantApi.reset.mockReset();
});

/** The open job's cell, beside the list (in the list's place on a phone). */
const jobCell = () => screen.findByRole('region', { name: 'Scheduled job' });

/** The New job form as ⌘K's "New scheduled job" opens it: the head has no button while the line at the bottom makes jobs. */
function openNewJobForm(): void {
  act(() => requestNewScheduledJob());
}

/** Michi turned off (Q29): its panel does not open. */
function turnMichiOff(): void {
  resetCompanionStoreForTests({ availability: 'available', snapshot: companionSnapshot({ settings: { ...structuredClone(DEFAULT_COMPANION_SETTINGS), paused: true } }) });
}

/** What an element shows: its text without the words only a screen reader hears. */
function shown(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent ?? '';
}

/** Runs `body` in a window as narrow as a phone (usePhoneLayout). */
async function asPhone(body: () => Promise<void>): Promise<void> {
  const desktopWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  try {
    await body();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth });
  }
}

function metaOverview(overrides: Partial<MetaAgentOverview> = {}): MetaAgentOverview {
  return {
    state: 'running',
    runtime: { runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, followsGlobal: true },
    today: { checks: 342, checksTruncated: false, modelCalls: 9, writes: 14, pendingProposals: 3 },
    cursors: [],
    recentRuns: [],
    managedJobIds: ['m-1', 'm-2'],
    ...overrides,
  };
}

describe('Scheduled page: Pages upkeep is not listed (Q8)', () => {
  beforeEach(() => {
    state.jobs = [
      ...state.jobs,
      job({ id: 'm-1', workspaceId: 'ws-1', name: 'Maintain Pages · michi', schedule: { kind: 'every', everySeconds: 60 } }),
      job({ id: 'm-2', workspaceId: 'ws-2', name: 'Maintain Pages · research', schedule: { kind: 'every', everySeconds: 60 } }),
    ];
    meta.load = { kind: 'ready', overview: metaOverview(), at: now };
  });

  it('lists only the user’s jobs: an older backend’s managed jobs stay out', async () => {
    render(<TerminalScheduled />);
    expect(await screen.findByText('Morning digest')).toBeTruthy();
    expect(screen.queryByText('Maintain Pages · michi')).toBeNull();
    // The head is the title alone (owner 2026-12-23): no count, no line about when jobs run, no gear.
    expect(document.querySelector('.sched-heading > h1')!.textContent).toBe('Scheduled');
    expect(screen.queryByLabelText('2 jobs')).toBeNull();
    expect(document.querySelector('.sched-heading')!.textContent).not.toMatch(/Runs /);
    expect(screen.queryByRole('button', { name: 'Settings › Scheduled jobs' })).toBeNull();
  });

  it('sends an older notification for a maintenance job to Pages', async () => {
    render(<TerminalScheduled />);
    expect(await screen.findByText('Morning digest')).toBeTruthy();
    act(() => requestScheduledJobDetail('m-1'));
    await waitFor(() => expect(meta.nav).toHaveBeenCalledWith({ page: 'spaces' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull();
  });
});

describe('Scheduled page', () => {
  it('drops the previous job’s records while the selected job loads and if it errors', async () => {
    let reject!: (reason: Error) => void;
    state.listRuns.mockImplementation((id: string) => id === 'job-1' ? Promise.resolve(state.runs) : new Promise((_resolve, fail) => { reject = fail; }));
    render(<TerminalScheduled />);
    act(() => requestScheduledJobDetail('job-1'));
    await screen.findByText('Nothing unusual overnight.');
    act(() => requestScheduledJobDetail('job-2'));
    expect(screen.queryByText('Nothing unusual overnight.')).toBeNull();
    expect(screen.getByLabelText('Loading runs')).toBeTruthy();
    await act(async () => { reject(new Error('History unavailable')); });
    expect(screen.getByRole('alert').textContent).toBe('History unavailable');
    expect(screen.queryByText('Nothing unusual overnight.')).toBeNull();
  });

  it('keeps a completed run when an older poll returns running', async () => {
    const completed = state.runs[0];
    const running = { ...completed, status: 'running' as const, finishedAt: null };
    let resolvePoll!: (run: ScheduledJobRunDto) => void;
    state.getRun.mockResolvedValueOnce(running).mockImplementationOnce(() => new Promise(resolve => { resolvePoll = resolve; })).mockResolvedValueOnce(completed);
    render(<ScheduledRunPage job={job()} now={now} runId={completed.id} onOpenJob={vi.fn()} />);
    await screen.findByText('Running');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(state.getRun).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new CustomEvent(SCHEDULED_JOB_RUN_WINDOW_EVENT, { detail: { jobId: completed.jobId } })); });
    await screen.findByText('Succeeded');
    await act(async () => { resolvePoll(running); });
    expect(screen.getByText('Succeeded')).toBeTruthy();
  });

  it('names the scheduled runtime in job details', async () => {
    state.jobs = [job({ runtimeId: 'crew' })];
    render(<TerminalScheduled />);
    act(() => requestScheduledJobDetail('job-1'));
    const cell = await jobCell();
    // The settings wait under Details, below the runs.
    expect(within(cell).queryByText('Kiro Crew')).toBeNull();
    fireEvent.click(within(cell).getByRole('button', { name: 'Details' }));
    expect(await within(cell).findByText('Kiro Crew')).toBeTruthy();
  });

  it('keeps the selected run when a lifecycle refresh for the previous run returns late', async () => {
    const previous = state.runs[0];
    const next = { ...previous, id: 'run-2', status: 'failed', nodeId: null, error: 'Second run failed' };
    let finishRefresh!: (run: ScheduledJobRunDto) => void;
    const pending = new Promise<ScheduledJobRunDto>((resolve) => { finishRefresh = resolve; });
    state.getRun.mockResolvedValueOnce(previous).mockReturnValueOnce(pending).mockResolvedValueOnce(next);
    const props = { job: job(), now, onOpenJob: vi.fn() };
    const view = render(<ScheduledRunPage {...props} runId={previous.id} />);
    await screen.findByTestId('run-thread');
    act(() => { window.dispatchEvent(new CustomEvent(SCHEDULED_JOB_RUN_WINDOW_EVENT, { detail: { jobId: previous.jobId } })); });
    expect(state.getRun).toHaveBeenCalledTimes(2);
    view.rerender(<ScheduledRunPage {...props} runId={next.id} />);
    await screen.findByText(next.error);
    await act(async () => { finishRefresh(previous); });
    expect(screen.queryByText(next.error)).toBeTruthy();
    expect(state.getRun.mock.calls[1][1]?.aborted).toBe(true);
  });

  it('the sidebar explains sign-in failures, and says an ordinary failure needs you', async () => {
    resetScheduledJobsStore();
    state.jobs = [job({ id: 'signed-out', name: 'Signed out job', lastStatus: 'failed', lastError: 'Authentication failed' }),
      job({ id: 'failed', name: 'Failed job', lastStatus: 'failed', lastError: 'Script exited 1' }),
      job({ id: 'slow', name: 'Slow job', lastStatus: 'timed_out', lastError: 'Timed out after 30 minutes' })];
    render(<ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} />);
    const signedOut = await screen.findByRole('button', { name: 'Signed out job' });
    expect(signedOut.querySelector('.scheduled-side__failed')?.textContent).toBe('Signed out');
    expect(signedOut.querySelector('.scheduled-side__failed')?.hasAttribute('data-sign-in')).toBe(true);
    expect(signedOut.querySelector('.scheduled-side__failed')?.hasAttribute('data-needs-you')).toBe(false);
    const failed = screen.getByRole('button', { name: 'Failed job' }).querySelector<HTMLElement>('.scheduled-side__failed')!;
    expect(shown(failed)).toBe('Needs you');
    // A screen reader still hears why: the row is described by this line.
    expect(failed.textContent).toBe('Needs you: last run failed');
    expect(failed.hasAttribute('data-needs-you')).toBe(true);
    expect(failed.hasAttribute('data-sign-in')).toBe(false);
    const slow = screen.getByRole('button', { name: 'Slow job' }).querySelector<HTMLElement>('.scheduled-side__failed')!;
    expect([shown(slow), slow.textContent]).toEqual(['Needs you', 'Needs you: last run timed out']);
  });

  it('sorts jobs by name within each workspace like the sidebar', async () => {
    resetScheduledJobsStore();
    state.jobs = [
      job({ id: 'weekly', name: 'Weekly review', createdAt: 3 }),
      job({ id: 'morning', name: 'Morning digest', createdAt: 2 }),
      job({ id: 'nightly', name: 'Nightly validate', createdAt: 1 }),
    ];
    render(<><TerminalScheduled /><ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} /></>);
    await screen.findByRole('button', { name: 'Open Weekly review' });
    expect(screen.getAllByRole('button', { name: /^Open / }).map((button) => button.getAttribute('aria-label')))
      .toEqual(['Open Morning digest', 'Open Nightly validate', 'Open Weekly review']);
    const sidebar = screen.getByLabelText('Scheduled jobs');
    expect(within(sidebar).getAllByRole('button').map((button) => button.getAttribute('aria-label')))
      .toEqual(['Morning digest', 'Nightly validate', 'Weekly review']);
  });

  it.each([
    { lastStatus: 'timed_out' as const, consecutiveFailures: 2, expected: 'Needs you ×2', spoken: 'Needs you: last run timed out ×2', mark: 'needs-you' },
    { lastStatus: 'failed' as const, consecutiveFailures: 3, expected: 'Needs you ×3', spoken: 'Needs you: last run failed ×3', mark: 'needs-you' },
    { lastStatus: 'failed' as const, consecutiveFailures: 1, expected: 'Needs you', spoken: 'Needs you: last run failed', mark: 'needs-you' },
    { lastStatus: 'succeeded' as const, consecutiveFailures: 0, expected: 'Succeeded', spoken: 'Succeeded', mark: 'done' },
    { lastStatus: 'cancelled' as const, consecutiveFailures: 0, expected: 'Cancelled', spoken: 'Cancelled', mark: 'stopped' },
  ])('shows $expected for a $lastStatus last run with $consecutiveFailures consecutive failures', async ({ expected, spoken, mark, ...overrides }) => {
    state.listRuns.mockResolvedValue([]);
    resetScheduledJobsStore();
    state.jobs = [job(overrides)];
    render(<TerminalScheduled />);
    const row = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!;
    const status = row.querySelector<HTMLElement>('.sched-last-status')!;
    expect(shown(status)).toBe(expected);
    // The words a screen reader hears keep the reason.
    expect(status.textContent).toBe(spoken);
    expect(status.hasAttribute('data-needs-you')).toBe(mark === 'needs-you');
    // One mark: the amber dot is a plain dot, a run that went well draws the check, and neither is the detail's ×.
    expect([...status.querySelectorAll('.sched-status-dot')].map((dot) => dot.getAttribute('data-mark'))).toEqual([mark]);
    expect(!!status.querySelector('[data-mark="done"] svg')).toBe(mark === 'done');
    expect(status.querySelector('[data-mark="needs-you"] svg, [data-mark="failed"]')).toBeNull();
  });

  it('the phone layout marks the last run as the desktop does (owner 2026-12-23)', async () => {
    state.listRuns.mockResolvedValue([]);
    resetScheduledJobsStore();
    state.jobs = [job({ lastStatus: 'failed', consecutiveFailures: 3 }), job({ id: 'job-2', workspaceId: 'ws-2', name: 'Paper watch' })];
    await asPhone(async () => {
      render(<TerminalScheduled />);
      const failed = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!.querySelector<HTMLElement>('.sched-last-status')!;
      expect(failed.textContent).toBe('Needs you: last run failed ×3');
      expect(failed.hasAttribute('data-needs-you')).toBe(true);
      expect(failed.querySelector('.sched-status-dot')?.getAttribute('data-mark')).toBe('needs-you');
      expect(failed.querySelector('.sched-status-dot svg')).toBeNull();
      const done = screen.getByRole('button', { name: 'Open Paper watch' }).closest('.sched-row')!.querySelector<HTMLElement>('.sched-last-status')!;
      expect(done.textContent).toBe('Succeeded');
      expect(done.querySelector('.sched-status-dot')?.getAttribute('data-mark')).toBe('done');
      expect(done.querySelector('.sched-status-dot svg')).not.toBeNull();
    });
  });

  it('opening a job the list says needs you still says it failed, and why', async () => {
    resetScheduledJobsStore();
    state.jobs = [job({ lastStatus: 'failed', lastError: 'Script exited 1' })];
    state.runs = [{ ...state.runs[0], status: 'failed', summary: null, error: 'Script exited 1' }];
    state.listRuns.mockImplementation(async () => []);
    render(<TerminalScheduled />);
    const open = await screen.findByRole('button', { name: 'Open Morning digest' });
    expect(shown(open.closest('.sched-row')!.querySelector<HTMLElement>('.sched-last-status')!)).toBe('Needs you');
    state.listRuns.mockImplementation(async () => state.runs);
    fireEvent.click(open);
    const cell = await jobCell();
    const run = await within(cell).findByRole('button', { name: /^Failed run from / });
    expect(run.querySelector('.sched-run-title')?.firstChild?.textContent).toBe('Failed');
    expect(run.querySelector('.sched-status-dot')?.getAttribute('data-mark')).toBe('failed');
    expect(run.querySelector('.sched-status-dot svg')).not.toBeNull();
    expect(run.querySelector('.sched-run-summary')?.textContent).toBe('Script exited 1');
    expect(cell.querySelector('.sched-detail-error')?.textContent).toBe('Script exited 1');
    expect(within(cell).queryByText('Needs you')).toBeNull();
  });

  it('keeps an active run separate from its previous failure streak', async () => {
    state.listRuns.mockResolvedValue([]);
    resetScheduledJobsStore();
    state.jobs = [job({ activeRunId: 'active-run', lastStatus: 'failed', consecutiveFailures: 2 })];
    render(<TerminalScheduled />);
    const row = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!;
    expect(row.querySelector('.sched-last-status')?.textContent).toBe('Running');
  });

  it('shows global recovery for a deleted job and keeps it visible while searching', async () => {
    state.blockedExecutions = [{ runId: 'old-run', jobId: 'deleted-job', workspaceId: 'ws-1', reason: 'unconfirmed_executor', since: now - 60_000 }];
    render(<TerminalScheduled />);
    const banner = await screen.findByRole('alert', { name: 'Scheduled runs need attention' });
    expect(within(banner).getByText('Previous scheduled job')).toBeTruthy();
    expect(within(banner).getByText(/All new scheduled runs are paused/)).toBeTruthy();
    expect(within(banner).queryByText('unconfirmed_executor')).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Morning digest now' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Run Morning digest now' }));
    expect(state.runNow).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'no matching job' } });
    expect(screen.getByRole('heading', { name: 'No matching jobs' })).toBeTruthy();
    expect(screen.getByRole('alert', { name: 'Scheduled runs need attention' })).toBe(banner);
  });

  it('requires confirmation, preserves a live-process error, and refreshes after retry succeeds', async () => {
    state.jobs = [];
    state.blockedExecutions = [{ runId: 'old-run', jobId: 'deleted-job', workspaceId: 'ws-1', reason: 'unconfirmed_executor', since: now - 60_000 }];
    state.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    state.confirmStopped.mockRejectedValueOnce(new Error('The previous Michi process may still start or run this execution. Stop that process and its agent before confirming.'))
      .mockImplementationOnce(async () => { state.blockedExecutions = []; return { released: true }; });
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm stopped: Previous scheduled job' }));
    await waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Confirm the previous execution has stopped?',
      message: expect.stringContaining('A stop request alone does not confirm they have ended.'),
      confirmLabel: 'Both have stopped',
    }));
    expect(state.confirmStopped).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'Confirm stopped: Previous scheduled job' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    const retry = await screen.findByRole('button', { name: 'Retry confirming stopped: Previous scheduled job' });
    expect(screen.getByText(/The previous Michi process may still start or run/)).toBeTruthy();
    expect(state.confirmStopped).toHaveBeenCalledWith('old-run');
    expect(screen.getByRole('alert', { name: 'Scheduled runs need attention' })).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('alert', { name: 'Scheduled runs need attention' })).toBeNull());
    expect(state.confirmStopped).toHaveBeenCalledTimes(2);
    expect(state.list).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Run a prompt on a schedule.')).toBeTruthy();
  });

  it('lists jobs grouped by workspace with schedule, next run and last result', async () => {
    state.listRuns.mockResolvedValue([]);
    render(<TerminalScheduled />);
    expect(await screen.findByText('Morning digest')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /michi/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /research/ })).toBeTruthy();
    expect(screen.getAllByText('Weekdays at 09:00')).toHaveLength(2);
    expect(screen.getByText('Next in 3h')).toBeTruthy();
    expect(screen.getByText('Succeeded')).toBeTruthy();
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText('Never run')).toBeTruthy();
  });

  it('swaps the run icon and the last run in place when a run starts, leaving one status word and one time behind', async () => {
    state.listRuns.mockResolvedValue([]);
    resetScheduledJobsStore();
    state.jobs = [job({ lastStatus: 'succeeded', lastRunAt: now - 3_600_000 })];
    render(<TerminalScheduled />);
    const row = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!;
    expect(row.querySelector('.sched-last-status')?.textContent).toBe('Succeeded');
    expect(row.querySelector('.sched-last-time')?.textContent).toBe('1h ago');
    expect(row.querySelector('.sched-spin')).toBeNull();
    // Run now refreshes the list, which now holds the active run.
    state.jobs = [job({ lastStatus: 'succeeded', lastRunAt: now, activeRunId: 'run-9' })];
    fireEvent.click(screen.getByRole('button', { name: 'Run Morning digest now' }));
    await waitFor(() => expect(row.querySelector('.sched-last-status:not([aria-hidden] *)')?.textContent).toBe('Running'));
    expect(row.querySelector('.sched-spin')).toBeTruthy();
    // The old value turned aria-hidden as it left (setupTests skips animations, so it has gone), and the new one stands alone.
    const layers = () => [...row.querySelectorAll('.trash-row-icon > span > span, .sched-last-status, .sched-last-time')]
      .map((el) => (el.classList.contains('sched-last-status') || el.classList.contains('sched-last-time') ? el.parentElement! : el));
    await waitFor(() => expect(layers()).toHaveLength(3));
    expect(layers().filter((el) => el.hasAttribute('aria-hidden') || el.hasAttribute('data-leaving'))).toHaveLength(0);
    expect(row.querySelector('.sched-last-time')?.textContent).toBe('just now');
    expect(row.querySelectorAll('.trash-row-icon svg')).toHaveLength(1);
  });

  it('shows an active run in the last-run column instead of the previous result', async () => {
    state.listRuns.mockResolvedValue([]);
    state.jobs = [
      job({ lastStatus: null, lastRunAt: null, activeRunId: 'run-9' }),
      job({ id: 'job-2', workspaceId: 'ws-2', name: 'Paper watch', lastStatus: 'failed', lastRunAt: now, activeRunId: 'run-10' }),
    ];
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    expect(screen.getAllByText('Running')).toHaveLength(2);
    expect(screen.queryByText('Never run')).toBeNull();
    expect(screen.queryByText('Failed')).toBeNull();
    expect(screen.queryByText('Needs you')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop Morning digest' })).toBeTruthy();
  });

  it('says a job in an archived workspace does not run, in the row and its details', async () => {
    state.projects = [{ ...project('ws-1', 'michi'), archivedAt: 5 }, { ...project('ws-2', 'research'), archivedAt: 5 }];
    render(<TerminalScheduled />);
    expect(await screen.findByText('Workspace archived')).toBeTruthy();
    expect(screen.queryByText(/^Next /)).toBeNull();
    expect(screen.getByText('Paused'), 'a paused job there still reads as paused').toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Morning digest' }));
    // The archive note takes the next run's place in the cell's line of when.
    const cell = await jobCell();
    expect(cell.querySelector('.sched-cell-when')?.textContent).toBe('Weekdays at 09:00 · Workspace archived');
  });

  it('shows an overdue next run as due', async () => {
    state.jobs = [job({ nextRunAt: now - 120_000 })];
    render(<TerminalScheduled />);
    expect(await screen.findByText('Due now')).toBeTruthy();
    expect(screen.queryByText(/^Next /)).toBeNull();
  });

  it('says in the row why a run was skipped or late, and ends the row in its recent runs by shape', async () => {
    state.jobs = [
      job({ lastError: 'Skipped the 09:00 run: the last run was still running' }),
      job({ id: 'job-2', workspaceId: 'ws-2', name: 'Paper watch' }),
    ];
    state.listRuns.mockImplementation(async (id: string) => id === 'job-1'
      ? [state.runs[0], { ...state.runs[0], id: 'run-0', status: 'failed' }]
      : [{ ...state.runs[0], id: 'run-2', jobId: 'job-2', lateNote: 'Scheduled for 09:00, ran 42 min late' }]);
    render(<TerminalScheduled />);
    const skipped = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!;
    const late = screen.getByRole('button', { name: 'Open Paper watch' }).closest('.sched-row')!;
    await waitFor(() => expect(within(late as HTMLElement).getByText('Ran 42 min late')).toBeTruthy());
    expect(within(skipped as HTMLElement).getByText('Skipped 09:00 · last run still going')).toBeTruthy();
    // The phone's words wait beside the wide ones; CSS shows one of them.
    expect(skipped.querySelector('.sched-note-short')?.textContent).toBe('Skipped 09:00 · still going');
    expect(skipped.querySelector('.trash-row-meta')?.hasAttribute('data-off')).toBe(true);
    expect(within(skipped as HTMLElement).getByRole('img', { name: 'Recent runs: failed, succeeded, skipped' })).toBeTruthy();
    expect([...skipped.querySelectorAll('.sched-strip .sched-status-dot')].map((dot) => dot.getAttribute('data-mark')))
      .toEqual(['failed', null, 'skipped']);
    expect(late.querySelector('.sched-strip .sched-status-dot')?.hasAttribute('data-late')).toBe(true);
    expect(screen.queryByText('Next in 3h'), 'the reason takes the next run’s place').toBeNull();
  });

  it('the empty state keeps its icon and sentence; the line at the bottom is its one way to make a job', async () => {
    state.jobs = [];
    render(<TerminalScheduled />);
    const sentence = await screen.findByText('Run a prompt on a schedule.');
    expect(sentence.closest('.sched-empty')!.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('textbox', { name: 'Describe a new job' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New job/ })).toBeNull();
  });

  it('the empty state has a single New job where there is no line at the bottom', async () => {
    resetCompanionStoreForTests({ assistant: { status: 'unsupported', info: null, error: null } });
    state.jobs = [];
    render(<TerminalScheduled />);
    expect(await screen.findByText('Run a prompt on a schedule.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /New job/ })).toHaveLength(1);
    expect(screen.queryByRole('textbox', { name: 'Describe a new job' })).toBeNull();
  });

  it('has the line at the bottom in place of the head’s buttons, telling the panel the workspace New job preselects', async () => {
    state.projects = [{ ...project('ws-assistant', 'Michi assistant'), system: 'assistant' }, ...state.projects];
    const { unmount } = render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    const line = screen.getByRole('textbox', { name: 'Describe a new job' });
    expect(line.getAttribute('placeholder')).toBe('What should run, and when?');
    // The bar is the last thing in the list's scroller, which keeps the room for it.
    expect(line.closest('.ask-bar')!.parentElement).toBe(document.querySelector('.terminal-scheduled[data-ask-bar]'));
    expect(document.querySelector('.sched-heading')!.querySelector('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Create with agent/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /New job/ })).toBeNull();
    expect(companionScheduleWorkspace()).toBe('ws-1');
    unmount();
    // Leaving Scheduled: its messages no longer carry a schedule.
    expect(companionScheduleWorkspace()).toBeUndefined();

    // No local workspace to schedule in: neither New job nor the line.
    state.projects = [{ ...project('ws-assistant', 'Michi assistant'), system: 'assistant' }];
    state.jobs = [];
    render(<TerminalScheduled />);
    expect(await screen.findByText('Run a prompt on a schedule.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Describe a new job' })).toBeNull();
    expect(screen.queryByRole('button', { name: /New job/ })).toBeNull();
    expect(companionScheduleWorkspace()).toBeNull();
  });

  it('sends the line to the agent’s one conversation, never a new one (Q14)', async () => {
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    const line = screen.getByRole('textbox', { name: 'Describe a new job' });
    fireEvent.change(line, { target: { value: '  Check the CI dashboard every morning at 9  ' } });
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(getCompanionPanelState()).toMatchObject({ open: true, tab: 'chat' });
    // The text goes as typed: Scheduled's own context says which workspace a new job goes in.
    expect(takeCompanionRequests()).toEqual([{ send: 'Check the CI dashboard every morning at 9' }]);
    expect((line as HTMLInputElement).value).toBe('');
    expect(assistantApi.reset).not.toHaveBeenCalled();
    expect(state.notice).not.toHaveBeenCalled();
  });

  it.each([
    ['this backend has no assistant', () => resetCompanionStoreForTests({ assistant: { status: 'unsupported', info: null, error: null } })],
    ['Michi is off', turnMichiOff],
  ])('has no line at the bottom where %s: New job stays in the head', async (_why, arrange) => {
    arrange();
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    expect(screen.queryByRole('textbox', { name: 'Describe a new job' })).toBeNull();
    expect(document.querySelector('.terminal-scheduled')!.hasAttribute('data-ask-bar')).toBe(false);
    expect(within(document.querySelector<HTMLElement>('.sched-heading')!).getByRole('button', { name: /New job/ })).toBeTruthy();
    // The open job has no line to change it either: Edit alone.
    fireEvent.click(screen.getByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    expect(within(cell).queryByRole('textbox')).toBeNull();
    expect(cell.hasAttribute('data-ask-bar')).toBe(false);
    expect(within(cell).getByRole('button', { name: 'Edit' })).toBeTruthy();
  });

  it('opens the New job form for ⌘K’s New scheduled job, asked before or after the page mounted', async () => {
    act(() => requestNewScheduledJob());
    const view = render(<TerminalScheduled />);
    expect(await screen.findByRole('dialog', { name: 'New scheduled job' })).toBeTruthy();
    // Taken once: the form does not come back on the next visit.
    view.unmount();
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    expect(screen.queryByRole('dialog')).toBeNull();
    openNewJobForm();
    expect(await screen.findByRole('dialog', { name: 'New scheduled job' })).toBeTruthy();
  });

  it('runs, pauses and filters jobs from the row', async () => {
    state.runNow.mockResolvedValue(state.runs[0]);
    state.update.mockImplementation(async (_id: string, patch: Partial<ScheduledJobDto>) => job({ ...patch }));
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');

    fireEvent.click(screen.getByRole('button', { name: 'Run Morning digest now' }));
    await waitFor(() => expect(state.runNow).toHaveBeenCalledWith('job-1'));
    expect(state.success).toHaveBeenCalledWith('Started “Morning digest”');

    fireEvent.click(screen.getByRole('switch', { name: 'Pause Morning digest' }));
    await waitFor(() => expect(state.update).toHaveBeenCalledWith('job-1', { enabled: false }));

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search scheduled jobs' }), { target: { value: 'paper' } });
    expect(screen.queryByRole('button', { name: 'Open Morning digest' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Paper watch' })).toBeTruthy();
    // The page has no mark rule of its own: the highlight brings its theme tint.
    expect(screen.getByText('Paper', { selector: 'mark' }).className).toBe('search-mark');
  });

  it('creates a job from the editor', async () => {
    state.create.mockImplementation(async (input: Record<string, unknown>) => job({ id: 'job-3', ...input } as Partial<ScheduledJobDto>));
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Nightly CI' } });
    fireEvent.change(within(dialog).getByLabelText('Prompt'), { target: { value: 'Check the CI dashboard' } });
    fireEvent.change(within(dialog).getByLabelText('Schedule'), { target: { value: 'interval' } });
    fireEvent.change(within(dialog).getByLabelText('Interval'), { target: { value: '2' } });
    expect((within(dialog).getByRole('radio', { name: /One ongoing thread/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
    expect(state.create.mock.calls[0][0]).toMatchObject({
      name: 'Nightly CI', prompt: 'Check the CI dashboard', workspaceId: 'ws-1',
      schedule: { kind: 'every', everySeconds: 7200 }, sessionMode: 'persistent', permissionMode: 'trust', visibility: 'workspace',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('chooses Unattended, hides fixed controls, and keeps those settings when switched back', async () => {
    state.create.mockImplementation(async (input: Record<string, unknown>) => job({ id: 'job-u', ...input } as Partial<ScheduledJobDto>));
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByRole('radio', { name: 'Interactive' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByRole('radio', { name: 'Unattended' }));
    expect(dialog.queryByRole('radiogroup', { name: 'Permissions' })).toBeNull();
    expect(dialog.queryByRole('radiogroup', { name: 'Thread' })).toBeNull();
    expect(dialog.queryByRole('radiogroup', { name: 'Runs show' })).toBeNull();
    expect(dialog.getByText('Trust · New thread each run · Only in Scheduled')).toBeTruthy();
    fireEvent.click(dialog.getByRole('radio', { name: 'Interactive' }));
    expect((dialog.getByRole('radio', { name: 'New thread each run' }) as HTMLInputElement).checked).toBe(true);
    expect((dialog.getByRole('radio', { name: 'Only in Scheduled' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByRole('radio', { name: 'Unattended' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Nightly check' } });
    fireEvent.change(dialog.getByLabelText('Prompt'), { target: { value: 'Check the build' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
    expect(state.create.mock.calls[0][0]).toMatchObject({ runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
  });

  it('uses the saved default when opening a new job', async () => {
    state.defaults.mockResolvedValueOnce({ sessionMode: 'fresh' });
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByRole('radio', { name: /New thread each run/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("never offers the assistant's hidden workspace, even when it is the active one", async () => {
    state.projects = [{ ...project('ws-assistant', 'Michi assistant'), system: 'assistant' }, ...state.projects];
    state.create.mockImplementation(async (input: Record<string, unknown>) => job({ id: 'job-5', ...input } as Partial<ScheduledJobDto>));
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = await screen.findByRole('dialog');
    const workspaces = within(dialog).getByLabelText('Workspace') as HTMLSelectElement;
    expect([...workspaces.options].map((option) => option.value)).toEqual(['ws-1', 'ws-2']);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Elsewhere' } });
    fireEvent.change(within(dialog).getByLabelText('Prompt'), { target: { value: 'Say hi' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(state.create).toHaveBeenCalledTimes(1));
    expect(state.create.mock.calls[0][0]).toMatchObject({ workspaceId: 'ws-1' });
  });

  it.each([
    ['workspace.upsert', undefined],
    ['workspace.create', 'v2'],
  ])('stores a thread-less workspace (%s) before retrying a rejected create', async (type, workspaceWrites) => {
    state.workspaceWrites = workspaceWrites;
    state.create
      .mockRejectedValueOnce(new Error('Workspace not found'))
      .mockImplementationOnce(async (input: Record<string, unknown>) => job({ id: 'job-4', ...input } as Partial<ScheduledJobDto>));
    state.applyCommands.mockResolvedValue(undefined);
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Fresh' } });
    fireEvent.change(within(dialog).getByLabelText('Prompt'), { target: { value: 'Say hi' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(state.create).toHaveBeenCalledTimes(2));
    expect(state.applyCommands).toHaveBeenCalledWith('ws-1', expect.any(String), [
      expect.objectContaining({ type, payload: expect.objectContaining({ id: 'ws-1', name: 'michi' }) }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the editor open and shows validation errors', async () => {
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    openNewJobForm();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create job' }));
    expect(await within(dialog).findByText('Give the job a name')).toBeTruthy();
    expect(within(dialog).getByText('Write the prompt to run')).toBeTruthy();
    const name = within(dialog).getByLabelText('Name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Give the job a name');
    expect(state.create).not.toHaveBeenCalled();
  });

  it('opens a run thread from the job details', async () => {
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    const run = await within(cell).findByRole('button', { name: /Succeeded run from .*open thread/ });
    expect(within(cell).getByText('Nothing unusual overnight.')).toBeTruthy();
    fireEvent.click(run);
    await waitFor(() => expect(state.reveal).toHaveBeenCalledWith('ws-1', 'n-1', 't-1'));
  });

  it('opens a Scheduled-only run here as its conversation, read-only, and moves it to the workspace', async () => {
    state.jobs = [job({ visibility: 'scheduled' })];
    state.runs = state.runs.map((run) => ({ ...run, scheduledOnly: true }));
    state.getRun.mockImplementation(async () => state.runs[0]);
    state.move.mockImplementation(async () => ({ ...state.runs[0], scheduledOnly: false }));
    state.refreshWorkspace.mockResolvedValue(true);
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const detail = await jobCell();
    // The retention note stays under the runs.
    expect(within(detail).getByText(/Runs open here, read-only\. Michi keeps the latest/)).toBeTruthy();
    fireEvent.click(within(detail).getByRole('button', { name: 'Details' }));
    expect(within(detail).getByText('Only in Scheduled')).toBeTruthy();
    fireEvent.click(await within(detail).findByRole('button', { name: /Succeeded run from .*open run/ }));

    const thread = await screen.findByTestId('run-thread');
    expect(thread.dataset.node).toBe('n-1');
    expect(thread.dataset.readonly).toBe('true');
    // A page in place of the list and of the job's cell.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: 'Morning digest run' })).toBeTruthy();
    expect(state.reveal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Move to workspace/ }));
    await waitFor(() => expect(state.reveal).toHaveBeenCalledWith('ws-1', 'n-1', 't-1'));
    expect(state.move).toHaveBeenCalledWith('run-1');
    expect(state.refreshWorkspace).toHaveBeenCalledWith('n-1');
  });

  it('goes from a run to its job’s runs', async () => {
    state.jobs = [job({ visibility: 'scheduled' })];
    state.getRun.mockImplementation(async () => ({ ...state.runs[0], scheduledOnly: true }));
    act(() => requestScheduledRun('job-1', 'run-1'));
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Morning digest details and runs' }));
    const cell = await jobCell();
    expect(within(cell).getByRole('heading', { name: 'Morning digest' })).toBeTruthy();
    expect(screen.queryByTestId('run-thread')).toBeNull();
  });

  it('opens job details requested from a notification before the page mounted', async () => {
    act(() => requestScheduledJobDetail('job-2'));
    render(<TerminalScheduled />);
    const cell = await jobCell();
    expect(within(cell).getByRole('heading', { name: 'Paper watch' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('deletes a job after confirmation', async () => {
    state.remove.mockImplementation(async (id: string) => { state.jobs = state.jobs.filter((candidate) => candidate.id !== id); });
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Morning digest' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    await waitFor(() => expect(state.remove).toHaveBeenCalledWith('job-1'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open Morning digest' })).toBeNull());
  });

  it('opens a row\'s menu as the phone\'s lifted menu from its ⋯ and from a long press', async () => {
    const desktopWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      render(<TerminalScheduled />);
      await screen.findByText('Morning digest');
      const row = screen.getByRole('button', { name: 'Open Morning digest' }).closest<HTMLElement>('.sched-row')!;
      expect(row.hasAttribute('data-context-target')).toBe(true);
      fireEvent.contextMenu(row);
      expect(document.querySelector('[data-phone-menu]')).not.toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
      await waitFor(() => expect(document.querySelector('[data-phone-menu]')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'More actions for Paper watch' }));
      expect(document.querySelector('[data-phone-menu]')).not.toBeNull();
      expect(screen.getByRole('menuitem', { name: 'Resume' })).toBeTruthy();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth });
    }
  });

});

describe('Scheduled page: remote machines', () => {
  const scheduler = { active: true, serviceMode: false, timezone: 'UTC' };
  beforeEach(() => {
    resetScheduledJobsStore();
    setKnownBackendConnections([{ id: 'devbox', name: 'devbox', transport: 'ssh', hasToken: false, createdAt: 1, updatedAt: 1 }]);
    state.projects = [project('ws-1', 'michi'), { ...project('remote:devbox:ws-r', 'builds'), backendConnectionId: 'devbox' }];
    state.list.mockImplementation(async (connectionId: string) => connectionId === 'devbox'
      ? { jobs: [job({ id: 'remote:devbox:job-r', workspaceId: 'remote:devbox:ws-r', name: 'Nightly build' })], scheduler }
      : { jobs: [job()], scheduler });
  });
  afterEach(() => {
    recovery.issues = [];
    setKnownBackendConnections([]);
    resetScheduledJobsStore();
  });

  it('lists each machine’s jobs under its name, runs a remote job there and offers its workspaces for a new job', async () => {
    render(<TerminalScheduled />);
    const remote = (await screen.findByRole('heading', { level: 2, name: /Remote · devbox/ })).closest('section')!;
    expect(within(remote).getByText('Nightly build')).toBeTruthy();
    const local = screen.getByRole('heading', { level: 2, name: /Local/ }).closest('section')!;
    expect(within(local).getByText('Morning digest')).toBeTruthy();

    state.runNow.mockResolvedValue({});
    fireEvent.click(within(remote).getByRole('button', { name: 'Run Nightly build now' }));
    await waitFor(() => expect(state.runNow).toHaveBeenCalledWith('remote:devbox:job-r'));

    openNewJobForm();
    const workspace = await screen.findByLabelText('Workspace');
    expect([...workspace.querySelectorAll('optgroup')].map((group) => group.label)).toEqual(['Local', 'Remote · devbox']);
  });

  it('a remote machine’s job opens with Edit and no line to change it: Michi changes this computer’s jobs only', async () => {
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Nightly build' }));
    const remote = await jobCell();
    expect(within(remote).getByRole('heading', { name: 'Nightly build' })).toBeTruthy();
    expect(within(remote).queryByRole('textbox')).toBeNull();
    expect(within(remote).getByRole('button', { name: 'Edit' })).toBeTruthy();
    // This computer's job has the line; the page's own line stays either way.
    fireEvent.click(screen.getByRole('button', { name: 'Open Morning digest' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Scheduled job' })).getByRole('textbox', { name: 'Change when or what' })).toBeTruthy());
    expect(screen.getByRole('textbox', { name: 'Describe a new job' })).toBeTruthy();
  });

  it('keeps an unreachable machine listed, dimmed, without the jobs it last showed', async () => {
    recovery.issues = [{ connectionId: 'devbox' }];
    render(<TerminalScheduled />);
    const heading = await screen.findByRole('heading', { level: 2, name: /Remote · devbox/ });
    expect(heading.textContent).toContain('Offline');
    expect(heading.closest('section')!.hasAttribute('data-offline')).toBe(true);
    expect(await screen.findByText('Morning digest')).toBeTruthy();
    expect(screen.queryByText('Nightly build')).toBeNull();
  });
});

describe('Scheduled page: failures say what failed (UX-CT-03)', () => {
  beforeEach(() => resetScheduledJobsStore());
  afterEach(() => {
    delete (window as { electron?: unknown }).electron;
    resetScheduledJobsStore();
  });

  it('names a failed load, keeps the raw error under Details and retries', async () => {
    state.list.mockRejectedValueOnce(new Error('listScheduledJobs failed: 500'));
    render(<TerminalScheduled />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Couldn’t load scheduled jobs');
    const box = alert.parentElement!;
    expect(box.querySelector('details')!.open).toBe(false);
    expect(box.querySelector('details pre')!.textContent).toBe('listScheduledJobs failed: 500');

    fireEvent.click(within(box).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Morning digest')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('toasts which job a row action failed on, with the reason when there is one', async () => {
    state.runNow.mockRejectedValueOnce(new Error('Scheduler is busy')).mockRejectedValueOnce('busy');
    state.update.mockRejectedValueOnce(new Error('Job is running'));
    render(<TerminalScheduled />);
    await screen.findByText('Morning digest');

    fireEvent.click(screen.getByRole('button', { name: 'Run Morning digest now' }));
    await waitFor(() => expect(state.error).toHaveBeenLastCalledWith('Couldn’t run “Morning digest”: Scheduler is busy'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run Morning digest now' }).getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Run Morning digest now' }));
    await waitFor(() => expect(state.error).toHaveBeenLastCalledWith('Couldn’t run “Morning digest”'));

    fireEvent.click(screen.getByRole('switch', { name: 'Pause Morning digest' }));
    await waitFor(() => expect(state.error).toHaveBeenLastCalledWith('Couldn’t pause “Morning digest”: Job is running'));
  });

  it('offers Retry for a failed start in the background, in place of the offer', async () => {
    const service = { supported: true, enabled: false, running: false, port: null };
    let started!: (status: typeof service) => void;
    const setBackgroundServiceEnabled = vi.fn()
      .mockRejectedValueOnce(new Error("Error invoking remote method 'background-service:set': Error: launchctl bootstrap failed: 5"))
      .mockReturnValueOnce(new Promise((resolve) => { started = resolve; }));
    (window as { electron?: unknown }).electron = { getBackgroundServiceStatus: async () => service, setBackgroundServiceEnabled };
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run in background' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Couldn’t run in background');
    expect(screen.queryByRole('button', { name: 'Run in background' })).toBeNull();
    expect(alert.parentElement!.querySelector('details pre')!.textContent).toBe('launchctl bootstrap failed: 5');

    const retry = within(alert.parentElement!).getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    // While it runs, the same Retry stays, busy and focused, and the offer stays hidden.
    await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('true'));
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByText(/Jobs only run while Michi is open/)).toBeNull();

    started({ ...service, enabled: true, running: true });
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(setBackgroundServiceEnabled).toHaveBeenCalledTimes(2);
    expect(setBackgroundServiceEnabled).toHaveBeenLastCalledWith(true);
    expect(state.confirm).toHaveBeenCalledOnce();
  });
});

describe('recent run marks', () => {
  it.each(['cancelled', 'interrupted'] as const)('%s uses the stopped square', (status) => {
    const { container } = render(<StatusDot status={status} />);
    expect(container.querySelector('[data-mark="stopped"] svg rect')).not.toBeNull();
  });

  it('keeps only marks and time when history arrives, with the history in a tip', async () => {
    state.jobs = [job({ lastStatus: 'failed', consecutiveFailures: 5 })];
    render(<TerminalScheduled />);
    const row = (await screen.findByRole('button', { name: 'Open Morning digest' })).closest('.sched-row')!;
    const strip = await within(row as HTMLElement).findByRole('img', { name: 'Recent runs: succeeded' });
    expect(row.querySelector('.sched-last-status')?.textContent).toBe('');
    expect(row.querySelector('.sched-last-time')?.textContent).toBeTruthy();
    fireEvent.mouseEnter(strip);
    expect(await screen.findByRole('tooltip')).toHaveProperty('textContent', 'Recent runs: succeeded');
  });
});

describe('Scheduled page: a job opens in a cell at the right (owner 2026-12-23)', () => {
  beforeEach(() => resetScheduledJobsStore());

  it('opens beside the list where list and cell fit, and in the dialog below that width', async () => {
    layout.width = JOB_CELL_MIN_PAGE_WIDTH;
    const view = render(<TerminalScheduled />);
    const open = await screen.findByRole('button', { name: 'Open Morning digest' });
    fireEvent.click(open);
    const cell = await jobCell();
    expect(cell.getAttribute('data-layout')).toBe('cell');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The list stays, and the open job's row wears the selected fill.
    expect(cell.closest('.sched-host')!.getAttribute('data-job-view')).toBe('cell');
    expect(open.closest('.sched-row')!.hasAttribute('data-current')).toBe(true);
    expect(open.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Open Paper watch' }).closest('.sched-row')!.hasAttribute('data-current')).toBe(false);
    // Top to bottom: the icon row, the name, one line of when, the prompt, the runs, Details.
    expect([...cell.querySelectorAll('.sched-cell-head button')].map((button) => button.getAttribute('aria-label')))
      .toEqual(['Edit', 'Run now', 'Pause job', 'More actions', 'Close']);
    expect(within(cell).getByRole('heading', { level: 2, name: 'Morning digest' })).toBeTruthy();
    expect(cell.querySelector('.sched-cell-when')?.textContent).toBe('Weekdays at 09:00 · in 3h');
    expect(cell.querySelector('.sched-cell-prompt')?.textContent).toBe('Summarize overnight changes');
    expect(await within(cell).findByText('Nothing unusual overnight.')).toBeTruthy();
    expect([...cell.querySelectorAll('.sched-cell-body > *')].map((part) => part.className.split(' ')[0] || part.tagName))
      .toEqual(['H2', 'sched-cell-when', 'sched-cell-prompt', 'H3', 'sched-runs', 'sched-detail-more']);
    // Under Details: the date of the next run and the settings; the prompt is already above.
    fireEvent.click(within(cell).getByRole('button', { name: 'Details' }));
    expect(within(cell).getByText('Next run')).toBeTruthy();
    expect(within(cell).getByText('In the workspace')).toBeTruthy();
    expect(within(cell).queryByRole('heading', { name: 'Prompt' })).toBeNull();
    view.unmount();

    // One pixel narrower the list would not stay readable: today's dialog.
    layout.width = JOB_CELL_MIN_PAGE_WIDTH - 1;
    render(<TerminalScheduled />);
    const dialog = await screen.findByRole('dialog', { name: 'Scheduled job' });
    expect(within(dialog).getByRole('heading', { name: 'Morning digest' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Run now' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Delete Morning digest' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull();
    expect(document.querySelector('.sched-host')!.hasAttribute('data-job-view')).toBe(false);
    expect(document.querySelector('.sched-row[data-current]')).toBeNull();
  });

  it('an open cell stays when the page narrows under it, in the list’s place, instead of turning into a dialog', async () => {
    const view = render(<TerminalScheduled />);
    const open = await screen.findByRole('button', { name: 'Open Morning digest' });
    fireEvent.click(open);
    const cell = await jobCell();
    // The line said at the cell's bottom docks the Michi panel beside the page: no room for the list and the cell.
    layout.width = JOB_CELL_MIN_PAGE_WIDTH - 300;
    view.rerender(<TerminalScheduled />);
    expect(screen.getByRole('region', { name: 'Scheduled job' })).toBe(cell);
    expect(cell.getAttribute('data-layout')).toBe('solo');
    expect(cell.closest('.sched-host')!.getAttribute('data-job-view')).toBe('solo');
    expect(screen.queryByRole('dialog')).toBeNull();
    // It keeps the desktop's icon row, × included, and its line; another job opens in it too.
    expect(within(cell).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(within(cell).getByRole('textbox', { name: 'Change when or what' })).toBeTruthy();
    act(() => requestScheduledJobDetail('job-2'));
    expect(within(screen.getByRole('region', { name: 'Scheduled job' })).getByRole('heading', { name: 'Paper watch' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // With room again the list is back beside it.
    layout.width = JOB_CELL_MIN_PAGE_WIDTH;
    view.rerender(<TerminalScheduled />);
    expect(screen.getByRole('region', { name: 'Scheduled job' }).getAttribute('data-layout')).toBe('cell');
    // Closed and opened again on the narrow page, the job is in the dialog.
    layout.width = JOB_CELL_MIN_PAGE_WIDTH - 300;
    view.rerender(<TerminalScheduled />);
    fireEvent.click(within(screen.getByRole('region', { name: 'Scheduled job' })).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull());
    fireEvent.click(open);
    expect(await screen.findByRole('dialog', { name: 'Scheduled job' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull();
  });

  it('shows nothing until the page is measured, so the job does not flash as a dialog first', async () => {
    layout.width = 0;
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull();
  });

  it.each(['Escape', '×'])('%s closes the cell and returns focus to the job’s row', async (how) => {
    render(<TerminalScheduled />);
    const open = await screen.findByRole('button', { name: 'Open Morning digest' });
    fireEvent.click(open);
    const cell = await jobCell();
    // The cell takes focus as it opens, as the dialog did.
    expect(document.activeElement).toBe(cell);
    if (how === 'Escape') fireEvent.keyDown(cell, { key: 'Escape' });
    else fireEvent.click(within(cell).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull());
    expect(document.activeElement).toBe(open);
    expect(open.closest('.sched-row')!.hasAttribute('data-current')).toBe(false);
  });

  it('Esc leaves the cell open while a menu is up or a line is being typed', async () => {
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    const line = within(cell).getByRole('textbox', { name: 'Change when or what' });
    fireEvent.change(line, { target: { value: 'every two hours' } });
    fireEvent.keyDown(line, { key: 'Escape' });
    expect(screen.getByRole('region', { name: 'Scheduled job' })).toBe(cell);
    fireEvent.change(line, { target: { value: '' } });
    // The cell's own ⋯: Delete is here, and no View runs (they are on screen).
    fireEvent.click(within(cell).getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit', 'Pause', 'Duplicate', 'Delete…']);
    expect(within(cell).getByRole('button', { name: 'More actions' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'More actions for Morning digest' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getByRole('region', { name: 'Scheduled job' })).toBe(cell);
  });

  it('deletes the open job from the cell’s ⋯ and closes the cell', async () => {
    state.remove.mockImplementation(async (id: string) => { state.jobs = state.jobs.filter((candidate) => candidate.id !== id); });
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    fireEvent.click(within(cell).getByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    await waitFor(() => expect(state.remove).toHaveBeenCalledWith('job-1'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull());
  });

  it('runs, pauses and edits from the icon row; Edit opens the form over the cell', async () => {
    state.runNow.mockResolvedValue(state.runs[0]);
    state.update.mockImplementation(async (_id: string, patch: Partial<ScheduledJobDto>) => job({ ...patch }));
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    fireEvent.click(within(cell).getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(state.runNow).toHaveBeenCalledWith('job-1'));
    await waitFor(() => expect((within(cell).getByRole('switch', { name: 'Pause job' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(cell).getByRole('switch', { name: 'Pause job' }));
    await waitFor(() => expect(state.update).toHaveBeenCalledWith('job-1', { enabled: false }));
    await waitFor(() => expect((within(cell).getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(cell).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('dialog', { name: 'Edit scheduled job' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Scheduled job' })).toBe(cell);
  });

  it('keeps the last error, Stop run and the hint that a run is blocked', async () => {
    state.jobs = [job({ lastStatus: 'failed', lastError: 'Script exited 1', activeRunId: 'run-9' }),
      job({ id: 'job-2', workspaceId: 'ws-2', name: 'Paper watch' })];
    state.blockedExecutions = [{ runId: 'old-run', jobId: 'deleted-job', workspaceId: 'ws-1', reason: 'unconfirmed_executor', since: now - 60_000 }];
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const running = await jobCell();
    expect(running.querySelector('.sched-cell-error')?.textContent).toBe('Script exited 1');
    expect(within(running).queryByRole('button', { name: 'Run now' })).toBeNull();
    state.cancel.mockResolvedValue(undefined);
    fireEvent.click(within(running).getByRole('button', { name: 'Stop run' }));
    await waitFor(() => expect(state.cancel).toHaveBeenCalledWith('job-1'));

    fireEvent.click(screen.getByRole('button', { name: 'Open Paper watch' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Scheduled job' })).getByRole('heading', { name: 'Paper watch' })).toBeTruthy());
    const blocked = within(screen.getByRole('region', { name: 'Scheduled job' })).getByRole('button', { name: 'Run now' });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(blocked);
    expect(state.runNow).not.toHaveBeenCalled();
    fireEvent.mouseEnter(blocked);
    expect(await screen.findByRole('tooltip')).toHaveProperty('textContent', 'Confirm the previous execution has stopped first');
  });

  it('sends the line at the cell’s bottom to Michi with the job’s name and id', async () => {
    render(<TerminalScheduled />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Morning digest' }));
    const cell = await jobCell();
    expect(cell.hasAttribute('data-ask-bar')).toBe(true);
    const line = within(cell).getByRole('textbox', { name: 'Change when or what' });
    expect(line.getAttribute('placeholder')).toBe('Change when or what');
    fireEvent.change(line, { target: { value: 'run it at 8 instead' } });
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(getCompanionPanelState()).toMatchObject({ open: true, tab: 'chat' });
    expect(takeCompanionRequests()).toEqual([{ send: 'Change the scheduled job “Morning digest” (job id job-1): run it at 8 instead' }]);
    // Michi asks before it changes the job (update_scheduled_job): nothing is saved from here.
    expect(state.update).not.toHaveBeenCalled();
  });

  it('a phone shows the job in the list’s place: no close, and the action row is run, Edit, the switch, ⋯', async () => {
    // No measured width is needed on a phone.
    layout.width = 0;
    await asPhone(async () => {
      render(<TerminalScheduled />);
      const open = await screen.findByRole('button', { name: 'Open Morning digest' });
      fireEvent.click(open);
      const cell = await jobCell();
      expect(cell.getAttribute('data-layout')).toBe('page');
      expect(cell.closest('.sched-host')!.getAttribute('data-job-view')).toBe('page');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(cell.querySelector('.sched-cell-head')).toBeNull();
      expect(within(cell).queryByRole('button', { name: 'Close' })).toBeNull();
      expect([...cell.querySelectorAll('.sched-cell-actions button')].map((button) => button.getAttribute('aria-label')))
        .toEqual(['Run now', 'Edit', 'Pause job', 'More actions']);
      expect(cell.querySelector('.sched-cell-prompt')!.nextElementSibling).toBe(cell.querySelector('.sched-cell-actions'));
      expect(within(cell).getByRole('textbox', { name: 'Change when or what' })).toBeTruthy();
      // The top bar's back returns to the list (the shell's history): the cell goes, and focus is on the row.
      act(() => openScheduledHome());
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Scheduled job' })).toBeNull());
      expect(document.activeElement).toBe(open);
    });
  });
});
