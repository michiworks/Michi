import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendApiBase } from '../../config/backendConnections';
import { backendEntityId } from '../../config/backendIdentity';
import { answerDelegationDraft, deleteDelegationPolicy, fetchDelegationPolicy, fetchDelegationUsage, fetchDelegationView, saveDelegationPolicy } from './delegationPolicies';
import { HttpResponseError } from './httpError';

afterEach(() => { vi.unstubAllGlobals(); });

function stubFetch(...answers: Array<[number, unknown]>) {
  const fetch = vi.fn();
  for (const [status, body] of answers) fetch.mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const BODY = { nativeSubagents: 'prompt' as const, profiles: { quick: { runtimeId: 'codex' } }, rules: [{ taskClass: 'simple_research', profile: 'quick', access: 'read' as const }] };

describe('delegation policy API', () => {
  it('keeps writable folders and the worktree base in a saved policy', async () => {
    const policy = { version: 1, scope: 'user', revision: 2, ...BODY,
      rules: [{ ...BODY.rules[0], access: 'scoped_write', writable: ['e2e/specs', 'docs'], worktreeBase: 'head' }] };
    stubFetch([200, { policy }]);
    await expect(fetchDelegationPolicy('local', { scope: 'user', workspaceId: null, nodeId: null })).resolves.toEqual(policy);
  });

  it('fetches usage by server scope id and keeps only seven non-negative integer counts per task class', async () => {
    const connectionId = 'remote-dp';
    const workspace = { scope: 'workspace' as const, workspaceId: backendEntityId(connectionId, 'ws/a'), nodeId: null };
    const counts = [2, 0, 1, 4, 1, 0, 3];
    const byTaskClass = { research: counts, constructor: counts, short: [1], long: [...counts, 0], missing: null,
      negative: [-1, ...counts.slice(1)], decimal: [0.5, ...counts.slice(1)], text: ['2', ...counts.slice(1)] };
    const fetch = stubFetch([200, { version: 1, days: 7, byTaskClass }]);
    const signal = new AbortController().signal;
    await expect(fetchDelegationUsage(connectionId, workspace, signal)).resolves.toEqual({
      days: 7, byTaskClass: { research: counts, constructor: counts },
    });
    expect(fetch).toHaveBeenCalledWith(`${backendApiBase(connectionId)}/delegation-policies-usage/workspace/ws%2Fa`, { signal });
  });

  it('returns null on a 404 and throws on other HTTP errors or malformed usage envelopes', async () => {
    const user = { scope: 'user' as const, workspaceId: null, nodeId: null };
    stubFetch([404, null], [401, { error: 'unauthenticated' }], [200, { version: 2, days: 7, byTaskClass: {} }],
      [200, { version: 1, days: 6, byTaskClass: {} }], [200, { version: 1, days: 7, byTaskClass: [] }]);
    const read = () => fetchDelegationUsage('local', user);
    await expect(read()).resolves.toBeNull();
    await expect(read()).rejects.toMatchObject({ name: 'HttpResponseError', status: 401 });
    await expect(read()).rejects.toThrow('malformed usage');
    await expect(read()).rejects.toThrow('malformed usage');
    await expect(read()).rejects.toThrow('malformed usage');
  });

  it('reads a scope’s view in one request; an older backend’s 404 reads its parts at once, and the route’s own 404s stand', async () => {
    const connectionId = 'remote-dp';
    const chat = { scope: 'chat' as const, workspaceId: backendEntityId(connectionId, 'p-1'), nodeId: backendEntityId(connectionId, 'n-1') };
    const stored = (scope: string) => ({ version: 1, scope, scopeId: 'x', revision: 2, updatedAt: 1, ...BODY });
    const usage = { version: 1, days: 7, byTaskClass: { simple_research: [0, 0, 0, 0, 0, 0, 1] } };
    const read = { saved: null, usage: { days: 7, byTaskClass: usage.byTaskClass },
      inherited: { scope: 'workspace', policy: { version: 1, scope: 'workspace', revision: 2, ...BODY }, usage: { days: 7, byTaskClass: usage.byTaskClass } } };
    const fetch = stubFetch([200, { version: 1, policy: null, usage, inherited: { scope: 'workspace', policy: stored('workspace'), usage } }]);
    await expect(fetchDelegationView(connectionId, chat)).resolves.toEqual(read);
    expect(fetch.mock.calls[0][0]).toBe(`${backendApiBase(connectionId)}/delegation-policies-view/chat/n-1`);

    // An older backend: Express's own 404, then the chat, its workspace and the user, policies and usage together.
    const parts = stubFetch([404, null], [200, { policy: null }], [200, { policy: stored('workspace') }], [200, { policy: stored('user') }],
      [200, usage], [200, usage], [200, usage]);
    await expect(fetchDelegationView(connectionId, chat)).resolves.toEqual(read);
    expect(parts.mock.calls.slice(1).map(([url]) => String(url).slice(backendApiBase(connectionId).length))).toEqual([
      '/delegation-policies/chat/n-1', '/delegation-policies/workspace/p-1', '/delegation-policies/user',
      '/delegation-policies-usage/chat/n-1', '/delegation-policies-usage/workspace/p-1', '/delegation-policies-usage/user',
    ]);

    stubFetch([404, { error: 'custom_agents_disabled' }]);
    await expect(fetchDelegationView(connectionId, chat)).rejects.toMatchObject({ status: 404, message: 'custom_agents_disabled' });
  });

  it('names a remote scope by its server id in the path, reads the policy kept there and deletes it', async () => {
    const connectionId = 'remote-dp';
    const fetch = stubFetch([200, { policy: { version: 1, scope: 'chat', scopeId: 'n-1', revision: 4, updatedAt: 1, ...BODY, limits: { maxTokens: 0 } } }], [204, null],
      [404, { error: 'not_found' }]);
    const chat = { scope: 'chat' as const, workspaceId: backendEntityId(connectionId, 'p-1'), nodeId: backendEntityId(connectionId, 'n-1') };
    await expect(fetchDelegationPolicy(connectionId, chat)).resolves.toEqual({ version: 1, scope: 'chat', revision: 4, ...BODY });
    expect(fetch.mock.calls[0][0]).toBe(`${backendApiBase(connectionId)}/delegation-policies/chat/n-1`);
    await expect(deleteDelegationPolicy(connectionId, chat, 4)).resolves.toEqual({ ok: true, value: null });
    expect(fetch.mock.calls[1][0]).toBe(`${backendApiBase(connectionId)}/delegation-policies/chat/n-1?expectedRevision=4`);
    // Deleted in another window meanwhile: it is gone, as asked.
    await expect(deleteDelegationPolicy(connectionId, chat, 4)).resolves.toEqual({ ok: true, value: null });
  });

  it('turns the backend’s refusals into problems, a changed scope or the answer already given', async () => {
    const user = { scope: 'user' as const, workspaceId: null, nodeId: null };
    const draft = { version: 1, id: 'dp_1', nodeId: 'n-1', scope: 'user', scopeId: 'u', policy: BODY, baseRevision: null, status: 'discarded', createdAt: 1, resolvedAt: 2 };
    stubFetch(
      [400, { error: 'invalid_policy', problems: [{ path: 'profiles.Quick', message: 'Profile name "Quick" is not valid', fix: 'Use lowercase letters' }] }],
      [409, { error: 'policy_changed', current: null }],
      [409, { error: 'draft_not_pending', draft }],
      [400, { error: 'expectedRevision must be a revision' }],
    );
    await expect(saveDelegationPolicy('local', user, BODY, null)).resolves.toEqual({ ok: false, refusal: { problems: ['Profile name "Quick" is not valid. Use lowercase letters'] } });
    await expect(saveDelegationPolicy('local', user, BODY, 1)).resolves.toEqual({ ok: false, refusal: { changed: true } });
    await expect(answerDelegationDraft('local', 'dp_1', 'confirm')).resolves.toEqual({
      ok: false, refusal: { answered: { version: 1, id: 'dp_1', scope: 'user', policy: BODY, baseRevision: null, status: 'discarded', resolvedAt: 2 } },
    });
    const failure = await saveDelegationPolicy('local', user, BODY, 0).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HttpResponseError);
    expect((failure as HttpResponseError).message).toBe('expectedRevision must be a revision');
  });

  it('sends the app’s UI token on every write and on no read; refused, asks the app again and sends once more only with another token', async () => {
    const user = { scope: 'user' as const, workspaceId: null, nodeId: null };
    const policy = { version: 1, scope: 'user', scopeId: 'u', revision: 1, updatedAt: 1, ...BODY };
    const refusal: [number, unknown] = [403, { error: 'ui_token_required', message: 'Only the Michi app can make this change' }];
    const fetch = stubFetch([200, { policy }], [200, { policy }], [204, null],
      [200, { draft: { version: 1, id: 'dp_1', nodeId: 'n-1', scope: 'user', scopeId: 'u', policy: BODY, baseRevision: null, status: 'confirmed', createdAt: 1, resolvedAt: 2 } }],
      refusal, [200, { policy }], refusal);
    const uiToken = vi.fn().mockResolvedValueOnce('token-1').mockResolvedValue('token-2');
    vi.stubGlobal('electron', { uiToken });
    await fetchDelegationPolicy('local', user);
    await saveDelegationPolicy('local', user, BODY, null);
    await deleteDelegationPolicy('local', user, 1);
    await answerDelegationDraft('local', 'dp_1', 'confirm');
    // The backend the kept token was for is gone (the app handed over to its background service and back): the app gives another.
    expect((await saveDelegationPolicy('local', user, BODY, 1)).ok).toBe(true);
    // The app has no other: the backend's refusal stands, for the editor to word.
    await expect(saveDelegationPolicy('local', user, BODY, 1)).resolves.toEqual({ ok: false, refusal: { uiOnly: true } });
    const token = (call: unknown[]) => new Headers((call[1] as RequestInit | undefined)?.headers).get('x-michi-ui-token');
    expect(fetch.mock.calls.map(token)).toEqual([null, 'token-1', 'token-1', 'token-1', 'token-1', 'token-2', 'token-2']);
    expect(uiToken).toHaveBeenCalledTimes(3);
  });
});
