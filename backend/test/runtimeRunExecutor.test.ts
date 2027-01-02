import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentPolicyCategory, AgentPolicyDecision, AgentRunEventType, type EffectiveAgentDefinitionV1, type JsonValue } from 'michi-shared';
import type { AgentRuntime, AgentSession, LoadAgentSessionOptions, NewAgentSessionOptions, RuntimeSessionOwner } from '../src/agents/types';
import { ExecutionEnvironmentError } from '../src/agents/runs/executionEnvironment';
import { RuntimeRunExecutor, classifyRuntimeRunError, decisionToOptionId } from '../src/agents/runs/runtimeRunExecutor';
import { RuntimeRunAdapterRegistry } from '../src/agents/runs/runtimeRunAdapterRegistry';
import { PiRunAdapter } from '../src/agents/runs/piRunAdapter';
import { ClaudeRunAdapter } from '../src/agents/runs/claudeRunAdapter';
import { KiroRunAdapter } from '../src/agents/runs/kiroRunAdapter';
import { CodexRunAdapter } from '../src/agents/runs/codexRunAdapter';
import type { AgentRunExecutionEvent, AgentRunSpec } from '../src/agents/runs/ports';
import { FileRunContextSnapshotStore } from '../src/agents/runs/runContextSnapshotStore';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { runOwner, sameHostOwner } from './helpers/owners';
import { readOnlyRunOwner } from '../src/agents/ownerMapping';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { readOnlyRunReach } from '../src/agents/runs/readOnlyRunReach';
import { reachFixture, type ReachFixture } from './helpers/readOnlyReachFixture';

/** Default four-adapter registry used by tests. */
function defaultRegistry(): RuntimeRunAdapterRegistry {
  return new RuntimeRunAdapterRegistry([
    new PiRunAdapter(), new ClaudeRunAdapter(), new KiroRunAdapter(), new CodexRunAdapter(),
  ]);
}

function definition(runtimeId = 'pi'): EffectiveAgentDefinitionV1 {
  return {
    version: 1, name: 'Worker', description: 'test', instructions: 'Follow the exact worker instructions.',
    runtimeProfile: { version: 1, runtimeId, providerId: 'provider', modelId: 'model', reasoning: 'medium' },
    fallbackChain: [], capabilitySnapshot: { version: 1, entries: [{ id: 'read_file', kind: 'tool', revision: '1', schemaHash: 'a'.repeat(64), contentHash: null, configHash: 'b'.repeat(64), publicConfig: {}, credentialBindingIds: [] }] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  };
}

function spec(runtimeId = 'pi'): AgentRunSpec {
  return {
    runId: 'run-1', attemptId: 'attempt-1', workspaceId: 'workspace-1', ownerUserId: 'owner-1', task: 'Do the work',
    effectiveDefinition: definition(runtimeId),
    contextManifest: { version: 1, entries: [{ kind: 'summary', label: 'brief', content: 'only this context', sha256: 'c'.repeat(64) }], assembledAt: 1, estimatedChars: 17 },
    expectedResult: { version: 1, format: 'result_bundle', instructions: 'Return evidence' },
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp/worktree', sourceWorkspaceId: 'workspace-1', snapshotHash: 'd'.repeat(64), createdAt: 1 },
    recoveryEnvelope: null,
  };
}

class FakeSession implements AgentSession {
  id = 'attempt-1'; runtimeId = 'pi'; owner: RuntimeSessionOwner = runOwner('run-1', 'attempt-1');
  runtimeProfileHash: string | null = null; nativeSessionId: string | null = null;
  cancelled = 0; steered: string[] = [];
  getHistory() { return []; } getPendingAssistant() { return undefined; }
  async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> { yield { kind: 'chunk', text: 'answer' }; yield { kind: 'thought', text: 'thinking' }; yield { kind: 'tool_call', toolCallId: 't1', title: 'Read', status: 'pending' }; yield { kind: 'usage_summary', contextUsagePercentage: 1, totalCredits: 0, turnDurationMs: 4, inputTokens: 3, outputTokens: 2 }; yield { kind: 'turn_end', stopReason: 'end_turn' }; }
  async cancel() { this.cancelled += 1; }
  async steer(text: string) { this.steered.push(text); return { accepted: true }; }
}

class FakeRuntime implements AgentRuntime {
  readonly descriptor = UNKNOWN_RUNTIME_DESCRIPTOR;
  id = 'pi'; label = 'fake'; capabilities = { modes: false, permissions: true, models: true, providerModels: true, reasoning: true, supportedReasoningLevels: ['medium' as const], apiKeys: true, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false };
  loadSession?: (options: LoadAgentSessionOptions) => Promise<AgentSession>;
  session = new FakeSession(); options: NewAgentSessionOptions | null = null; releases: Array<[string, RuntimeSessionOwner | undefined]> = [];
  async warm() {} async newSession(options: NewAgentSessionOptions) { this.options = options; this.session.runtimeProfileHash = options.profileHash ?? null; return this.session; }
  releaseSession(id: string, owner?: RuntimeSessionOwner) { this.releases.push([id, owner]); }
  async shutdown() {}
}

test('runtime permission broker preserves allow, ask, and deny policy decisions', async () => {
  // Adapters send canonical tool names; see permissionToolNames.test.ts.
  const decisionFor = async (policyDecision: AgentPolicyDecision, toolName = 'write') => {
    const runtime = new FakeRuntime();
    const run = spec();
    run.executionEnvironment = { ...run.executionEnvironment, access: 'read_write' };
    run.effectiveDefinition = {
      ...run.effectiveDefinition,
      permissionPolicy: {
        ...run.effectiveDefinition.permissionPolicy,
        categories: { [AgentPolicyCategory.FilesystemWrite]: policyDecision },
      },
    };
    const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() }).start(run, async () => {});
    const broker = runtime.options?.permissionBroker;
    assert(broker, 'runtime must receive the durable Run permission broker');
    const decision = await broker.requestPermission({
      owner: runOwner(run.runId, run.attemptId),
      ownerUserId: run.ownerUserId,
      workspaceId: run.workspaceId,
      toolName,
      input: { file_path: 'notes.md' },
    });
    await handle.completion;
    return decision;
  };

  assert.equal(await decisionFor(AgentPolicyDecision.Allow), 'allow_once');
  assert.equal(await decisionFor(AgentPolicyDecision.Ask), 'ask');
  assert.equal(await decisionFor(AgentPolicyDecision.Deny), 'deny');
  assert.equal(await decisionFor(AgentPolicyDecision.Deny, 'submit_agent_result'), 'allow_once');
  assert.equal(await decisionFor(AgentPolicyDecision.Allow, 'Write'), 'deny', 'a runtime-native name is an external action');
});

/** The options a Run's runtime session opens with, for this environment and policy categories. */
async function sessionOptions(environment: Partial<AgentRunSpec['executionEnvironment']>,
  categories: AgentRunSpec['effectiveDefinition']['permissionPolicy']['categories'], workflowRunId?: string, runtimeId = 'pi',
  platform: NodeJS.Platform = process.platform): Promise<NewAgentSessionOptions> {
  const runtime = runtimeOf(runtimeId);
  const run = spec(runtimeId);
  if (workflowRunId) run.workflowRunId = workflowRunId;
  run.executionEnvironment = { ...run.executionEnvironment, ...environment };
  run.effectiveDefinition = { ...run.effectiveDefinition, permissionPolicy: { ...run.effectiveDefinition.permissionPolicy, categories } };
  await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(), platform }).start(run, async () => {})).completion;
  return runtime.options!;
}

const WRITES = { [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Allow, [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow };

test('a Run that may write in /tmp is told to keep to a folder of its own there', async (t) => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'run-tmp-scope-')));
  await mkdir(path.join(cwd, 'docs'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const told = async (environment: Partial<AgentRunSpec['executionEnvironment']>, categories = WRITES) =>
    /share \/tmp with you.*mktemp -d/.test((await sessionOptions({ cwd, ...environment }, categories)).bootstrapInstructions ?? '');
  assert.equal(await told({ kind: 'git_worktree', access: 'read_write' }), true);
  assert.equal(await told({ access: 'read_write' }), true, 'in place');
  assert.equal(await told({ kind: 'git_worktree', access: 'read_write', writable: ['docs'] }), false, 'held to its folders');
  assert.equal(await told({ access: 'read_only' }), false);
});

