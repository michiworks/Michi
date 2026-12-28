import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDEMPOTENCY_KEY_HEADER } from 'michi-shared';
import { AgentRunActionApiError, getAgentRunChanges, openAgentRunAsChat } from './agentRunActions';

afterEach(() => { vi.unstubAllGlobals(); });

const identity = { backendConnectionId: 'local', id: 'run-1' };

function answer(status: number, body: unknown) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function sent(fetch: ReturnType<typeof answer>) {
  const [url, init] = fetch.mock.calls[0];
  return { path: String(url).replace(/^.*(\/agent-runs)/, '$1'), method: init?.method, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) };
}

describe('Agent Run action API', () => {
  it('opens a Run as a chat with the workspace and one operation key', async () => {
    const reply = { version: 1, runId: 'run-1', workspaceId: 'ws', nodeId: 'node-9', treeId: 'tree-1', parentNodeId: 'node-1', created: true };
    const fetch = answer(200, reply);
    await expect(openAgentRunAsChat(identity, 'ws', 'op-1')).resolves.toEqual(reply);
    const request = sent(fetch);
    expect(request).toMatchObject({ path: '/agent-runs/run-1/open-as-chat', method: 'POST', body: { version: 1, workspaceId: 'ws' } });
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toBe('op-1');
  });

  it('names a remote Run\'s chat as this window does, and sends the backend its own workspace id', async () => {
    // useOpenRunAsChat shows the chat by these ids as they are (backendFetch maps both ways).
    const fetch = answer(201, { version: 1, runId: 'run-1', workspaceId: 'ws', nodeId: 'node-9', treeId: 'tree-1', parentNodeId: 'node-1', created: true });
    await expect(openAgentRunAsChat({ backendConnectionId: 'devbox', id: 'run-1' }, 'remote:devbox:ws', 'op-1')).resolves.toEqual({
      version: 1, runId: 'run-1', workspaceId: 'remote:devbox:ws', nodeId: 'remote:devbox:node-9', treeId: 'remote:devbox:tree-1',
      parentNodeId: 'remote:devbox:node-1', created: true,
    });
    expect(String(fetch.mock.calls[0][0])).toContain('/backend-connections/devbox/proxy/agent-runs/run-1/open-as-chat');
    expect(sent(fetch).body).toEqual({ version: 1, workspaceId: 'ws' });
  });

  it('refuses a reply that names no chat', async () => {
    answer(200, { version: 1, runId: 'run-1' });
    await expect(openAgentRunAsChat(identity, 'ws', 'op-1')).rejects.toThrow('malformed response');
  });

  it('shows the reason the backend gave, with its code', async () => {
    answer(409, { error: 'conflict', message: 'operation op-1 was reused with a different payload' });
    const error = await openAgentRunAsChat(identity, 'ws', 'op-1').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AgentRunActionApiError);
    expect(error).toMatchObject({ code: 'conflict', message: 'operation op-1 was reused with a different payload' });
  });

  it('shows the reason an older backend sent as its error text', async () => {
    answer(400, { error: 'workspaceId is required' });
    await expect(openAgentRunAsChat(identity, 'ws', 'op-1')).rejects.toMatchObject({ code: 'request_failed', message: 'workspaceId is required' });
  });

  it('falls back to the status when the body has no reason', async () => {
    answer(502, 'bad gateway');
    await expect(openAgentRunAsChat(identity, 'ws', 'op-1')).rejects.toMatchObject({ code: 'request_failed', message: 'openAgentRunAsChat failed: 502' });
  });

  it('reads a Run’s changes and what became of them', async () => {
    const fetch = answer(200, { version: 1, runId: 'run-1', status: 'conflict', files: [{ path: 'a.ts', added: 2, removed: 1 }], conflicts: ['a.ts'] });
    await expect(getAgentRunChanges(identity, 'ws')).resolves.toMatchObject({ status: 'conflict', files: [{ path: 'a.ts', added: 2, removed: 1 }], conflicts: ['a.ts'] });
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/agent-runs\/run-1\/changes\?workspaceId=ws$/);
  });
});
