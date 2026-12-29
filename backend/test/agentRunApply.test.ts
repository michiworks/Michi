import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunInvocationMode,
  type EffectiveAgentDefinitionV1,
  type ExecutionEnvironmentSnapshotV1,
  type ResultBundleV1,
} from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';
import { AgentRunActionError, AgentRunActionsService, applyAgentRunChangesInOrder, workflowApplyHook, workflowDiscardHook } from '../src/services/agentRunActions';
import { mountAgentRunActionRoutes } from '../src/routes/agentRunActions';
import { ExecutionEnvironmentError } from '../src/agents/runs/executionEnvironment';
import type { AgentRunExecutionOutcome } from '../src/agents/runs/ports';
import { GitWorktreeEnvironment } from '../src/agents/runs/gitWorktreeEnvironment';
import { createAgentRunAssembly } from '../src/agents/agentRunAssembly';
import type { RunGitHandoff } from '../src/agents/runs/runGitHandoff';
import { getWake } from '../src/services/wakes/wakeStore';

const writePolicy = {
  version: 1 as const, preset: 'build' as const,
  categories: { [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Allow, [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow },
  maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1,
};
const definition: EffectiveAgentDefinitionV1 = {
  version: 1, name: 'Writer', description: 'Edits files', instructions: 'Edit the files.',
  runtimeProfile: { version: 1, runtimeId: 'codex' }, fallbackChain: [],
  capabilitySnapshot: { version: 1, entries: [] }, permissionPolicy: writePolicy,
  contextPolicy: {
    version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
    allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 20_000,
  },
};

let root: string;
let repo: string;
let dataRoot: string;
let worktrees: GitWorktreeEnvironment;
let repository: AgentRunsRepository;
let actions: AgentRunActionsService;
let spawned: number;
let server: ReturnType<typeof express.application.listen> | null;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8');
}

function write(cwd: string, relativePath: string, content: string): void {
  const absolute = path.join(cwd, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content);
}

function read(relativePath: string): string { return fs.readFileSync(path.join(repo, relativePath), 'utf8'); }
function lines(count: number, label: string): string { return Array.from({ length: count }, (_, index) => `${label} ${index}\n`).join(''); }
function checkoutState(): string { return git(repo, 'status', '--porcelain=v1', '-z') + git(repo, 'diff') + git(repo, 'diff', '--cached'); }

function initRepository(): void {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'michi-test@example.com');
  git(repo, 'config', 'user.name', 'Michi Test');
  write(repo, 'app.txt', lines(20, 'app'));
  write(repo, 'notes.txt', 'notes\n');
  write(repo, 'old.txt', 'old\n');
  for (let index = 0; index < 14; index += 1) write(repo, `file-${String(index).padStart(2, '0')}.txt`, lines(40, `file ${index}`));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
}

/** A finished worktree Run: its worktree is made from the checkout as it is now, then `edit` plays the agent. */
async function worktreeRun(edit: (cwd: string) => void, status: 'completed' | 'running' = 'completed'): Promise<{ runId: string; cwd: string }> {
  spawned += 1;
  const operationId = `op-${spawned}`;
  const lease = await worktrees.prepareWorktree({
    runId: operationId, workspaceId: 'ws-a', workspaceCwd: repo,
    request: { version: 1, kind: 'git_worktree' }, permissionPolicy: writePolicy,
  });
  edit(lease.snapshot.cwd);
  const run = createRun(operationId, lease.snapshot);
  if (status === 'completed') getDb().prepare("UPDATE agent_runs SET status = 'completed', completed_at = 4 WHERE id = ?").run(run.id);
  else getDb().prepare("UPDATE agent_runs SET status = 'running', started_at = created_at WHERE id = ?").run(run.id);
  return { runId: run.id, cwd: lease.snapshot.cwd };
}

function createRun(operationId: string, executionEnvironment: ExecutionEnvironmentSnapshotV1, ownerUserId = 'owner-a', workspaceId = 'ws-a') {
  return repository.createRun({
    operationId, ownerUserId, workspaceId, definitionId: null, definitionRevision: null,
    effectiveDefinition: definition, invocationMode: AgentRunInvocationMode.Manual,
    completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
    parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    task: 'Edit the files', contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
    expectedResult: null, executionEnvironment, expiresAt: null,
    initialEvent: { type: AgentRunEventType.Assistant, payload: { text: 'started' } },
  });
}

function applyRow(runId: string): { apply_status: string | null; apply_json: string | null } {
  const row = getDb().prepare('SELECT apply_status, apply_json FROM agent_runs WHERE id = ?').get(runId) as { apply_status: string | null; apply_json: string | null };
  return { ...row };
}