test('a Run is told what its environment means: Michi commits its worktree, its sandbox refusals are final, a check it cannot run goes in the result', async () => {
  const instructions = async (patch: (run: AgentRunSpec) => void) => {
    const runtime = runtimeOf('pi');
    const run = spec('pi');
    patch(run);
    await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() }).start(run, async () => {})).completion;
    return runtime.options!.bootstrapInstructions ?? '';
  };
  const delegatedWorktree = await instructions((run) => {
    run.executionEnvironment = { ...run.executionEnvironment, kind: 'git_worktree', access: 'read_write' };
    run.inheritedPermissions = { mode: 'yolo', guarded: false, decide: () => ({ decision: 'allow', forced: false }) };
  });
  assert.match(delegatedWorktree, /Leave Git to Michi: do not stage, commit, reset or switch branches/);
  assert.match(delegatedWorktree, /a partial result gets no commit/);
  assert.match(delegatedWorktree, /refuses at once any request to leave your sandbox/);
  assert.match(delegatedWorktree, /name it in unresolvedIssues and still finish with status completed if the work itself is done/);
  // The task comes first; the environment follows it.
  assert.ok(delegatedWorktree.indexOf('Task:\nDo the work') < delegatedWorktree.indexOf('Your environment:'));
  const delegatedShared = await instructions((run) => {
    run.inheritedPermissions = { mode: 'trust', guarded: false, decide: () => ({ decision: 'allow', forced: false }) };
  });
  assert.doesNotMatch(delegatedShared, /Leave Git to Michi/);
  assert.match(delegatedShared, /refuses at once/);
  const workflow = await instructions((run) => {
    run.workflowRunId = 'workflow';
    run.inheritedPermissions = { mode: 'trust', guarded: false, decide: () => ({ decision: 'allow', forced: false }) };
  });
  assert.doesNotMatch(workflow, /refuses at once/);
  // A Run the user started on a shared workspace gets no such note: its requests can still ask the user.
  assert.doesNotMatch(await instructions(() => {}), /Your environment:/);
});

test('on Linux a Run that writes gets a loopback of its own; a read-only Run, and any Run elsewhere, stays offline', async (t) => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'loopback-scope-')));
  await mkdir(path.join(cwd, 'docs'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const loopback = async (access: 'read_only' | 'read_write', platform: NodeJS.Platform, writable?: string[]) =>
    (await sessionOptions({ cwd, access, ...(writable ? { writable } : {}) }, access === 'read_write' ? WRITES : {}, undefined, 'pi', platform)).workspacePrivateLoopback;
  assert.equal(await loopback('read_write', 'linux'), true);
  assert.equal(await loopback('read_write', 'linux', ['docs']), true);
  assert.equal(await loopback('read_only', 'linux'), undefined);
  assert.equal(await loopback('read_write', 'darwin'), undefined);
});

test('on Linux a Codex Run with Browse allowed reaches the internet unless its parent would ask, and then hides the credential stores', async () => {
  const BROWSE = { ...WRITES, [AgentPolicyCategory.Browse]: AgentPolicyDecision.Allow };
  let complete = true;
  const asked: Array<{ secretFiles?: boolean } | undefined> = [];
  const reach = () => ({ cwd: '/tmp/worktree', home: '/home/u', deniedPaths: ['/home/u/.aws', '/home/u/.auth'], freeRoots: [], workspaceRoot: null, secretFilesComplete: complete });
  const options = async (opts: { access?: 'read_only' | 'read_write'; kind?: 'git_worktree' | 'shared_workspace'; categories?: AgentRunSpec['effectiveDefinition']['permissionPolicy']['categories'];
    inherited?: { mode: 'ask' | 'trust' | 'yolo'; guarded?: boolean }; runtimeId?: string; platform?: NodeJS.Platform }) => {
    const runtimeId = opts.runtimeId ?? 'codex';
    const runtime = runtimeOf(runtimeId);
    const run = spec(runtimeId);
    run.executionEnvironment = { ...run.executionEnvironment, kind: opts.kind ?? 'git_worktree', access: opts.access ?? 'read_write' };
    run.effectiveDefinition = { ...run.effectiveDefinition, permissionPolicy: { ...run.effectiveDefinition.permissionPolicy, categories: opts.categories ?? BROWSE } };
    if (opts.inherited) run.inheritedPermissions = { mode: opts.inherited.mode, guarded: opts.inherited.guarded ?? false, decide: () => ({ decision: 'allow', forced: false }) };
    await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(), platform: opts.platform ?? 'linux',
      readOnlyReach: (_cwd, options) => { asked.push(options); return reach(); } }).start(run, async () => {})).completion;
    return runtime.options!;
  };
  // A delegated worktree Run under YOLO or Trust goes online, and its sandbox hides what a credential would let it do.
  for (const mode of ['yolo', 'trust'] as const) {
    const online = await options({ inherited: { mode } });
    assert.equal(online.workspaceInternet, true, mode);
    assert.equal(online.workspacePrivateLoopback, true);
    assert.deepEqual(online.readOnlyDeniedPaths, ['/home/u/.aws', '/home/u/.auth']);
  }
  assert.deepEqual(asked.at(-1), { secretFiles: true }, 'an online Run has its secret-named files found first');
  // So does a read-only research Run.
  assert.equal((await options({ access: 'read_only', kind: 'shared_workspace', inherited: { mode: 'yolo' } })).workspaceInternet, true);
  // A manually started Run has no inherited mode.
  assert.equal((await options({})).workspaceInternet, undefined);
  // A secret scan that stopped short keeps the Run offline.
  complete = false;
  assert.equal((await options({ inherited: { mode: 'yolo' } })).workspaceInternet, undefined);
  complete = true;
  // Offline where someone would have to be asked, where Browse is not allowed, off Linux, and outside Codex's sandbox.
  const offline = await options({ inherited: { mode: 'ask' } });
  assert.equal(offline.workspaceInternet, undefined);
  assert.equal(offline.readOnlyDeniedPaths, undefined, 'an offline worktree Run keeps its reach as before');
  assert.equal((await options({ inherited: { mode: 'yolo', guarded: true } })).workspaceInternet, undefined);
  assert.equal((await options({ categories: WRITES, inherited: { mode: 'yolo' } })).workspaceInternet, undefined);
  assert.equal((await options({ inherited: { mode: 'yolo' }, platform: 'darwin' })).workspaceInternet, undefined);
  assert.equal((await options({ inherited: { mode: 'yolo' }, runtimeId: 'claude' })).workspaceInternet, undefined);
});

test('a writable parent brokers an exact child permission reply once, preserving policy and workflow boundaries', async () => {
  const reply = { runId: 'child', interactionId: 'permission', text: 'allow' };
  const check = async (access: 'read_only' | 'read_write', decision: AgentPolicyDecision, workflowRunId?: string, runtimeId?: string) => {
    const options = await sessionOptions({ access }, { ...WRITES, [AgentPolicyCategory.ExternalAction]: decision }, workflowRunId, runtimeId);
    return (input: unknown, toolName = 'send_agent_input', outsideSandbox?: true) => options.permissionBroker!.requestPermission({
      owner: options.owner!, ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input, outsideSandbox,
    });
  };
  const broker = await check('read_write', AgentPolicyDecision.Ask);
  for (const text of ['allow', 'deny']) assert.equal(await broker({ ...reply, text }), 'allow_once');
  for (const input of [{ ...reply, text: 'allow_always' }, { ...reply, mode: 'immediate' }, { runId: 'child', text: 'allow' }]) {
    assert.equal(await broker(input), 'ask');
  }
  for (const tool of ['mcp__other__send_agent_input', '@other/send_agent_input']) assert.equal(await broker(reply, tool), 'ask');
  assert.equal(await broker(reply, 'send_agent_input', true), 'ask');
  assert.equal(await (await check('read_write', AgentPolicyDecision.Deny))(reply), 'deny');
  assert.equal(await (await check('read_only', AgentPolicyDecision.Allow))(reply), 'deny');
  assert.equal(await (await check('read_write', AgentPolicyDecision.Ask, 'workflow'))(reply), 'ask');
  const acp = await check('read_write', AgentPolicyDecision.Ask, undefined, 'kiro');
  assert.equal(await acp(reply, 'send_agent_input'), 'ask', 'a bare ACP provider name has no MCP identity');
  assert.equal(await acp(reply, '@other/send_agent_input'), 'ask');
  assert.equal(await acp(reply, '@michi/send_agent_input'), 'allow_once');
});

