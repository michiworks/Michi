/**
 * Compare as the built-in compare.js workflow (services/workflows/builtin/compare.ts)
 * with fake thread steps: branches answer on their own, the synthesis reads
 * them anonymized in a logged random order and its text is delivered with a
 * legend, a branch retry re-runs only it and the synthesis, roles the args do
 * not use cost nothing, and it all runs with Workflows and Agent Runs off.
 * Then propose_multi_model_plan behind MICHI_COMPARE_ON_WORKFLOW (on unless =0)
 * (agents/multiModelTool.ts): =0 it proposes a v1 run as before; otherwise it
 * proposes this workflow with a synthesis model that did not answer.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkflowRunDto, parseWorkflowScriptPlanView, replaceWorkflowRole, type MultiModelProposalResult, type ReadyModelsDto } from 'michi-shared';
import type { AgentSession } from '../src/agents/types';
import { closeDb, getDb } from '../src/services/db';
import { proposeMultiModelPlanTool, type MultiModelToolCaller, type MultiModelToolPort } from '../src/agents/multiModelTool';
import { CheckoutWriteLock } from '../src/services/workflows/executors/checkoutLock';
import { ThreadExecutor } from '../src/services/workflows/executors/threadExecutor';
import type { WorkflowScriptToolPort } from '../src/agents/workflowScriptTool';
import { COMPARE_WORKFLOW, compareSynthesisCandidates } from '../src/services/workflows/builtin/compare';
import { listWorkflowTemplates } from '../src/services/workflows/library';
import { compileScript } from '../src/services/workflows/scriptMeta';
import { ScriptWorkflowsFeatureGate } from '../src/services/workflows/featureGate';
import { ScriptWorkflowError, type ScriptWorkflowService, type ScriptWorkflowServiceDeps } from '../src/services/workflows/service';
import type { ScriptRunEndWakePort } from '../src/services/workflows/endWake';
import type { ScriptRunRecord } from '../src/services/workflows/store';
import { getWake } from '../src/services/wakes/wakeStore';
import { scriptRunEndWakeHarness } from './helpers/scriptRunEndWakes';
import { caller, CALLER, FakeSteps, makeService, OWNER, runOf, setupDb, until, WORKSPACE, type StepCall } from './helpers/scriptWorkflows';

const QUESTION = 'Which cache eviction policy suits a read-heavy API?';
const BRANCHES = [
  { key: 't1', context: 'fresh', label: 'Codex · GPT-6.1' },
  { key: 't2', context: 'fork', label: 'Kiro · Sonnet 5' },
  { key: 't3', context: 'fresh', label: 'Pi · Gemini 3' },
] as const;
/** The proposal names no model: the run names each role as it resolved (the labels above are what AGENTS resolve to). */
const PROPOSED_BRANCHES = BRANCHES.map(({ key, context }) => ({ key, context }));
const RUNTIME_NAMES: Record<string, string> = { codex: 'Codex', kiro: 'Kiro', pi: 'Pi', claude: 'Claude' };
const MODEL_NAMES: Record<string, string> = {
  'gpt-6.1': 'GPT-6.1', 'claude-sonnet-5': 'Sonnet 5', 'gemini-3': 'Gemini 3', 'claude-opus-5-5': 'Opus 5.5', 'gpt-6.2': 'GPT-6.2', 'claude-opus-5-6': 'Opus 5.6',
};
const roleLabels: ScriptWorkflowServiceDeps['roleLabels'] = (runtimeId, _providerId, modelId) => ({
  runtimeLabel: RUNTIME_NAMES[runtimeId] ?? runtimeId, modelLabel: (modelId && MODEL_NAMES[modelId]) || modelId || 'Default model',
});
const ANSWERS: Record<string, string> = {
  t1: 'LRU: recency predicts the next read here.',
  t2: 'LFU: a few hot keys take most reads.',
  t3: 'TinyLFU: frequency with an admission filter.',
};
const SYNTHESIS = '## Agreement\nAll keep hot keys.\n## Disagreement\nRecency or frequency.\n## Points only one answer raised\nAdmission.\n## Recommendation\nTinyLFU.';
const AGENTS = {
  t1: { runtime: 'codex', model: 'gpt-6.1' },
  t2: { runtime: 'kiro', model: 'claude-sonnet-5' },
  t3: { runtime: 'pi', model: 'gemini-3' },
  synth: { runtime: 'claude', model: 'claude-opus-5-5' },
};
const COMPARE = { name: 'compare', source: 'builtin', args: { question: QUESTION, branches: PROPOSED_BRANCHES }, agents: AGENTS };

const answer = (call: StepCall): unknown => (call.role === 'synth' ? SYNTHESIS : ANSWERS[call.role]);

/** The run's random() values, in the order the script drew them. */
function randoms(service: ScriptWorkflowService, runId: string): number[] {
  return service.effects.list(runId).filter((row) => row.kind === 'random').sort((a, b) => a.seq - b.seq).map((row) => row.result as number);
}

