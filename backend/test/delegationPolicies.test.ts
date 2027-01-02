import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { AgentRunDelegationV1, DelegationPolicyBodyV1 } from 'michi-shared';
import { ensureAssistant } from '../src/assistant/store';
import { closeDb, getDb, initDb } from '../src/services/db';
import {
  confirmDelegationDraft,
  deleteDelegationPolicy,
  discardDelegationDraft,
  effectiveDelegationPolicyForChat,
  effectiveDelegationPolicyForWorkspace,
  proposeDelegationPolicy,
  readDelegationDraft,
  readDelegationPolicy,
  writeDelegationPolicy,
} from '../src/services/delegationPolicies';
import { setupDelegationPolicyRoutes } from '../src/routes/delegationPolicies';
import { offerUiTokenToParent } from '../src/services/uiToken';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR at a temporary directory for this file.

const LOCAL = 'local-user';
const BODY: DelegationPolicyBodyV1 = {
  nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read' }],
};
const CHANGE = { upsert: { ...BODY.rules[0], profile: BODY.profiles['codex-quick'] } };
const DRAFT_BODY = { ...BODY, nativeSubagents: 'prompt', profiles: { 'codex-openai-gpt-6-1-sol': BODY.profiles['codex-quick'] }, rules: [{ ...BODY.rules[0], profile: 'codex-openai-gpt-6-1-sol' }] };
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

  test('a new conversation follows its workspace then user policy, ignoring chat overrides and respecting disabled scopes', () => {
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-a'), null);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'user' }, withGuidance('user'), null).ok, true);
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-a')?.guidance, 'user');
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'missing'), null);
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, ensureAssistant().workspaceId), null);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, withGuidance('workspace'), null).ok, true);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, withGuidance('chat'), null).ok, true);
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-a')?.guidance, 'workspace');
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-b')?.guidance, 'user');
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, { ...BODY, enabled: false }, 1).ok, true);
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-a'), null);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'user' }, { ...BODY, enabled: false }, 1).ok, true);
    assert.equal(effectiveDelegationPolicyForWorkspace(LOCAL, 'ws-b'), null);
  });

  test('a policy turned off keeps its routes and applies as none, even over its workspace\'s', () => {
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, withGuidance('workspace'), null, 11).ok, true);
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, { ...withGuidance('chat'), enabled: false }, null, 12).ok, true);
    assert.equal(readDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' })?.enabled, false);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1'), null);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a2')?.guidance, 'workspace');
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, withGuidance('chat'), 1, 13).ok, true);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1')?.guidance, 'chat');
  });

  test('the assistant\'s conversations follow no policy, nor propose one', () => {
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null).ok, true);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, ensureAssistant().nodeId), null);
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a1')?.scope, 'user');
    const proposed = proposeDelegationPolicy(LOCAL, ensureAssistant().nodeId, 'user', CHANGE);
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
    assert.equal(effectiveDelegationPolicyForWorkspace('user-d', 'ws-cloud'), null);
    assert.equal(effectiveDelegationPolicyForWorkspace('user-c', 'ws-cloud')?.guidance, 'c');
  });

  test('a proposal stores a draft and no policy; only the confirm applies it', () => {
    const proposed = proposeDelegationPolicy(LOCAL, 'n-a1', 'workspace', CHANGE, 20);
    assert.ok(proposed.ok);
    assert.deepEqual({ ...proposed.result, draftId: 'x' }, {
      version: 1, status: 'delegation_policy_proposed', draftId: 'x', scope: 'workspace', scopeId: 'ws-a', policy: DRAFT_BODY, current: null, inherited: null, hiddenRules: [],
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

  test('one-rule patches preserve the target body and reuse identical inline profiles', () => {
    const body = { ...BODY, enabled: false, guidance: 'keep', limits: { maxAttempts: 2 },
      profiles: { ...BODY.profiles, unused: { runtimeId: 'claude' } },
      rules: [...BODY.rules, { taskClass: 'design', profile: 'codex-quick', access: 'read' as const }] };
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'user' }, body, null).ok);
    const patched = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { upsert: { ...BODY.rules[0], profile: BODY.profiles['codex-quick'], access: 'folder' } });
    assert.ok(patched.ok);
    assert.deepEqual(patched.result.policy, { ...body, rules: [{ ...BODY.rules[0], access: 'folder' }, body.rules[1]] });
    const removed = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { remove: 'design' });
    assert.ok(removed.ok);
    assert.deepEqual(removed.result.policy, { ...body, rules: [BODY.rules[0]] });
  });

  test('patches add unique profiles and rules, refuse removing the last, and reject non-rule changes', () => {
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null).ok);
    const added = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { upsert: { taskClass: 'review', profile: { runtimeId: 'codex', modelId: 'new/model' }, access: 'read' } });
    assert.ok(added.ok);
    assert.equal(added.result.policy.rules[1].profile, 'codex-new-model');
    assert.deepEqual(added.result.policy.profiles['codex-new-model'], { runtimeId: 'codex', modelId: 'new/model' });
    assert.deepEqual(added.result.policy.rules[0], BODY.rules[0]);
    const existing = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { upsert: { ...BODY.rules[0], profile: 'codex-quick', access: 'folder' } });
    assert.ok(existing.ok);
    assert.equal(existing.result.policy.rules[0].access, 'folder');
    assert.deepEqual(existing.result.policy.profiles, BODY.profiles);
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'user' }, { ...BODY,
      profiles: { ...BODY.profiles, 'codex-new-model': { runtimeId: 'claude', modelId: 'different' } } }, 1).ok);
    const collision = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { upsert: { taskClass: 'review', profile: { runtimeId: 'codex', modelId: 'new/model' }, access: 'read' } });
    assert.ok(collision.ok);
    assert.equal(collision.result.policy.rules[1].profile, 'codex-new-model-2');
    const last = proposeDelegationPolicy(LOCAL, 'n-a1', 'user', { remove: 'simple_research' });
    assert.ok(!last.ok && last.code === 'invalid_policy');
    assert.match(last.problems[0].fix, /delete the policy in Settings › Agents/);
    for (const change of [{ ...CHANGE, remove: 'simple_research' }, { ...CHANGE, limits: {} }, { upsert: { ...CHANGE.upsert, profile: { runtimeId: 'codex' } } }]) {
      assert.equal(proposeDelegationPolicy(LOCAL, 'n-a1', 'user', change).ok, false);
    }
  });

  test('default scope follows the effective layer; a narrower draft reports hidden inherited rules', () => {
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null).ok);
    const inherited = readDelegationPolicy(LOCAL, { scope: 'user' });
    const defaulted = proposeDelegationPolicy(LOCAL, 'n-a1', undefined, CHANGE);
    assert.ok(defaulted.ok);
    assert.equal(defaulted.result.scope, 'user');
    assert.equal(defaulted.result.inherited, null);
    for (const scope of ['workspace', 'chat'] as const) {
      const proposed = proposeDelegationPolicy(LOCAL, 'n-a1', scope, { upsert: { ...CHANGE.upsert, taskClass: 'review' } });
      assert.ok(proposed.ok);
      assert.deepEqual(proposed.result.inherited, { scope: 'user', policy: inherited });
      assert.deepEqual(proposed.result.hiddenRules, ['simple_research']);
      assert.deepEqual(readDelegationDraft(LOCAL, proposed.result.draftId)?.inherited, proposed.result.inherited);
    }
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, BODY, null).ok);
    const own = proposeDelegationPolicy(LOCAL, 'n-a1', 'workspace', CHANGE);
    assert.ok(own.ok);
    assert.equal(own.result.inherited, null);
    const chat = proposeDelegationPolicy(LOCAL, 'n-a1', 'chat', CHANGE);
    assert.ok(chat.ok);
    assert.equal(chat.result.inherited?.scope, 'workspace');
  });

  test('a newer proposal supersedes the chat\'s pending one; a draft whose scope changed since is not confirmed', () => {
    const first = proposeDelegationPolicy(LOCAL, 'n-a1', 'chat', CHANGE);
    const second = proposeDelegationPolicy(LOCAL, 'n-a1', 'chat', CHANGE);
    assert.ok(first.ok && second.ok);
    assert.equal(readDelegationDraft(LOCAL, first.result.draftId)?.draft.status, 'superseded');
    assert.equal(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, withGuidance('edited in Settings'), null).ok, true);
    const changed = confirmDelegationDraft(LOCAL, second.result.draftId);
    assert.equal(changed.ok === false && changed.code === 'policy_changed' && changed.current?.guidance, 'edited in Settings');
    assert.equal(discardDelegationDraft(LOCAL, second.result.draftId).ok, true);
  });

  test('a patch based on an existing revision cannot overwrite a later Settings edit', () => {
    const target = { scope: 'workspace' as const, workspaceId: 'ws-a' };
    assert.ok(writeDelegationPolicy(LOCAL, target, BODY, null).ok);
    const proposed = proposeDelegationPolicy(LOCAL, 'n-a1', 'workspace', CHANGE);
    assert.ok(proposed.ok);
    assert.equal(readDelegationDraft(LOCAL, proposed.result.draftId)?.draft.baseRevision, 1);
    assert.ok(writeDelegationPolicy(LOCAL, target, withGuidance('later'), 1).ok);
    const confirmed = confirmDelegationDraft(LOCAL, proposed.result.draftId);
    assert.ok(!confirmed.ok && confirmed.code === 'policy_changed');
    assert.equal(readDelegationDraft(LOCAL, proposed.result.draftId)?.draft.status, 'pending');
  });

  test('another owner can neither read nor confirm a draft', () => {
    process.env.MICHI_CLOUD = '1';
    const proposed = proposeDelegationPolicy('user-c', 'n-cloud', 'user', CHANGE);
    assert.ok(proposed.ok);
    assert.equal(readDelegationDraft('user-d', proposed.result.draftId), null);
    const refused = confirmDelegationDraft('user-d', proposed.result.draftId);
    assert.equal(refused.ok === false && refused.code, 'not_found');
    const elsewhere = proposeDelegationPolicy('user-d', 'n-cloud', 'user', CHANGE);
    assert.equal(elsewhere.ok === false && elsewhere.code, 'not_found');
  });
});

