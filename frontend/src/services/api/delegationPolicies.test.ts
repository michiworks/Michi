import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendApiBase } from '../../config/backendConnections';
import { backendEntityId } from '../../config/backendIdentity';
import { answerDelegationDraft, deleteDelegationPolicy, fetchDelegationPolicy, saveDelegationPolicy } from './delegationPolicies';
import { HttpResponseError } from './httpError';

afterEach(() => { vi.unstubAllGlobals(); });

function stubFetch(...answers: Array<[number, unknown]>) {
  const fetch = vi.fn();
  for (const [status, body] of answers) fetch.mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const BODY = { nativeSubagents: 'prompt' as const, profiles: { quick: { runtimeId: 'codex' } }, rules: [{ taskClass: 'simple_research', profile: 'quick', access: 'read_only' as const }] };

describe('delegation policy API', () => {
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
      ok: false, refusal: { answered: { version: 1, id: 'dp_1', scope: 'user', policy: BODY, baseRevision: null, status: 'discarded' } },
    });
    const failure = await saveDelegationPolicy('local', user, BODY, 0).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HttpResponseError);
    expect((failure as HttpResponseError).message).toBe('expectedRevision must be a revision');
  });
});