/** The template's shuffle of branch indexes, from its random() values. */
function shuffled(count: number, values: readonly number[]): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  let next = 0;
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(values[next++] * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** The answers in the order a synthesis prompt quotes them. */
function quotedOrder(prompt: string): string[] {
  return Object.values(ANSWERS).filter((text) => prompt.includes(text)).sort((a, b) => prompt.indexOf(a) - prompt.indexOf(b));
}

function legend(order: readonly number[]): string {
  return order.map((index, n) => `${String.fromCharCode(65 + n)} = ${BRANCHES[index].label}`).join(', ');
}

/** Workflows and Agent Runs both off: a built-in thread-only template still runs. */
function switchesOff(): { allowsRun: ScriptWorkflowsFeatureGate['allowsRun'] } {
  const gate = new ScriptWorkflowsFeatureGate();
  return { allowsRun: gate.allowsRun.bind(gate) };
}

const FLAG = process.env.MICHI_COMPARE_ON_WORKFLOW;
before(() => {
  process.env.MICHI_COMPARE_ON_WORKFLOW = '1';
  setupDb();
});
after(() => {
  if (FLAG === undefined) delete process.env.MICHI_COMPARE_ON_WORKFLOW;
  else process.env.MICHI_COMPARE_ON_WORKFLOW = FLAG;
  closeDb();
});

describe('compare.js (fake thread steps, both switches off)', () => {
  test('branches answer on their own; the synthesis reads them anonymized in the logged order and its text is delivered with a legend', async () => {
    const steps = new FakeSteps(answer);
    const ended: ScriptRunRecord[] = [];
    const { service, hub } = makeService(steps, { ...switchesOff(), roleLabels, endWake: { ready: (record) => ended.push(record) } });
    try {
      const proposal = await service.runTemplate(caller(), COMPARE);
      assert.equal(proposal.status, 'proposed');
      if (proposal.status !== 'proposed') return;
      // Only the roles the branches name, and synth: t4 and t5 are not in the plan.
      assert.deepEqual(Object.keys(proposal.roles).sort(), ['synth', 't1', 't2', 't3']);
      assert.deepEqual(proposal.phases.map((phase) => [phase.title, phase.agents]), [['Answer', ['t1', 't2', 't3']], ['Synthesize', ['synth']]]);
      const plan = parseWorkflowRunDto(runOf(hub, proposal.runId))?.scriptPlan;
      assert.equal(plan?.card, 'compare');
      assert.deepEqual(plan?.template, { name: 'compare', source: 'builtin', trusted: false });
      const roles = service.store.get(OWNER, proposal.runId)!.plan.roles;
      assert.deepEqual(['t1', 't2', 't3', 'synth'].map((key) => [roles[key].profile.runtimeId, roles[key].executor, roles[key].access, roles[key].context]), [
        ['codex', 'thread', 'read-only', 'fresh'], ['kiro', 'thread', 'read-only', 'fork'], ['pi', 'thread', 'read-only', 'fresh'], ['claude', 'thread', 'read-only', 'fresh'],
      ]);

      await service.start(OWNER, proposal.runId);
      await until(() => ended.length === 1, 'the compare run');
      const run = runOf(hub, proposal.runId);
      assert.equal(run.status, 'completed', run.statusDetail);
      // Each branch got only the question: no other answer.
      const branchCalls = steps.calls.filter((call) => call.role !== 'synth');
      assert.deepEqual(branchCalls.map((call) => call.role).sort(), ['t1', 't2', 't3']);
      for (const call of branchCalls) assert.equal(call.prompt, QUESTION);

      const synth = steps.calls.filter((call) => call.role === 'synth');
      assert.equal(synth.length, 1);
      const values = randoms(service, proposal.runId);
      assert.equal(values.length, BRANCHES.length - 1);
      const order = shuffled(BRANCHES.length, values);
      assert.deepEqual(quotedOrder(synth[0].prompt), order.map((index) => ANSWERS[BRANCHES[index].key]));
      assert.ok(synth[0].prompt.includes(QUESTION));
      for (const letter of ['Answer A:', 'Answer B:', 'Answer C:']) assert.ok(synth[0].prompt.includes(letter), letter);
      for (const word of ['Codex', 'Kiro', 'Gemini', 'GPT', 't1', 't2', 't3']) assert.ok(!synth[0].prompt.includes(word), `the synthesis prompt names ${word}`);
      assert.match(synth[0].prompt, /## Agreement\n## Disagreement\n## Points only one answer raised\n## Recommendation$/);

      const delivered = `${SYNTHESIS}\n\n---\n${legend(order)}. Synthesis by Claude · Opus 5.5.`;
      assert.equal(ended[0].state.deliveredText, delivered);
      assert.equal(run.result, delivered);
      const agents = parseWorkflowRunDto(run)!.nodes.filter((node) => node.kind === 'agent').map((node) => node.agentName).sort();
      assert.deepEqual(agents, ['synth', 't1', 't2', 't3']);
    } finally {
      await service.close();
    }
  });

  test('a model swapped on the plan card is what the legend and the step titles name, not the proposal\'s', async () => {
    const steps = new FakeSteps(answer);
    const ended: ScriptRunRecord[] = [];
    const { service, hub } = makeService(steps, { ...switchesOff(), roleLabels, endWake: { ready: (record) => ended.push(record) } });
    try {
      const proposal = await service.runTemplate(caller(), COMPARE);
      // The card's model buttons edit meta.agents in the script (plan edit); t2 and synth change.
      const swapped = [['t2', { runtimeId: 'codex', modelId: 'gpt-6.2' }], ['synth', { runtimeId: 'claude', modelId: 'claude-opus-5-6' }]] as const;
      let script = service.store.get(OWNER, proposal.runId)!.plan.script;
      for (const [key, pick] of swapped) script = replaceWorkflowRole(script, key, pick)!;
      await service.edit(OWNER, proposal.runId, { script, expectedRevision: 1 });
      await service.start(OWNER, proposal.runId);
      await until(() => ended.length === 1, 'the run with swapped models');
      assert.equal(runOf(hub, proposal.runId).status, 'completed');
      const order = shuffled(BRANCHES.length, randoms(service, proposal.runId));
      const labels = ['Codex · GPT-6.1', 'Codex · GPT-6.2', 'Pi · Gemini 3'];
      const delivered = `${SYNTHESIS}\n\n---\n${order.map((index, n) => `${String.fromCharCode(65 + n)} = ${labels[index]}`).join(', ')}. Synthesis by Claude · Opus 5.6.`;
      assert.equal(ended[0].state.deliveredText, delivered);
      assert.ok(!delivered.includes('Kiro') && !delivered.includes('Opus 5.5'));
      const titles = parseWorkflowRunDto(runOf(hub, proposal.runId))!.nodes.filter((node) => node.kind === 'agent').map((node) => node.title);
      for (const title of labels) assert.ok(titles.includes(title), `${title} in ${titles.join(' | ')}`);
      assert.ok(!titles.includes('Kiro · Sonnet 5'));
    } finally {
      await service.close();
    }
  });

  test('a branch label a proposal still puts in its args is not used, and synthLabel is no argument any more', async () => {
    const ended: ScriptRunRecord[] = [];
    const { service } = makeService(new FakeSteps(answer), { ...switchesOff(), roleLabels, endWake: { ready: (record) => ended.push(record) } });
    try {
      const stale = { ...COMPARE, args: { question: QUESTION, branches: BRANCHES.map((branch) => ({ ...branch, label: 'Stale' })) } };
      await assert.rejects(service.runTemplate(caller(), { ...COMPARE, args: { ...COMPARE.args, synthLabel: 'Stale' } }), /has no argument "synthLabel"/);
      const proposal = await service.runTemplate(caller(), stale);
      await service.start(OWNER, proposal.runId);
      await until(() => ended.length === 1, 'the run with stale labels');
      const order = shuffled(BRANCHES.length, randoms(service, proposal.runId));
      assert.equal(ended[0].state.deliveredText, `${SYNTHESIS}\n\n---\n${legend(order)}. Synthesis by Claude · Opus 5.5.`);
    } finally {
      await service.close();
    }
  });

  test('a run that gives the placeholder roles their models shows no "uses X instead of Y" line', async () => {
    const { service } = makeService(new FakeSteps(answer), { ...switchesOff(), roleLabels });
    try {
      const proposal = await service.runTemplate(caller(), COMPARE);
      const run = service.store.get(OWNER, proposal.runId)!;
      assert.equal(run.state.overrides, undefined);
      // A swap on the plan card is no override of the template either.
      const script = replaceWorkflowRole(run.plan.script, 't1', { runtimeId: 'kiro', modelId: 'claude-sonnet-5' })!;
      await service.edit(OWNER, proposal.runId, { script, expectedRevision: 1 });
      assert.equal(service.store.get(OWNER, proposal.runId)!.state.overrides, undefined);
      await service.cancel(OWNER, proposal.runId);
    } finally {
      await service.close();
    }
  });

  test('retrying one branch re-runs only it and the synthesis, which is rewritten whole in the same order', async () => {
    const steps = new FakeSteps((call) => (call.role === 't2' ? undefined : answer(call)));
    const ended: ScriptRunRecord[] = [];
    const { service, hub } = makeService(steps, { ...switchesOff(), roleLabels, endWake: { ready: (record) => ended.push(record) } });
    try {
      const proposal = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, proposal.runId);
      await until(() => ended.length === 1, 'the run without t2');
      const order = shuffled(BRANCHES.length, randoms(service, proposal.runId));
      const answered = order.filter((index) => BRANCHES[index].key !== 't2');
      const first = steps.calls.filter((call) => call.role === 'synth');
      assert.deepEqual(quotedOrder(first[0].prompt), answered.map((index) => ANSWERS[BRANCHES[index].key]));
      assert.equal(ended[0].state.deliveredText, `${SYNTHESIS}\n\n---\n${legend(answered)}. No answer from Kiro · Sonnet 5. Synthesis by Claude · Opus 5.5.`);

      const t2 = parseWorkflowRunDto(runOf(hub, proposal.runId))!.nodes.find((node) => node.agentName === 't2');
      assert.equal(t2?.status, 'failed');
      assert.ok(t2?.effectKey);
      steps.answer = answer;
      const before = steps.calls.length;
      await service.retryStep(OWNER, proposal.runId, t2.effectKey);
      await until(() => ended.length === 2, 'the run after the retry');
      assert.deepEqual(steps.calls.slice(before).map((call) => call.role), ['t2', 'synth']);
      assert.deepEqual(randoms(service, proposal.runId).length, BRANCHES.length - 1);
      const rewritten = steps.calls.slice(before)[1];
      assert.deepEqual(quotedOrder(rewritten.prompt), order.map((index) => ANSWERS[BRANCHES[index].key]));
      assert.equal(ended[1].state.deliveredText, `${SYNTHESIS}\n\n---\n${legend(order)}. Synthesis by Claude · Opus 5.5.`);
      assert.equal(runOf(hub, proposal.runId).status, 'completed');
    } finally {
      await service.close();
    }
  });

  test('roles the args do not use cost nothing, and a role run_workflow moves is checked on its new runtime only', async () => {
    const steps = new FakeSteps(answer);
    const { service } = makeService(steps, {
      ...switchesOff(),
      runtimeCheck: (runtimeId) => (runtimeId === 'claude' ? `Runtime "${runtimeId}" is not enabled here` : null),
    });
    try {
      // t1, t5 and synth wait on 'claude' in the template: t5 is not used, and t1 and synth move.
      const two = { question: QUESTION, branches: [{ key: 't1', context: 'fresh' }, { key: 't2', context: 'fresh' }] };
      const moved = { t1: { runtime: 'codex' }, t2: { runtime: 'kiro' }, synth: { runtime: 'pi' } };
      const proposal = await service.runTemplate(caller(), { name: 'compare', source: 'builtin', args: two, agents: moved });
      if (proposal.status !== 'proposed') assert.fail('a built-in waits for Start');
      assert.deepEqual(Object.keys(proposal.roles).sort(), ['synth', 't1', 't2']);
      await assert.rejects(service.runTemplate(caller(), { name: 'compare', source: 'builtin', args: two, agents: { t1: { runtime: 'claude' }, t2: moved.t2, synth: moved.synth } }),
        (error: ScriptWorkflowError) => error.problems?.some((problem) => problem.path === 'meta.agents.t1.runtime') === true);
      await assert.rejects(service.runTemplate(caller(), { name: 'compare', source: 'builtin', args: two, agents: { t2: moved.t2, synth: moved.synth } }),
        (error: ScriptWorkflowError) => error.problems?.map((problem) => problem.path).join() === 'meta.agents.t1.runtime');
      await service.cancel(OWNER, proposal.runId);
    } finally {
      await service.close();
    }
  });

  test('run_workflow sets a thread role\'s context for one run, and refuses it for an Agent Run role', async () => {
    const steps = new FakeSteps(answer);
    const runRole = `export const meta = {
  name: 'tiny', description: 'One step',
  agents: { reviewer: { runtime: 'kiro' } },
  phases: [{ title: 'Ask', agents: ['reviewer'] }],
}
return await agent('one', { role: 'reviewer' })`;
    const { service } = makeService(steps, { recipes: (_owner, _workspace, name) => (name === 'tiny' ? { name, source: 'repo', script: runRole, trusted: false } : null) });
    try {
      const proposal = await service.runTemplate(caller(), { ...COMPARE, agents: { ...AGENTS, t1: { ...AGENTS.t1, context: 'fork' }, t2: { ...AGENTS.t2, context: 'fresh' } } });
      const roles = service.store.get(OWNER, proposal.runId)!.plan.roles;
      assert.deepEqual([roles.t1.context, roles.t2.context, roles.t3.context], ['fork', 'fresh', 'fresh']);
      await assert.rejects(service.runTemplate(caller(), { ...COMPARE, agents: { t1: { context: 'forked' } } }), /agents\.t1\.context must be fresh or fork/);
      await assert.rejects(service.runTemplate(caller(), { name: 'tiny', agents: { reviewer: { context: 'fork' } } }), /context applies only to a thread role/);
      await service.cancel(OWNER, proposal.runId);
    } finally {
      await service.close();
    }
  });
});

/** The models the Compare card may pick: codex has two, the others their defaults. */
const READY_MODELS: ReadyModelsDto = {
  version: 1,
  runtimes: [
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'gpt-6.1', defaultProviderId: null, models: [{ modelId: 'gpt-6.1', label: 'GPT-6.1', isDefault: true }, { modelId: 'gpt-6.2', label: 'GPT-6.2' }] },
    { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'claude-sonnet-5', defaultProviderId: null, models: [{ modelId: 'claude-sonnet-5', label: 'Sonnet 5', isDefault: true }] },
    { runtimeId: 'pi', label: 'Pi', defaultModelId: 'gemini-3', defaultProviderId: null, models: [{ modelId: 'gemini-3', label: 'Gemini 3', isDefault: true }] },
    { runtimeId: 'claude', label: 'Claude', defaultModelId: 'claude-opus-5-5', defaultProviderId: null,
      models: [{ modelId: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true }, { modelId: 'claude-opus-5-6', label: 'Opus 5.6' }] },
  ],
};
const readyModels = async (): Promise<ReadyModelsDto> => READY_MODELS;

