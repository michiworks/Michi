import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledJobDto } from 'michi-shared';
import { ScheduledSidebar } from './AreaSidebars';

const store = vi.hoisted(() => ({
  jobs: [] as Partial<ScheduledJobDto>[],
  loading: false,
  error: null as string | null,
  refresh: vi.fn(),
}));
vi.mock('../scheduled/useScheduledJobs', () => ({
  useScheduledJobs: () => ({ jobs: store.jobs, loading: store.loading, error: store.error, unavailable: false, refresh: store.refresh }),
}));
vi.mock('../../../state/chatStore', () => ({ useChatProjects: () => ({ projects: [] }) }));
vi.mock('../../../state/metaAgent/useMetaAgentOverview', () => ({ useMetaAgentOverview: () => ({ kind: 'unavailable' }) }));

const digest = { id: 'job-1', name: 'Digest', workspaceId: 'w1', activeRunId: null, enabled: true, autoPaused: false, lastStatus: null, schedule: { kind: 'every', everySeconds: 3600 } } as Partial<ScheduledJobDto>;

describe('ScheduledSidebar', () => {
  beforeEach(() => {
    store.jobs = [];
    store.loading = false;
    store.error = null;
    store.refresh.mockReset();
  });

  it('says the list failed to load, keeps the jobs it had, and retries', () => {
    store.jobs = [digest];
    store.error = 'network down';
    render(<ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} />);
    expect(screen.getByText('Couldn’t load jobs.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Digest' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });

  it('says an empty list has no jobs yet, leaving New job to the page', () => {
    render(<ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} />);
    expect(screen.getByText('No scheduled jobs yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New job' })).toBeNull();
  });

  it('marks the job whose last run failed and the one that is paused', () => {
    store.jobs = [
      digest,
      { ...digest, id: 'job-2', name: 'Failing', lastStatus: 'failed' },
      { ...digest, id: 'job-3', name: 'Resting', enabled: false, lastStatus: 'failed', activeRunId: 'run-1' },
    ];
    render(<ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} />);
    const row = (name: string) => screen.getByRole('button', { name });
    expect(row('Digest').querySelector('.scheduled-side__failed')).toBeNull();
    expect(row('Digest').hasAttribute('data-paused')).toBe(false);
    expect(row('Digest').querySelector('.area-side__sub')!.textContent).toMatch(/^Every hour/);
    // It says what the failure asks of the user, in the waiting hue; a screen reader also hears why.
    expect(row('Failing').querySelector('.area-side__sub')!.textContent).toMatch(/^Needs you: last run failed · Every hour/);
    expect(row('Failing').querySelector('.scheduled-side__failed')!.firstChild!.textContent).toBe('Needs you');
    expect(row('Failing').querySelector('.scheduled-side__failed')!.hasAttribute('data-needs-you')).toBe(true);
    // Paused replaces the schedule; a run in progress shows in the glyph, not as the last run's word.
    expect(row('Resting').hasAttribute('data-paused')).toBe(true);
    expect(row('Resting').querySelector('.area-side__sub')!.textContent).toMatch(/^Paused/);
    expect(row('Resting').querySelector('.scheduled-side__failed')).toBeNull();
  });

  it('says Needs you in the phone layout too (owner 2026-12-23: the phone follows the desktop)', () => {
    store.jobs = [{ ...digest, id: 'job-2', name: 'Failing', lastStatus: 'failed' }];
    const desktopWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      render(<ScheduledSidebar selectedJobId={null} onSelectJob={() => {}} />);
      const failed = screen.getByRole('button', { name: 'Failing' }).querySelector('.scheduled-side__failed')!;
      expect(screen.getByRole('button', { name: 'Failing' }).querySelector('.area-side__sub')!.textContent).toMatch(/^Needs you: last run failed · Every hour/);
      expect(failed.hasAttribute('data-needs-you')).toBe(true);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth });
    }
  });
});
