import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PageMaintenanceState } from '../../../state/pages/usePageMaintenance';
import { MaintenanceInstructions } from './MaintenanceInstructions';

it('saves the workspace instructions only when they changed', () => {
  const maintenance: PageMaintenanceState = {
    value: {
      config: { workspaceId: 'w1', ownerUserId: 'u1', jobId: 'j1', enabled: true, paused: false, revision: 2, completionCursor: 0,
        runtimeId: null, providerId: null, modelId: null, reasoning: null, updatedAt: 1 },
      status: null, backlog: { plans: [], pendingSources: 0, attentionSources: 0 }, job: null, scheduler: 'available',
      excludedSpaceIds: [], instructions: { text: 'Keep it short.', revision: 1, updatedAt: 1 },
    },
    loading: false, busy: false, error: null, refresh: vi.fn(),
    update: vi.fn(async () => undefined), setSpaceExcluded: vi.fn(async () => undefined), runNow: vi.fn(async () => undefined),
    reconsider: vi.fn(async () => undefined), catchUp: vi.fn(async () => ({ requestId: 'r', after: 0, through: 0, queued: true as const })),
    saveInstructions: vi.fn(async () => undefined),
  };
  render(<MaintenanceInstructions maintenance={maintenance} />);
  const save = screen.getByRole('button', { name: 'Save instructions' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Instructions for this workspace'), { target: { value: 'Every task names its owner.' } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  expect(maintenance.saveInstructions).toHaveBeenCalledWith('Every task names its owner.');
});
