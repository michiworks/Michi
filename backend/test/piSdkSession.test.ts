import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PiSession, type PiSessionDeps } from '../src/agents/pi/PiSession';
import { PiSdkSession, createPiSession, selectPiSessionKind } from '../src/agents/pi/PiSdkSession';
import { createPiSdkHarness, piSdkSessionDirectory, invalidatePiSdkTranscript, seedPiForkTranscript } from '../src/agents/pi/piSdkHarness';
import { NativeResumeUnavailableError } from '../src/services/nativeResume';
import { loadPiAi, loadPiAgentCore, loadPiTypebox } from '../src/agents/pi/piAi';
import { chatOwner, runOwner } from './helpers/owners';

const deps: PiSessionDeps = {
  bridge: { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null },
  preamble: 'Only follow the host prompt.', cwd: '/tmp', enableFollowUps: false,
  workspaceId: 'workspace', ownerUserId: 'user', owner: runOwner('run', 'attempt'), profileHash: 'profile',
};

test('complete SDK is the default with an explicit agent-core rollback', async () => {
  assert.equal(selectPiSessionKind({}), 'sdk');
  assert.equal(selectPiSessionKind({ MICHI_PI_SESSION_SDK: '1' }), 'sdk');
  assert.equal(selectPiSessionKind({ MICHI_PI_SESSION_SDK: '0' }), 'agent-core');
  const session = await createPiSession('attempt', deps);
  assert(session instanceof PiSdkSession);
  assert.deepEqual(session.owner, deps.owner);
  assert.equal(session.runtimeProfileHash, 'profile');
  assert.equal(typeof session.respondToPermission, 'function');
  assert.equal(typeof session.cancelPermission, 'function');
  assert.equal(typeof session.steer, 'function');
  await (session as PiSession).dispose();
});

test('SDK transcript paths isolate user, workspace, owner, profile and branch', () => {
  const base = piSdkSessionDirectory('attempt', deps);
  const variations = [
    piSdkSessionDirectory('child', deps),
    piSdkSessionDirectory('attempt', { ...deps, ownerUserId: 'other' }),
    piSdkSessionDirectory('attempt', { ...deps, workspaceId: 'other' }),
    piSdkSessionDirectory('attempt', { ...deps, owner: runOwner('other', 'attempt') }),
    piSdkSessionDirectory('attempt', { ...deps, profileHash: 'other' }),
  ];
  assert.equal(new Set([base, ...variations]).size, 6);
});

