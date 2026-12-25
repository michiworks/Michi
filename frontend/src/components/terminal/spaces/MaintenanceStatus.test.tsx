import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MaintenanceEnrollmentSwitch, MaintenanceStatus } from './MaintenanceStatus';
import { useZhCnDefaultLocale } from '../../../test/zhCnLocale';

const state = vi.hoisted(() => ({
  maintenance: {
    value: null as any,
    loading: false,
    busy: false,
    error: null as string | null,
    refresh: vi.fn(),
    update: vi.fn(async () => undefined),
    setSpaceExcluded: vi.fn(async () => undefined),
    runNow: vi.fn(async () => undefined),
    reconsider: vi.fn(async () => undefined),
    catchUp: vi.fn(async (_spaceId: string, after: number, through: number) => ({ requestId: 'queued', after, through, queued: true as const })),
  },
}));

vi.mock('../../../state/pages/usePageMaintenance', () => ({
  usePageMaintenance: () => state.maintenance,
}));

describe('MaintenanceStatus', () => {
  it('keeps enrollment a switch its words press too', () => {
    const onChange = vi.fn();
    render(<MaintenanceEnrollmentSwitch checked={false} onChange={onChange} />);
    expect(screen.getByRole('switch', { name: 'Keep up to date from threads' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByText('Keep up to date from threads'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('saves page inclusion with the shared switch and keeps it inert while saving', () => {
    state.maintenance.setSpaceExcluded.mockClear();
    state.maintenance.value = {
      config: null, status: null, job: null,
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      scheduler: 'available', excludedSpaceIds: [],
    };
    const { rerender } = render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" spaceId="p1" />);
    const control = screen.getByRole('switch', { name: 'Keep this page up to date from workspace threads' });
    expect(control.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(control);
    expect(state.maintenance.setSpaceExcluded).toHaveBeenCalledWith('p1', true);
    state.maintenance.setSpaceExcluded.mockClear();
    state.maintenance.busy = true;
    try {
      rerender(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" spaceId="p1" />);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(control);
      expect(state.maintenance.setSpaceExcluded).not.toHaveBeenCalled();
    } finally {
      state.maintenance.busy = false;
    }
  });

  it('shows enrollment as not enabled before a workspace config exists', () => {
    state.maintenance.value = {
      config: null,
      status: null,
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      job: null,
      scheduler: 'available',
      excludedSpaceIds: [],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" />);
    expect(screen.getByRole('heading', { name: 'Not enabled' })).toBeTruthy();
    expect(screen.getByText(/Older conversations are not read automatically/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the Pages upkeep runtime maintenance runs on and links to its settings', () => {
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 4, completionCursor: 5, runtimeId: null, providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: null,
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: null },
      scheduler: 'available', excludedSpaceIds: [],
      runtime: { runtimeId: 'claude', providerId: null, modelId: 'claude-opus-5.5', reasoning: 'high', followsGlobal: true },
    };
    const sections: string[] = [];
    const pages: string[] = [];
    const onSection = (event: Event) => sections.push((event as CustomEvent<{ section: string }>).detail.section);
    const onPage = (event: Event) => pages.push((event as CustomEvent<{ page: string }>).detail.page);
    window.addEventListener('michi:open-settings-section', onSection);
    window.addEventListener('michi:nav-page', onPage);
    try {
      const { unmount } = render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" />);
      // Worded as Scheduled › Pages upkeep words it (metaAgentResolvedText).
      expect(screen.getByText(/Runs on Pages upkeep’s runtime: Claude · claude-opus-5.5 · reasoning high \(follows global\)/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Change in Settings › Michi › Check-ins and Pages upkeep' }));
      expect(sections).toEqual(['meta-agent']);
      expect(pages).toEqual(['settings']);
      unmount();
      render(<MaintenanceStatus backendConnectionId="remote-a" workspaceId="w1" />);
      expect(screen.queryByRole('button', { name: 'Change in Settings › Michi › Check-ins and Pages upkeep' })).toBeNull();
      expect(screen.getByText(/set in Pages upkeep’s settings on that machine/)).toBeTruthy();
    } finally {
      window.removeEventListener('michi:open-settings-section', onSection);
      window.removeEventListener('michi:nav-page', onPage);
    }
  });

  it('enables updates without a runtime of its own', () => {
    state.maintenance.update.mockClear();
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: true, revision: 4, completionCursor: 5, runtimeId: null, providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: null,
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      job: { id: 'j1', enabled: false, autoPaused: false, activeRunId: null },
      scheduler: 'paused', excludedSpaceIds: [],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable updates' }));
    expect(state.maintenance.update).toHaveBeenCalledWith({ expectedRevision: 4, enabled: true, paused: false });
  });

  it('distinguishes conversations waiting to be read from proposals awaiting review', () => {
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 2, completionCursor: 5, runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: { completionCounter: 7, lastRun: null, pendingSources: 2, attentionSources: 0 },
      backlog: { plans: [], pendingSources: 2, attentionSources: 0 },
      job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: null, lastStatus: 'succeeded', lastRunAt: 1234 },
      scheduler: 'available', excludedSpaceIds: [],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" pendingProposals={3} />);
    expect(screen.getByRole('heading', { name: '2 new turns waiting' })).toBeTruthy();
    expect(screen.getByText(/Newly completed conversations are waiting to be read/)).toBeTruthy();
    expect(screen.getByText('3 suggestions waiting for review')).toBeTruthy();
    expect(screen.getByText(/Last run succeeded/)).toBeTruthy();
  });

  it('writes the last run’s time in English whatever the browser locale', () => {
    useZhCnDefaultLocale();
    try {
      state.maintenance.value = {
        config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 2, completionCursor: 5, runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
        status: { completionCounter: 5, lastRun: null, pendingSources: 0, attentionSources: 0 },
        backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
        job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: null, lastStatus: 'succeeded', lastRunAt: new Date(2026, 9, 31, 14, 30).getTime() },
        scheduler: 'available', excludedSpaceIds: [],
      };
      render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" pendingProposals={0} />);
      expect(screen.getByText('Last run succeeded · Oct 31, 14:30')).toBeTruthy();
    } finally { vi.restoreAllMocks(); }
  });

  it('surfaces source attention and offers explicit reconsideration', () => {
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 2, completionCursor: 5, runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: { completionCounter: 5, lastRun: null, pendingSources: 0, attentionSources: 1 },
      backlog: { plans: [{ id: 'p1', workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', runId: null, configRevision: 2, generation: 1, reconsiderOfPlanId: null, after: 4, through: 5, state: 'attention', sources: [{ sourceTurnId: 't1', completionSeq: 5, evidence: { nodeId: 'n1', turnId: 't1', assistantId: 'a1' }, state: 'attention', routingComplete: false, manifest: [], candidates: [], terminalReason: 'Source is no longer readable' }], createdAt: 1, updatedAt: 1 }], pendingSources: 0, attentionSources: 1 },
      job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: null, lastStatus: 'succeeded', lastRunAt: 1234 },
      scheduler: 'available', excludedSpaceIds: [],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" />);
    expect(screen.getByRole('heading', { name: 'Needs attention' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reconsider' }));
    expect(state.maintenance.reconsider).toHaveBeenCalledWith('p1', ['t1']);
  });

  it('shows a bounded cursor range and queues catch-up only for the selected Space', () => {
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 2, completionCursor: 20, runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: { completionCounter: 20, lastRun: null, pendingSources: 0, attentionSources: 0 },
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: null, lastStatus: 'succeeded', lastRunAt: 1234 },
      scheduler: 'available', excludedSpaceIds: [],
      catchUpSuggestions: [
        { periodId: 'period-for-space-1', spaceId: 'space-1', after: 10, through: 20, maxPositions: 1000, availablePositions: 10, excludedAt: 1, reenabledAt: 2, sourceCount: 1, latestSources: [{ turnId: 'turn-1', completionSeq: 20, completedAt: 2, preview: 'A conversation that was missed' }] },
        { periodId: 'period-for-space-2', spaceId: 'space-2', after: 5, through: 6, maxPositions: 1000, availablePositions: 1, excludedAt: 3, reenabledAt: 4, sourceCount: 1, latestSources: [{ turnId: 'turn-2', completionSeq: 6, completedAt: 4, preview: 'Another Space conversation' }] },
      ],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" spaceId="space-1" />);
    expect(screen.getByText(/completion positions 11–20 \(10 available/)).toBeTruthy();
    expect(screen.getByText(/A conversation that was missed/)).toBeTruthy();
    expect(screen.queryByText(/Another Space conversation/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Queue this period' }));
    expect(state.maintenance.catchUp).toHaveBeenCalledWith('space-1', 10, 20);
  });

  it('names the watch while one of its checks runs', () => {
    state.maintenance.value = {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 4, completionCursor: 5, runtimeId: null, providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: null,
      backlog: { plans: [], pendingSources: 0, attentionSources: 0 },
      job: { id: 'j1', enabled: true, autoPaused: false, activeRunId: 'run-1' },
      scheduler: 'available', excludedSpaceIds: [],
      watches: [{ id: 'watch-1', title: 'Sev-2 tickets', instructions: 'Check tickets', intervalMinutes: 30, enabled: true, revision: 1,
        pausedReason: null, runRequested: false, nextCheckAt: 1, createdAt: 1, updatedAt: 1,
        lastRun: { state: 'running', startedAt: 1, finishedAt: null, summary: null, error: null } }],
    };
    render(<MaintenanceStatus backendConnectionId="local" workspaceId="w1" />);
    expect(screen.getByRole('heading', { name: 'Updating' })).toBeTruthy();
    expect(screen.getByText('Michi is running the watch “Sev-2 tickets”.')).toBeTruthy();
    expect(screen.getByText(/^Checking now/)).toBeTruthy();
  });
});