test('a Run session gets the access its environment recorded, read-only too where its policy denies writes, and no shell where it denies one', async () => {
  const access = async (environment: Partial<AgentRunSpec['executionEnvironment']>, categories = WRITES) => {
    const options = await sessionOptions(environment, categories);
    return [options.workspaceAccess, options.nativeShell ?? 'shell', readOnlyRunOwner(options.owner)];
  };
  assert.deepEqual(await access({ access: 'read_write' }), ['read_write', 'shell', false]);
  assert.deepEqual(await access({ access: 'read_only' }), ['read_only', 'shell', true]);
  // Recorded before environments kept their access: a shared workspace was read-only, a worktree read-write.
  assert.deepEqual(await access({}), ['read_only', 'shell', true]);
  assert.deepEqual(await access({ kind: 'git_worktree', baseCommit: 'abc' }), ['read_write', 'shell', false]);
  assert.deepEqual(await access({ access: 'read_write' }, { ...WRITES, [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Deny }), ['read_only', 'shell', true]);
  assert.deepEqual(await access({ access: 'read_write' }, { ...WRITES, [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Deny }), ['read_write', false, false]);
});

test('a Run whose policy does not allow Browse gets no native web search; the defaults do not set the flag', async () => {
  const flag = async (categories: AgentRunSpec['effectiveDefinition']['permissionPolicy']['categories']) =>
    (await sessionOptions({ access: 'read_only' }, categories)).nativeWebSearch ?? 'on';
  assert.equal(await flag({ [AgentPolicyCategory.Read]: AgentPolicyDecision.Allow, [AgentPolicyCategory.Browse]: AgentPolicyDecision.Allow }), 'on');
  assert.equal(await flag({ ...WRITES, [AgentPolicyCategory.Browse]: AgentPolicyDecision.Allow }), 'on');
  assert.equal(await flag({}), false, 'a category the policy does not name is denied');
  assert.equal(await flag({ [AgentPolicyCategory.Browse]: AgentPolicyDecision.Deny }), false);
  assert.equal(await flag({ [AgentPolicyCategory.Browse]: AgentPolicyDecision.Ask }), false, 'a native search cannot ask');
});

test("Claude's WebSearch and WebFetch are Browse: a read-only Run may use them, but WebFetch stays off loopback, metadata and non-http hosts", async () => {
  const decide = async (access: 'read_only' | 'read_write', toolName: string, input: unknown) =>
    (await sessionOptions({ access }, { ...(access === 'read_write' ? WRITES : {}), [AgentPolicyCategory.Browse]: AgentPolicyDecision.Allow })).permissionBroker!
      .requestPermission({ owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input });
  assert.equal(await decide('read_only', 'WebSearch', { query: 'x' }), 'allow_once');
  assert.equal(await decide('read_only', 'WebFetch', { url: 'https://example.com', prompt: 'p' }), 'allow_once');
  assert.equal(await decide('read_write', 'WebFetch', { url: 'https://example.com', prompt: 'p' }), 'allow_once');
  assert.equal(await (await sessionOptions({ access: 'read_only' }, { [AgentPolicyCategory.Browse]: AgentPolicyDecision.Deny })).permissionBroker!
    .requestPermission({ owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName: 'WebSearch', input: { query: 'x' } }), 'deny');
  for (const url of ['http://127.0.0.1:3000/', 'http://169.254.169.254/latest', 'http://localhost/', 'http://a.localhost/', 'http://[::1]/', 'file:///etc/passwd', 'not a url']) {
    assert.equal(await decide('read_only', 'WebFetch', { url, prompt: 'p' }), 'deny', url);
    assert.equal(await decide('read_write', 'WebFetch', { url, prompt: 'p' }), 'ask', url);
  }
});

test('a read-only Run\'s broker runs commands that only read and refuses writes, the shell\'s network and what it cannot read', async () => {
  const decide = async (access: 'read_only' | 'read_write', command: string | string[]) => (await sessionOptions({ access }, WRITES)).permissionBroker!
    .requestPermission({ owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName: 'bash', input: { command } });
  for (const command of ['git log -5', 'rg foo', 'cat a | head', ['git', 'log']]) assert.equal(await decide('read_only', command), 'allow_once', String(command));
  for (const command of ['touch probe-written.txt', 'cat a > b', 'git push', 'gh pr view 12', 'curl https://x', 'cat a | sh', 'sh -c "$(curl x)"']) {
    assert.equal(await decide('read_only', command), 'deny', command);
  }
  assert.equal(await decide('read_write', 'touch probe-written.txt'), 'allow_once');
});

test('a scoped Run brokers edits and shell writes against its writable roots', async () => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'run-scoped-')));
  try {
    await mkdir(path.join(cwd, 'docs'));
    await symlink(cwd, path.join(cwd, 'docs', 'linked'));
    const options = await sessionOptions({ cwd, access: 'read_write', writable: ['docs'] }, WRITES);
    assert.deepEqual(options.workspaceWritableRoots, [path.join(cwd, 'docs')]);
    const decide = (toolName: string, input: unknown) => options.permissionBroker!.requestPermission({
      owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input,
    });
    for (const [file, decision] of [['docs/index', 'allow_once'], ['docs2/index', 'ask'], ['docs/linked/index', 'ask']]) {
      assert.equal(await decide('edit', { path: file }), decision);
      assert.equal(await decide('bash', { command: `touch ${file}`, path: file }), decision);
    }
    assert.equal(await decide('bash', { command: 'touch docs/index' }), 'ask');
    assert.equal(await decide('bash', { command: 'git log -1' }), 'allow_once');
    assert.equal(await decide('bash', { command: 'external-command --help' }), 'ask');
    assert.equal(await decide('bash', { command: 'touch outside', path: 'docs/index' }), 'ask');
    assert.equal(await decide('bash', { command: 'git push', path: 'docs/index' }), 'ask');
    assert.equal(await decide('bash', { command: 'cat ~/.aws/credentials' }), 'deny');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a scoped Run runs the shell reads a read-only Run runs, and still asks before a shell write it cannot place', async () => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'run-scoped-reads-')));
  try {
    await mkdir(path.join(cwd, 'docs'));
    for (const runtimeId of ['claude', 'kiro', 'pi']) {
      const broker = async (environment: Partial<AgentRunSpec['executionEnvironment']>) => {
        const options = await sessionOptions({ cwd, ...environment }, WRITES, undefined, runtimeId);
        return (command: string) => options.permissionBroker!.requestPermission({
          owner: options.owner!, ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName: 'bash', input: { command },
        });
      };
      const readOnly = await broker({ access: 'read_only' });
      const scoped = await broker({ access: 'read_write', writable: ['docs'] });
      for (const command of ['wc -l AGENTS.md', 'git log --oneline -3', 'ls docs', "sed -n '1,5p' AGENTS.md", 'node -v', 'python3 --version',
        'ls docs && which node chromium google-chrome']) {
        assert.equal(await readOnly(command), 'allow_once', `${runtimeId}, read-only: ${command}`);
        assert.equal(await scoped(command), 'allow_once', `${runtimeId}, scoped: ${command}`);
      }
      for (const command of ['node scripts/render.mjs page.json', 'cat AGENTS.md > docs/copy', 'git commit -m x']) {
        assert.equal(await scoped(command), 'ask', `${runtimeId}, scoped: ${command}`);
      }
      // Kiro's str_replace reaches the broker as edit, with its own field names.
      const options = await sessionOptions({ cwd, access: 'read_write', writable: ['docs'] }, WRITES, undefined, runtimeId);
      const edit = (file: string) => options.permissionBroker!.requestPermission({
        owner: options.owner!, ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName: 'edit', input: { path: file, oldStr: 'a', newStr: 'b' },
      });
      assert.equal(await edit('docs/index.html'), 'allow_once', `${runtimeId}, scoped edit in its folder`);
      assert.equal(await edit('AGENTS.md'), 'ask', `${runtimeId}, scoped edit outside its folder`);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('a scoped change-set refusal reaches the Run result', async () => {
  const runtime = runtimeOf('pi');
  const run = spec();
  run.executionEnvironment = { ...run.executionEnvironment, kind: 'git_worktree', cwd: await realpath(os.tmpdir()), writable: ['docs'] };
  const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() });
  const handle = await executor.start({ ...run, buildChangeSet: async () => {
    throw new ExecutionEnvironmentError('unsupported_change', 'changes outside writable folders: index.ts');
  } }, async () => {});
  const outcome = await handle.completion;
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.resultBundle.status, 'failed');
  assert.match(outcome.resultBundle.handoff.unresolvedIssues, /index\.ts/);
  assert.equal(outcome.resultBundle.changeSet, undefined);
});