test('real SDK persists tool context, applies host denial, restores independently and accepts post-cancel prompts', async () => {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const { Type } = await loadPiTypebox();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  let executions = 0;
  let requests = 0;
  let denied = true;
  let captured: any;
  let wait = false;
  let waitStarted!: () => void;
  let started = new Promise<void>(resolve => { waitStarted = resolve; });
  let releaseWait: () => void = () => {};
  const tool = {
    name: 'probe', label: 'Probe', description: 'A synthetic host tool', parameters: Type.Object({}),
    async execute(_id: string, _args: any, signal?: AbortSignal) {
      executions++;
      if (wait) {
        waitStarted();
        await new Promise<void>((resolve, reject) => {
          releaseWait = resolve;
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      return { content: [{ type: 'text', text: 'SYNTHETIC-7391' }], details: {} };
    },
  };
  const options = {
    initialState: { systemPrompt: deps.preamble, model, tools: [tool], thinkingLevel: 'off', messages: [] },
    beforeToolCall: async () => denied ? { block: true, reason: 'Host denied' } : undefined,
    streamFn: (_model: any, context: any) => {
      captured = context;
      const stream = ai.createAssistantMessageEventStream();
      const result = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: requests++ % 2 === 0 ? [{ type: 'toolCall', id: `call-${requests}`, name: 'probe', arguments: {} }]
          : [{ type: 'text', text: 'DONE' }],
        usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: requests % 2 === 1 ? 'toolUse' : 'stop', timestamp: Date.now(),
      };
      queueMicrotask(() => { stream.push({ type: 'done', reason: result.stopReason, message: result }); });
      return stream;
    },
  };
  let starts = 0, shuts = 0;
  const scopedDeps = { ...deps, sdkExtensionFactories: [(pi: any) => {
    pi.registerTool({ ...tool, name: 'extension_probe' });
    pi.registerTool({ ...tool, name: 'hidden_probe', defaultActive: false });
    pi.on('session_start', () => { starts++; });
    pi.on('session_shutdown', () => { shuts++; });
  }] };
  const harness = await createPiSdkHarness('sdk-lifecycle', scopedDeps, core, options);
  assert.equal(starts, 1);
  await harness.configureAuth(model.provider, 'synthetic-test-key');
  const events: any[] = [];
  harness.subscribe((event: any) => events.push(event));
  try {
    await harness.prompt('Denied probe');
    assert.equal(executions, 0);
    assert(events.some(event => event.type === 'tool_execution_end' && event.isError));
    assert.equal(events.at(-1)?.type, 'agent_end');
    denied = false;
    await harness.prompt('Allowed probe', [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=' }]);
    assert.equal(executions, 1);
    assert(captured.messages.some((message: any) => message.role === 'user' && message.content.some((block: any) => block.type === 'image')));
    assert.deepEqual(harness.state.tools.map((t: any) => t.name).sort(), ['extension_probe', 'probe'], 'Only host-selected tools');
    const file = path.join(piSdkSessionDirectory('sdk-lifecycle', deps), 'session.jsonl');
    assert(fs.readFileSync(file, 'utf8').includes('SYNTHETIC-7391'));
    harness.checkpoint([]);
    const resumed = await createPiSdkHarness('sdk-lifecycle', { ...deps, restoreNative: true }, core, options);
    try { assert(resumed.state.messages.some((message: any) => message.role === 'toolResult' && JSON.stringify(message).includes('SYNTHETIC-7391'))); }
    finally { await resumed.dispose(); }
    const branch = await createPiSdkHarness('sdk-child', deps, core, options);
    try { assert(!branch.state.messages.some((message: any) => message.role === 'toolResult')); }
    finally { await branch.dispose(); }
    await harness.updateTools([{ ...tool, description: 'Refreshed schema and implementation',
      parameters: Type.Object({ revision: Type.Optional(Type.String()) }),
      async execute() { return { content: [{ type: 'text', text: 'UPDATED-HANDLER' }], details: {} }; },
    }]);
    assert(harness.state.tools.some((t: any) => t.name === 'extension_probe'), 'Extension tools survive host refresh');
    assert(!harness.state.tools.some((t: any) => t.name === 'hidden_probe'), 'Explicitly hidden extension tools stay hidden');
    requests = 0;
    await harness.prompt('Use refreshed tool');
    const refreshed = harness.state.tools.find((t: any) => t.name === 'probe');
    assert.equal(refreshed.description, 'Refreshed schema and implementation');
    assert(refreshed.parameters.properties.revision);
    assert(fs.readFileSync(file, 'utf8').includes('UPDATED-HANDLER'));
    await harness.updateTools([tool]);
    requests = 0;
    wait = true;
    const steering = harness.prompt('Steer probe');
    await started;
    await harness.steer({ role: 'user', content: [{ type: 'text', text: 'STEERED-HOST-INPUT' }], timestamp: Date.now() });
    releaseWait();
    await steering;
    assert(captured.messages.some((message: any) => message.role === 'user' && message.content.some((block: any) => block.text === 'STEERED-HOST-INPUT')));
    started = new Promise<void>(resolve => { waitStarted = resolve; });
    requests = 0;
    const running = harness.prompt('Wait probe');
    await started;
    harness.abort();
    await running;
    wait = false;
    requests = 1;
    await harness.prompt('Continue');
    assert.equal(harness.state.isStreaming, false);
    // A replay cut or a rollback round must not silently resume older JSONL.
    harness.checkpoint([]);
    invalidatePiSdkTranscript('sdk-lifecycle', deps);
    const replaced = await createPiSdkHarness('sdk-lifecycle', { ...deps, restoreNative: true }, core, options);
    try { assert.equal(replaced.state.messages.some((message: any) => message.role === 'toolResult'), false); }
    finally { await replaced.dispose(); }
    assert(fs.readdirSync(path.dirname(file)).some(name => name.startsWith('retired-')));
  } finally { await harness.dispose(); }
  assert.equal(shuts, 1);
});

test('SDK auto-compaction runs against a synthetic stream and finishes before agent_end', async () => {
  const ai: any = await loadPiAi();
  const core = await loadPiAgentCore();
  const model = { ...ai.getModel('openai', 'gpt-4.1-mini'), contextWindow: 65536 };
  const usage = { input: 52000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 52020, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const messages: any[] = [];
  for (let index = 0; index < 20; index++) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `Synthetic ${index}: ` + 'harmless context '.repeat(800) }], timestamp: Date.now() });
    messages.push({ role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: [{ type: 'text', text: 'Recorded synthetic context.' }], usage, stopReason: 'stop', timestamp: Date.now() });
  }
  const events: any[] = [];
  const harness = await createPiSdkHarness('sdk-compaction', { ...deps, initialMessages: messages }, core, {
    initialState: { systemPrompt: deps.preamble, model, tools: [], messages, thinkingLevel: 'off' },
    streamFn: () => {
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => stream.push({ type: 'done', reason: 'stop', message: {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [{ type: 'text', text: 'Synthetic summary: all harmless records are complete.' }],
        usage: { ...usage, input: 10, totalTokens: 30 }, stopReason: 'stop', timestamp: Date.now(),
      } }));
      return stream;
    },
  });
  await harness.configureAuth(model.provider, 'synthetic-test-key');
  harness.subscribe((event: any) => events.push(event));
  try {
    await harness.prompt('Continue after compression');
    assert(events.some(event => event.type === 'compaction_start'));
    assert(events.some(event => event.type === 'compaction_end' && !event.errorMessage));
    assert(harness.state.messages.some((message: any) => message.role === 'compactionSummary'));
    assert.equal(events.at(-1)?.type, 'agent_end');
  } finally { await harness.dispose(); }
});