describe('delegation policy routes', () => {
  let server: Server | null = null;
  let base = '';
  let enabled = true;
  let uiOnly = false;
  let uiToken = '';

  // This file's backend is one no app forked until the test that offers the token (as the app's fork would) runs.
  before(async () => {
    const app = express();
    app.use(express.json());
    // Stand-ins for what server.ts's own middleware sets: the remote-access bearer check and a session.
    app.use((req, res, next) => {
      if (req.headers['x-test-bearer'] === 'ok') res.locals.remoteAccessAuthenticated = true;
      if (req.headers['x-test-session'] === 'ok') req.authUser = { id: 'user-s', email: 's@example.com' };
      if (process.env.MICHI_CLOUD === '1') req.user = req.authUser;
      next();
    });
    app.use('/api', setupDelegationPolicyRoutes({ isEnabled: () => enabled, uiOnlyWrites: () => uiOnly }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterEach(() => {
    enabled = true; uiOnly = false;
    delete process.env.MICHI_REMOTE_ACCESS;
  });
  after(async () => {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };

  test('answer 404 while Agent Runs are off', async () => {
    enabled = false;
    assert.deepEqual(await call('GET', '/delegation-policies-view/user'), { status: 404, body: { error: 'custom_agents_disabled' } });
    assert.deepEqual(await call('GET', '/delegation-policies/user'), { status: 404, body: { error: 'custom_agents_disabled' } });
    assert.deepEqual(await call('GET', '/delegation-policies-usage/user'), { status: 404, body: { error: 'custom_agents_disabled' } });
  });

  test('usage applies the policy GET scope, target ownership and authentication checks', async () => {
    const missing = { status: 404, body: { error: 'not_found' } };
    for (const path of ['unknown', 'chat', 'workspace', 'user/extra', 'workspace/ws-missing', 'chat/n-missing']) {
      assert.deepEqual(await call('GET', `/delegation-policies-usage/${path}`), missing, path);
    }
    process.env.MICHI_CLOUD = '1';
    assert.deepEqual(await call('GET', '/delegation-policies-usage/user'), { status: 401, body: { error: 'unauthenticated' } });
    for (const path of ['workspace/ws-cloud', 'chat/n-cloud']) {
      assert.deepEqual(await call('GET', `/delegation-policies-usage/${path}`, undefined, { 'x-test-session': 'ok' }), missing);
    }
  });

  test('usage counts only matching recorded delegations in seven half-open 24-hour buckets', async (t) => {
    const day = 86_400_000;
    const now = Date.UTC(2026, 0, 10, 15, 24);
    t.mock.method(Date, 'now', () => now);
    const start = now - 7 * day;
    const insert = getDb().prepare(`INSERT INTO agent_runs
      (id, owner_user_id, workspace_id, effective_definition, invocation_mode, completion_mode,
       task, context_manifest, execution_environment, created_at, updated_at, delegation)
      VALUES (lower(hex(randomblob(16))), ?, 'ws-a', '{"version":1}', 'delegated', 'detach',
              'task', '{"version":1}', '{"version":1}', ?, ?, ?)`);
    const seedRun = (createdAt: number, scope: AgentRunDelegationV1['scope'], scopeId: string, taskClass: string | null, owner = LOCAL) => {
      const delegation: AgentRunDelegationV1 = { version: 1, scope, scopeId, taskClass, revision: 1,
        profileName: 'quick', profile: { runtimeId: 'codex' }, access: 'read' };
      insert.run(owner, createdAt, now, JSON.stringify(delegation));
    };
    seedRun(start - 1, 'user', LOCAL, 'expired');
    seedRun(start, 'user', LOCAL, 'research');
    seedRun(start + day - 1, 'user', LOCAL, 'research');
    seedRun(start + day, 'user', LOCAL, 'research');
    seedRun(now - day, 'user', LOCAL, 'research');
    seedRun(now - 1, 'user', LOCAL, 'constructor');
    seedRun(now, 'user', LOCAL, 'future');
    seedRun(now - 1, 'user', LOCAL, null);
    seedRun(now - 1, 'user', LOCAL, 'other_owner', 'user-c');
    seedRun(now - 1, 'user', 'user-c', 'other_scope_id');

    // A workspace and a node can share an id. Both the recorded scope and its id must match.
    getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES ('ws-a', 'ws-a')").run();
    seedRun(start + 2 * day, 'workspace', 'ws-a', 'review');
    seedRun(start + 3 * day, 'chat', 'ws-a', 'review');
    seedRun(start + 4 * day, 'chat', 'n-a1', 'design');

    const usage = (byTaskClass: Record<string, number[]>) => ({ status: 200, body: { version: 1, days: 7, byTaskClass } });
    assert.deepEqual(await call('GET', '/delegation-policies-usage/user'), usage({
      research: [2, 1, 0, 0, 0, 0, 1], constructor: [0, 0, 0, 0, 0, 0, 1],
    }));
    assert.deepEqual(await call('GET', '/delegation-policies-usage/workspace/ws-a'), usage({ review: [0, 0, 1, 0, 0, 0, 0] }));
    assert.deepEqual(await call('GET', '/delegation-policies-usage/chat/ws-a'), usage({ review: [0, 0, 0, 1, 0, 0, 0] }));
    assert.deepEqual(await call('GET', '/delegation-policies-usage/chat/n-a1'), usage({ design: [0, 0, 0, 0, 1, 0, 0] }));
    assert.deepEqual(await call('GET', '/delegation-policies-usage/workspace/ws-b'), usage({}));
  });

  test('the view reads a scope with its usage and, while it has no policy, the nearest one it follows', async () => {
    const none = { version: 1, days: 7, byTaskClass: {} };
    const json = (value: unknown) => JSON.parse(JSON.stringify(value));
    assert.deepEqual(await call('GET', '/delegation-policies-view/chat/n-a1'), { status: 200, body: { version: 1, policy: null, usage: none, inherited: null } });
    const user = writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null);
    const workspace = writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, withGuidance('Here'), null);
    assert.ok(user.ok && workspace.ok);
    assert.deepEqual((await call('GET', '/delegation-policies-view/chat/n-a1')).body.inherited, { scope: 'workspace', policy: json(workspace.policy), usage: none });
    assert.deepEqual((await call('GET', '/delegation-policies-view/chat/n-b')).body.inherited, { scope: 'user', policy: json(user.policy), usage: none });
    assert.equal((await call('GET', '/delegation-policies-view/user')).body.inherited, null);
    const own = writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-a1' }, BODY, null);
    assert.ok(own.ok);
    assert.deepEqual((await call('GET', '/delegation-policies-view/chat/n-a1')).body, { version: 1, policy: json(own.policy), usage: none, inherited: null });
    for (const path of ['unknown', 'chat', 'user/extra', 'workspace/ws-missing', 'chat/n-missing']) {
      assert.deepEqual(await call('GET', `/delegation-policies-view/${path}`), { status: 404, body: { error: 'not_found' } }, path);
    }
  });

  test('the view says whether a workspace or chat scope\'s folder is a Git repository, and says nothing at user scope or without a folder', async (t) => {
    const git = mkdtempSync(path.join(os.tmpdir(), 'delegation-view-git-'));
    const plain = mkdtempSync(path.join(os.tmpdir(), 'delegation-view-plain-'));
    mkdirSync(path.join(git, '.git'));
    writeFileSync(path.join(git, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const setCwd = getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?');
    t.after(() => {
      setCwd.run(null, 'ws-a'); setCwd.run(null, 'ws-b');
      rmSync(git, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true });
    });
    setCwd.run(git, 'ws-a');
    setCwd.run(plain, 'ws-b');
    const isGit = async (scope: string) => (await call('GET', `/delegation-policies-view/${scope}`)).body.workspaceIsGit;
    assert.equal(await isGit('workspace/ws-a'), true);
    assert.equal(await isGit('chat/n-a1'), true);
    assert.equal(await isGit('workspace/ws-b'), false);
    assert.equal(await isGit('chat/n-b'), false);
    assert.equal(await isGit('user'), undefined);
    setCwd.run(null, 'ws-b');
    assert.equal(await isGit('workspace/ws-b'), undefined);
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

  test('a draft GET exposes the inherited policy and the rules it would hide', async () => {
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'user' }, BODY, null).ok);
    const proposed = proposeDelegationPolicy(LOCAL, 'n-b', 'chat', { upsert: { ...CHANGE.upsert, taskClass: 'review' } });
    assert.ok(proposed.ok);
    const read = await call('GET', `/delegation-policy-drafts/${proposed.result.draftId}`);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.inherited, { scope: 'user', policy: readDelegationPolicy(LOCAL, { scope: 'user' }) });
    assert.deepEqual(read.body.hiddenRules, ['simple_research']);
    assert.ok(writeDelegationPolicy(LOCAL, { scope: 'chat', nodeId: 'n-b' }, BODY, null).ok);
    const conflict = await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'policy_changed');
  });

  test('a draft card is read, confirmed once, and then refused', async () => {
    const proposed = proposeDelegationPolicy(LOCAL, 'n-b', 'chat', CHANGE);
    assert.ok(proposed.ok);
    const read = await call('GET', `/delegation-policy-drafts/${proposed.result.draftId}`);
    assert.equal(read.body.draft.status, 'pending');
    assert.equal(read.body.inherited, null);
    assert.deepEqual(read.body.hiddenRules, []);
    assert.equal(read.body.current, null);
    const confirmed = await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.policy.scopeId, 'n-b');
    const discarded = await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/discard`);
    assert.equal(discarded.status, 409);
    assert.equal(discarded.body.error, 'draft_not_pending');
  });

  test('while Workflows is on, a backend no app forked takes the request\'s own authentication: a remote one its bearer token (accepted limit)', async () => {
    uiOnly = true;
    const put = { policy: BODY, expectedRevision: null };
    // The background service, or a backend started from a terminal: what it lets in (the tool approval route's bar).
    assert.equal((await call('PUT', '/delegation-policies/user', put)).status, 200);
    assert.equal((await call('DELETE', '/delegation-policies/user?expectedRevision=1')).status, 204);
    // A remote machine: what the desktop proxy and the phone gateway send, the bearer token; without it (an internal route's caller) no.
    process.env.MICHI_REMOTE_ACCESS = '1';
    assert.equal((await call('PUT', '/delegation-policies/user', put)).status, 403);
    assert.equal((await call('PUT', '/delegation-policies/user', put, { 'x-test-bearer': 'ok' })).status, 200);
    const proposed = proposeDelegationPolicy(LOCAL, 'n-b', 'chat', CHANGE);
    assert.ok(proposed.ok);
    assert.equal((await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`, undefined, { 'x-test-bearer': 'ok' })).status, 200);
  });

  test('while Workflows is on, the backend the app forked takes only its UI token: an agent\'s shell is refused whatever it sends, and reads stay open', async () => {
    offerUiTokenToParent({ send: (message) => { uiToken = (message as { token: string }).token; return true; } });
    uiOnly = true;
    const refused = { status: 403, body: { error: 'ui_token_required', message: 'Only the Michi app can make this change' } };
    const put = { policy: BODY, expectedRevision: null };
    const asAgent = { origin: base.replace(/\/api$/, '') };
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put), refused);
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, asAgent), refused);
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, { 'x-michi-ui-token': 'guessed' }), refused);
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, { 'x-michi-ui-proxy': '1' }), refused);
    // The remote-access bearer token is in remote.env, where an agent's shell reads it: it counts for nothing here.
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, { 'x-test-bearer': 'ok' }), refused);
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, { 'x-test-bearer': 'ok', 'x-michi-ui-proxy': '1' }), refused);
    process.env.MICHI_REMOTE_ACCESS = '1';
    assert.deepEqual(await call('PUT', '/delegation-policies/user', put, { 'x-test-bearer': 'ok' }), refused, 'not even with remote access on');
    delete process.env.MICHI_REMOTE_ACCESS;
    const proposed = proposeDelegationPolicy(LOCAL, 'n-b', 'chat', CHANGE);
    assert.ok(proposed.ok);
    assert.deepEqual(await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`), refused);
    assert.deepEqual(await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/discard`), refused);
    assert.equal(readDelegationPolicy(LOCAL, { scope: 'user' }), null);
    assert.equal(readDelegationDraft(LOCAL, proposed.result.draftId)?.draft.status, 'pending');
    assert.equal((await call('GET', '/delegation-policies/user')).status, 200);

    assert.equal((await call('PUT', '/delegation-policies/user', put, { 'x-michi-ui-token': uiToken })).status, 200);
    assert.equal((await call('DELETE', '/delegation-policies/user?expectedRevision=1', undefined, asAgent)).status, 403);
    assert.equal((await call('DELETE', '/delegation-policies/user?expectedRevision=1', undefined, { 'x-test-bearer': 'ok', 'x-michi-ui-proxy': '1' })).status, 403);
    assert.equal((await call('DELETE', '/delegation-policies/user?expectedRevision=1', undefined, { 'x-michi-ui-token': uiToken })).status, 204);
    assert.equal((await call('POST', `/delegation-policy-drafts/${proposed.result.draftId}/confirm`, undefined, { 'x-test-session': 'ok' })).status, 200);
  });

  test('while Workflows is off, writes keep their old rule', async () => {
    assert.equal((await call('PUT', '/delegation-policies/user', { policy: BODY, expectedRevision: null })).status, 200);
  });
});