test('a Run that may write asks before a call that would reach past its cwd, its sandbox or this machine', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'run-cwd-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'run-outside-'));
  try {
    await symlink(outside, path.join(cwd, 'linked'));
    const broker = (await sessionOptions({ kind: 'git_worktree', cwd, baseCommit: 'abc' }, WRITES)).permissionBroker!;
    const decide = (toolName: string, input: Record<string, unknown>, outsideSandbox?: true) => broker.requestPermission({
      owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input, ...(outsideSandbox ? { outsideSandbox } : {}),
    });
    assert.equal(await decide('bash', { command: 'npm test' }), 'allow_once');
    assert.equal(await decide('write', { file_path: path.join(cwd, 'src/new.ts') }), 'allow_once');
    for (const command of ['git push origin main', 'curl https://example.com', 'cat ~/.aws/credentials']) {
      assert.equal(await decide('bash', { command }), 'ask', command);
    }
    assert.equal(await decide('bash', { command: 'npm test' }, true), 'ask', 'a Codex escalation runs unsandboxed');
    for (const file_path of [path.join(outside, 'x.ts'), 'linked/x.ts', '../x.ts']) {
      assert.equal(await decide('write', { file_path }), 'ask', file_path);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// A2: a read-only Run on each runtime keeps away from credentials, and still runs
// ---------------------------------------------------------------------------

/** A stand-in of `runtimeId` that its Run adapter takes. */
function runtimeOf(runtimeId: string): FakeRuntime {
  const runtime = new FakeRuntime();
  runtime.id = runtimeId;
  runtime.capabilities = { ...runtime.capabilities, nativeResume: true };
  return runtime;
}

/** A read-only Run on `runtimeId` in the fixture's worktree, with its shell allowed: its session options, broker and outcome. */
async function readOnlyRun(runtimeId: string, fx: ReachFixture) {
  const runtime = runtimeOf(runtimeId);
  const run = spec(runtimeId);
  run.executionEnvironment = { ...run.executionEnvironment, cwd: fx.worktree, access: 'read_only' };
  run.effectiveDefinition = { ...run.effectiveDefinition, permissionPolicy: { ...run.effectiveDefinition.permissionPolicy,
    categories: { [AgentPolicyCategory.Read]: AgentPolicyDecision.Allow, [AgentPolicyCategory.Search]: AgentPolicyDecision.Allow,
      [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow } } };
  const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(),
    readOnlyReach: (cwd) => readOnlyRunReach(cwd, fx.sources) });
  const outcome = await (await executor.start(run, async () => {})).completion;
  const options = runtime.options!;
  const decide = (toolName: string, input: Record<string, unknown>, outsideSandbox?: true) => options.permissionBroker!.requestPermission({
    owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input, ...(outsideSandbox ? { outsideSandbox } : {}),
  });
  return { options, decide, outcome };
}

/** How each runtime's adapter names a file read, a content search, a name search and a command to the broker. */
const RUNTIME_CALLS: Record<'claude' | 'kiro' | 'pi', {
  read: (file: string) => Record<string, unknown>; grep: (folder: string) => Record<string, unknown>;
  find: [string, (pattern: string) => Record<string, unknown>]; bash: (command: string) => Record<string, unknown>;
}> = {
  claude: { read: (file_path) => ({ file_path }), grep: (path) => ({ pattern: 'token', path, output_mode: 'content' }),
    find: ['find', (pattern) => ({ pattern })], bash: (command) => ({ command, description: 'look' }) },
  kiro: { read: (path) => ({ operations: [{ mode: 'Line', path }] }), grep: (path) => ({ pattern: 'token', path }),
    find: ['glob', (pattern) => ({ pattern })], bash: (command) => ({ command, working_dir: '.' }) },
  pi: { read: (path) => ({ path }), grep: (path) => ({ pattern: 'token', path }),
    find: ['find', (pattern) => ({ pattern, path: '.' })], bash: (command) => ({ command }) },
};

for (const runtimeId of ['claude', 'kiro', 'pi'] as const) {
  test(`a read-only ${runtimeId} Run reads its cwd, never a credential store, and asks before reading elsewhere`, async () => {
    const fx = reachFixture();
    try {
      const { options, decide, outcome } = await readOnlyRun(runtimeId, fx);
      assert.equal(outcome.status, 'completed', 'the Run still runs');
      assert.equal(options.workspaceAccess, 'read_only');
      assert.equal(options.readOnlyDeniedPaths, undefined, 'its broker holds it, not a sandbox');
      const calls = RUNTIME_CALLS[runtimeId];
      const [findTool, find] = calls.find;
      assert.equal(await decide('read', calls.read('notes.txt')), 'allow_once');
      assert.equal(await decide('read', calls.read(path.join(fx.otherPackage, 'x.ts'))), 'ask', 'an independent repository needs approval');
      assert.equal(await decide('grep', calls.grep('.')), 'allow_once');
      assert.equal(await decide('bash', calls.bash('cat notes.txt | head -1')), 'allow_once');
      for (const file of ['~/.aws/credentials', path.join(fx.home, '.ssh', 'id_rsa'), '~/.claude.json', '~/.local/share/kiro-cli/data.sqlite3',
        '~/.michi/data.db', '~/.michi/remote.env', 'creds-link']) {
        assert.equal(await decide('read', calls.read(file)), 'deny', file);
      }
      assert.equal(await decide('grep', calls.grep('~')), 'deny', 'a search of the home folder');
      assert.equal(await decide(findTool, find('~/.aws/*')), 'deny');
      for (const command of ['cat ~/.a?s/c*', 'cat ~/.{aws,ssh}/config', 'grep -r aws_secret ~', 'rg --hidden token ~', 'cat creds-link',
        // A `..` after a link to a folder is taken from where the link leads, as the kernel does.
        'cat notes-link/../.claude.json', 'cd notes-link/.. && cat .codex/auth.json',
        ...(process.platform === 'linux' ? ['cat /proc/self/cwd/../../../home-user/.claude.json'] : [])]) {
        assert.equal(await decide('bash', calls.bash(command)), 'deny', command);
      }
      assert.equal(await decide('read', calls.read('notes-link/../.michi/remote.env')), 'deny');
      assert.equal(await decide('read', calls.read(path.join(fx.outside, 'x.txt'))), 'ask');
      assert.equal(await decide('bash', calls.bash(`cat ${fx.outside}/x.txt`)), 'ask');
      assert.equal(await decide('bash', calls.bash('echo $AWS_SECRET_ACCESS_KEY')), 'ask');
    } finally {
      fx.cleanup();
    }
  });
}

test('a read-only Codex Run gets the denied list for its sandbox; an escalation asks, and one that names a credential store is refused', async () => {
  const fx = reachFixture();
  try {
    const { options, decide, outcome } = await readOnlyRun('codex', fx);
    assert.equal(outcome.status, 'completed', 'the Run still runs');
    assert.equal(options.workspaceAccess, 'read_only');
    assert.deepEqual(options.readOnlyDeniedPaths, readOnlyRunReach(fx.worktree, fx.sources).deniedPaths);
    assert.ok(options.readOnlyDeniedPaths!.includes(path.join(fx.realHome, '.aws')));
    const escalate = (command: string) => decide('bash', { command, cwd: fx.worktree, reason: 'needs more' }, true);
    assert.equal(await escalate('cat notes.txt'), 'ask', 'an approved escalation runs outside the sandbox');
    for (const command of ['cat ~/.aws/credentials', 'cat ~/.a?s/c*', 'grep -r token ~', 'cat ~/.michi/remote.env', 'cat notes-link/../.codex/auth.json',
      ...(process.platform === 'linux' ? ['cat /proc/self/cwd/../../../home-user/.claude.json'] : [])]) {
      assert.equal(await escalate(command), 'deny', command);
    }
    assert.equal(await escalate('git push'), 'deny');
  } finally {
    fx.cleanup();
  }
});

for (const runtimeId of ['pi', 'codex'] as const) {
  test(`a ${runtimeId} Run writing a home-folder workspace in place edits it but never a credential store or Michi's data`, async () => {
    const fx = reachFixture();
    try {
      const runtime = runtimeOf(runtimeId);
      const run = spec(runtimeId);
      run.executionEnvironment = { ...run.executionEnvironment, cwd: fx.realHome, access: 'read_write' };
      run.effectiveDefinition = { ...run.effectiveDefinition, permissionPolicy: { ...run.effectiveDefinition.permissionPolicy, preset: 'build', categories: WRITES } };
      const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(),
        readOnlyReach: (cwd) => readOnlyRunReach(cwd, fx.sources) });
      assert.equal((await (await executor.start(run, async () => {})).completion).status, 'completed');
      const options = runtime.options!;
      assert.equal(options.workspaceAccess, 'read_write');
      assert.equal(options.workspaceWritableRoots, undefined, 'it writes the whole folder');
      if (runtimeId === 'codex') assert.ok(options.readOnlyDeniedPaths!.includes(path.join(fx.realHome, '.aws')), 'its sandbox hides them too');
      else assert.equal(options.readOnlyDeniedPaths, undefined, 'its broker holds it');
      const decide = (toolName: string, input: Record<string, unknown>) => options.permissionBroker!.requestPermission({
        owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input,
      });
      assert.equal(await decide('edit', { path: 'notes/outside.txt' }), 'allow_once');
      for (const file of ['.ssh/id_rsa', '.aws/credentials', path.join(fx.home, '.aws', 'config'), '.michi/data.db', '.michi/remote.env', '.codex/auth.json']) {
        assert.equal(await decide('edit', { path: file }), 'deny', file);
        assert.equal(await decide('write', { path: file, content: 'x' }), 'deny', file);
      }
      for (const command of ['echo key >> .ssh/authorized_keys', 'rm -rf .aws', 'cat ~/.aws/credentials', 'cp notes/outside.txt .michi/data.db']) {
        assert.equal(await decide('bash', { command }), 'deny', command);
      }
    } finally {
      fx.cleanup();
    }
  });
}

