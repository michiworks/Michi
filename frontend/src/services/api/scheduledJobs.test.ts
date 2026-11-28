import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendApiBase, setActiveBackendConnectionId } from '../../config/backendConnections';
import { confirmScheduledExecutionStopped, createScheduledJob, listScheduledJobs, runScheduledJobNow } from './scheduledJobs';

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

afterEach(() => { vi.unstubAllGlobals(); setActiveBackendConnectionId(undefined); });

describe('scheduled execution recovery API', () => {
  it('confirms a stopped execution on the local backend while a remote workspace is active', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ released: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    setActiveBackendConnectionId('remote-active');
    await expect(confirmScheduledExecutionStopped('run/old')).resolves.toEqual({ released: true });
    expect(fetch).toHaveBeenCalledWith(`${backendApiBase()}/scheduled-jobs/executions/run%2Fold/confirm-stopped`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ executionStopped: true }),
    });
  });

  it('retains the server conflict explanation for an execution whose old process is still running', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Stop the previous Michi process and its agent before confirming.' }), { status: 409 })));
    await expect(confirmScheduledExecutionStopped('run')).rejects.toThrow('Stop the previous Michi process and its agent before confirming.');
  });

  it('scopes a remote machine’s ids and acts on a job on the machine that owns it', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({
        jobs: [{ id: 'job-r', workspaceId: 'ws-r', activeRunId: 'run-r', persistentNodeId: null }],
        scheduler: { active: true, serviceMode: false, timezone: 'UTC', blockedExecutions: [{ runId: 'run-old', jobId: 'job-r', workspaceId: 'ws-r', reason: 'stuck', since: 1 }] },
      }))
      .mockResolvedValueOnce(reply({ id: 'run-2', jobId: 'job-r', workspaceId: 'ws-r', nodeId: 'n-r', treeId: 't-r' }));
    vi.stubGlobal('fetch', fetch);
    const { jobs, scheduler } = await listScheduledJobs('devbox');
    expect(fetch.mock.calls[0][0]).toBe(`${backendApiBase('devbox')}/scheduled-jobs`);
    expect(jobs[0]).toMatchObject({ id: 'remote:devbox:job-r', workspaceId: 'remote:devbox:ws-r', activeRunId: 'remote:devbox:run-r', persistentNodeId: null });
    expect(scheduler.blockedExecutions?.[0]).toMatchObject({ runId: 'remote:devbox:run-old', jobId: 'remote:devbox:job-r', workspaceId: 'remote:devbox:ws-r' });

    const run = await runScheduledJobNow(jobs[0].id);
    expect(fetch.mock.calls[1][0]).toBe(`${backendApiBase('devbox')}/scheduled-jobs/job-r/run`);
    expect(run).toMatchObject({ id: 'remote:devbox:run-2', jobId: 'remote:devbox:job-r', nodeId: 'remote:devbox:n-r', treeId: 'remote:devbox:t-r' });
  });

  it('creates a job on the machine holding its workspace, which reads its own workspace id', async () => {
    const fetch = vi.fn().mockResolvedValue(reply({ id: 'job-new', workspaceId: 'ws-r', activeRunId: null, persistentNodeId: null }));
    vi.stubGlobal('fetch', fetch);
    const created = await createScheduledJob({ workspaceId: 'remote:devbox:ws-r', name: 'Nightly', prompt: 'Build', schedule: { kind: 'every', everySeconds: 3600 } } as never);
    expect(fetch.mock.calls[0][0]).toBe(`${backendApiBase('devbox')}/scheduled-jobs`);
    expect(JSON.parse(fetch.mock.calls[0][1].body).workspaceId).toBe('ws-r');
    expect(created).toMatchObject({ id: 'remote:devbox:job-new', workspaceId: 'remote:devbox:ws-r' });
  });
});
