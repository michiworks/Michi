import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { DelegationPolicyBodyV1 } from 'michi-shared';
import { ensureAssistant } from '../src/assistant/store';
import { closeDb, getDb, initDb } from '../src/services/db';
import {
  confirmDelegationDraft,
  deleteDelegationPolicy,
  discardDelegationDraft,
  effectiveDelegationPolicyForChat,
  proposeDelegationPolicy,
  readDelegationDraft,
  readDelegationPolicy,
  writeDelegationPolicy,
} from '../src/services/delegationPolicies';
import { setupDelegationPolicyRoutes } from '../src/routes/delegationPolicies';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR at a temporary directory for this file.

const LOCAL = 'local-user';
const BODY: DelegationPolicyBodyV1 = {
  nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' }],
};
const withGuidance = (guidance: string): DelegationPolicyBodyV1 => ({ ...BODY, guidance });

function seed(): void {
  getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES
      ('ws-a', 'A', NULL, 1, 1), ('ws-b', 'B', NULL, 1, 1), ('ws-cloud', 'C', 'user-c', 1, 1);
    INSERT INTO nodes (id, workspace_id) VALUES ('n-a1', 'ws-a'), ('n-a2', 'ws-a'), ('n-b', 'ws-b'), ('n-cloud', 'ws-cloud');`);
}

before(() => {
  closeDb();
  initDb();
  seed();
});
beforeEach(() => {
  getDb().exec('DELETE FROM delegation_policies; DELETE FROM delegation_policy_drafts;');
  delete process.env.MICHI_CLOUD;
});
after(() => {
  delete process.env.MICHI_CLOUD;
  closeDb();
});

describe('delegation policy storage', () => {

  test('the tables refuse a scope without its target, a second policy per target and json that is not version 1', () => {
    const insert = (scope: string, workspaceId: string | null, nodeId: string | null, json = '{"version":1}') => getDb()
      .prepare('INSERT INTO delegation_policies (id, owner_user_id, scope, workspace_id, node_id, json, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1)')
      .run(`p-${Math.random()}`, LOCAL, scope, workspaceId, nodeId, json);
    insert('user', null, null);
    assert.throws(() => insert('user', null, null), /UNIQUE/);
    assert.throws(() => insert('user', 'ws-a', null), /CHECK/);
    assert.throws(() => insert('workspace', null, null), /CHECK/);
    assert.throws(() => insert('chat', 'ws-a', 'n-a1'), /CHECK/);
    assert.throws(() => insert('chat', null, 'n-a1', '{"version":2}'), /CHECK/);
    insert('chat', null, 'n-a1');
    assert.throws(() => getDb().prepare(`INSERT INTO delegation_policy_drafts (id, owner_user_id, node_id, workspace_id, scope, json, status, created_at, resolved_at)
      VALUES ('d', ?, 'n-a1', 'ws-a', 'chat', '{"version":1}', 'confirmed', 1, NULL)`).run(LOCAL), /CHECK/);
  });

  test('a chat follows its own policy, else its workspace\'s, else the user\'s', () => {
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1'), null);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'user' }, withGuidance('user'), null, 10).ok, true);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, withGuidance('workspace'), null, 11).ok, true);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, withGuidance('chat'), null, 12).ok, true);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1')?.guidance, 'chat');
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a2')?.guidance, 'workspace');
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-b')?.guidance, 'user');
    assert.deepEqual(readDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }), {
      version: 1, scope: 'chat', scopeId: 'n-a1', ...withGuidance('chat'), revision: 1, updatedAt: 12,
    });
  });

  test('the assistant\'s conversations follow no policy, nor propose one', () => {
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null).ok, true);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, ensureAssistant().nodeId), null);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1')?.scope, 'user');
    const proposed = proposeDelegationPolicy(LOCAL, ensureAssistant().nodeId, 'user', BODY);
    assert.equal(proposed.ok === false && proposed.code, 'assistant_chat');
  });

  test('a write names the revision it replaces; invalid bodies are refused with their problems', () => {
    const target = { scope: 'workspace' as const, workspaceId: 'ws-a' };
    assert.equal(writeDelegationPolicy(LOCAL, target, BODY, null).ok, true);
    const stale = writeDelegationPolicy(LOCAL, target, withGuidance('again'), null);
    assert.equal(stale.ok === false && stale.code, 'policy_changed');
    const second = writeDelegationPolicy(LOCAL, target, withGuidance('second'), 1);
    assert.equal(second.ok && second.policy.revision, 2);
    assert.equal(deleteDelegationPolicy(LOCAL, target, 1).ok, false);
    assert.equal(deleteDelegationPolicy(LOCAL, target, 2).ok, true);
    const invalid = writeDelegationPolicy(LOCAL, target, { ...BODY, rules: [] }, null);
    assert.deepEqual(invalid.ok === false && invalid.code === 'invalid_policy' && invalid.problems.map((problem) => problem.path), ['rules']);
  });

  test('an owner reads and writes only its own workspaces and chats', () => {
    process.env.MICHI_CLOUD = '1';
    assert.equal(writeDelegationPolicy('user-c', { scope: 'chat', nodeId: 'n-cloud' }, BODY, null).ok, true);
    assert.equal(writeDelegationPolicy('user-c', { scope: 'user' }, withGuidance('c'), null).ok, true);
    const other = writeDelegationPolicy('user-d', { scope: 'chat', nodeId: 'n-cloud' }, BODY, null);
    assert.equal(other.ok === false && other.code, 'not_found');
    assert.equal(readDelegationPolicy('user-d', { scope: 'workspace', workspaceId: 'ws-cloud' }), undefined);
    assert.equal(readDelegationPolicy('user-d', { scope: 'user' }), null);
    assert.equal(effectiveDelegationPolicyForChat('user-d', 'n-cloud'), null);
    assert.equal(effectiveDelegationPolicyForChat('user-c', 'n-cloud')?.scope, 'chat');
  });

  test('a proposal stores a draft and no policy; only the confirm applies it', () => {
    const proposed = proposeDelegationPolicy(LOCAL, 'n-a1', 'workspace', BODY, 20);
    assert.ok(proposed.ok);
    assert.deepEqual({ ...proposed.result, draftId: 'x' }, {
      version: 1, status: 'delegation_policy_proposed', draftId: 'x', scope: 'workspace', scopeId: 'ws-a', policy: BODY, current: null,
    });
    assert.equal(readDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }), null);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1'), null);
    const confirmed = confirmDelegationDraft(LOCAL, proposed.result.draftId, 21);
    assert.ok(confirmed.ok);
    assert.equal(confirmed.draft.status, 'confirmed');
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a2')?.revision, 1);
    const again = confirmDelegationDraft(LOCAL, proposed.result.draftId);
    assert.equal(again.ok === false && again.code, 'draft_not_pending');
  });

  test('a newer proposal supersedes the chat\'s pending one; a draft whose scope changed since is not confirmed', () => {
    const first = proposeDelegationPolicy(LOCAL, 'n-a1', 'chat', BODY);
    const second = proposeDelegationPolicy(LOCAL, 'n-a1', 'chat', withGuidance('newer'));
    assert.ok(first.ok && second.ok);
    assert.equal(readDelegationDraft(LOCAL, first.result.draftId)?.draft.status, 'superseded');
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, withGuidance('edited in Settings'), null).ok, true);
    const changed = confirmDelegationDraft(LOCAL, second.result.draftId);
    assert.equal(changed.ok === false && changed.code === 'policy_changed' && changed.current?.guidance, 'edited in Settings');
    assert.equal(discardDelegationDraft(LOCAL, second.result.draftId).ok, true);
  });

  test('another owner can neither read nor confirm a draft', () => {
    process.env.MICHI_CLOUD = '1';
    const proposed = proposeDelegationPolicy('user-c', 'n-cloud', 'user', BODY);
    assert.ok(proposed.ok);
    assert.equal(readDelegationDraft('user-d', proposed.result.draftId), null);
    const refused = confirmDelegationDraft('user-d', proposed.result.draftId);
    assert.equal(refused.ok === false && refused.code, 'not_found');
    const elsewhere = proposeDelegationPolicy('user-d', 'n-cloud', 'user', BODY);
    assert.equal(elsewhere.ok === false && elsewhere.code, 'not_found');
  });
});

describe('delegation policy routes', () => {
  let server: Server | null = null;
  let base = '';
  let enabled = true;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', setupDelegationPolicyRoutes({ isEnabled: () => enabled }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterEach(() => { enabled = true; });
  after(async () => {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };

  test('answer 404 while Agent Runs are off', async () => {
    enabled = false;
    assert.deepEqual(await call('GET', '/delegation-policies/user'), { status: 404, body: { error: 'custom_agents_disabled' } });
  });

  test('a workspace policy is written, read, refused when stale or invalid, and deleted', async () => {
    assert.deepEqual(await call('GET', '/delegation-policies/workspace/ws-a'), { status: 200, body: { policy: null } });
    const created = await call('PUT', '/delegation-policies/workspace/ws-a', { policy: BODY, expectedRevision: null });
    assert.equal(created.status, 200);
    assert.equal(created.body.policy.revision, 1);
    const stale = await call('PUT', '/delegation-policies/workspace/ws-a', { policy: BODY, expectedRevision: null });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.current.revision, 1);
    const invalid = await call('PUT', '/delegation-policies/workspace/ws-a', { policy: { ...BODY, profiles: {} }, expectedRevision: 1 });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'invalid_policy');
    assert.equal((await call('GET', '/delegation-policies/effective?nodeId=n-a2')).body.policy.scope, 'workspace');
    assert.equal((await call('GET', '/delegation-policies/workspace/ws-missing')).status, 404);
    assert.equal((await call('DELETE', '/delegation-policies/workspace/ws-a?expectedRevision=1')).status, 204);
  });

  test('a draft card is read, confirmed once, and then refused', async () => {
    const proposed = proposeDelegationPolicy(LOCAL, 'n-b', 'chat', BODY);
    assert.ok(proposed.ok);
    const read = await call('GET', `/delegation-policy-drafts/${proposed.result.draftId}`);
    assert.equal(read.body.draft.status, 'pending');
    assert.equal(read.body.current, null);
    const confirmed = await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.policy.scopeId, 'n-b');
    const discarded = await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/discard`);
    assert.equal(discarded.status, 409);
    assert.equal(discarded.body.error, 'draft_not_pending');
  });
});