test('SDK names only the host skill folders, with SKILL.md paths for the read tool', async (t) => {
  const ai: any = await loadPiAi();
  const core = await loadPiAgentCore();
  const { Type } = await loadPiTypebox();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-sdk-skills-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writeSkill = (dir: string, name: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Synthetic ${name} instructions\n---\nBody\n`);
  };
  const library = path.join(root, 'library', 'notes');
  const project = path.join(root, 'project');
  writeSkill(library, 'notes');
  writeSkill(path.join(project, '.agents', 'skills', 'project-agents'), 'project-agents');
  writeSkill(path.join(project, '.pi', 'skills', 'project-pi'), 'project-pi');
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  const read = { name: 'read', label: 'Read', description: 'Read a file', parameters: Type.Object({}),
    async execute() { return { content: [{ type: 'text', text: '' }], details: {} }; } };
  let captured: any;
  const harness = await createPiSdkHarness('sdk-skills', { ...deps, cwd: project }, core, {
    initialState: { systemPrompt: deps.preamble, model, tools: [read], thinkingLevel: 'off', messages: [] },
    streamFn: (_model: any, context: any) => {
      captured = context;
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => stream.push({ type: 'done', reason: 'stop', message: {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [{ type: 'text', text: 'OK' }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop', timestamp: Date.now(),
      } }));
      return stream;
    },
  }, { skillPaths: [library] });
  try {
    await harness.configureAuth(model.provider, 'synthetic-test-key');
    await harness.prompt('Which skills do you have?');
    const system = captured.messages.filter((message: any) => message.role === 'system')
      .map((message: any) => ai.getSystemMessageText(message)).join('\n');
    assert.match(system, /<available_skills>/);
    assert(system.includes(`<location>${path.join(library, 'SKILL.md')}</location>`), system);
    assert.match(system, /Use the read tool/);
    assert(!system.includes('project-agents') && !system.includes('project-pi'), "Pi's own skill discovery stays off");
  } finally { await harness.dispose(); }
});

test('an explicitly handled SDK input still ends the owning Michi turn', async () => {
  const ai: any = await loadPiAi();
  const core = await loadPiAgentCore();
  let handled = 0;
  const harness = await createPiSdkHarness('sdk-handled', {
    ...deps, sdkExtensionFactories: [(pi: any) => pi.on('input', () => { handled++; return { action: 'handled' }; })],
  }, core, {
    initialState: { systemPrompt: deps.preamble, model: ai.getModel('openai', 'gpt-4.1-mini'), tools: [], messages: [] },
    streamFn: () => { throw new Error('A handled input must not contact a provider'); },
  });
  const events: any[] = [];
  harness.subscribe((event: any) => events.push(event));
  try {
    await harness.prompt('Handled by host extension');
    assert.equal(handled, 1);
    assert.equal(events.at(-1)?.type, 'agent_end');
    assert.equal(harness.state.isStreaming, false);
  } finally { await harness.dispose(); }
});

// --- Native fork of a chat's SDK transcript (seedPiForkTranscript) ---

const chatDeps = (id: string, extra: Partial<PiSessionDeps> = {}): PiSessionDeps =>
  ({ ...deps, owner: chatOwner(id), profileHash: null, ...extra });
const PARENT_HOST = [{ role: 'user', content: 'Parent question' }, { role: 'assistant', content: 'DONE' }];
const forkInput = (parentId: string, childId: string, parentHostHistory: any[] = PARENT_HOST) =>
  ({ parentId, childId, ownerUserId: 'user', workspaceId: 'workspace', cwd: '/tmp', parentHostHistory });

/** A one-tool turn, a text reply and a settled checkpoint: what an idle parent leaves behind. */
async function settledParent(id: string) {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const { Type } = await loadPiTypebox();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  const requests: any[] = [];
  const tool = { name: 'probe', label: 'Probe', description: 'A synthetic host tool', parameters: Type.Object({}),
    async execute() { return { content: [{ type: 'text', text: 'FORK-TOOL-4417' }], details: {} }; } };
  const options = (systemPrompt = 'Parent prompt') => ({
    initialState: { systemPrompt, model, tools: [tool], thinkingLevel: 'off', messages: [] },
    streamFn: (_model: any, context: any) => {
      requests.push(context);
      const toolTurn = requests.length % 2 === 1 && !context.messages.some((m: any) => m.role === 'toolResult');
      const stream = ai.createAssistantMessageEventStream();
      const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: toolTurn ? [{ type: 'toolCall', id: `call-${requests.length}`, name: 'probe', arguments: {} }] : [{ type: 'text', text: 'DONE' }],
        usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: toolTurn ? 'toolUse' : 'stop', timestamp: Date.now() };
      queueMicrotask(() => stream.push({ type: 'done', reason: message.stopReason, message }));
      return stream;
    } });
  const harness = await createPiSdkHarness(id, chatDeps(id, { preamble: 'Parent prompt' }), core, options());
  await harness.configureAuth(model.provider, 'synthetic-test-key');
  try { await harness.prompt('Parent question'); harness.checkpoint(PARENT_HOST); }
  finally { await harness.dispose(); }
  return { ai, core, model, options, requests, directory: piSdkSessionDirectory(id, chatDeps(id)) };
}

const childDirectoryOf = (id: string) => piSdkSessionDirectory(id, chatDeps(id));
const writeJson = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value));

test('a settled parent lends its SDK transcript, tool calls included, and stays byte-identical', async () => {
  const parent = await settledParent('fork-parent');
  const before = fs.readFileSync(path.join(parent.directory, 'session.jsonl'));
  const checkpoint = JSON.parse(fs.readFileSync(path.join(parent.directory, 'host-history.sha256'), 'utf8'));
  const leaf = await seedPiForkTranscript(forkInput('fork-parent', 'fork-child'));
  assert.equal(leaf, checkpoint.leafId);
  assert.deepEqual(fs.readFileSync(path.join(parent.directory, 'session.jsonl')), before);
  const child = childDirectoryOf('fork-child');
  assert(!fs.existsSync(path.join(child, 'fork-src.jsonl')), 'the snapshot copy is removed');
  const sdk = await (require('../src/agents/pi/piSdkHarness') as any).loadPiCodingAgent();
  const messages = sdk.SessionManager.open(path.join(child, 'session.jsonl'), child, '/tmp').buildSessionContext().messages;
  assert(messages.some((m: any) => m.role === 'assistant' && m.content.some((b: any) => b.type === 'toolCall')));
  assert(messages.some((m: any) => m.role === 'toolResult' && JSON.stringify(m).includes('FORK-TOOL-4417')));
  const saved = JSON.parse(fs.readFileSync(path.join(child, 'host-history.sha256'), 'utf8'));
  assert.equal(saved.count, 0);
  assert.equal(typeof saved.leafId, 'string');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(child, 'fork-origin.json'), 'utf8')), { parentId: 'fork-parent', leafId: leaf });
  const index = JSON.parse(fs.readFileSync(path.join(child, 'scope.json'), 'utf8'));
  assert.equal(index.ownerKind, 'chat');
  assert.equal(index.id, 'fork-child');
  // The fork writes the index a session open of the child would: it lives as long as the child's node.
  assert.equal(index.ownerKey, 'fork-child');
  assert.equal(index.profileHash, null);
  assert.deepEqual(index.lifetime, { kind: 'chat', nodeId: 'fork-child' });
});

test('a fork the parent cannot lend throws NativeResumeUnavailableError and leaves no child transcript', async (t) => {
  const scenarios: Record<string, (parent: Awaited<ReturnType<typeof settledParent>>) => any[] | void> = {
    mismatched: () => [{ role: 'user', content: 'Edited question' }, { role: 'assistant', content: 'DONE' }],
    interrupted: () => [...PARENT_HOST, { role: 'user', content: 'Unsettled turn' }],
    'hash only': (parent) => writeJson(path.join(parent.directory, 'host-history.sha256'), { hash: JSON.parse(fs.readFileSync(path.join(parent.directory, 'host-history.sha256'), 'utf8')).hash }),
    invalidated: (parent) => fs.writeFileSync(path.join(parent.directory, 'invalidated'), 'agent-core'),
    'missing transcript': (parent) => fs.rmSync(path.join(parent.directory, 'session.jsonl')),
    'unknown leaf': (parent) => writeJson(path.join(parent.directory, 'host-history.sha256'), { ...JSON.parse(fs.readFileSync(path.join(parent.directory, 'host-history.sha256'), 'utf8')), leafId: 'nope' }),
  };
  for (const [name, break_] of Object.entries(scenarios)) await t.test(name, async () => {
    const id = `fork-bad-${name.replace(/\W/g, '-')}`;
    const parent = await settledParent(id);
    const history = break_(parent) ?? PARENT_HOST;
    await assert.rejects(seedPiForkTranscript(forkInput(id, `${id}-child`, history)), NativeResumeUnavailableError);
    const child = childDirectoryOf(`${id}-child`);
    assert(!fs.existsSync(path.join(child, 'session.jsonl')));
    assert(!fs.existsSync(path.join(child, 'fork-origin.json')));
    assert(!fs.existsSync(path.join(child, 'host-history.sha256')));
    if (fs.existsSync(child)) assert.deepEqual(fs.readdirSync(child).filter(n => n.endsWith('.jsonl')), []);
  });
});

test('a fork retires a transcript already in the child scope instead of deleting it', async () => {
  await settledParent('fork-retire-parent');
  const child = childDirectoryOf('fork-retire-child');
  fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(path.join(child, 'session.jsonl'), 'OLD-CHILD-TRANSCRIPT');
  await seedPiForkTranscript(forkInput('fork-retire-parent', 'fork-retire-child'));
  const retired = fs.readdirSync(child).filter(name => /^retired-\d+-.*\.jsonl$/.test(name));
  assert.equal(retired.length, 1);
  assert.equal(fs.readFileSync(path.join(child, retired[0]), 'utf8'), 'OLD-CHILD-TRANSCRIPT');
  assert.notEqual(fs.readFileSync(path.join(child, 'session.jsonl'), 'utf8'), 'OLD-CHILD-TRANSCRIPT');
});

test('a forked child resumes with the no-ancestor prompt; a mismatched history retires it and keeps the ancestors', async () => {
  const parent = await settledParent('fork-restore-parent');
  await seedPiForkTranscript(forkInput('fork-restore-parent', 'fork-restore-child'));
  const prompts: string[] = [];
  const open = async (initialMessages: any[], restoreNative = true) => {
    const childDeps = chatDeps('fork-restore-child', { preamble: 'WITH-ANCESTORS', nativeForkPreamble: 'NO-ANCESTORS', initialMessages, restoreNative });
    const options = parent.options('WITH-ANCESTORS\n\nworkspace notes');
    const stream = options.streamFn;
    options.streamFn = (m: any, context: any) => { prompts.push(JSON.stringify(context.messages.filter((message: any) => message.role === 'system'))); return stream(m, context); };
    const harness = await createPiSdkHarness('fork-restore-child', childDeps, parent.core, options);
    await harness.configureAuth(parent.model.provider, 'synthetic-test-key');
    try {
      await harness.prompt('Child question');
      harness.checkpoint([{ role: 'user', content: 'Child question' }, { role: 'assistant', content: 'DONE' }]);
      return harness.state.messages;
    } finally { await harness.dispose(); }
  };
  const resumed = await open([]);
  const settledChild = [{ role: 'user', content: 'Child question' }, { role: 'assistant', content: 'DONE' }];
  assert((await open(settledChild)).some((m: any) => m.role === 'toolResult'), 'a settled child resumes natively too');
  assert(prompts[1].includes('NO-ANCESTORS') && !prompts[1].includes('WITH-ANCESTORS'));
  assert(JSON.stringify(resumed).includes('Parent question'), 'the parent\'s turn is resumed natively');
  assert(prompts[0].includes('NO-ANCESTORS') && !prompts[0].includes('WITH-ANCESTORS'), prompts[0]);
  assert(prompts[0].includes('workspace notes'), 'the rest of the prompt is kept');
  // Its host history now disagrees with the last checkpoint.
  const child = childDirectoryOf('fork-restore-child');
  const rebuilt = await open([{ role: 'user', content: 'Something else' }, { role: 'assistant', content: 'Other' }]);
  assert(!JSON.stringify(rebuilt).includes('Parent question'), 'the parent\'s turn is not resumed');
  assert(prompts.at(-1)!.includes('WITH-ANCESTORS') && !prompts.at(-1)!.includes('NO-ANCESTORS'));
  assert(fs.readdirSync(child).some(name => name.startsWith('retired-')));
  assert(!fs.existsSync(path.join(child, 'fork-origin.json')), 'a rebuilt transcript is no longer a fork');
});