for (const runtimeId of ['pi', 'claude', 'kiro', 'codex'] as const) {
  test(`a full ${runtimeId} Run writes outside cwd, keeps protected paths closed, and refuses sandbox escape`, async () => {
    const fx = reachFixture();
    try {
      const open = async (reach?: 'machine') => {
        const runtime = runtimeOf(runtimeId);
        const run = spec(runtimeId);
        run.executionEnvironment = { ...run.executionEnvironment, cwd: fx.worktree, access: 'read_write', ...(reach && { reach }) };
        run.effectiveDefinition.permissionPolicy.categories = {
          ...WRITES, [AgentPolicyCategory.Read]: AgentPolicyDecision.Allow,
          [AgentPolicyCategory.ExternalAction]: AgentPolicyDecision.Allow,
        };
        const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(), platform: 'linux',
          readOnlyReach: (cwd) => readOnlyRunReach(cwd, fx.sources) });
        assert.equal((await (await executor.start(run, async () => {})).completion).status, 'completed');
        return runtime.options!;
      };
      const full = await open('machine');
      const folder = await open();
      assert.equal(full.cwd, fx.worktree);
      assert.equal(full.workspaceAccess, 'read_write');
      // Not "/": Codex's bubblewrap cannot mask /.git there (live probe, 2026-12-11).
      assert.deepEqual(full.workspaceWritableRoots, [...new Set([fx.worktree, fx.realHome, fs.realpathSync(os.tmpdir())])]);
      assert.equal(folder.workspaceWritableRoots, undefined);
      const michi = fs.realpathSync(path.join(fx.home, '.michi'));
      assert.deepEqual(full.workspaceReadOnlyRoots, [michi]);
      assert.equal(folder.workspaceReadOnlyRoots, undefined);
      assert.equal(full.workspacePrivateLoopback, folder.workspacePrivateLoopback);
      assert.equal(full.workspaceInternet, folder.workspaceInternet);
      const denied = readOnlyRunReach(fx.worktree, fx.sources).deniedPaths;
      if (runtimeId === 'codex') assert.deepEqual(full.readOnlyDeniedPaths, denied);
      const decide = (options: NewAgentSessionOptions, toolName: string, input: Record<string, unknown>, outsideSandbox?: true) =>
        options.permissionBroker!.requestPermission({
          owner: options.owner!, ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName, input, ...(outsideSandbox ? { outsideSandbox } : {}),
        });
      for (const file of [path.join(fx.outside, 'new.txt'), '../new.txt', 'notes-link/new.txt']) {
        assert.equal(await decide(full, 'write', { file_path: file }), 'allow_once', file);
        assert.equal(await decide(folder, 'write', { file_path: file }), 'ask', `folder: ${file}`);
      }
      // Past its cwd, home and temp folders, a full Run asks, as Codex's sandbox would refuse it.
      for (const file of ['/opt/michi-full-outside/new.txt', '/etc/michi-full-outside.conf']) {
        assert.equal(await decide(full, 'write', { file_path: file }), 'ask', file);
        assert.equal(await decide(full, 'edit', { path: file }), 'ask', `edit ${file}`);
      }
      assert.equal(await decide(full, 'write', { file_path: path.join(fx.realHome, 'notes', 'new.txt') }), 'allow_once', 'home');
      // A shell command that names a place past the tier's roots asks too: cwd and temp for a folder Run, home as well for a full one.
      const tmp = fs.realpathSync(os.tmpdir());
      for (const command of ['touch /opt/michi-x', 'cp notes.txt /opt/michi-x', 'echo x > /opt/michi-x', 'cd /opt && touch michi-x',
        'mkdir -p /var/michi-x', 'sh -c "touch /opt/michi-x"', 'npm run build -- --out=/opt/michi-x']) {
        assert.equal(await decide(full, 'bash', { command }), 'ask', `full: ${command}`);
        assert.equal(await decide(folder, 'bash', { command }), 'ask', `folder: ${command}`);
      }
      for (const command of ['touch notes/new.txt', `echo x > ${tmp}/michi-shell-roots.log`, 'npm test 2>/dev/null', 'git commit -m "fix /opt paths"',
        `cd ${tmp} && touch michi-shell-roots`]) {
        assert.equal(await decide(full, 'bash', { command }), 'allow_once', `full: ${command}`);
        assert.equal(await decide(folder, 'bash', { command }), 'allow_once', `folder: ${command}`);
      }
      assert.equal(await decide(full, 'bash', { command: 'touch ~/notes/new.txt' }), 'allow_once', 'full: home');
      assert.equal(await decide(full, 'bash', { command: 'touch /etc/michi-x', cwd: fx.worktree }), 'ask', 'full: /etc');
      for (const root of denied) {
        const file = path.join(root, 'new.txt');
        for (const tool of ['read', 'write', 'edit']) {
          assert.equal(await decide(full, tool, { path: file }), 'deny', `${tool}: ${file}`);
        }
        for (const command of [`touch ${JSON.stringify(file)}`, `cat ${JSON.stringify(file)}`,
          `mv notes.txt ${JSON.stringify(file)}`, `rm -rf ${JSON.stringify(root)}`]) {
          assert.equal(await decide(full, 'bash', { command }), 'deny', command);
        }
      }
      // Michi's own folders: read, never changed, whoever approves.
      for (const file of [path.join(michi, 'skills', 'review', 'SKILL.md'), path.join(michi, 'new-skill', 'SKILL.md')]) {
        assert.equal(await decide(full, 'write', { file_path: file }), 'deny', file);
        assert.equal(await decide(full, 'bash', { command: `touch ${JSON.stringify(file)}` }), 'deny', `touch ${file}`);
      }
      assert.notEqual(await decide(full, 'read', { path: path.join(michi, 'skills', 'review', 'SKILL.md') }), 'deny');
      for (const command of ['git push origin main', 'npm publish', 'rm -rf /opt/project', 'curl https://example.com']) {
        assert.equal(await decide(full, 'bash', { command }), 'ask', command);
      }
      assert.equal(await decide(full, 'bash', { command: 'touch new.txt' }, true), 'deny');
    } finally {
      fx.cleanup();
    }
  });
}

test('steering and cancellation stay scoped to the active Attempt', async () => {
  const runtime = new FakeRuntime();
  const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() });
  const handle = await executor.start(spec(), async () => {});
  await handle.input('queued direction');
  await handle.input('urgent direction', 'immediate');
  await handle.cancel('stop');
  assert.deepEqual(runtime.session.steered, ['queued direction']);
  assert.equal(runtime.session.cancelled, 2);
  assert(runtime.releases.every(([id, owner]) => id === 'attempt-1' && owner !== undefined && sameHostOwner(owner, runOwner('run-1', 'attempt-1'))));
});

test('runtime permission requests produce a waiting outcome and input targets that request', async () => {
  let response: [number, string] | null = null;
  class PermissionSession extends FakeSession {
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'permission_request', requestId: 7, title: 'Approve write?', options: [] };
    }
    respondToPermission(requestId: number, optionId: string) { response = [requestId, optionId]; }
  }
  const session = new PermissionSession();
  const runtime = new FakeRuntime();
  runtime.session = session;
  const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() });
  const handle = await executor.start(spec(), async () => {});
  const outcome = await handle.completion;
  assert.deepEqual(outcome, { status: 'waiting', kind: 'permission', request: {
    kind: 'permission_request', requestId: 7, title: 'Approve write?', options: [],
  } });
  await handle.input('allow_once');
  assert.deepEqual(response, [7, 'allow_once']);
  const continued = await handle.continueAfterInput?.();
  assert.equal(continued?.status, 'completed');
  assert.deepEqual(runtime.releases, [['attempt-1', runOwner('run-1', 'attempt-1', true)]]);
});

class RecordingPermissionSession extends FakeSession {
  responses: Array<[number, string]> = [];
  failNext: Error | null = null;
  override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
    yield { kind: 'permission_request', requestId: 7, title: 'Approve write?', options: [] };
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
  respondToPermission(requestId: number, optionId: string) {
    if (this.failNext) { const error = this.failNext; this.failNext = null; throw error; }
    this.responses.push([requestId, optionId]);
  }
}

