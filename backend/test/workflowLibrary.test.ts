import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WORKFLOW_SCRIPT_MAX_BYTES, type WorkflowTemplateSummaryV1 } from 'michi-shared';
import { listEnabledBuiltinTools } from '../src/agents/builtinTools';
import { __resetRuntimeDeps, configureRuntimeDeps } from '../src/agents/runtimeDeps';
import { setupWorkflowScriptRoutes } from '../src/routes/workflowScripts';
import { closeDb, getDb, initDb } from '../src/services/db';
import { getWorkspace } from '../src/services/dbRepository';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { offerUiTokenToParent } from '../src/services/uiToken';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';
import { listWorkflowTemplates, readWorkflowTemplate, saveWorkflowTemplate, workflowLibraryRoots, type WorkflowLibraryRoots } from '../src/services/workflows/library';
import { listWorkflowsTool } from '../src/services/workflows/listWorkflowsTool';
import { isWorkflowTrusted, listWorkflowTrust, revokeWorkflowTrust, trustWorkflowTemplate } from '../src/services/workflows/trust';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR and MICHI_CONFIG_DIR at temporary directories for this file.

const LOCAL = 'local-user';
const script = (name: string, whenToUse = `when ${name} fits`) =>
  `export const meta = {\n  name: '${name}',\n  description: 'Does ${name}',\n  whenToUse: '${whenToUse}',\n  agents: {},\n  phases: [{ title: 'One' }],\n}\nreturn 1\n`;
const sha = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

let tmp: string;
let repo: string;
let outside: string;
let configDir: string;
let roots: WorkflowLibraryRoots;
const repoDir = () => path.join(repo, '.michi', 'workflows');
const personalDir = () => path.join(configDir, 'workflows');
const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

before(() => {
  closeDb();
  initDb();
});
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-workflow-library-'));
  repo = path.join(tmp, 'repo');
  outside = path.join(tmp, 'outside');
  configDir = path.join(tmp, 'config');
  for (const dir of [repo, outside, configDir]) fs.mkdirSync(dir, { recursive: true });
  roots = { workspaceDir: repo, configDir };
  getDb().exec('DELETE FROM workflow_trust; DELETE FROM workspaces;');
  getDb().prepare('INSERT INTO workspaces (id, name, cwd, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, NULL, 1, 1)').run('ws-a', 'A', repo);
});
afterEach(() => {
  scriptWorkflowsFeature.apply(null);
  delete process.env.MICHI_CLOUD;
  fs.rmSync(tmp, { recursive: true, force: true });
});
after(() => closeDb());