/** What another model answers for t2 once the card gave it one. */
const REPLACED_ANSWER = 'ARC: it adapts between recency and frequency.';

interface BranchTurn { nodeId: string; turnId: string; role: string; text: string }

/** Branch chat and turn ids, unique across the file's harnesses: their chats share one database. */
let branchIds = 0;

/**
 * The real ThreadExecutor over fake chats, bound to the service as server.ts
 * binds it (threadOf, childAvailable): a branch chat per child it opens,
 * each turn answered by its role and its branch's model, or, for a role in
 * `hold`, running until its turn is cancelled.
 */
function branchThreads(service: () => ScriptWorkflowService) {
  const children: Array<{ childNodeId: string; role: string; runtimeId: string; modelId: string | null }> = [];
  const turns: BranchTurn[] = [];
  const cancels: Array<[string, string]> = [];
  const hold = new Set<string>();
  const status = new Map<string, 'completed' | 'cancelled'>();
  const finish = new Map<string, () => void>();
  const roleOfTurn = new Map<string, string>();
  const session = { id: 'n-session', runtimeId: 'codex' } as unknown as AgentSession;
  const answerOf = (role: string, modelId: string | null): string => {
    if (role === 'synth') return SYNTHESIS;
    return role === 't2' && modelId === 'gpt-6.2' ? REPLACED_ANSWER : ANSWERS[role];
  };
  const executor = new ThreadExecutor({
    createChild: async (input) => {
      // A real branch is a chat under the caller (childThreads.ts): the step's Run header names it.
      getDb().prepare("INSERT INTO nodes (id, workspace_id, parent_node_id, kind, created_at) VALUES (?, ?, ?, 'chat', ?)")
        .run(input.childNodeId, WORKSPACE, CALLER, Date.now());
      children.push({ childNodeId: input.childNodeId, role: input.title.split(' · ')[0], runtimeId: input.choice.runtimeId, modelId: input.choice.modelId });
      return { childNodeId: input.childNodeId, session, forkKind: 'fresh', release: () => {} };
    },
    turnDeps: {
      startTurn: async (args) => {
        const turnId = args.turnId!;
        const role = roleOfTurn.get(turnId)!;
        turns.push({ nodeId: args.nodeId, turnId, role, text: args.text });
        const done = hold.has(role) ? new Promise<void>((resolve) => { finish.set(turnId, resolve); }) : Promise.resolve();
        return { turnId, assistantId: `a-${turnId}`, done, existing: false };
      },
      ensureSession: async () => session,
      serialOpen: (fn) => fn(),
      hasLiveSession: () => true,
      acquireRestoreLock: async () => () => {},
      requestedTurnStatus: (turnId) => status.get(turnId) ?? 'completed',
      turnError: () => null,
      whenFree: async () => 'free',
    },
    store: {
      recordTurn: (turn) => { roleOfTurn.set(turn.turnId, turn.threadKey ?? ''); },
      settleTurn: () => {},
      readAnswer: (nodeId, turnId) => ({
        messageId: `a-${turnId}`, totalTokens: 7,
        content: answerOf(roleOfTurn.get(turnId)!, children.find((child) => child.childNodeId === nodeId)?.modelId ?? null),
      }),
      askMessageIdFor: () => 'm-ask',
    },
    cancelTurn: (nodeId, turnId) => { cancels.push([nodeId, turnId]); status.set(turnId, 'cancelled'); finish.get(turnId)?.(); },
    childAvailable: (nodeId) => children.some((child) => child.childNodeId === nodeId) && !service().retiredBranch(nodeId),
    threadOf: (runId, role) => service().branchThreadOf(runId, role),
    permissionOf: () => ({ mode: 'ask', approveForMe: false }),
    titleOf: () => 'Caller chat',
    runtimeLabel: (id) => RUNTIME_NAMES[id] ?? id,
    writeLock: new CheckoutWriteLock(),
    newId: () => `cmp${++branchIds}`,
  });
  return { executor, children, turns, cancels, hold };
}