async function waitingPermissionAttempt() {
  const session = new RecordingPermissionSession();
  const runtime = new FakeRuntime();
  runtime.session = session;
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() }).start(spec(), async () => {});
  const outcome = await handle.completion;
  assert.equal(outcome.status, 'waiting');
  return { session, handle };
}

test('Run permission decisions map onto runtime option ids', () => {
  assert.equal(decisionToOptionId('deny'), 'reject_once');
  assert.equal(decisionToOptionId('allow_once'), 'allow_once');
  assert.equal(decisionToOptionId('allow_always'), 'allow_always');
});

for (const [text, expected] of [
  ['deny', 'reject_once'], ['no', 'reject_once'], ['reject', 'reject_once'],
  ['allow', 'allow_once'], ['allow_always', 'allow_always'],
] as const) {
  test(`Run permission input '${text}' answers the runtime with the ${expected} option`, async () => {
    const { session, handle } = await waitingPermissionAttempt();
    await handle.input(text);
    assert.deepEqual(session.responses, [[7, expected]]);
    assert.equal((await handle.continueAfterInput?.())?.status, 'completed');
  });
}

test('a failed permission answer surfaces to the caller and keeps the interaction pending', async () => {
  const { session, handle } = await waitingPermissionAttempt();
  session.failNext = new Error('Invalid permission option');
  await assert.rejects(handle.input('deny'), /Invalid permission option/);
  assert.deepEqual(session.responses, []);
  assert.throws(() => handle.continueAfterInput?.(), /has not been answered/);
  await handle.input('allow');
  assert.deepEqual(session.responses, [[7, 'allow_once']]);
  assert.equal((await handle.continueAfterInput?.())?.status, 'completed');
});

test('a failed user-input answer surfaces to the caller and keeps the interaction pending', async () => {
  class UserInputSession extends FakeSession {
    answered: Array<[number, Array<{ question: string; answer: string }>]> = [];
    failNext: Error | null = new Error('runtime rejected the answer');
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'user_input_request', requestId: 11, questions: [{ id: 'q1', question: 'Which file?', options: [], multiSelect: false }] };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    }
    respondToUserInput(requestId: number, answers: Array<{ question: string; answer: string }>) {
      if (this.failNext) { const error = this.failNext; this.failNext = null; throw error; }
      this.answered.push([requestId, answers]);
    }
  }
  const session = new UserInputSession();
  const runtime = new FakeRuntime();
  runtime.session = session;
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() }).start(spec(), async () => {});
  const waiting = await handle.completion;
  assert.equal(waiting.status === 'waiting' && waiting.kind, 'user_input');
  await assert.rejects(handle.input('src/a.ts'), /runtime rejected the answer/);
  assert.deepEqual(session.answered, []);
  assert.throws(() => handle.continueAfterInput?.(), /has not been answered/);
  await handle.input('src/b.ts');
  assert.deepEqual(session.answered, [[11, [{ id: 'q1', question: 'Which file?', answer: 'src/b.ts' }]]]);
  assert.equal((await handle.continueAfterInput?.())?.status, 'completed');
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Claude-like session: the native id may only be learned during the first turn (system/init). */
class LateNativeIdSession extends FakeSession {
  override runtimeId = 'claude';
  turns = 0;
  readonly firstTurnStarted = deferred();
  readonly releaseFirstTurn = deferred();
  getNativeResumeToken?: () => JsonValue;
  constructor(private readonly learnedId: string, initialId: string | null, withResumeToken: boolean) {
    super();
    this.nativeSessionId = initialId;
    if (withResumeToken) this.getNativeResumeToken = () => ({ engine: 'sdk', sessionId: this.nativeSessionId });
  }
  override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
    this.turns += 1;
    if (this.turns === 1) {
      this.nativeSessionId = this.learnedId;
      yield { kind: 'chunk', text: 'first turn' };
      this.firstTurnStarted.resolve();
      await this.releaseFirstTurn.promise;
    } else {
      yield { kind: 'chunk', text: 'second turn' };
    }
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
}

/** Run two turns (task + one queued supplemental input) and return the emitted events. */
async function runTwoTurnClaudeAttempt(session: LateNativeIdSession) {
  const runtime = new FakeRuntime();
  runtime.id = 'claude';
  runtime.capabilities.nativeResume = true;
  runtime.session = session;
  const events: AgentRunExecutionEvent[] = [];
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(spec('claude'), async (event) => { events.push(event); });
  await session.firstTurnStarted.promise;
  await handle.input('more direction');
  session.releaseFirstTurn.resolve();
  assert.equal((await handle.completion).status, 'completed');
  assert.equal(session.turns, 2);
  return events;
}

for (const withResumeToken of [false, true]) {
  test(`a fresh Attempt checkpoints the native id learned during its first turn (getNativeResumeToken: ${withResumeToken})`, async () => {
    const session = new LateNativeIdSession('native-late', null, withResumeToken);
    const events = await runTwoTurnClaudeAttempt(session);
    const checkpoints = events.filter((event) => event.type === AgentRunEventType.Checkpoint);
    assert.equal(checkpoints.length, 1, 'exactly one checkpoint; the unchanged id in turn two is not re-emitted');
    assert.deepEqual(checkpoints[0], { type: AgentRunEventType.Checkpoint, payload: { version: 1, runtimeId: 'claude' },
      nativeResumeToken: withResumeToken ? { engine: 'sdk', sessionId: 'native-late' } : 'native-late' });
    const index = (predicate: (event: AgentRunExecutionEvent) => boolean) => events.findIndex(predicate);
    const checkpointAt = index((event) => event.type === AgentRunEventType.Checkpoint);
    assert(checkpointAt > index((event) => event.type === AgentRunEventType.Assistant), 'checkpoint follows the first turn');
    assert(checkpointAt < index((event) => event.type === AgentRunEventType.SteeringApplied), 'checkpoint precedes the second turn');
  });
}

test('a native id known before the first turn is checkpointed up front and not repeated', async () => {
  const session = new LateNativeIdSession('native-known', 'native-known', true);
  const events = await runTwoTurnClaudeAttempt(session);
  const checkpoints = events.filter((event) => event.type === AgentRunEventType.Checkpoint);
  assert.equal(checkpoints.length, 1);
  assert.deepEqual(events[0], { type: AgentRunEventType.Checkpoint, payload: { version: 1, runtimeId: 'claude' },
    nativeResumeToken: { engine: 'sdk', sessionId: 'native-known' } });
});

/** Pi-like session: a token naming its transcript scope from the moment it opens. */
class ScopedRunSession extends FakeSession {
  readonly turnStarted = deferred();
  readonly releaseTurn = deferred();
  readonly nativeSessionId: string | null = 'pi-run:v1:attempt-1';
  getNativeResumeToken = (): JsonValue => ({ v: 1, engine: 'pi-sdk', scopeAttemptId: 'attempt-1', scopeProfileHash: null });
  override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
    yield { kind: 'chunk', text: 'working' };
    this.turnStarted.resolve();
    await this.releaseTurn.promise;
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
}

test('a Pi Run\'s scope token is checkpointed once, before its first turn ends, and not repeated', async () => {
  const runtime = new FakeRuntime();
  const session = new ScopedRunSession();
  runtime.session = session;
  const events: AgentRunExecutionEvent[] = [];
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(spec('pi'), async (event) => { events.push(event); });
  await session.turnStarted.promise;
  const checkpoint = { type: AgentRunEventType.Checkpoint, payload: { version: 1, runtimeId: 'pi' }, nativeResumeToken: session.getNativeResumeToken() };
  assert.deepEqual(events.filter((event) => event.type === AgentRunEventType.Checkpoint), [checkpoint], 'the turn is still running');
  session.releaseTurn.resolve();
  assert.equal((await handle.completion).status, 'completed');
  assert.deepEqual(events.filter((event) => event.type === AgentRunEventType.Checkpoint), [checkpoint]);
});

test('a Pi Run resumes through loadSession although the runtime\'s chat capability nativeResume is false', async () => {
  const runtime = new FakeRuntime();
  assert.equal(runtime.capabilities.nativeResume, false);
  const token = { v: 1, engine: 'pi-sdk', scopeAttemptId: 'attempt-0', scopeProfileHash: 'h' };
  let loaded: unknown = null;
  runtime.loadSession = async (options: LoadAgentSessionOptions) => { loaded = options.nativeResumeToken; runtime.options = options as NewAgentSessionOptions; return runtime.session; };
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .resume(spec('pi'), token, async () => {});
  assert.equal((await handle.completion).status, 'completed');
  assert.deepEqual(loaded, token);
});

