import { describe, expect, it } from 'vitest';
import { isPaneItem } from './paneItems';

describe('Agent Run pane items', () => {
  it('drops an Agent Run pane an earlier version stored: a Run shows as its conversation\'s subagent now', () => {
    const stored = {
      id: 'pane:agent-run:backend-a:run-1',
      kind: 'agent-run',
      projectId: 'workspace-1',
      treeId: null,
      title: '',
      createdAt: 1,
      backendConnectionId: 'backend-a',
      runId: 'run-1',
    };
    expect(isPaneItem(stored)).toBe(false);
  });
});