/** A Compare service whose say() steps run in branch threads (branchThreads); `endWake` is the end wake's port, when given. */
function compareWithBranches(ended: ScriptRunRecord[], endWake?: (service: () => ScriptWorkflowService) => ScriptRunEndWakePort) {
  let service: ScriptWorkflowService | null = null;
  const branches = branchThreads(() => service!);
  const port = endWake?.(() => service!);
  const made = makeService(new FakeSteps(answer), {
    ...switchesOff(), roleLabels, readyModels, executors: { thread: branches.executor },
    endWake: { ...port, ready: (record) => { ended.push(record); port?.ready(record); } },
  });
  service = made.service;
  return { ...made, branches };
}

function nodeOf(hub: Parameters<typeof runOf>[0], runId: string, role: string) {
  return parseWorkflowRunDto(runOf(hub, runId))!.nodes.find((node) => node.agentName === role);
}

describe('the Compare card: edits before Start, a stopped branch, another model after Start', () => {
  test('compare/edit adds, removes, swaps and re-contexts branches before Start, as propose_multi_model_plan checks its threads', async () => {
    const steps = new FakeSteps(answer);
    const ended: ScriptRunRecord[] = [];
    const { service, hub } = makeService(steps, { ...switchesOff(), roleLabels, readyModels, endWake: { ready: (record) => ended.push(record) } });
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      const plan = () => parseWorkflowRunDto(JSON.parse(JSON.stringify(runOf(hub, runId))))!.scriptPlan!;
      const role = (key: string) => plan().roles.find((view) => view.key === key);
      const keys = () => (service.store.get(OWNER, runId)!.plan.args.branches as Array<{ key: string }>).map((branch) => branch.key);
      const edit = (input: Parameters<ScriptWorkflowService['compareEdit']>[2]) => service.compareEdit(OWNER, runId, input);

      // add: the first free key, fresh, on the model picked, which names it; the version stays.
      await edit({ expectedRevision: 1, op: 'add', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } });
      assert.deepEqual(keys(), ['t1', 't2', 't3', 't4']);
      assert.deepEqual([role('t4')?.runtimeId, role('t4')?.modelId, role('t4')?.modelLabel, role('t4')?.context], ['codex', 'gpt-6.2', 'GPT-6.2', 'fresh']);
      assert.deepEqual(plan().phases[0].agents, ['t1', 't2', 't3', 't4']);
      assert.equal(plan().planRevision, 1);
      // No model twice among the branches; a model must be ready.
      await assert.rejects(edit({ op: 'add', pick: { runtimeId: 'kiro' } }), { code: 'duplicate_model', status: 409, message: /Kiro · Sonnet 5 already answers in this Compare \(t2\)/ });
      await assert.rejects(edit({ op: 'replace', key: 't1', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } }), { code: 'duplicate_model' });
      await assert.rejects(edit({ op: 'add', pick: { runtimeId: 'codex', modelId: 'gpt-0' } }), { code: 'model_unavailable', message: /Model "gpt-0" is not available on Codex/ });
      // At most five.
      await edit({ op: 'add', pick: { runtimeId: 'claude', modelId: 'claude-opus-5-6' } });
      assert.deepEqual(keys(), ['t1', 't2', 't3', 't4', 't5']);
      await assert.rejects(edit({ op: 'add', pick: { runtimeId: 'claude' } }), { code: 'limit', message: 'A Compare asks at most 5 models' });
      // remove frees its key for the next add.
      await edit({ op: 'remove', key: 't2' });
      assert.deepEqual([keys(), role('t2')], [['t1', 't3', 't4', 't5'], undefined]);
      await edit({ op: 'add', pick: { runtimeId: 'kiro' } });
      assert.deepEqual(keys(), ['t1', 't3', 't4', 't5', 't2']);
      // A branch's context, and its model with its label.
      await edit({ op: 'context', key: 't1', context: 'fork' });
      assert.deepEqual([role('t1')?.context, service.store.get(OWNER, runId)!.plan.roles.t1.context], ['fork', 'fork']);
      await assert.rejects(edit({ op: 'context', key: 'synth', context: 'fork' }), { code: 'invalid', status: 400 });
      await edit({ op: 'replace', key: 't3', pick: { runtimeId: 'claude', modelId: 'claude-opus-5-5' } });
      assert.deepEqual([role('t3')?.runtimeId, role('t3')?.modelLabel, role('t3')?.context], ['claude', 'Opus 5.5', 'fresh']);
      // The synthesis may use any ready model, one a branch answers with included.
      await edit({ op: 'replace', key: 'synth', pick: { runtimeId: 'codex', modelId: 'gpt-6.1' } });
      assert.deepEqual([role('synth')?.runtimeId, role('synth')?.modelLabel], ['codex', 'GPT-6.1']);
      // Not below one branch, and only its own branches.
      for (const key of ['t1', 't3', 't4', 't5']) await edit({ op: 'remove', key });
      await assert.rejects(edit({ op: 'remove', key: 't2' }), { code: 'limit', message: 'A Compare needs at least one model to answer' });
      await assert.rejects(edit({ op: 'remove', key: 't4' }), { code: 'invalid', message: /has no branch "t4"/ });
      assert.equal(plan().planRevision, 1);
      // The agent revised its proposal (version 2): an edit of version 1 is refused as the generic edit refuses it.
      await service.runTemplate(caller(), { ...COMPARE, args: { question: QUESTION, branches: [{ key: 't2', context: 'fresh' }] }, agents: { t2: AGENTS.t2, synth: { runtime: 'codex', model: 'gpt-6.1' } } });
      const stale = { code: 'revision_mismatch', status: 409, message: 'The script changed since you read it' };
      await assert.rejects(edit({ expectedRevision: 1, op: 'add', pick: { runtimeId: 'pi' } }), stale);
      await assert.rejects(service.edit(OWNER, runId, { script: service.store.get(OWNER, runId)!.plan.script, expectedRevision: 1 }), stale);

      await service.start(OWNER, runId, { expectedRevision: 2 });
      await assert.rejects(edit({ op: 'add', pick: { runtimeId: 'pi' } }), { code: 'not_proposed' });
      await until(() => ended.length === 1, 'the edited Compare');
      assert.deepEqual(steps.calls.map((call) => call.role), ['t2', 'synth']);
      assert.equal(ended[0].state.deliveredText, `${SYNTHESIS}\n\n---\nA = Kiro · Sonnet 5. Synthesis by Codex · GPT-6.1.`);
    } finally {
      await service.close();
    }
  });

  test('the plan view carries each thread role\'s context and the permission its branches start with, through the shared parser', async () => {
    const ended: ScriptRunRecord[] = [];
    const steps = new FakeSteps(answer);
    steps.hold = (call) => call.role === 'synth';
    const { service, hub } = makeService(steps, {
      ...switchesOff(), roleLabels, permissionOf: () => ({ mode: 'ask', approveForMe: true }), endWake: { ready: (record) => ended.push(record) },
    });
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      const plan = () => parseWorkflowRunDto(JSON.parse(JSON.stringify(runOf(hub, runId))))!.scriptPlan!;
      assert.deepEqual(plan().roles.map((role) => [role.key, role.context]), [['t1', 'fresh'], ['t2', 'fork'], ['t3', 'fresh'], ['synth', 'fresh']]);
      assert.deepEqual(plan().permission, { mode: 'ask', approveForMe: true });
      await service.start(OWNER, runId);
      await until(() => steps.heldKeys().length === 1, 'the synthesis');
      assert.deepEqual([plan().phase, plan().permission], ['started', { mode: 'ask', approveForMe: true }]);
      steps.release();
      await until(() => ended.length === 1, 'the run');
      assert.equal(plan().permission, undefined, 'an ended run starts no branch');
    } finally {
      await service.close();
    }
  });

  test('stopping the synthesis cancels the run instead of failing it, so the caller is not woken with an error', async () => {
    const ended: ScriptRunRecord[] = [];
    const { service, hub, branches } = compareWithBranches(ended);
    branches.hold.add('synth');
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => branches.turns.some((turn) => turn.role === 'synth') && nodeOf(hub, runId, 'synth')?.status === 'running', 'the synthesis running');
      await service.stopStep(OWNER, runId, nodeOf(hub, runId, 'synth')!.effectKey!);
      await until(() => runOf(hub, runId).status === 'cancelled', 'the run cancelled');
      assert.equal(runOf(hub, runId).statusDetail ?? undefined, undefined);
      assert.ok(ended.every((record) => record.state.phase !== 'failed'), 'no failed end for the caller to be woken with');
    } finally {
      await service.close();
    }
  });

  test('stopping a running branch cancels its step and its turn; the synthesis goes on without it, and the legend says it was stopped', async () => {
    const ended: ScriptRunRecord[] = [];
    const { service, hub, branches } = compareWithBranches(ended);
    branches.hold.add('t2');
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => branches.turns.some((turn) => turn.role === 't2') && ['t1', 't3'].every((role) => nodeOf(hub, runId, role)?.status === 'completed'), 't1 and t3 answered, t2 answering');
      const t2 = nodeOf(hub, runId, 't2')!;
      assert.equal(t2.status, 'running');
      await assert.rejects(service.compareReplace(OWNER, runId, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } }),
        { code: 'refused', status: 409, message: 'Kiro · Sonnet 5 is still answering: stop it first, then give it another model' });

      const run = await service.stopStep(OWNER, runId, t2.effectKey!);
      const stopped = parseWorkflowRunDto(run)!.nodes.find((node) => node.agentName === 't2')!;
      assert.deepEqual([stopped.status, stopped.error], ['cancelled', undefined]);
      const turn = branches.turns.find((candidate) => candidate.role === 't2')!;
      assert.deepEqual(branches.cancels, [[turn.nodeId, turn.turnId]]);
      await until(() => ended.length === 1, 'the synthesis without t2');
      assert.equal(runOf(hub, runId).status, 'completed');
      const synth = branches.turns.filter((candidate) => candidate.role === 'synth');
      assert.equal(synth.length, 1);
      assert.ok(!synth[0].text.includes(ANSWERS.t2));
      const order = shuffled(BRANCHES.length, randoms(service, runId)).filter((index) => BRANCHES[index].key !== 't2');
      assert.equal(ended[0].state.deliveredText, `${SYNTHESIS}\n\n---\n${legend(order)}. No answer from Kiro · Sonnet 5 (stopped). Synthesis by Claude · Opus 5.5.`);
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text === 'Stopped Kiro · Sonnet 5' && entry.severity === undefined));
      // A settled step is not stopped again, and a key of no step is no step.
      await assert.rejects(service.stopStep(OWNER, runId, t2.effectKey!), { code: 'refused', status: 409, message: /This step is cancelled/ });
      await assert.rejects(service.stopStep(OWNER, runId, 'say|t9|0|1'), { code: 'not_found', status: 404 });
    } finally {
      await service.close();
    }
  });

  test('another model for a branch after Start re-runs only it, in a new branch chat, and the synthesis; its old branch keeps its own', async () => {
    const ended: ScriptRunRecord[] = [];
    const { service, hub, branches } = compareWithBranches(ended);
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await assert.rejects(service.compareReplace(OWNER, runId, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } }), { code: 'refused', message: /has not started/ });
      await service.start(OWNER, runId);
      await until(() => ended.length === 1, 'the first Compare');
      const [oldBranch] = branches.children.filter((child) => child.role === 't2');
      const turnsBefore = branches.turns.length;
      await assert.rejects(service.compareReplace(OWNER, runId, { key: 't1', pick: { runtimeId: 'kiro' } }), { code: 'duplicate_model' });
      await assert.rejects(service.compareReplace(OWNER, runId, { key: 'synth', pick: { runtimeId: 'pi' } }), { code: 'invalid', status: 400 });

      await service.compareReplace(OWNER, runId, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } });
      await until(() => ended.length === 2, 'the Compare with t2 on another model');
      assert.equal(runOf(hub, runId).status, 'completed');
      const again = branches.turns.slice(turnsBefore);
      assert.deepEqual(again.map((turn) => turn.role), ['t2', 'synth']);
      // A new branch chat on the new model; the old one is not spoken in again, and the synthesis keeps its own.
      const t2Branches = branches.children.filter((child) => child.role === 't2');
      assert.equal(t2Branches.length, 2);
      assert.deepEqual([t2Branches[1].runtimeId, t2Branches[1].modelId], ['codex', 'gpt-6.2']);
      assert.notEqual(t2Branches[1].childNodeId, oldBranch.childNodeId);
      assert.equal(again[0].nodeId, t2Branches[1].childNodeId);
      assert.equal(branches.children.filter((child) => child.role === 'synth').length, 1);
      assert.equal(service.branchThreadOf(runId, 't2'), t2Branches[1].childNodeId);
      const rows = service.effects.list(runId).filter((row) => row.kind === 'say' && row.role === 't2');
      assert.deepEqual(rows.map((row) => row.threadNodeId).sort(), [oldBranch.childNodeId, t2Branches[1].childNodeId].sort());
      // The synthesis reads the new answer, in the logged order, and the legend and the step name the new model.
      assert.ok(again[1].text.includes(REPLACED_ANSWER) && !again[1].text.includes(ANSWERS.t2));
      const order = shuffled(BRANCHES.length, randoms(service, runId));
      const labels = ['Codex · GPT-6.1', 'Codex · GPT-6.2', 'Pi · Gemini 3'];
      assert.equal(ended[1].state.deliveredText,
        `${SYNTHESIS}\n\n---\n${order.map((index, n) => `${String.fromCharCode(65 + n)} = ${labels[index]}`).join(', ')}. Synthesis by Claude · Opus 5.5.`);
      assert.equal(nodeOf(hub, runId, 't2')?.title, 'Codex · GPT-6.2');
      const { profile } = service.store.get(OWNER, runId)!.plan.roles.t2;
      assert.deepEqual([profile.runtimeId, profile.modelId], ['codex', 'gpt-6.2']);
      assert.ok(runOf(hub, runId).log.some((entry) => entry.text === 'Kiro · Sonnet 5 replaced by Codex · GPT-6.2: it answers again in a new branch'));
    } finally {
      await service.close();
    }
  });

  test('another model for a stopped branch stops the synthesis still running, then re-runs the branch and the synthesis', async () => {
    const ended: ScriptRunRecord[] = [];
    const { service, hub, branches } = compareWithBranches(ended);
    branches.hold.add('t2');
    branches.hold.add('synth');
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => branches.turns.some((turn) => turn.role === 't2') && ['t1', 't3'].every((role) => nodeOf(hub, runId, role)?.status === 'completed'), 't2 answering');
      await service.stopStep(OWNER, runId, nodeOf(hub, runId, 't2')!.effectKey!);
      await until(() => branches.turns.some((turn) => turn.role === 'synth'), 'the synthesis without t2');
      branches.hold.clear();
      await service.compareReplace(OWNER, runId, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } });
      const synth = branches.turns.filter((turn) => turn.role === 'synth');
      assert.deepEqual(branches.cancels.map(([, turnId]) => turnId).slice(-1), [synth[0].turnId], 'the synthesis without t2 is stopped');
      await until(() => ended.length === 1, 'the Compare with t2 on another model');
      assert.equal(runOf(hub, runId).status, 'completed');
      const last = branches.turns.filter((turn) => turn.role === 'synth').at(-1)!;
      assert.ok(last.text.includes(REPLACED_ANSWER));
      assert.ok(!ended[0].state.deliveredText?.includes('(stopped)'));
      assert.match(ended[0].state.deliveredText ?? '', /= Codex · GPT-6\.2/);
    } finally {
      await service.close();
    }
  });
});