/** Claude-like session that learns its native id mid-turn and then pauses on an approval in `pauseTurn`. */
class PausingNativeIdSession extends FakeSession {
  override runtimeId = 'claude';
  turns = 0;
  responses: Array<[number, string]> = [];
  readonly firstTurnStarted = deferred();
  readonly releaseFirstTurn = deferred();
  constructor(private readonly pauseTurn: 1 | 2) { super(); }
  override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
    this.turns += 1;
    if (this.turns === 1) {
      this.firstTurnStarted.resolve();
      await this.releaseFirstTurn.promise;
    }
    if (this.turns === this.pauseTurn) {
      this.nativeSessionId = 'native-paused';
      yield { kind: 'permission_request', requestId: 9, title: 'Approve write?', options: [] };
    }
    yield { kind: 'chunk', text: `turn ${this.turns}` };
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
  respondToPermission(requestId: number, optionId: string) { this.responses.push([requestId, optionId]); }
}

for (const pauseTurn of [1, 2] as const) {
  test(`an Attempt checkpoints a newly learned native id before pausing on an approval (turn ${pauseTurn})`, async () => {
    const session = new PausingNativeIdSession(pauseTurn);
    const runtime = new FakeRuntime();
    runtime.id = 'claude';
    runtime.capabilities.nativeResume = true;
    runtime.session = session;
    const events: AgentRunExecutionEvent[] = [];
    const checkpoints = () => events.filter((event) => event.type === AgentRunEventType.Checkpoint);
    const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
      .start(spec('claude'), async (event) => { events.push(event); });
    await session.firstTurnStarted.promise;
    if (pauseTurn === 2) await handle.input('more direction');
    session.releaseFirstTurn.resolve();

    const waiting = await handle.completion;
    assert.equal(waiting.status, 'waiting');
    assert.equal(session.turns, pauseTurn);
    assert.deepEqual(checkpoints(), [{ type: AgentRunEventType.Checkpoint, payload: { version: 1, runtimeId: 'claude' },
      nativeResumeToken: 'native-paused' }], 'the paused Attempt is already resumable while it waits');
    assert(events.findIndex((event) => event.type === AgentRunEventType.Checkpoint)
      > events.findIndex((event) => event.type === AgentRunEventType.InteractionRequested));

    await handle.input('allow');
    assert.deepEqual(session.responses, [[9, 'allow_once']]);
    assert.equal((await handle.continueAfterInput?.())?.status, 'completed');
    assert.equal(checkpoints().length, 1, 'the unchanged id is not re-emitted when the turn ends');
  });
}

test('unsupported runtimes and common runtime failures receive structured classifications', async () => {
  const unsupported = new RuntimeRunExecutor({ resolveRuntime: () => undefined, registry: new RuntimeRunAdapterRegistry() });
  const outcome = await (await unsupported.start(spec('kiro'), async () => {})).completion;
  assert.equal(outcome.status, 'failed');
  if (outcome.status === 'failed') {
    assert.equal(outcome.error.category, 'incompatible');
    assert.match(outcome.error.message, /unsupported/);
    assert.match(outcome.error.message, /\(none\)/);
  }
  assert.equal(classifyRuntimeRunError(new Error('missing API key')).category, 'auth_permission');
  assert.equal(classifyRuntimeRunError(new Error('unknown model x')).category, 'incompatible');
  assert.equal(classifyRuntimeRunError(new Error('concurrency capacity reached')).category, 'capacity');
  assert.equal(classifyRuntimeRunError(new Error('process timed out')).category, 'transient');
});

test('reported artifacts persist in their original Run payload form and reach the Result Bundle', async () => {
  class ArtifactSession extends FakeSession {
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'host_event', type: 'artifact_saved', payload: { contextId: 'ctx-1', name: 'notes', filePath: '.contexts/notes.md', size: 10 } };
      yield { kind: 'host_event', type: 'artifact_updated', payload: { name: 'notes', filePath: '.contexts/notes.md' } };
      yield { kind: 'host_event', type: 'spawn_branches', payload: { topics: [] } };
      yield { kind: 'host_event', type: 'image', payload: { path: 'chart.png', mimeType: 'image/png', size: 16 } };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    }
  }
  const runtime = new FakeRuntime();
  runtime.session = new ArtifactSession();
  const events: AgentRunExecutionEvent[] = [];
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(spec(), async (event) => { events.push(event); });
  const outcome = await handle.completion;
  assert.equal(outcome.status, 'completed');

  // The bytes Agent Run storage has always held for these events: the artifact event, kind first.
  assert.deepEqual(events.map((event) => JSON.stringify(event)), [
    '{"type":"result_bundle_updated","payload":{"version":1,"artifact":{"kind":"artifact_saved","contextId":"ctx-1","name":"notes","filePath":".contexts/notes.md","size":10}}}',
    '{"type":"result_bundle_updated","payload":{"version":1,"artifact":{"kind":"artifact_updated","name":"notes","filePath":".contexts/notes.md"}}}',
    JSON.stringify({ type: AgentRunEventType.ResultBundleUpdated, payload: outcome.status === 'completed' ? outcome.resultBundle : null }),
  ]);
  assert.deepEqual(outcome.status === 'completed' ? outcome.resultBundle.artifacts : null, [
    { id: 'ctx-1', name: 'notes', kind: 'runtime_artifact', uri: '.contexts/notes.md', sha256: null, size: 10 },
    { id: 'attempt-1:notes', name: 'notes', kind: 'runtime_artifact', uri: '.contexts/notes.md', sha256: null, size: null },
  ]);
});

test('the Run records the tier its profile asks for and the standard speed a model without it runs at', async () => {
  const tierOf = async (serviceTier: string) => {
    const runtime = Object.assign(new FakeRuntime(), {
      listModels: async () => [{ id: 'model', supportedReasoningLevels: ['medium' as const], serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }],
    });
    const run = spec();
    run.effectiveDefinition.runtimeProfile.serviceTier = serviceTier;
    const events: AgentRunExecutionEvent[] = [];
    await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
      .start(run, async (event) => { events.push(event); })).completion;
    return events.find((event) => event.type === AgentRunEventType.ServiceTier);
  };
  assert.deepEqual(await tierOf('ultrafast'), { type: AgentRunEventType.ServiceTier,
    payload: { version: 1, requested: 'ultrafast', actual: 'ultrafast' }, serviceTier: { requested: 'ultrafast', actual: 'ultrafast' } });
  assert.deepEqual((await tierOf('flex'))?.serviceTier, { requested: 'flex', actual: null });
});

test('Run usage counts the whole turn where the runtime reports its last request apart', async () => {
  class CodexUsageSession extends FakeSession {
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'usage_summary', source: 'native', inputTokens: 20_000, outputTokens: 800,
        turnTokens: { totalTokens: 139_000, inputTokens: 136_000, cachedInputTokens: 90_000, outputTokens: 3_000 } };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    }
  }
  const runtime = new FakeRuntime();
  runtime.session = new CodexUsageSession();
  const events: AgentRunExecutionEvent[] = [];
  const outcome = await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(spec(), async (event) => { events.push(event); })).completion;
  assert.deepEqual(events.find((event) => event.type === AgentRunEventType.Usage)?.payload, { version: 1, kind: 'usage_summary', source: 'native',
    totalTokens: 139_000, inputTokens: 136_000, cachedInputTokens: 90_000, outputTokens: 3_000,
    summary: { kind: 'usage_summary', source: 'native', inputTokens: 20_000, outputTokens: 800,
      turnTokens: { totalTokens: 139_000, inputTokens: 136_000, cachedInputTokens: 90_000, outputTokens: 3_000 } } });
  assert.deepEqual(outcome.status === 'completed' ? outcome.resultBundle.usage : null,
    { inputTokens: 136_000, outputTokens: 3_000, cachedTokens: 90_000 });
});

test('a turn running past the Run\'s token budget is interrupted, and the Run ends with what it did', async () => {
  class OverBudgetSession extends FakeSession {
    private stop!: () => void;
    private readonly stopped = new Promise<void>((resolve) => { this.stop = resolve; });
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'chunk', text: 'half done' };
      yield { kind: 'context_usage', contextUsagePercentage: 1, turnTokens: { inputTokens: 550, outputTokens: 100 } };
      await this.stopped;
      yield { kind: 'usage_summary', source: 'native', inputTokens: 80, outputTokens: 10, turnTokens: { inputTokens: 600, outputTokens: 100 } };
      yield { kind: 'turn_end', stopReason: 'cancelled' };
    }
    override async cancel() { this.cancelled += 1; this.stop(); }
  }
  const runtime = new FakeRuntime();
  runtime.session = new OverBudgetSession();
  const run = spec();
  run.effectiveDefinition.permissionPolicy.maxTokens = 1_000;
  run.tokensUsed = 400;
  const outcome = await (await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(run, async () => {})).completion;
  assert.equal(runtime.session.cancelled, 1);
  const bundle = outcome.status === 'completed' ? outcome.resultBundle : null;
  assert.equal(bundle?.status, 'partial');
  assert.equal(bundle?.handoff.conclusion, 'half done');
  assert.equal(bundle?.handoff.unresolvedIssues, 'Token budget exceeded: used 1100 of 1000 tokens; the Run stopped mid-turn.');
});