describe('workflow template library', () => {
  test('the repo wins a name clash over the personal template, which wins over the built-in one; each lower one is listed as shadowed', () => {
    write(repoDir(), 'review-loop.js', script('review-loop', 'the repo one'));
    write(personalDir(), 'review-loop.js', script('review-loop', 'my own'));
    write(personalDir(), 'mine.js', script('mine'));
    const listed = listWorkflowTemplates(roots).filter((template) => template.name === 'review-loop');
    assert.deepEqual(listed.map((template) => [template.source, template.shadowedBy ?? null, template.whenToUse]), [
      ['repo', null, 'the repo one'],
      ['personal', 'repo', 'my own'],
      ['builtin', 'repo', 'A design or change that several models should check before you take it'],
    ]);
    assert.equal(readWorkflowTemplate(roots, 'personal', 'review-loop')?.shadowedBy, 'repo');
    assert.equal(readWorkflowTemplate(roots, 'personal', 'mine')?.shadowedBy, undefined);
    assert.equal(readWorkflowTemplate(roots, 'builtin', 'fanout-review')?.source, 'builtin');
    const mine = readWorkflowTemplate(roots, 'personal', 'mine')!;
    assert.equal(mine.description, 'Does mine');
    assert.equal(mine.sha256, sha(script('mine')));
    assert.equal(mine.relPath, 'mine.js');
  });

  test('a name that is not one path segment reads as absent, and no other file is read', () => {
    write(outside, 'secret.js', script('secret'));
    write(repoDir(), 'Upper.js', script('upper'));
    write(repoDir(), 'notes.txt', 'not a template');
    for (const name of ['../../../outside/secret', '..', 'a/b', 'a\\b', '', 'x'.repeat(40), 'Upper']) {
      assert.equal(readWorkflowTemplate(roots, 'repo', name), null, name);
    }
    assert.deepEqual(listWorkflowTemplates(roots).filter((template) => template.source === 'repo'), []);
    assert.deepEqual(saveWorkflowTemplate(roots, 'repo', '../../outside/evil', script('evil'), null).ok, false);
    assert.equal(fs.existsSync(path.join(outside, 'evil.js')), false);
  });

  test('a symlink out of the source directory is not followed, whether it is the file or the directory; one inside is', { skip: process.platform === 'win32' }, () => {
    write(outside, 'secret.js', script('secret'));
    write(repoDir(), 'inner.js', script('inner'));
    fs.symlinkSync(path.join(outside, 'secret.js'), path.join(repoDir(), 'leak.js'));
    fs.symlinkSync(path.join(repoDir(), 'inner.js'), path.join(repoDir(), 'alias.js'));
    assert.equal(readWorkflowTemplate(roots, 'repo', 'leak'), null);
    assert.deepEqual(listWorkflowTemplates(roots).filter((template) => template.source === 'repo').map((template) => template.name), ['alias', 'inner']);
    // Saving over the link would write through it.
    assert.equal(saveWorkflowTemplate(roots, 'repo', 'leak', script('leak'), null).ok, false);
    assert.equal(fs.readFileSync(path.join(outside, 'secret.js'), 'utf8'), script('secret'));

    // The whole workflows directory, or .michi above it, pointing out of the workspace folder.
    fs.rmSync(path.join(repo, '.michi'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.michi'));
    fs.symlinkSync(outside, repoDir());
    assert.equal(readWorkflowTemplate(roots, 'repo', 'secret'), null);
    assert.equal(saveWorkflowTemplate(roots, 'repo', 'planted', script('planted'), null).ok, false);
    fs.rmSync(path.join(repo, '.michi'), { recursive: true });
    fs.symlinkSync(outside, path.join(repo, '.michi'));
    fs.mkdirSync(path.join(outside, 'workflows'));
    write(path.join(outside, 'workflows'), 'secret.js', script('secret'));
    assert.equal(readWorkflowTemplate(roots, 'repo', 'secret'), null);
    assert.deepEqual(listWorkflowTemplates(roots).filter((template) => template.source === 'repo'), []);
  });

  test('a FIFO named like a template is neither listed nor read, and does not block the backend', { skip: process.platform === 'win32' }, () => {
    write(repoDir(), 'real.js', script('real'));
    execFileSync('mkfifo', [path.join(repoDir(), 'pipe.js')]);
    assert.equal(readWorkflowTemplate(roots, 'repo', 'pipe'), null);
    assert.deepEqual(listWorkflowTemplates(roots).filter((template) => template.source === 'repo').map((template) => template.name), ['real']);
  });

  test('a file over the size cap is neither listed nor read; one at the cap is', () => {
    const atCap = script('at-cap');
    write(personalDir(), 'at-cap.js', atCap + ' '.repeat(WORKFLOW_SCRIPT_MAX_BYTES - Buffer.byteLength(atCap)));
    write(personalDir(), 'too-big.js', 'x'.repeat(WORKFLOW_SCRIPT_MAX_BYTES + 1));
    assert.equal(readWorkflowTemplate(roots, 'personal', 'too-big'), null);
    assert.equal(readWorkflowTemplate(roots, 'personal', 'at-cap')?.bytes, WORKFLOW_SCRIPT_MAX_BYTES);
    assert.deepEqual(listWorkflowTemplates(roots).filter((template) => template.source === 'personal').map((template) => template.name), ['at-cap']);
    const saved = saveWorkflowTemplate(roots, 'personal', 'huge', 'x'.repeat(WORKFLOW_SCRIPT_MAX_BYTES + 1), null);
    assert.equal(saved.ok, false);
    assert.equal(fs.existsSync(path.join(personalDir(), 'huge.js')), false);
  });

  test('a save creates the source directory, and never replaces a file the user has not seen', () => {
    const created = saveWorkflowTemplate(roots, 'repo', 'fresh', script('fresh'), null);
    assert.ok(created.ok);
    assert.equal(fs.readFileSync(path.join(repoDir(), 'fresh.js'), 'utf8'), script('fresh'));
    const stale = saveWorkflowTemplate(roots, 'repo', 'fresh', script('fresh', 'v2'), null);
    assert.equal(stale.ok, false);
    assert.equal(!stale.ok && stale.code, 'template_changed');
    const replaced = saveWorkflowTemplate(roots, 'repo', 'fresh', script('fresh', 'v2'), created.template.sha256);
    assert.ok(replaced.ok);
    assert.equal(replaced.template.whenToUse, 'v2');
    assert.deepEqual(fs.readdirSync(repoDir()), ['fresh.js']);
  });
});

describe('workflow trust', () => {
  test('trust ends when one character of the file changes, and when the file is deleted', () => {
    write(repoDir(), 'fix.js', script('fix'));
    const template = readWorkflowTemplate(roots, 'repo', 'fix')!;
    trustWorkflowTemplate(LOCAL, 'ws-a', template, 10);
    assert.equal(isWorkflowTrusted(listWorkflowTrust(LOCAL, 'ws-a'), readWorkflowTemplate(roots, 'repo', 'fix')!), true);
    // A repo template's trust is its workspace's: read without the workspace, there is none.
    assert.deepEqual(listWorkflowTrust(LOCAL, null), []);

    write(repoDir(), 'fix.js', script('fix').replace('Does fix', 'Does fiX'));
    const edited = readWorkflowTemplate(roots, 'repo', 'fix')!;
    assert.notEqual(edited.sha256, template.sha256);
    assert.equal(isWorkflowTrusted(listWorkflowTrust(LOCAL, 'ws-a'), edited), false);

    write(repoDir(), 'fix.js', script('fix'));
    assert.equal(isWorkflowTrusted(listWorkflowTrust(LOCAL, 'ws-a'), readWorkflowTemplate(roots, 'repo', 'fix')!), true);
    fs.rmSync(path.join(repoDir(), 'fix.js'));
    assert.equal(readWorkflowTemplate(roots, 'repo', 'fix'), null);
    assert.equal(listWorkflowTemplates(roots).some((entry) => entry.source === 'repo' && entry.name === 'fix'), false);
  });

  test('trusting a name again replaces its earlier trust, and only its owner revokes it', () => {
    write(personalDir(), 'mine.js', script('mine'));
    const first = trustWorkflowTemplate(LOCAL, 'ws-a', readWorkflowTemplate(roots, 'personal', 'mine')!, 1);
    assert.equal(first.workspaceId, null, 'a personal template is trusted for every workspace');
    write(personalDir(), 'mine.js', script('mine', 'v2'));
    const second = trustWorkflowTemplate(LOCAL, null, readWorkflowTemplate(roots, 'personal', 'mine')!, 2);
    assert.equal(second.id, first.id);
    assert.deepEqual(listWorkflowTrust(LOCAL, 'ws-a').map((row) => [row.name, row.sha256, row.trustedAt]), [['mine', sha(script('mine', 'v2')), 2]]);
    assert.equal(revokeWorkflowTrust('user-other', first.id), false);
    assert.equal(listWorkflowTrust(LOCAL, null).length, 1);
    assert.equal(revokeWorkflowTrust(LOCAL, first.id), true);
    assert.deepEqual(listWorkflowTrust(LOCAL, null), []);
  });
});

describe('list_workflows', () => {
  test('a chat\'s MCP catalog has it only while Workflows is on', async () => {
    // buildMcpServerForSlot reads the catalog once; the HTTP host (mountMcp) reads it again at every tools/list.
    const tools = async () => {
      const slot = new McpSlotRegistry().create('workflow-catalog', repo, null, {} as any);
      const server = buildMcpServerForSlot(slot);
      const client = new Client({ name: 'workflow-catalog', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      try {
        await server.connect(a); await client.connect(b);
        return (await client.listTools()).tools;
      } finally {
        await client.close(); await server.close();
      }
    };
    assert.equal((await tools()).some((tool) => tool.name === 'list_workflows'), false);
    scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
    const tool = (await tools()).find((entry) => entry.name === 'list_workflows');
    assert.equal(tool?.annotations?.readOnlyHint, true);
    scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: false });
    assert.equal((await tools()).some((entry) => entry.name === 'list_workflows'), false, 'Workflows needs Agent Runs');
  });
  test('lists one template per name with its trust, including built-in Compare, only while Workflows is on', () => {
    assert.equal(listEnabledBuiltinTools().some((tool) => tool.name === 'list_workflows'), false);
    assert.equal(listWorkflowsTool({ ownerUserId: null, workspaceId: 'ws-a' }).isError, true);
    scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
    assert.equal(listEnabledBuiltinTools().some((tool) => tool.name === 'list_workflows'), true);

    write(repoDir(), 'review-loop.js', script('review-loop', 'the repo one'));
    trustWorkflowTemplate(LOCAL, 'ws-a', readWorkflowTemplate(roots, 'repo', 'review-loop')!);
    process.env.MICHI_CONFIG_DIR = configDir;
    try {
      write(personalDir(), 'mine.js', script('mine'));
      const result = listWorkflowsTool({ ownerUserId: null, workspaceId: 'ws-a' });
      assert.equal(result.isError, undefined);
      const { workflows } = JSON.parse(result.content[0]!.text) as { workflows: Array<Record<string, unknown>> };
      assert.deepEqual(workflows, [
        { name: 'review-loop', source: 'repo', whenToUse: 'the repo one', trusted: true },
        { name: 'mine', source: 'personal', whenToUse: 'when mine fits', trusted: false },
        { name: 'compare', source: 'builtin', whenToUse: 'The user wants several models to answer one question, and one neutral synthesis of their answers', trusted: false },
        { name: 'fanout-review', source: 'builtin', whenToUse: 'A change too large for one review: several files, modules or questions to check separately', trusted: false },
        { name: 'triage-then-fix', source: 'builtin', whenToUse: 'A bug or failing test whose cause is not known yet', trusted: false },
      ]);
    } finally {
      process.env.MICHI_CONFIG_DIR = path.join(process.env.MICHI_TEST_ISOLATED_ROOT!, 'config');
    }
  });
});

describe('workflow template routes', () => {
  let server: Server | null = null;
  let base = '';
  let enabled = true;
  let uiToken = '';
  // A finished script run of the local user's, as services/workflows/service.ts answers for it.
  const RUN = 'wfr_0123456789abcdef01234567';
  const marked: Array<[string, string, string]> = [];
  const runs = {
    savableScript: (owner: string, runId: string) => (owner === LOCAL && runId === RUN ? { name: 'from-run', script: script('from-run') } : null),
    markSaved: (owner: string, runId: string, source: 'repo' | 'personal') => { marked.push([owner, runId, source]); return null; },
  };

  before(async () => {
    // This file's backend is the one the app forked: it holds the app's UI token from here on.
    offerUiTokenToParent({ send: (message) => { uiToken = (message as { token: string }).token; return true; } });
    // The personal source of the routes is MICHI_CONFIG_DIR's, which a real backend's config.json keeps in place.
    fs.mkdirSync(process.env.MICHI_CONFIG_DIR!, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    // A stand-in for server.ts's session middleware: the signed-in user of a cloud backend.
    app.use((req, _res, next) => {
      const user = req.headers['x-test-user'];
      if (typeof user === 'string') req.user = { id: user, email: `${user}@example.com` };
      next();
    });
    app.use('/api', setupWorkflowScriptRoutes({ isEnabled: () => enabled, runs }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterEach(() => { enabled = true; });
  after(async () => {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${route}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  const ui = () => ({ 'x-michi-ui-token': uiToken });

  test('the built-in compare roles leave runtime to the run', async () => {
    const listed = await call('GET', '/workflows');
    const compare = listed.body.templates.find((entry: WorkflowTemplateSummaryV1) => entry.name === 'compare');
    assert.deepEqual(compare.shape?.roles, {
      t1: { writes: true }, t2: { writes: true }, t3: { writes: true }, t4: { writes: true }, t5: { writes: true }, synth: {},
    });
  });

  test('lists the latest ended run per source and name in scope, with agents counted under their phases', async () => {
    write(repoDir(), 'fanout-review.js', script('fanout-review'));
    const db = getDb();
    db.exec(`INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('ws-b', 'B', 1, 1);
      INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES ('chat', 'ws-a', 'chat', 'idle', 1);`);
    const nodes = [
      { id: 'phase:2', kind: 'phase', title: 'Review', phaseIndex: 2, status: 'failed' },
      { id: 'p1.g3.a', kind: 'agent', parentId: 'p1.g3' },
      { id: 'phase:3', kind: 'phase', title: 'Merge', phaseIndex: 3, status: 'queued' },
      { id: 'p1', kind: 'parallel', parentId: 'phase:2' },
      { id: 'phase:1', kind: 'phase', title: 'Split', phaseIndex: 1, status: 'completed' },
      { id: 'split', kind: 'agent', parentId: 'phase:1' },
      { id: 'p1.g3', kind: 'group', parentId: 'p1' },
      { id: 'p1.g3.b', kind: 'agent', parentId: 'p1.g3' },
    ];
    const insert = db.prepare(`INSERT INTO workflow_runs
      (id, owner_user_id, workspace_id, node_id, runtime, native_id, status, run_json, started_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    const add = (id: string, ended: number, status: string, { owner = LOCAL, ws = 'ws-a', source = 'builtin',
      name = 'fanout-review', runtime = 'michi' } = {}) => {
      const snapshot = { version: 1, scriptPlan: { template: { name, source, trusted: true } }, nodes };
      insert.run(id, owner, ws, ws === 'ws-a' ? 'chat' : null, runtime, id, status, JSON.stringify(snapshot), ended);
    };
    add('latest', 20, 'failed');
    add('older', 10, 'completed');
    add('running', 30, 'running');
    add('paused', 31, 'paused');
    add('native', 32, 'completed', { runtime: 'claude' });
    add('repo', 33, 'completed', { source: 'repo' });
    add('different-template', 34, 'completed', { name: 'review-loop' });
    add('workspace-b', 40, 'cancelled', { ws: 'ws-b' });
    add('other-owner', 50, 'completed', { owner: 'other' });

    const listed = await call('GET', '/workflows?workspaceId=ws-a');
    const templates: WorkflowTemplateSummaryV1[] = listed.body.templates;
    const fanout = templates.find((entry) => entry.name === 'fanout-review' && entry.source === 'builtin');
    assert.equal(fanout?.shadowedBy, 'repo');
    assert.deepEqual(fanout?.lastRun, {
      runId: 'latest', workspaceId: 'ws-a', nodeId: 'chat', status: 'failed', startedAt: 1, endedAt: 20,
      phases: [{ title: 'Split', status: 'completed', agents: 1 }, { title: 'Review', status: 'failed', agents: 2 },
        { title: 'Merge', status: 'pending', agents: 0 }],
    });
    assert.equal(templates.find((entry) => entry.source === 'repo')?.lastRun?.runId, 'repo');
    assert.equal(templates.find((entry) => entry.name === 'compare')?.lastRun, undefined);
    const all = await call('GET', '/workflows');
    assert.equal(all.body.templates.find((entry: WorkflowTemplateSummaryV1) => entry.name === 'fanout-review').lastRun.runId, 'workspace-b');
  });

  test('answer 404 to every route while Workflows is off', async () => {
    enabled = false;
    const off = { status: 404, body: { error: 'script_workflows_disabled' } };
    assert.deepEqual(await call('GET', '/workflows'), off);
    assert.deepEqual(await call('GET', '/workflows/builtin/review-loop'), off);
    assert.deepEqual(await call('POST', '/workflows/save', { source: 'personal', name: 'x1', script: 'x', expectedSha256: null }, ui()), off);
    assert.deepEqual(await call('POST', '/workflows/trust', {}, ui()), off);
    assert.deepEqual(await call('DELETE', '/workflows/trust/t1', undefined, ui()), off);
  });

  test('save, trust and revoke refuse a request without the UI token, and change nothing', async () => {
    write(repoDir(), 'fix.js', script('fix'));
    const refused = { status: 403, body: { error: 'ui_token_required', message: 'Only the Michi app can make this change' } };
    const asAgent = { origin: base.replace(/\/api$/, '') };
    const save = { workspaceId: 'ws-a', source: 'repo', name: 'planted', script: script('planted'), expectedSha256: null };
    const trust = { workspaceId: 'ws-a', source: 'repo', name: 'fix', sha256: sha(script('fix')) };
    for (const headers of [{}, asAgent, { 'x-michi-ui-token': 'guessed' }] as Array<Record<string, string>>) {
      assert.deepEqual(await call('POST', '/workflows/save', save, headers), refused);
      assert.deepEqual(await call('POST', '/workflows/trust', trust, headers), refused);
    }
    assert.equal(fs.existsSync(path.join(repoDir(), 'planted.js')), false);
    assert.deepEqual(listWorkflowTrust(LOCAL, 'ws-a'), []);
    const row = trustWorkflowTemplate(LOCAL, 'ws-a', readWorkflowTemplate(roots, 'repo', 'fix')!);
    assert.deepEqual(await call('DELETE', `/workflows/trust/${row.id}`, undefined, asAgent), refused);
    assert.equal(listWorkflowTrust(LOCAL, 'ws-a').length, 1);
    // Reads stay open.
    assert.equal((await call('GET', '/workflows?workspaceId=ws-a')).status, 200);
  });

  test('the UI lists, reads, saves (and so trusts), trusts a reviewed version and revokes', async () => {
    write(repoDir(), 'fix.js', script('fix'));
    const listed = await call('GET', '/workflows?workspaceId=ws-a');
    assert.deepEqual(listed.body.templates.find((entry: any) => entry.name === 'fix'), {
      name: 'fix', source: 'repo', relPath: 'fix.js', sha256: sha(script('fix')), bytes: Buffer.byteLength(script('fix')),
      description: 'Does fix', whenToUse: 'when fix fits', trusted: false,
      shape: { phases: [{ title: 'One', agents: [] }], roles: {}, uses: [], args: [] },
    });
    assert.equal((await call('GET', '/workflows/repo/fix?workspaceId=ws-a')).body.template.script, script('fix'));
    assert.equal((await call('GET', '/workflows/repo/fix')).status, 404, 'without a workspace there is no repo source');
    assert.equal((await call('GET', '/workflows/repo/fix?workspaceId=ws-missing')).status, 404);
    assert.equal((await call('GET', '/workflows/elsewhere/fix?workspaceId=ws-a')).status, 400);
    assert.equal((await call('GET', `/workflows/repo/${encodeURIComponent('../../outside/x')}?workspaceId=ws-a`)).status, 404);

    // A version the user did not review is not trusted.
    const stale = await call('POST', '/workflows/trust', { workspaceId: 'ws-a', source: 'repo', name: 'fix', sha256: sha('other') }, ui());
    assert.equal(stale.status, 409);
    assert.equal(stale.body.current.sha256, sha(script('fix')));
    const trusted = await call('POST', '/workflows/trust', { workspaceId: 'ws-a', source: 'repo', name: 'fix', sha256: sha(script('fix')) }, ui());
    assert.equal(trusted.status, 200);
    assert.equal(trusted.body.template.trusted, true);

    const saved = await call('POST', '/workflows/save', { workspaceId: 'ws-a', source: 'personal', name: 'saved-run', script: script('saved-run'), expectedSha256: null }, ui());
    assert.equal(saved.status, 200);
    assert.equal(saved.body.template.trusted, true);
    assert.equal(saved.body.template.source, 'personal');
    const again = await call('POST', '/workflows/save', { source: 'personal', name: 'saved-run', script: script('saved-run', 'v2'), expectedSha256: null }, ui());
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'template_changed');
    assert.equal((await call('POST', '/workflows/save', { source: 'builtin', name: 'review-loop', script: 'x', expectedSha256: null }, ui())).status, 400);

    const revoked = await call('DELETE', `/workflows/trust/${trusted.body.template.trust.id}`, undefined, ui());
    assert.equal(revoked.status, 204);
    assert.equal((await call('DELETE', `/workflows/trust/${trusted.body.template.trust.id}`, undefined, ui())).status, 404);
    const listedAgain = await call('GET', '/workflows?workspaceId=ws-a');
    assert.equal(listedAgain.body.templates.find((entry: any) => entry.name === 'fix').trusted, false);
  });

  test("a finished run's save writes the script the run ran, trusts it, and tells the run's card", async () => {
    const saved = await call('POST', '/workflows/save', { workspaceId: 'ws-a', source: 'personal', name: 'from-run', runId: RUN, expectedSha256: null }, ui());
    assert.equal(saved.status, 200);
    assert.equal(saved.body.template.script, script('from-run'));
    assert.equal(saved.body.template.trusted, true);
    assert.deepEqual(marked, [[LOCAL, RUN, 'personal']]);
    assert.equal((await call('POST', '/workflows/save', { source: 'personal', name: 'other', runId: 'wfr_ffffffffffffffffffffffff', expectedSha256: null }, ui())).status, 404);
    assert.equal((await call('POST', '/workflows/save', { source: 'personal', name: 'other', runId: 'nope', expectedSha256: null }, ui())).status, 400);
    assert.equal(marked.length, 1);
  });

  test('in cloud mode a user reaches only their own workspace and trust, and has no personal source', async () => {
    process.env.MICHI_CLOUD = '1';
    configureRuntimeDeps({ dataDir: path.join(tmp, 'data'), agentConfig: {} as any, historyStore: { getWorkspace } as any });
    const insert = getDb().prepare('INSERT INTO workspaces (id, name, cwd, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)');
    const sandboxOf = (user: string, workspaceId: string) => path.join(tmp, 'data', 'user-cwds', user, `ws-${workspaceId}`);
    insert.run('ws-b', 'B', sandboxOf('user-b', 'ws-b'), 'user-b');
    // A client writes a workspace's cwd: user A's row names user B's sandbox.
    insert.run('ws-cloud', 'C', sandboxOf('user-b', 'ws-b'), 'user-a');
    const ownDir = path.join(sandboxOf('user-a', 'ws-cloud'), '.michi', 'workflows');
    const otherDir = path.join(sandboxOf('user-b', 'ws-b'), '.michi', 'workflows');
    write(ownDir, 'fix.js', script('fix'));
    write(otherDir, 'secret.js', script('secret'));
    const cloudRoots = workflowLibraryRoots({ id: 'ws-cloud', cwd: sandboxOf('user-b', 'ws-b') }, 'user-a');
    assert.equal(cloudRoots.configDir, null);
    const row = trustWorkflowTemplate('user-a', 'ws-cloud', readWorkflowTemplate(cloudRoots, 'repo', 'fix')!);
    const asA = { 'x-test-user': 'user-a', ...ui() };
    const asB = { 'x-test-user': 'user-b', ...ui() };
    try {
      assert.equal((await call('GET', '/workflows?workspaceId=ws-cloud')).status, 401);
      const own = await call('GET', '/workflows?workspaceId=ws-cloud', undefined, asA);
      assert.equal(own.status, 200);
      assert.equal(own.body.templates.find((entry: any) => entry.name === 'fix').trusted, true);
      assert.equal(own.body.templates.some((entry: any) => entry.source === 'personal'), false);

      // The row's cwd reaches neither reads, writes nor list_workflows.
      assert.equal(own.body.templates.some((entry: any) => entry.name === 'secret'), false);
      assert.equal((await call('GET', '/workflows/repo/secret?workspaceId=ws-cloud', undefined, asA)).status, 404);
      const saved = await call('POST', '/workflows/save', { workspaceId: 'ws-cloud', source: 'repo', name: 'planted', script: script('planted'), expectedSha256: null }, asA);
      assert.equal(saved.status, 200);
      assert.equal(fs.existsSync(path.join(ownDir, 'planted.js')), true);
      assert.deepEqual(fs.readdirSync(otherDir), ['secret.js']);
      scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
      const { workflows } = JSON.parse(listWorkflowsTool({ ownerUserId: 'user-a', workspaceId: 'ws-cloud' }).content[0]!.text) as { workflows: Array<{ name: string; source: string }> };
      assert.deepEqual(workflows.filter((entry) => entry.source === 'repo').map((entry) => entry.name), ['fix', 'planted']);

      assert.equal((await call('GET', '/workflows?workspaceId=ws-cloud', undefined, asB)).status, 404);
      assert.equal((await call('POST', '/workflows/trust', { workspaceId: 'ws-cloud', source: 'repo', name: 'fix', sha256: row.sha256 }, asB)).status, 404);
      assert.equal((await call('DELETE', `/workflows/trust/${row.id}`, undefined, asB)).status, 404);
      assert.equal(listWorkflowTrust('user-a', 'ws-cloud').length, 2);
      assert.equal((await call('DELETE', `/workflows/trust/${row.id}`, undefined, asA)).status, 204);
    } finally {
      __resetRuntimeDeps();
    }
  });
});