/**
 * compare.js hands its synthesis to the caller with deliver(): the run's end
 * wake (endWake.ts, a workflow_end wake) carries the delivered text as it is,
 * as a plan message from the run, and each branch's and the synthesis's turn
 * carry their trust onto it.
 */
describe('the synthesis reaches the caller as the run\'s end wake', () => {
  const wakeIdOf = (record: ScriptRunRecord) => `wf-${record.nativeId.slice(4)}-end${record.state.endGeneration ? `-${record.state.endGeneration}` : ''}`;

  test('one turn in the caller with the delivered synthesis and legend, carrying each branch turn\'s trust', async () => {
    const ended: ScriptRunRecord[] = [];
    let wakes!: ReturnType<typeof scriptRunEndWakeHarness>;
    const { service, branches } = compareWithBranches(ended, (svc) => (wakes = scriptRunEndWakeHarness(svc, { sessionId: CALLER })).port);
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => wakes.hub.started.length === 1, 'the end wake');
      const [turn] = wakes.hub.started;
      const delivered = ended[0].state.deliveredText!;
      assert.match(delivered, /^## Agreement\n[\s\S]*\n\n---\nA = .*\. Synthesis by Claude · Opus 5\.5\.$/);
      assert.deepEqual([turn.nodeId, turn.turnId, turn.text, turn.displayText], [CALLER, wakeIdOf(ended[0]), delivered, delivered]);
      assert.deepEqual(turn.userMetadata, {
        threadMessage: { fromNodeId: CALLER, fromTitle: 'The caller', hop: 2, plan: { runId, step: 'deliver', stepId: 'compare' } },
      });
      assert.deepEqual(wakes.carried.map(([from, to]) => [from.turnId, to]).sort(),
        branches.turns.map((branch) => [branch.turnId, { nodeId: CALLER, turnId: turn.turnId }]).sort());
      assert.equal(branches.turns.length, 4);
    } finally {
      wakes.dispatcher.stop();
      await service.close();
    }
  });

  test('another model for a branch after the end withdraws that end\'s wake; the rewritten synthesis wakes the caller once', async () => {
    const ended: ScriptRunRecord[] = [];
    let wakes!: ReturnType<typeof scriptRunEndWakeHarness>;
    const { service } = compareWithBranches(ended, (svc) => (wakes = scriptRunEndWakeHarness(svc, { openAt: false, sessionId: CALLER })).port);
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => ended.length === 1, 'the first Compare');
      const first = wakeIdOf(ended[0]);
      assert.equal(getWake(first)?.state, 'pending');
      await service.compareReplace(OWNER, runId, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } });
      assert.deepEqual([getWake(first)?.state, getWake(first)?.detail], ['withdrawn', 'reopened']);
      await until(() => ended.length === 2, 'the Compare with t2 on another model');
      wakes.dispatcher.open(Date.now());
      await until(() => wakes.hub.started.length === 1, 'the second end wake');
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(wakes.hub.started.map((turn) => [turn.turnId, turn.text]), [[`${first}-1`, ended[1].state.deliveredText]]);
      assert.ok(ended[1].state.deliveredText!.includes('Codex · GPT-6.2'));
    } finally {
      wakes.dispatcher.stop();
      await service.close();
    }
  });

  test('stopping the synthesis owes the caller nothing', async () => {
    const ended: ScriptRunRecord[] = [];
    let wakes!: ReturnType<typeof scriptRunEndWakeHarness>;
    const { service, hub, branches } = compareWithBranches(ended, (svc) => (wakes = scriptRunEndWakeHarness(svc, { sessionId: CALLER })).port);
    branches.hold.add('synth');
    try {
      const { runId } = await service.runTemplate(caller(), COMPARE);
      await service.start(OWNER, runId);
      await until(() => branches.turns.some((turn) => turn.role === 'synth') && nodeOf(hub, runId, 'synth')?.status === 'running', 'the synthesis running');
      await service.stopStep(OWNER, runId, nodeOf(hub, runId, 'synth')!.effectKey!);
      await until(() => ended.length === 1, 'the end');
      assert.equal(ended[0].state.phase, 'cancelled');
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(getWake(wakeIdOf(ended[0])), null);
      assert.equal(wakes.hub.started.length, 0);
    } finally {
      wakes.dispatcher.stop();
      await service.close();
    }
  });
});

