import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn<(url: string) => Promise<Response>>());
vi.mock('./backendRequest', () => ({ backendFetch: (url: string) => fetchMock(url) }));

import { listWorkflowTemplates } from './workflowScripts';

const SHA = 'a'.repeat(64);
const answer = (templates: unknown[]) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ templates }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => fetchMock.mockReset());

describe('listWorkflowTemplates', () => {
  it('keeps the shape the backend lists, and drops what is malformed', async () => {
    answer([{
      name: 'review-loop', source: 'builtin', relPath: 'review-loop.js', sha256: SHA, bytes: 10, trusted: false,
      shape: {
        phases: [{ title: 'Draft', detail: 'Drafts it', agents: ['author'] }, { title: 'Decide' }, { agents: ['x'] }],
        roles: { author: { runtime: 'claude', writes: true, model: 'ignored' }, reviewer: { writes: 'yes' } },
        uses: ['loop', 'gate', 'teleport'],
        limits: { tokens: 3_000_000, wallMin: -1, agents: 20 },
        args: ['task', 3],
      },
    }, {
      name: 'fanout-review', source: 'builtin', relPath: 'fanout-review.js', sha256: SHA, bytes: 10, trusted: false,
      shape: { roles: {} },
    }]);
    const [loop, fanout] = (await listWorkflowTemplates('local', null))!;
    expect(loop.shape).toEqual({
      phases: [{ title: 'Draft', detail: 'Drafts it', agents: ['author'] }, { title: 'Decide', agents: [] }],
      roles: { author: { runtime: 'claude', writes: true }, reviewer: {} },
      uses: ['loop', 'gate'],
      limits: { tokens: 3_000_000, agents: 20 },
      args: ['task'],
    });
    // A shape without steps is left out, not drawn wrong.
    expect(fanout.shape).toBeUndefined();
  });
});