const request = { version: 1 as const, workspaceId: 'ws-a' };

function createParent(parentNodeId: string) {
  const parentTurnId = `turn-${parentNodeId}`;
  const message = `message-${parentNodeId}`;
  getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES (?, 'ws-a')").run(parentNodeId);
  getDb().prepare("INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES (?, ?, 'assistant', '', 0, 1)").run(message, parentNodeId);
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, completed_at, updated_at)
    VALUES (?, ?, ?, 'completed', 0, 1, 1, 1)`).run(parentTurnId, parentNodeId, message);
  return { parentNodeId, parentTurnId, parentRunId: null };
}

const bundle: ResultBundleV1 = {
  version: 1, status: 'completed', source: 'inferred',
  handoff: { conclusion: 'Finished.', artifactsOrChanges: '', unresolvedIssues: '' }, artifacts: [], resourceMutations: [], externalActions: [],
};

function setParentAndResult(runId: string, node: string, result: ResultBundleV1 | null) {
  getDb().prepare(`UPDATE agent_runs SET invocation_mode = 'delegated', parent_node_id = ?, parent_turn_id = ?, parent_message_id = ?,
    result_bundle = ? WHERE id = ?`).run(node, `turn-${node}`, `message-${node}`, result ? JSON.stringify(result) : null, runId);
}

function rejectsWith(code: string) {
  return (error: unknown) => (error instanceof AgentRunActionError || error instanceof ExecutionEnvironmentError) && error.code === code;
}

describe('Agent Run Apply', () => {
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-agent-run-apply-')));
    repo = path.join(root, 'source');
    dataRoot = path.join(root, 'michi-data');
    process.env.MICHI_DATA_DIR = dataRoot;
    closeDb();
    initDb();
    initRepository();
    getDb().prepare('INSERT INTO workspaces (id, name, cwd, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
      .run('ws-a', 'A', repo, 'owner-a');
    getDb().prepare('INSERT INTO workspaces (id, name, cwd, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
      .run('ws-b', 'B', repo, 'owner-b');
    worktrees = new GitWorktreeEnvironment({ dataRoot });
    repository = new AgentRunsRepository();
    actions = new AgentRunActionsService({ runs: repository, worktrees, now: () => 5_000 });
    spawned = 0;
    server = null;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    closeDb();
    try { git(repo, 'worktree', 'prune'); } catch { /* the test may have moved the checkout */ }
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the assembled check, wait, Watch and wake deliver an older Run’s Git result only to its own parent', async () => {
    const parent = createParent('chat');
    const other = createParent('other-chat');
    const done = await worktreeRun((cwd) => write(cwd, 'agent.txt', 'result'));
    setParentAndResult(done.runId, 'chat', bundle);
    const partial = await worktreeRun((cwd) => write(cwd, 'partial.txt', 'unfinished'));
    setParentAndResult(partial.runId, 'other-chat', { ...bundle, status: 'partial' });
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: dataRoot, repository });
    // A fired chat Watch owes a run_end wake; its prompt is what the wake dispatcher renders at delivery.
    const runEnd = assembly.wakeSources().find((source) => source.kind === 'run_end')!;
    const wakes: string[] = [];
    const renderWake = async (watchId: string) => {
      const wake = getWake(repository.getWatch('owner-a', watchId)!.requestedTurnId);
      assert.equal(wake?.state, 'pending');
      const rendered = await runEnd.render(wake!);
      assert.ok('text' in rendered);
      wakes.push(rendered.text);
    };
    const tools = (parentNodeId: string) => assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId });
    type View = { id: string; gitHandoff?: RunGitHandoff };
    const check = async (chat: string, runId: string) => (await tools(chat).invoke('check_agent', { runId })).run as View;
    const wait = async (chat: string, runId: string) => (await tools(chat).invoke('wait_agent', { runId })).run as View;
    assert.equal((await check('other-chat', done.runId)).gitHandoff, undefined);
    assert.equal((await wait('chat', partial.runId)).gitHandoff, undefined);
    const [checked, waited] = await Promise.all([check('chat', done.runId), wait('chat', done.runId)]);
    assert.equal(checked.gitHandoff?.status, 'ready');
    assert.deepEqual(checked.gitHandoff, waited.gitHandoff);
    const commit = checked.gitHandoff.commitId;
    const pending = (await check('other-chat', partial.runId)).gitHandoff;
    assert.equal(pending?.status, 'review_only');
    assert.equal(pending.worktreePath, partial.cwd);
    const watch = (target: typeof parent) => assembly.watches.create('owner-a', 'ws-a', [done.runId, partial.runId],
      { version: 1, kind: 'all' }, 'wake', target, `${target.parentNodeId}-watch`);
    const watchId = watch(parent).id;
    const result = await tools('chat').invoke('wait_agent', { watchId });
    const views = result.runs as View[];
    assert.deepEqual(views.find((view) => view.id === done.runId)?.gitHandoff, checked.gitHandoff);
    assert.equal(views.find((view) => view.id === partial.runId)?.gitHandoff, undefined);
    await renderWake(watchId);
    assert.match(wakes[0], new RegExp(`git cherry-pick ${commit}`));
    assert.ok(!wakes[0].includes(partial.cwd));
    const otherWatchId = watch(other).id;
    await assembly.watches.evaluate('owner-a', otherWatchId);
    await renderWake(otherWatchId);
    assert.ok(!wakes[1].includes(commit));
    assert.ok(wakes[1].includes(partial.cwd));
    assert.deepEqual(applyRow(done.runId), { apply_status: null, apply_json: null });
    await actions.discard('owner-a', done.runId, request);
    assert.deepEqual((await check('chat', done.runId)).gitHandoff, { status: 'discarded' });
    await actions.apply('owner-a', partial.runId, request);
    assert.deepEqual((await check('other-chat', partial.runId)).gitHandoff, { status: 'applied' });
  });

  test('completion freezes a new Run before its first parent read', async () => {
    createParent('chat');
    const lease = await worktrees.prepareWorktree({
      runId: 'queued-op', workspaceId: 'ws-a', workspaceCwd: repo, request: { version: 1, kind: 'git_worktree' }, permissionPolicy: writePolicy,
    });
    const queued = createRun('queued-op', lease.snapshot);
    setParentAndResult(queued.id, 'chat', null);
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: dataRoot, repository, executor: {
      start: async (spec) => {
        write(spec.executionEnvironment.cwd, 'output', 'as completed');
        return { completion: Promise.resolve({ status: 'completed', resultBundle: bundle }), input: async () => {}, cancel: async () => {} };
      },
      resume: async () => { throw new Error('unexpected resume'); },
    } });
    assert.equal((await assembly.coordinator.start('owner-a', queued.id))?.status, 'completed');
    write(lease.snapshot.cwd, 'output', 'edited later');
    const tools = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'chat' });
    const done = (await tools.invoke('check_agent', { runId: queued.id })).run as { gitHandoff: RunGitHandoff };
    assert.equal(done.gitHandoff.status, 'ready');
    assert.equal(git(repo, 'show', `${done.gitHandoff.commitId}:output`), 'as completed');
    await assembly.resourceCleaner.cleanup(queued.id);
    assert.equal(git(repo, 'for-each-ref', 'refs/michi/agent-runs'), '');
    const afterCleanup = (await tools.invoke('check_agent', { runId: queued.id })).run as { gitHandoff: RunGitHandoff };
    assert.equal(afterCleanup.gitHandoff.status, 'unavailable');
    assert.equal(afterCleanup.gitHandoff.worktreePath, undefined);
  });

  for (const status of ['completed', 'failed', 'cancelled'] as const) {
    test(`a ${status} Run releases its empty worktree and keeps its handoff across restart`, async () => {
      createParent('chat');
      write(repo, 'draft', 'inherited work');
      const lease = await worktrees.prepareWorktree({ runId: 'empty', workspaceId: 'ws-a', workspaceCwd: repo,
        request: { version: 1, kind: 'git_worktree' }, permissionPolicy: writePolicy });
      const run = createRun('empty', lease.snapshot);
      setParentAndResult(run.id, 'chat', null);
      const outcome: AgentRunExecutionOutcome = status === 'completed' ? { status, resultBundle: bundle }
        : status === 'failed' ? { status, recoveryEnvelope: null,
          error: { version: 1, category: 'terminal', code: 'failed', message: 'Failed', retryable: false } } : { status };
      const assembly = createAgentRunAssembly({ enabled: true, dataDir: dataRoot, repository, executor: {
        start: async () => ({ completion: Promise.resolve(outcome), input: async () => {}, cancel: async () => {} }),
        resume: async () => assert.fail('unexpected resume'),
      } });
      const caller = { kind: 'conversation' as const, ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'chat' };
      const tools = assembly.createToolInvoker(caller);
      const waiting = tools.invoke('wait_agent', { runId: run.id, untilTerminal: true });
      assert.equal((await assembly.coordinator.start('owner-a', run.id))?.status, status);
      assert.equal(fs.existsSync(lease.snapshot.cwd), false);
      assert.ok(!git(repo, 'worktree', 'list', '--porcelain').includes(lease.snapshot.cwd));
      assert.equal(read('draft'), 'inherited work');
      const restarted = createAgentRunAssembly({ enabled: true, dataDir: dataRoot }).createToolInvoker(caller);
      for (const view of [await waiting, await restarted.invoke('check_agent', { runId: run.id }), await restarted.invoke('wait_agent', { runId: run.id })]) {
        assert.deepEqual((view.run as { gitHandoff: RunGitHandoff }).gitHandoff, { status: 'no_changes' });
      }
      assert.deepEqual((await actions.apply('owner-a', run.id, request)).files, []);
    });
  }

  test('assembled retention inspects its configured worktrees and archives a discarded Run at the next hourly check', async () => {
    write(repo, 'draft.txt', 'inherited draft');
    const dirty = await worktreeRun((cwd) => write(cwd, 'output.txt', 'worker output'));
    const untouched = await worktreeRun(() => {});
    getDb().prepare('UPDATE agent_runs SET expires_at = 1 WHERE workspace_id = ?').run('ws-a');
    process.env.MICHI_DATA_DIR = path.join(root, 'default-data');
    let now = 2;
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: dataRoot, repository,
      clock: { now: () => now, setTimeout, clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) } });
    await assembly.runMaintenance();
    assert.equal(fs.existsSync(untouched.cwd), false);
    assert.equal(repository.getRun('owner-a', untouched.runId)?.archivedAt, 2);
    assert.equal(repository.getRun('owner-a', dirty.runId)?.archivedAt, null);
    assert.equal(fs.readFileSync(path.join(dirty.cwd, 'output.txt'), 'utf8'), 'worker output');
    await actions.discard('owner-a', dirty.runId, request);
    now += 3_600_000;
    await assembly.runMaintenance();
    assert.equal(fs.existsSync(dirty.cwd), false);
    assert.equal(repository.getRun('owner-a', dirty.runId)?.archivedAt, now);
  });

  test('maintenance releases a finished Run’s checkout a day after it ends and keeps its result past the TTL', async () => {
    createParent('chat');
    const done = await worktreeRun((cwd) => write(cwd, 'output.txt', 'worker output\n'));
    const partial = await worktreeRun((cwd) => write(cwd, 'partial.txt', 'half done\n'));
    setParentAndResult(done.runId, 'chat', bundle);
    setParentAndResult(partial.runId, 'chat', null);
    const ended = 4; // worktreeRun's completed_at
    let now = ended + 24 * 60 * 60 * 1_000 - 1;
    const assembly = createAgentRunAssembly({ enabled: true, dataDir: dataRoot, repository,
      clock: { now: () => now, setTimeout, clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) } });
    await assembly.runMaintenance();
    assert.equal(fs.existsSync(done.cwd), true);
    now += 1;
    await assembly.runMaintenance();
    assert.equal(fs.existsSync(done.cwd), false);
    assert.equal(fs.readFileSync(path.join(partial.cwd, 'partial.txt'), 'utf8'), 'half done\n');
    getDb().prepare('UPDATE agent_runs SET expires_at = 1 WHERE id = ?').run(done.runId);
    now += 3_600_000;
    await assembly.runMaintenance();
    assert.equal(repository.getRun('owner-a', done.runId)?.archivedAt, null);
    assert.deepEqual((await actions.changes('owner-a', done.runId, request)).files, [{ path: 'output.txt', added: 1, removed: 0 }]);
    const tools = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'chat' });
    const { gitHandoff } = (await tools.invoke('check_agent', { runId: done.runId })).run as { gitHandoff: RunGitHandoff };
    assert.equal(gitHandoff.status === 'ready' && git(repo, 'show', `${gitHandoff.commitId}:output.txt`), 'worker output\n');
    assert.equal((await actions.apply('owner-a', done.runId, request)).status, 'applied');
    assert.equal(read('output.txt'), 'worker output\n');
  });

  test('applies only the Run\'s own changes, staged, records them and removes the worktree', async () => {
    // Uncommitted work the worktree snapshot carries but the Run did not make.
    write(repo, 'notes.txt', 'my unstaged note\n');
    write(repo, 'draft.txt', 'my untracked draft\n');
    const { runId, cwd } = await worktreeRun((worktree) => {
      write(worktree, 'app.txt', read('app.txt').replace('app 3\n', 'app three\napp 3.5\n'));
      write(worktree, 'new/file.txt', 'one\ntwo\n');
      fs.unlinkSync(path.join(worktree, 'old.txt'));
    });

    const listed = await actions.changes('owner-a', runId, request);
    assert.equal(listed.status, 'pending');
    const files = [
      { path: 'app.txt', added: 2, removed: 1 },
      { path: 'new/file.txt', added: 2, removed: 0 },
      { path: 'old.txt', added: 0, removed: 1 },
    ];
    assert.deepEqual(listed.files, files);

    const applied = await actions.apply('owner-a', runId, request);
    assert.deepEqual(applied, { version: 1, runId, status: 'applied', files, conflicts: [] });
    assert.match(read('app.txt'), /app three\napp 3\.5\n/);
    assert.equal(read('new/file.txt'), 'one\ntwo\n');
    assert.equal(fs.existsSync(path.join(repo, 'old.txt')), false);
    assert.equal(read('notes.txt'), 'my unstaged note\n');
    assert.equal(read('draft.txt'), 'my untracked draft\n');
    assert.deepEqual(git(repo, 'diff', '--cached', '--name-only').trim().split('\n'), ['app.txt', 'new/file.txt', 'old.txt']);
    assert.equal(fs.existsSync(cwd), false);
    assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes(cwd), false);
    assert.deepEqual(applyRow(runId), { apply_status: 'applied', apply_json: JSON.stringify({ version: 1, files, conflicts: [], at: 5_000 }) });

    assert.equal((await actions.apply('owner-a', runId, request)).status, 'applied', 'a repeated Apply changes nothing');
    await assert.rejects(actions.discard('owner-a', runId, request), rejectsWith('invalid_action'));
  });

  test('a conflict applies nothing, lists the files that do not apply and keeps the worktree until Discard', async () => {
    const { runId, cwd } = await worktreeRun((worktree) => {
      write(worktree, 'app.txt', read('app.txt').replace('app 5\n', 'app five (run)\n'));
      write(worktree, 'notes.txt', 'notes from the run\n');
      write(worktree, 'file-00.txt', read('file-00.txt').replace('file 0 1\n', 'file 0 one\n'));
    });
    // After the Run started: a committed edit to the same line, and a local edit to a file it also changed.
    write(repo, 'app.txt', read('app.txt').replace('app 5\n', 'app five (you)\n'));
    git(repo, 'commit', '-q', '-am', 'mine');
    write(repo, 'notes.txt', 'still editing\n');
    const before = checkoutState();

    const result = await actions.apply('owner-a', runId, request);
    assert.equal(result.status, 'conflict');
    assert.deepEqual(result.conflicts, ['app.txt', 'notes.txt']);
    assert.equal(checkoutState(), before, 'the checkout is as it was, file-00.txt included');
    assert.equal(git(repo, 'ls-files', '-u'), '');
    assert.equal(fs.existsSync(cwd), true);
    assert.equal(applyRow(runId).apply_status, 'conflict');
    assert.deepEqual(JSON.parse(applyRow(runId).apply_json!).conflicts, ['app.txt', 'notes.txt']);

    const discarded = await actions.discard('owner-a', runId, request);
    assert.equal(discarded.status, 'discarded');
    assert.equal(fs.existsSync(cwd), false);
    assert.equal(checkoutState(), before);
    await assert.rejects(actions.apply('owner-a', runId, request), rejectsWith('invalid_action'));
  });

  test('a file deleted in the checkout but not staged is a conflict, and stays deleted', async () => {
    const { runId, cwd } = await worktreeRun((worktree) => {
      write(worktree, 'app.txt', read('app.txt').replace('app 5\n', 'app five (run)\n'));
      write(worktree, 'notes.txt', 'notes from the run\n');
      write(worktree, 'new/file.txt', 'from the run\n');
    });
    fs.unlinkSync(path.join(repo, 'app.txt'));
    let before = checkoutState();

    const deleted = await actions.apply('owner-a', runId, request);
    assert.equal(deleted.status, 'conflict');
    assert.deepEqual(deleted.conflicts, ['app.txt']);
    assert.equal(checkoutState(), before);
    assert.equal(fs.existsSync(path.join(repo, 'app.txt')), false);

    // With a local edit in another file the Run changed, and an untracked copy of one it creates.
    write(repo, 'notes.txt', 'still editing\n');
    write(repo, 'new/file.txt', 'mine\n');
    before = checkoutState();
    const all = await actions.apply('owner-a', runId, request);
    assert.deepEqual(all.conflicts, ['app.txt', 'new/file.txt', 'notes.txt']);
    assert.equal(checkoutState(), before);
    assert.equal(fs.existsSync(path.join(repo, 'app.txt')), false);
    assert.equal(read('new/file.txt'), 'mine\n');
    assert.equal(fs.existsSync(cwd), true);
  });

  // Some 470 git processes, one after another: 12 s on an idle Mac, past the suite's 30 s limit beside seven other files.
  test('14 worktrees apply into one checkout in effect order; the conflicting one stops and is listed, the rest still apply', { timeout: 90_000 }, async () => {
    const runs: Array<{ runId: string; cwd: string }> = [];
    for (let index = 0; index < 14; index += 1) {
      runs.push(await worktreeRun((worktree) => {
        const own = `file-${String(index).padStart(2, '0')}.txt`;
        if (index === 6) {
          // The same line Run 2 changes: it conflicts once Run 2 is in.
          write(worktree, 'file-02.txt', read('file-02.txt').replace('file 2 10\n', 'file 2 ten (run 6)\n'));
        } else if (index === 9) {
          // Another part of Run 3's file: --3way merges it after Run 3.
          write(worktree, 'file-03.txt', read('file-03.txt').replace('file 3 35\n', 'file 3 thirty-five (run 9)\n'));
          write(worktree, own, `${read(own)}run 9\n`);
        } else {
          write(worktree, own, read(own).replace(`file ${index} 10\n`, `file ${index} ten (run ${index})\n`));
        }
      }));
    }
    const shared = createRun('op-shared', {
      version: 1, kind: 'shared_workspace', access: 'read_only', cwd: repo, sourceWorkspaceId: 'ws-a', snapshotHash: 'a'.repeat(64), createdAt: 1,
    });

    const order = [...runs.map((run) => run.runId), shared.id];
    const batch = await applyAgentRunChangesInOrder({ ownerUserId: 'owner-a', workspaceId: 'ws-a', agentRunIds: order }, actions);

    assert.deepEqual(batch.runs.map((run) => run.runId), runs.map((run) => run.runId), 'the shared-workspace Run has no worktree and is skipped');
    assert.deepEqual(batch.runs.map((run) => run.status), runs.map((_, index) => (index === 6 ? 'conflict' : 'applied')));
    assert.deepEqual(batch.runs[6].conflicts, ['file-02.txt']);
    for (let index = 0; index < 14; index += 1) {
      const own = read(`file-${String(index).padStart(2, '0')}.txt`);
      if (index === 6) assert.doesNotMatch(read('file-02.txt'), /run 6/);
      else if (index === 9) assert.match(own, /run 9\n$/);
      else assert.match(own, new RegExp(`file ${index} ten \\(run ${index}\\)\\n`));
      assert.equal(fs.existsSync(runs[index].cwd), index === 6, `only the conflicting Run keeps its worktree (${index})`);
    }
    assert.match(read('file-03.txt'), /file 3 ten \(run 3\)\n[\s\S]*file 3 thirty-five \(run 9\)\n/);
    assert.equal(git(repo, 'ls-files', '-u'), '');

    assert.equal(batch.changes?.status, 'conflict');
    assert.equal(batch.changes?.worktrees, 14);
    assert.deepEqual(batch.changes?.conflicts, [{ agentRunId: runs[6].runId, files: ['file-02.txt'] }]);
    assert.deepEqual(batch.changes?.files.find((file) => file.path === 'file-02.txt'), { path: 'file-02.txt', added: 2, removed: 2 });
    assert.deepEqual(batch.changes?.files.find((file) => file.path === 'file-03.txt'), { path: 'file-03.txt', added: 2, removed: 2 });
    assert.equal(batch.changes?.files.length, 13, 'Run 6 changed only file-02.txt, and Run 9 two files');

    // Applying again after the user settles the conflict picks up only what is left.
    const again = await applyAgentRunChangesInOrder({ ownerUserId: 'owner-a', workspaceId: 'ws-a', agentRunIds: order }, actions);
    assert.deepEqual(again.runs.map((run) => run.status), batch.runs.map((run) => run.status));
    await actions.discard('owner-a', runs[6].runId, request);
    const settled = await applyAgentRunChangesInOrder({ ownerUserId: 'owner-a', workspaceId: 'ws-a', agentRunIds: order }, actions);
    assert.equal(settled.changes?.status, 'applied');
    assert.equal(settled.changes?.conflicts, undefined);
  });

  test('the script workflow end hook applies its writing steps in effect order and returns the card Changes', async () => {
    const first = await worktreeRun((worktree) => write(worktree, 'file-00.txt', read('file-00.txt').replace('file 0 10\n', 'file 0 ten\n')));
    const second = await worktreeRun((worktree) => write(worktree, 'file-01.txt', read('file-01.txt').replace('file 1 10\n', 'file 1 ten\n')));
    const hook = workflowApplyHook(actions);
    const ref = { runId: 'wfr_000000000000000000000001', ownerUserId: 'owner-a', workspaceId: 'ws-a', callerNodeId: 'n-caller' };

    assert.equal(await hook({ ...ref, status: 'completed', writingRuns: [] }), null, 'no step wrote in a worktree');

    const changes = await hook({
      ...ref, status: 'completed',
      writingRuns: [first, second].map((run, index) => ({ agentRunId: run.runId, nodeId: `n-${index}`, key: `k-${index}` })),
    });
    assert.equal(changes?.status, 'applied');
    assert.equal(changes?.worktrees, 2);
    assert.deepEqual(changes?.files.map((file) => file.path), ['file-00.txt', 'file-01.txt']);
    assert.match(read('file-00.txt'), /file 0 ten\n/);
    assert.match(read('file-01.txt'), /file 1 ten\n/);
    assert.equal(applyRow(first.runId).apply_status, 'applied');
    assert.equal(applyRow(second.runId).apply_status, 'applied');
  });

  test("the script workflow card's Discard drops what was not applied, and a conflict names its step", async () => {
    const applied = await worktreeRun((worktree) => write(worktree, 'file-04.txt', read('file-04.txt').replace('file 4 10\n', 'file 4 ten\n')));
    const left = await worktreeRun((worktree) => write(worktree, 'file-05.txt', read('file-05.txt').replace('file 5 10\n', 'file 5 ten\n')));
    await actions.apply('owner-a', applied.runId, request);
    const ref = { runId: 'wfr_000000000000000000000002', ownerUserId: 'owner-a', workspaceId: 'ws-a', callerNodeId: 'n-caller' };
    const writingRuns = [applied, left].map((run, index) => ({ agentRunId: run.runId, nodeId: `n-${index}`, key: `k-${index}` }));
    const discard = workflowDiscardHook(actions);
    assert.equal(await discard({ ...ref, status: 'completed', writingRuns: [] }), null);
    const changes = await discard({ ...ref, status: 'completed', writingRuns });
    assert.equal(applyRow(applied.runId).apply_status, 'applied', 'an applied Run stays applied');
    assert.equal(applyRow(left.runId).apply_status, 'discarded');
    assert.equal(changes?.worktrees, 2);
    assert.doesNotMatch(read('file-05.txt'), /file 5 ten\n/);

    // A conflict at the end is listed by the step that made it.
    const first = await worktreeRun((worktree) => write(worktree, 'file-06.txt', read('file-06.txt').replace('file 6 10\n', 'file 6 first\n')));
    const clash = await worktreeRun((worktree) => write(worktree, 'file-06.txt', read('file-06.txt').replace('file 6 10\n', 'file 6 second\n')));
    const ended = await workflowApplyHook(actions)({ ...ref, status: 'completed', writingRuns: [
      { agentRunId: first.runId, nodeId: 'n-first', key: 'k-first' }, { agentRunId: clash.runId, nodeId: 'n-clash', key: 'k-clash' },
    ] });
    assert.equal(ended?.status, 'conflict');
    assert.deepEqual(ended?.conflicts, [{ agentRunId: clash.runId, nodeId: 'n-clash', files: ['file-06.txt'] }]);
  });

  test('refuses Runs it cannot apply safely and leaves the checkout alone', async () => {
    const running = await worktreeRun((worktree) => write(worktree, 'app.txt', 'running\n'), 'running');
    await assert.rejects(actions.apply('owner-a', running.runId, request), rejectsWith('invalid_action'));
    const finished = await worktreeRun((worktree) => write(worktree, 'app.txt', 'finished\n'));
    await assert.rejects(actions.apply('owner-b', finished.runId, { version: 1, workspaceId: 'ws-b' }), rejectsWith('not_found'));
    await assert.rejects(actions.apply('owner-b', finished.runId, request), rejectsWith('not_found'));

    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'outside\n');
    const escaping = await worktreeRun((worktree) => fs.symlinkSync(outside, path.join(worktree, 'escape-link')));
    const before = checkoutState();
    await assert.rejects(actions.apply('owner-a', escaping.runId, request), rejectsWith('symlink_escape'));
    assert.equal(checkoutState(), before);
    assert.equal(fs.existsSync(path.join(repo, 'escape-link')), false);

    // The workspace folder now names another repository: the Run's changes do not go there.
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    git(other, 'init', '-q', '-b', 'main');
    getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?').run(other, 'ws-a');
    await assert.rejects(actions.apply('owner-a', finished.runId, request), rejectsWith('target_mismatch'));
    assert.equal(fs.readdirSync(other).filter((name) => name !== '.git').length, 0);
    getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?').run(repo, 'ws-a');
    assert.equal((await actions.apply('owner-a', finished.runId, request)).status, 'applied');
    assert.equal(read('app.txt'), 'finished\n');
  });

  test('refuses to write through a symlinked directory in the checkout that git does not track', async () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    write(repo, '.gitignore', 'linkdir\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore linkdir');
    fs.symlinkSync('../outside', path.join(repo, 'linkdir'));
    const planting = await worktreeRun((worktree) => {
      write(worktree, '.gitignore', '');
      write(worktree, 'linkdir/planted.txt', 'planted\n');
    });
    const before = checkoutState();
    await assert.rejects(actions.changes('owner-a', planting.runId, request), rejectsWith('symlink_escape'));
    await assert.rejects(actions.apply('owner-a', planting.runId, request), rejectsWith('symlink_escape'));
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(checkoutState(), before);
    assert.equal(read('.gitignore'), 'linkdir\n');

    // A file where the Run makes a directory is a conflict, and nothing is written.
    const nested = await worktreeRun((worktree) => write(worktree, 'new/file.txt', 'from the run\n'));
    write(repo, 'new', 'mine\n');
    const blocked = checkoutState();
    const result = await actions.apply('owner-a', nested.runId, request);
    assert.equal(result.status, 'conflict');
    assert.deepEqual(result.conflicts, ['new/file.txt']);
    assert.equal(checkoutState(), blocked);
    assert.equal(read('new'), 'mine\n');
  });

  test('refuses a Run\'s symlinks that reach outside the checkout through other symlinks', async () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    write(repo, '.gitignore', 'linkdir\n');
    git(repo, 'add', '.gitignore');
    git(repo, 'commit', '-q', '-m', 'ignore linkdir');
    fs.symlinkSync('../outside', path.join(repo, 'linkdir'));
    const escapes: Array<Record<string, string>> = [
      { x: '.', up: 'x/..' },
      { hop: '.', via: 'hop/linkdir/planted.txt' },
      // The same chain on a case-insensitive file system, such as macOS.
      { Hop: '.', via: 'hop/linkdir/planted.txt' },
      { via: 'linkdir/planted.txt' },
    ];
    for (const links of escapes) {
      const run = await worktreeRun((worktree) => {
        for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(worktree, name));
      });
      const before = checkoutState();
      await assert.rejects(actions.apply('owner-a', run.runId, request), rejectsWith('symlink_escape'), JSON.stringify(links));
      assert.equal(checkoutState(), before);
      for (const name of Object.keys(links)) assert.equal(fs.existsSync(path.join(repo, name)), false);
    }

    const inside = await worktreeRun((worktree) => {
      fs.mkdirSync(path.join(worktree, 'sub'));
      fs.symlinkSync('../app.txt', path.join(worktree, 'sub', 'app-link'));
    });
    assert.equal((await actions.apply('owner-a', inside.runId, request)).status, 'applied');
    assert.equal(fs.readlinkSync(path.join(repo, 'sub', 'app-link')), '../app.txt');
  });

  test('routes list, apply and discard a Run\'s changes for its owner only', async () => {
    const first = await worktreeRun((worktree) => write(worktree, 'notes.txt', 'from the run\n'));
    const second = await worktreeRun((worktree) => write(worktree, 'old.txt', 'kept out\n'));
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.user = { id: String(req.headers['x-test-user'] ?? 'owner-a') }; next(); });
    const router = express.Router();
    mountAgentRunActionRoutes(router, { actions, operationId: () => 'op' });
    app.use('/api', router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent-runs`;
    const call = async (method: string, url: string, body?: unknown, user = 'owner-a') => {
      const response = await fetch(url, {
        method, headers: { 'content-type': 'application/json', 'x-test-user': user }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };

    const listed = await call('GET', `${base}/${first.runId}/changes?workspaceId=ws-a`);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.files, [{ path: 'notes.txt', added: 1, removed: 1 }]);
    assert.equal((await call('POST', `${base}/${first.runId}/apply`, request, 'owner-b')).status, 404);
    assert.equal((await call('POST', `${base}/${first.runId}/apply`, { version: 1 })).status, 400);
    const applied = await call('POST', `${base}/${first.runId}/apply`, request);
    assert.equal(applied.status, 200);
    assert.equal(applied.body.status, 'applied');
    assert.equal(read('notes.txt'), 'from the run\n');
    const discarded = await call('POST', `${base}/${second.runId}/discard`, request);
    assert.equal(discarded.status, 200);
    assert.equal(discarded.body.status, 'discarded');
    assert.equal(fs.existsSync(second.cwd), false);
    assert.equal(read('old.txt'), 'old\n');
  });
});