describe('meta.card', () => {
  test('is checked with meta and carried by the plan view only when clients know it', async () => {
    const compiled = await compileScript(COMPARE_WORKFLOW, { policy: null, runtimeCheck: () => null });
    assert.equal(compiled.ok && compiled.script.meta.card, 'compare');
    const wrong = await compileScript(COMPARE_WORKFLOW.replace("card: 'compare'", "card: 'grid'"), { policy: null, runtimeCheck: () => null });
    assert.deepEqual(!wrong.ok && wrong.problems.map((problem) => problem.path), ['meta.card']);
    const view = { phase: 'proposed', planRevision: 1, phases: [], roles: [] };
    assert.equal(parseWorkflowScriptPlanView({ ...view, card: 'compare' })?.card, 'compare');
    assert.equal(parseWorkflowScriptPlanView({ ...view, card: 'grid' })?.card, undefined);
  });
});

describe('the synthesis model', () => {
  const ready: ReadyModelsDto = {
    version: 1,
    runtimes: [
      { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'claude-sonnet-5', defaultProviderId: null, models: [] },
      { runtimeId: 'pi', label: 'Pi', defaultModelId: 'gemini-3', defaultProviderId: 'google', models: [] },
      { runtimeId: 'codex', label: 'Codex', defaultModelId: 'gpt-6.1', defaultProviderId: null, models: [] },
    ],
    current: { runtimeId: 'claude', providerId: null, modelId: 'claude-opus-5-5' },
  };
  const kiro = { runtimeId: 'kiro', providerId: null, modelId: 'claude-sonnet-5' };
  const pi = { runtimeId: 'pi', providerId: 'google', modelId: 'gemini-3' };
  const codex = { runtimeId: 'codex', providerId: null, modelId: 'gpt-6.1' };

  test('is the first ready default no branch answers with, then the caller\'s own model', () => {
    assert.deepEqual(compareSynthesisCandidates(ready, [kiro, codex]), [pi, ready.current]);
    assert.deepEqual(compareSynthesisCandidates(ready, [kiro]), [pi, codex, ready.current]);
    // Another model of a ready runtime is not its default: the default is still free.
    assert.deepEqual(compareSynthesisCandidates(ready, [{ ...kiro, modelId: 'claude-haiku-5' }, pi, codex])[0], kiro);
    assert.deepEqual(compareSynthesisCandidates(ready, [kiro, pi, codex]), [ready.current]);
    assert.deepEqual(compareSynthesisCandidates({ ...ready, current: undefined }, [kiro, pi, codex]), [kiro]);
  });
});