test('after a turn that ends past the token budget no input is taken, and the Run keeps that turn\'s result', async () => {
  let ended!: () => void;
  const turnEnded = new Promise<void>((resolve) => { ended = resolve; });
  let counted!: () => void;
  const usageCounted = new Promise<void>((resolve) => { counted = resolve; });
  class OverBudgetSession extends FakeSession {
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
      yield { kind: 'chunk', text: 'all done' };
      yield { kind: 'usage_summary', source: 'native', inputTokens: 90, outputTokens: 20 };
      await turnEnded;
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    }
  }
  const runtime = new FakeRuntime();
  runtime.session = new OverBudgetSession();
  const run = spec();
  run.effectiveDefinition.permissionPolicy.maxTokens = 100;
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() })
    .start(run, async (event) => { if (event.type === AgentRunEventType.Usage) counted(); });
  await usageCounted;
  await assert.rejects(handle.input('one more thing', 'immediate'), /supplemental input rejected/);
  ended();
  const outcome = await handle.completion;
  assert.equal(runtime.session.cancelled, 0);
  const bundle = outcome.status === 'completed' ? outcome.resultBundle : null;
  assert.equal(bundle?.status, 'completed');
  assert.equal(bundle?.handoff.conclusion, 'all done');
  assert.equal(bundle?.handoff.unresolvedIssues, 'Token budget exceeded: used 110 of 100 tokens.');
});

test('the retryable a runtime_error event carries reaches the Run error', async () => {
  class FailingSession extends FakeSession {
    constructor(private readonly failure: NormalizedEvent) { super(); }
    override async *send(_text: string): AsyncGenerator<NormalizedEvent, void, unknown> { yield this.failure; }
  }
  const outcome = async (failure: NormalizedEvent) => {
    const runtime = new FakeRuntime();
    runtime.session = new FailingSession(failure);
    const executor = new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() });
    return (await executor.start(spec(), async () => {})).completion;
  };
  const failed = (retryable: boolean) => ({ status: 'failed', recoveryEnvelope: null,
    error: { version: 1, code: 'runtime_terminal', category: 'terminal', message: 'Model failed', retryable } });
  assert.deepEqual(await outcome({ kind: 'runtime_error', error: 'Model failed', code: 'generic', retryable: true }), failed(true));
  assert.deepEqual(await outcome({ kind: 'runtime_error', error: 'Model failed' }), failed(false));
});

test('codex fails with missing runtime even when adapter exists', async () => {
  const executor = new RuntimeRunExecutor({ resolveRuntime: () => undefined, registry: defaultRegistry() });
  const outcome = await (await executor.start(spec('codex'), async () => {})).completion;
  assert.equal(outcome.status, 'failed');
  if (outcome.status === 'failed') {
    assert.equal(outcome.error.category, 'incompatible');
    assert.match(outcome.error.message, /not registered/);
  }
});

test('file context snapshots are immutable, verified, owner-bound, and symlink-safe', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'michi-run-context-'));
  try {
    const sources = path.join(root, 'sources'); await mkdir(sources);
    const source = path.join(sources, 'input.txt'); await writeFile(source, 'snapshot bytes');
    const digest = createHash('sha256').update('snapshot bytes').digest('hex');
    const store = new FileRunContextSnapshotStore({ dataDir: path.join(root, 'data'), allowedSourceRoots: [sources] });
    const manifest = { version: 1 as const, entries: [{ kind: 'file' as const, workspacePath: 'input.txt', snapshotPath: source, size: 14, sha256: digest }], assembledAt: 1, estimatedChars: 14 };
    const first = await store.snapshot({ ownerUserId: 'owner-1', workspaceId: 'workspace-1', runOperationId: 'run-1', manifest });
    await writeFile(source, 'mutated');
    assert.equal(await readFile(first.entries[0].kind === 'file' ? first.entries[0].snapshotPath : '', 'utf8'), 'snapshot bytes');
    const repeated = await store.snapshot({ ownerUserId: 'owner-1', workspaceId: 'workspace-1', runOperationId: 'run-1', manifest });
    assert.deepEqual(repeated, first);
    await assert.rejects(() => store.snapshot({ ownerUserId: 'owner-2', workspaceId: 'workspace-1', runOperationId: 'run-1', manifest }), /another owner/);
    const link = path.join(sources, 'link.txt'); await symlink(source, link);
    await assert.rejects(() => store.snapshot({ ownerUserId: 'owner-1', workspaceId: 'workspace-1', runOperationId: 'run-2', manifest: { ...manifest, entries: [{ ...manifest.entries[0], snapshotPath: link }] } }), /non-symlink/);
    await store.cleanup('run-1'); await store.cleanup('run-1');
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const scenario of ['provider-disabled', 'model-disabled', 'level-unsupported', 'locked-model', 'catalog-failure'] as const) {
  test(`Run profile validates model/provider capabilities before session creation: ${scenario}`, async () => {
    const runtime = new FakeRuntime();
    runtime.capabilities.supportedReasoningLevels = ['medium'];
    Object.assign(runtime, {
      listProviders: async () => [{ id: 'provider', label: 'Provider', defaultModel: scenario === 'locked-model' ? 'required-model' : 'model',
        ...(scenario === 'locked-model' ? { modelLocked: true } : {}),
        ...(scenario === 'provider-disabled' ? { supportsReasoning: false } : {}),
      }],
      verifyProviderKey: async () => ({ ok: true }),
      listModels: async () => {
        if (scenario === 'catalog-failure') throw new Error('offline');
        return [{ id: 'model', ...(scenario === 'model-disabled' ? { supportsReasoning: false } : {}),
          ...(scenario === 'level-unsupported' ? { supportedReasoningLevels: ['low'] } : {}) }];
      },
    });
    const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry() }).start(spec(), async () => {});
    const outcome = await handle.completion;
    assert.equal(outcome.status, 'failed');
    if (outcome.status === 'failed') {
      assert.equal(outcome.error.code, scenario === 'locked-model' ? 'model_unsupported'
        : scenario === 'catalog-failure' ? 'model_capabilities_unavailable' : 'reasoning_unsupported');
    }
    assert.equal(runtime.options, null, 'invalid/unverifiable settings never allocate a session or silently clamp');
  });
}

test('registered reads respect Run policy and approval metadata reaches the persisted waiting request', async () => {
  const runtime = new FakeRuntime();
  const run = spec();
  run.effectiveDefinition.permissionPolicy.categories = { ...WRITES, [AgentPolicyCategory.Read]: AgentPolicyDecision.Allow };
  const input = { command: 'cat notes' };
  const decide = (toolName: string, args: unknown, outsideSandbox?: true) => runtime.options!.permissionBroker!.requestPermission({
    owner: runtime.session.owner, ownerUserId: run.ownerUserId, workspaceId: run.workspaceId, toolName, input: args, outsideSandbox,
  });
  runtime.session.send = async function* () {
    assert.equal(await decide('external_list_tools', {}), 'allow_once');
    assert.equal(await decide('external_call_tool', { server: 'docs', tool: 'search' }), 'allow_once');
    assert.equal(await decide('external_call_tool', { server: 'docs', tool: 'send' }), 'deny');
    assert.equal(await decide('bash', { command: 'aws --profile research sts get-caller-identity' }, true), 'allow_once');
    assert.equal(await decide('bash', input, true), 'ask');
    yield { kind: 'permission_request', requestId: 12, title: 'Read notes?', options: [] };
  };
  const events: AgentRunExecutionEvent[] = [];
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry: defaultRegistry(),
    awsReadOnlyProfile: async (name) => name === 'research', externalToolReadOnly: (server, tool) => server === 'docs' && tool === 'search',
  }).start(run, async event => { events.push(event); });
  const outcome = await handle.completion;
  assert.equal(outcome.status, 'waiting', JSON.stringify(outcome));
  if (outcome.status === 'waiting') {
    const expected = { version: 1, approver: 'user', consequence: 'local', toolName: 'bash', input };
    const request = outcome.request as Record<string, JsonValue>;
    assert.deepEqual(request.approval, expected);
    assert.deepEqual(events.find(event => event.type === AgentRunEventType.InteractionRequested)?.payload,
      { version: 1, kind: 'permission', request });
  }
  await handle.cancel(null);
});