describe('propose_multi_model_plan behind MICHI_COMPARE_ON_WORKFLOW (on unless =0)', () => {
  const READY: ReadyModelsDto = {
    version: 1,
    runtimes: [
      { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'claude-sonnet-5', defaultProviderId: null, models: [{ modelId: 'claude-sonnet-5', label: 'Sonnet 5', isDefault: true }] },
      { runtimeId: 'crew', label: 'Crew', defaultModelId: null, defaultProviderId: null, models: [] },
      { runtimeId: 'codex', label: 'Codex', defaultModelId: 'gpt-6.1', defaultProviderId: null, models: [{ modelId: 'gpt-6.1', label: 'GPT-6.1', isDefault: true }, { modelId: 'gpt-6.1-mini', label: 'GPT-6.1 mini' }] },
      { runtimeId: 'claude', label: 'Claude', defaultModelId: 'claude-opus-5-5', defaultProviderId: null, models: [{ modelId: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true }] },
    ],
    current: { runtimeId: 'claude', providerId: null, modelId: 'claude-opus-5-5' },
  };
  const V1: MultiModelProposalResult = { status: 'proposed', runId: 'wfr_v1', nativeId: 'mm_1', threads: [], reviewRounds: 0, next: 'End your turn now.' };
  const MM_CALLER: MultiModelToolCaller = {
    ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: CALLER, runtimeSessionId: null, turn: null, isAgentRun: false, assistant: false, maintenance: false,
  };
  const THREADS = [
    { runtime: 'kiro', context: 'fork', prompt: QUESTION },
    { runtime: 'codex', model: 'gpt-6.1', prompt: QUESTION },
  ];
  let service: ScriptWorkflowService;
  let v1Proposals = 0;
  let workflowRuns = 0;
  const multiModel: MultiModelToolPort = {
    propose: async () => { v1Proposals += 1; return V1; },
    listReadyModels: async () => READY,
  };
  const workflows = (): WorkflowScriptToolPort => ({
    propose: (workflowCaller, args) => service.propose(workflowCaller, args),
    run: (workflowCaller, args) => { workflowRuns += 1; return service.runTemplate(workflowCaller, args); },
    refusal: (error) => (error instanceof ScriptWorkflowError ? { code: error.code, message: error.message, ...(error.problems ? { problems: error.problems } : {}) } : null),
  });
  const propose = async (args: unknown, who: MultiModelToolCaller = MM_CALLER) => {
    const result = await proposeMultiModelPlanTool(who, args, {}, multiModel, workflows());
    return { isError: result.isError === true, value: JSON.parse(result.content[0].text) as Record<string, unknown> };
  };

  before(() => {
    // Crew cannot hold a thread role to reading (workflowLane false): the synthesis passes it over.
    service = makeService(new FakeSteps(answer), {
      ...switchesOff(),
      runtimeCheck: (runtimeId, executor) => (runtimeId === 'crew' && executor === 'thread' ? 'Runtime "crew" cannot run a thread role' : null),
    }).service;
  });
  after(() => service.close());

  test('=0, a multi-model run is proposed as before, and the library has no compare; unset, compare is the default', async () => {
    process.env.MICHI_COMPARE_ON_WORKFLOW = '0';
    try {
      const { isError, value } = await propose({ threads: THREADS, reviewRounds: 1 });
      assert.equal(isError, false);
      assert.deepEqual(value, V1);
      assert.deepEqual([v1Proposals, workflowRuns], [1, 0]);
      assert.equal(listWorkflowTemplates({ workspaceDir: null, configDir: null }).some((template) => template.name === 'compare'), false);
      await assert.rejects(service.runTemplate(caller(), COMPARE), { code: 'not_found' });
    } finally {
      delete process.env.MICHI_COMPARE_ON_WORKFLOW;
    }
    assert.equal(listWorkflowTemplates({ workspaceDir: null, configDir: null }).some((template) => template.name === 'compare'), true);
    process.env.MICHI_COMPARE_ON_WORKFLOW = '1';
  });

  test('set, compare.js is proposed for the caller with a synthesis model that did not answer', async () => {
    v1Proposals = 0;
    const { isError, value } = await propose({ threads: THREADS, reviewRounds: 2 });
    assert.equal(isError, false, JSON.stringify(value));
    assert.equal(v1Proposals, 0);
    assert.deepEqual({ ...value, runId: undefined, planRevision: undefined, next: undefined }, {
      status: 'proposed', engine: 'workflow', shape: 'script', runId: undefined, planRevision: undefined, next: undefined,
      threads: [{ key: 't1', label: 'Kiro · Sonnet 5', context: 'fork' }, { key: 't2', label: 'Codex · GPT-6.1', context: 'fresh' }],
    });
    assert.match(String(value.runId), /^wfr_/);
    assert.equal(value.planRevision, 1);
    const run = service.store.get(OWNER, String(value.runId))!;
    assert.equal(run.callerNodeId, CALLER);
    assert.equal(run.plan.recipe?.source, 'builtin');
    // Crew comes first among the free defaults but cannot run the synthesis; Claude's default can.
    const { roles } = run.plan;
    assert.deepEqual(['t1', 't2', 'synth'].map((key) => [roles[key].profile.runtimeId, roles[key].profile.modelId ?? null, roles[key].context]), [
      ['kiro', 'claude-sonnet-5', 'fork'], ['codex', 'gpt-6.1', 'fresh'], ['claude', 'claude-opus-5-5', 'fresh'],
    ]);
    assert.deepEqual(Object.keys(roles).filter((key) => key !== '').sort(), ['synth', 't1', 't2']);
    assert.deepEqual(run.plan.args, {
      question: QUESTION,
      branches: [{ key: 't1', context: 'fork' }, { key: 't2', context: 'fresh' }],
    });
    await service.cancel(OWNER, run.id);
  });

  test('set, the picks are checked as v1 checks them, and each problem names its thread', async () => {
    const differs = await propose({ threads: [THREADS[0], { ...THREADS[1], prompt: 'Something else' }] });
    assert.deepEqual([differs.isError, differs.value.code], [true, 'invalid']);
    assert.match(String(differs.value.message), /threads\[1\]\.prompt differs/);
    const twice = await propose({ threads: [THREADS[1], THREADS[1]] });
    assert.deepEqual([twice.isError, twice.value.code], [true, 'duplicate_model']);
    const unknown = await propose({ threads: [{ runtime: 'gemini', prompt: QUESTION }] });
    assert.deepEqual([unknown.isError, unknown.value.code], [true, 'model_unavailable']);
    assert.match(String(unknown.value.message), /Runtime "gemini" is not ready.*Ready: kiro \(claude-sonnet-5\) \| crew/);
    const model = await propose({ threads: [{ runtime: 'codex', model: 'gpt-0', prompt: QUESTION }] });
    assert.match(String(model.value.message), /Model "gpt-0" is not available on Codex/);
    const crew = await propose({ threads: [THREADS[0], { runtime: 'crew', prompt: QUESTION }] });
    assert.deepEqual([crew.isError, crew.value.code], [true, 'model_unavailable']);
    assert.match(String(crew.value.message), /^threads\[1\] \(Crew · Default model\): Runtime "crew" cannot run a thread role/);
    const agentRun = await propose({ threads: THREADS }, { ...MM_CALLER, isAgentRun: true });
    assert.deepEqual([agentRun.isError, agentRun.value.code], [true, 'refused']);
    assert.equal(service.store.proposedFor(CALLER), null);
  });
});
