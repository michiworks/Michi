/**
 * Design §9 (directRun.ts): a saved recipe the user trusted runs without a
 * plan card, whether they typed /name or an agent chose it, its models,
 * limits and argument defaults overridden for the run with a one-line
 * notice each (U19) and who started it on the card (U10). Each of the six
 * cases still shows the plan card and says why: a script that is not a
 * recipe, a built-in template, a version not trusted, a turn the user did
 * not ask for (turnOrigin.ts), more than the recipe allows, and a model that
 * cannot run now.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkflowScriptMetaV1, WorkflowScriptStartedV1 } from 'michi-shared';
import { getDb } from '../src/services/db';
import { callerWorkflowLibrary, callerWorkflowRecipe, callerWorkflowTemplates, findWorkflowTemplate } from '../src/services/workflows/callerLibrary';
import { trustWorkflowTemplate } from '../src/services/workflows/trust';
import { __resetTurnGuard, noteMichiStartedTurn } from '../src/services/turnGuard';
import { recordCompanionTaint, recordUntrustedSource } from '../src/services/turnTrust';
import { directRunDecision, recipeOverrides, type DirectRunInput, type RecipeVersion, type WorkflowTurnOrigin } from '../src/services/workflows/directRun';
import { resolveRole, type ResolvedRole } from '../src/services/workflows/roles';
import { workflowTurnOrigin } from '../src/services/workflows/turnOrigin';
import { caller, CALLER, FakeSteps, makeService, OWNER, POLICY, runOf, setupDb, until, WORKSPACE } from './helpers/scriptWorkflows';

before(() => setupDb());

function role(spec: Record<string, unknown>): ResolvedRole {
  const resolved = resolveRole(POLICY, spec);
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.problems));
  return resolved.role;
}

const META: WorkflowScriptMetaV1 = {
  name: 'review-twice', description: 'Asks a reviewer', agents: { reviewer: { runtime: 'codex', model: 'gpt-a' }, fixer: { runtime: 'claude', access: 'write' } },
  args: { task: 'what to review', rounds: { about: 'most rounds', default: 3 } },
  uses: ['loop'], limits: { tokens: 3_000_000, agents: 10 }, phases: [{ title: 'Review', agents: ['reviewer'] }],
};

const SAVED: RecipeVersion = {
  meta: META,
  roles: { reviewer: role({ runtime: 'codex', model: 'gpt-a' }), fixer: role({ runtime: 'claude', access: 'write' }) },
};

const label = (r: ResolvedRole) => r.profile.modelId ?? r.profile.runtimeId;

function input(overrides: Partial<DirectRunInput> = {}): DirectRunInput {
  return {
    requireApproval: true,
    recipe: { name: 'review-twice', source: 'personal', trusted: true },
    origin: { kind: 'user', typed: 'review-twice' },
    saved: SAVED,
    run: { ...SAVED, args: { task: 'x', rounds: 3 } },
    unavailable: [],
    label,
    ...overrides,
  };
}

function runWith(meta: Partial<WorkflowScriptMetaV1>, roles: Partial<Record<string, ResolvedRole>> = {}): DirectRunInput['run'] {
  return { meta: { ...META, ...meta }, roles: { ...SAVED.roles, ...roles } as Record<string, ResolvedRole>, args: { task: 'x', rounds: 3 } };
}

describe('directRunDecision with approval required: the existing six cases', () => {
  test('a trusted recipe the user asked for runs at once, typed or chosen by the agent', () => {
    assert.deepEqual(directRunDecision(input()), { direct: true, overrides: [] });
    assert.deepEqual(directRunDecision(input({ origin: { kind: 'user', typed: null } })), { direct: true, overrides: [] });
  });

  test('1. a script that is not a saved recipe waits for Start, with nothing to explain', () => {
    assert.match((directRunDecision(input({ recipe: null })) as { needsStart: string }).needsStart, /Ask before multi-step work/);
  });

  test('2. a built-in template waits for Start, even trusted', () => {
    const decision = directRunDecision(input({ recipe: { name: 'compare', source: 'builtin', trusted: true } }));
    assert.equal(decision.direct, false);
    assert.equal(decision.direct ? '' : decision.needsStart,
      'Built-in /compare waits for Start: pick its models here. Save the run as your own workflow to start it at once next time.');
  });

  test('3. a version the user has not trusted waits for Start, and says when it changed since', () => {
    const fresh = directRunDecision(input({ recipe: { name: 'review-twice', source: 'repo', trusted: false } }));
    assert.match(fresh.direct ? '' : fresh.needsStart ?? '', /is not trusted yet/);
    const changed = directRunDecision(input({ recipe: { name: 'review-twice', source: 'repo', trusted: false, changed: true } }));
    assert.match(changed.direct ? '' : changed.needsStart ?? '', /changed since you trusted it/);
  });

  test('4. a turn that read outside content, or that the user did not ask for, waits for Start', () => {
    for (const kind of ['untrusted', 'checkin', 'background', 'thread', 'unknown'] as const) {
      const decision = directRunDecision(input({ origin: { kind } }));
      assert.equal(decision.direct, false, kind);
      assert.match(decision.direct ? '' : decision.needsStart ?? '', /waits for Start\.$/, kind);
    }
  });

  test('5. more than the recipe allows waits for Start and names each thing', () => {
    const more = (run: DirectRunInput['run']) => {
      const decision = directRunDecision(input({ run }));
      assert.equal(decision.direct, false);
      return decision.direct ? '' : decision.needsStart ?? '';
    };
    assert.match(more(runWith({}, { reviewer: role({ runtime: 'codex', model: 'gpt-a', access: 'write' }) })), /\(reviewer writes files\)/);
    assert.match(more(runWith({}, { fixer: role({ runtime: 'claude', access: 'write', isolation: 'none' }) })), /fixer writes in this checkout instead of a worktree/);
    assert.match(more(runWith({ uses: ['loop', 'waitFor'] })), /it uses waitFor/);
    assert.match(more(runWith({ limits: { tokens: 5_000_000, agents: 10 } })), /5M tokens instead of 3M tokens/);
    assert.match(more(runWith({ limits: { agents: 10 } })), /no tokens limit instead of 3M tokens/);
    assert.match(more(runWith({}, { extra: role({ runtime: 'kiro' }) })), /role extra is not in the recipe/);
    // A role that leaves the delegation rule it writes under writes with fewer bounds.
    const ruled = { ...SAVED, roles: { ...SAVED.roles, fixer: role({ taskClass: 'implement' }) } };
    const decision = directRunDecision(input({ saved: ruled, run: { ...ruled, roles: { ...ruled.roles, fixer: role({ runtime: 'codex', access: 'write' }) }, args: {} } }));
    assert.match(decision.direct ? '' : decision.needsStart ?? '', /fixer writes outside the "implement" rule/);
  });

  test('3. a template its workflow() calls runs only when it is trusted as it is, and only by a name read before it runs', () => {
    const why = (nested: DirectRunInput['nested']) => {
      const decision = directRunDecision(input({ nested }));
      assert.equal(decision.direct, false, JSON.stringify(nested));
      return decision.direct ? '' : decision.needsStart ?? '';
    };
    const trusted = { name: 'inner', found: { source: 'personal' as const, trusted: true } };
    assert.deepEqual(directRunDecision(input({ nested: { templates: [trusted], dynamic: false } })), { direct: true, overrides: [] });
    assert.match(why({ templates: [trusted], dynamic: true }), /^\/review-twice runs a workflow whose name is known only when it runs/);
    assert.match(why({ templates: [{ name: 'ghost', found: null }], dynamic: false }), /runs \/ghost, which is not one of your workflows/);
    assert.match(why({ templates: [{ name: 'review-loop', found: { source: 'builtin', trusted: true } }], dynamic: false }), /runs built-in \/review-loop/);
    assert.match(why({ templates: [trusted, { name: 'other', found: { source: 'repo', trusted: false } }], dynamic: false }), /runs \/other, which is not trusted yet/);
    assert.match(why({ templates: [{ name: 'inner', found: { source: 'repo', trusted: false, changed: true } }], dynamic: false }), /runs \/inner, which changed since you trusted it/);
  });

  test('6. a model that cannot run now waits for Start; the card itself names the model', () => {
    assert.deepEqual(directRunDecision(input({ unavailable: ['reviewer'] })), { direct: false, overrides: [] });
  });

  test('less than the recipe allows still runs at once', () => {
    const run = runWith({ limits: { tokens: 1_000_000, agents: 10 } }, { fixer: role({ runtime: 'claude' }) });
    assert.deepEqual(directRunDecision(input({ run })), {
      direct: true,
      overrides: ['This run keeps fixer to reading instead of writing files', 'This run allows up to 1M tokens instead of 3M tokens'],
    });
  });
});

describe('recipeOverrides: this run against the recipe, one line each (U19)', () => {
  test('swapped models, limits and arguments other than their defaults', () => {
    const run = {
      ...runWith({ limits: { tokens: 2_500_000, agents: 10, wallMin: 30 } }, { reviewer: role({ runtime: 'kiro', model: 'sonnet' }) }),
      args: { task: 'anything', rounds: 5 },
    };
    assert.deepEqual(recipeOverrides(SAVED, run, label), [
      'This run uses sonnet instead of gpt-a',
      'This run allows up to 2.5M tokens instead of 3M tokens',
      'This run allows up to 30 minutes; the recipe sets no limit',
      'This run sets rounds to 5 instead of 3',
    ]);
  });

  test('an argument at its default, or one without a default, is no override; the same model at another effort is', () => {
    assert.deepEqual(recipeOverrides(SAVED, { ...SAVED, args: { task: 'other', rounds: 3 } }, label), []);
    const run = { ...SAVED, roles: { ...SAVED.roles, reviewer: role({ runtime: 'codex', model: 'gpt-a', effort: 'high' }) }, args: {} };
    assert.deepEqual(recipeOverrides(SAVED, run, label), ['This run uses gpt-a high instead of gpt-a']);
  });
});

describe('a thread role\'s context against the recipe\'s', () => {
  const thread = (context: 'fork' | 'fresh', extra: Record<string, unknown> = {}) => role({ runtime: 'kiro', executor: 'thread', context, ...extra });
  const saved: RecipeVersion = { meta: META, roles: { ...SAVED.roles, asker: thread('fresh') } };
  const withAsker = (asker: ResolvedRole): DirectRunInput['run'] => ({ ...saved, roles: { ...saved.roles, asker }, args: { task: 'x', rounds: 3 } });

  test('a fork is an override line, and a recipe that forks keeps the fresh override a line too', () => {
    assert.deepEqual(recipeOverrides(saved, withAsker(thread('fork')), label), ['This run starts asker as a fork of this chat\'s conversation instead of fresh']);
    const forking: RecipeVersion = { meta: META, roles: { ...SAVED.roles, asker: thread('fork') } };
    assert.deepEqual(recipeOverrides(forking, { ...forking, roles: { ...forking.roles, asker: thread('fresh') }, args: {} }, label),
      ['This run starts asker fresh instead of as a fork of this chat\'s conversation']);
    assert.deepEqual(recipeOverrides(saved, withAsker(thread('fresh')), label), []);
  });

  test('a model swap and a context change are separate lines', () => {
    const lines = recipeOverrides(saved, withAsker(thread('fork', { runtime: 'pi', model: 'gemini' })), label);
    assert.deepEqual(lines, ['This run uses gemini instead of kiro', 'This run starts asker as a fork of this chat\'s conversation instead of fresh']);
  });

  test('fork over fresh asks for more than the recipe and keeps the plan card; fresh over fork does not', () => {
    const decision = directRunDecision(input({ saved, run: withAsker(thread('fork')) }));
    assert.equal(decision.direct, false);
    assert.match(decision.direct ? '' : decision.needsStart ?? '', /allows \(asker forks this chat's conversation\), so it waits for Start/);
    assert.deepEqual(decision.overrides, ['This run starts asker as a fork of this chat\'s conversation instead of fresh']);
    const forking: RecipeVersion = { meta: META, roles: { ...SAVED.roles, asker: thread('fork') } };
    assert.deepEqual(directRunDecision(input({ saved: forking, run: { ...forking, roles: { ...forking.roles, asker: thread('fresh') }, args: {} } })), {
      direct: true, overrides: ['This run starts asker fresh instead of as a fork of this chat\'s conversation'],
    });
  });
});

describe('workflowTurnOrigin: who asked for the turn', () => {
  let n = 0;
  /** `assistant`: chatHub's prefix, `a` for a turn a person started, `self` for one Michi requested. */
  function turn(message: { role?: string; metadata?: Record<string, unknown> } | null, assistant: 'a' | 'self' = 'a'): string {
    n += 1;
    const turnId = `t-origin-${n}`;
    const messageId = message ? `m-origin-${n}` : null;
    if (message) {
      getDb().prepare('INSERT INTO messages (id, node_id, role, content, seq, metadata) VALUES (?, ?, ?, ?, ?, ?)')
        .run(messageId, CALLER, message.role ?? 'user', 'hi', n, message.metadata ? JSON.stringify(message.metadata) : null);
    }
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, started_at, updated_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?)`).run(turnId, CALLER, messageId, `${assistant}-origin-${n}`, n, n);
    return turnId;
  }

  test('the user\'s own message is the user\'s, with the /name it ran', () => {
    assert.deepEqual(workflowTurnOrigin(CALLER, turn({})), { kind: 'user', typed: null });
    assert.deepEqual(workflowTurnOrigin(CALLER, turn({ metadata: { skill: { id: 'preset:review-twice', name: 'review-twice', origin: 'builtin', args: '' } } })),
      { kind: 'user', typed: 'review-twice' });
  });

  test('outside content, check-ins, Michi\'s own turns and other threads are not', () => {
    const read = turn({});
    recordUntrustedSource({ nodeId: CALLER, turnId: read }, { tool: 'WebFetch', runtimeId: 'claude' });
    assert.deepEqual(workflowTurnOrigin(CALLER, read), { kind: 'untrusted' });
    const checkin = turn({});
    recordCompanionTaint({ nodeId: CALLER, turnId: checkin }, 'companion_context', 'checkin');
    assert.deepEqual(workflowTurnOrigin(CALLER, checkin), { kind: 'checkin' });
    const cases: Array<[Record<string, unknown> | null, WorkflowTurnOrigin['kind']]> = [
      [null, 'background'],
      [{ scheduledJobId: 'job-1' }, 'background'],
      [{ autoContinue: { count: 1 } }, 'background'],
      // An Agent Run wake's prompt, a retry's `a-` turn included.
      [{ agentRunWake: { kind: 'end', runIds: ['run-1'] } }, 'background'],
      [{ threadMessage: { fromNodeId: 'n-other', fromTitle: 'Other' } }, 'thread'],
      [{ companionSend: { fromNodeId: 'n-agent' } }, 'checkin'],
    ];
    for (const [metadata, kind] of cases) {
      assert.equal(workflowTurnOrigin(CALLER, turn(metadata ? { metadata } : null)).kind, kind, JSON.stringify(metadata));
    }
    assert.equal(workflowTurnOrigin(CALLER, 't-none').kind, 'unknown');
    assert.equal(workflowTurnOrigin('n-nobody', null).kind, 'unknown');
  });

  test('a turn Michi requested with a plain user message (a spawned branch\'s first turn) is not the user\'s', () => {
    assert.deepEqual(workflowTurnOrigin(CALLER, turn({}, 'self')), { kind: 'background' });
    assert.deepEqual(workflowTurnOrigin(CALLER, turn({ metadata: { skill: { id: 'preset:review-twice', name: 'review-twice', origin: 'builtin', args: '' } } }, 'self')),
      { kind: 'background' });
  });

  test('the first turn of a conversation start_conversation opened is not the user\'s', () => {
    const started = turn({});
    noteMichiStartedTurn(CALLER, started);
    try {
      assert.deepEqual(workflowTurnOrigin(CALLER, started), { kind: 'thread' });
      assert.deepEqual(workflowTurnOrigin(CALLER, turn({})), { kind: 'user', typed: null }, 'only the noted turn');
    } finally {
      __resetTurnGuard();
    }
  });
});

const RECIPE = `export const meta = {
  name: 'review-twice', description: 'Asks a reviewer a few rounds',
  args: { task: 'what to ask', rounds: { about: 'most rounds', default: 3 } },
  agents: { reviewer: { runtime: 'codex', model: 'gpt-a', access: 'read-only' } },
  limits: { tokens: 3000000 },
  phases: [{ title: 'Ask', agents: ['reviewer'] }],
}
let asked = 0
for (let i = 0; i < args.rounds; i++) {
  await agent(args.task + ' ' + i, { role: 'reviewer', label: 'ask ' + i })
  asked += 1
}
return asked`;

describe('run_workflow on a recipe', () => {

  function service(opts: { origin?: WorkflowTurnOrigin; trusted?: boolean; source?: 'personal' | 'builtin'; unavailable?: string[] } = {}) {
    const steps = new FakeSteps(() => 'ok');
    return makeService(steps, {
      approvalFor: () => ({ needsApproval: true, mode: 'yolo' }),
      recipes: (_owner, _workspace, name) => (name === 'review-twice'
        ? { name, source: opts.source ?? 'personal', script: RECIPE, trusted: opts.trusted ?? true } : null),
      ...(opts.origin ? { turnOrigin: () => opts.origin! } : {}),
      unavailableRoles: async () => opts.unavailable ?? [],
    });
  }

  test('the user typed /name: it starts at once with the recipe\'s defaults, and the card says who started it', async () => {
    const { service: runs, hub } = service({ origin: { kind: 'user', typed: 'review-twice' } });
    try {
      const started = await runs.runTemplate(caller(), { name: 'review-twice', args: { task: 'check' } }) as WorkflowScriptStartedV1;
      assert.equal(started.status, 'workflow_started');
      assert.equal(started.overrides, undefined);
      await until(() => runOf(hub, started.runId).status === 'completed', 'the run to end');
      const run = runOf(hub, started.runId);
      assert.equal(run.result, '3');
      assert.deepEqual(run.startedBy, { by: 'user', recipe: 'review-twice' });
      assert.equal(run.overrides, undefined);
      assert.equal(run.scriptPlan?.phase, 'started');
    } finally {
      await runs.close();
    }
  });

  test('an agent chose it with other values: they override the defaults for this run, each in a line on the card', async () => {
    const { service: runs, hub } = service({ origin: { kind: 'user', typed: null } });
    try {
      const started = await runs.runTemplate(caller(), {
        name: 'review-twice', args: { task: 'check', rounds: 2 }, agents: { reviewer: { model: 'gpt-b' } }, limits: { tokens: 1000000 },
      }) as WorkflowScriptStartedV1;
      const lines = ['This run uses gpt-b instead of gpt-a', 'This run allows up to 1M tokens instead of 3M tokens', 'This run sets rounds to 2 instead of 3'];
      assert.deepEqual([started.status, started.overrides], ['workflow_started', lines]);
      await until(() => runOf(hub, started.runId).status === 'completed', 'the run to end');
      const run = runOf(hub, started.runId);
      assert.equal(run.result, '2');
      assert.deepEqual(run.overrides, lines);
      assert.deepEqual(run.startedBy, { by: 'agent', recipe: 'review-twice', model: 'claude-opus-5-5' });
      const stored = runs.store.get(OWNER, started.runId)!;
      assert.equal(stored.plan.roles.reviewer.profile.modelId, 'gpt-b');
      assert.match(stored.plan.script, /model: 'gpt-b'/);
      assert.match(stored.plan.script, /limits: \{ tokens: 1000000 \}/);
      assert.equal(stored.plan.proposedScript, RECIPE, 'the recipe as saved, for View script');
    } finally {
      await runs.close();
    }
  });

  test('each case keeps the plan card, says why, and the values given still show', async () => {
    const cases: Array<[Parameters<typeof service>[0], Record<string, unknown>, RegExp | null]> = [
      [{ origin: { kind: 'user', typed: 'review-twice' }, source: 'builtin' }, {}, /^Built-in/],
      [{ origin: { kind: 'user', typed: 'review-twice' }, trusted: false }, {}, /not trusted yet/],
      [{ origin: { kind: 'untrusted' } }, {}, /read outside content/],
      [{}, {}, /could not tell who asked/],
      [{ origin: { kind: 'user', typed: null } }, { agents: { reviewer: { access: 'write' } } }, /reviewer writes files/],
      [{ origin: { kind: 'user', typed: null } }, { limits: { tokens: 9000000 } }, /9M tokens instead of 3M tokens/],
      [{ origin: { kind: 'user', typed: null }, unavailable: ['reviewer'] }, {}, null],
    ];
    for (const [opts, extra, why] of cases) {
      const { service: runs, hub } = service(opts);
      try {
        const proposal = await runs.runTemplate(caller(), { name: 'review-twice', args: { task: 'check' }, ...extra });
        assert.equal(proposal.status, 'proposed', JSON.stringify(opts));
        const plan = runOf(hub, proposal.runId).scriptPlan!;
        assert.equal(plan.phase, 'proposed');
        if (why) assert.match(plan.needsStart ?? '', why);
        else assert.equal(plan.needsStart, undefined);
        assert.deepEqual(plan.roles.map((r) => [r.key, r.unavailable ?? false]), [['reviewer', opts?.unavailable?.includes('reviewer') ?? false]]);
        await runs.cancel(OWNER, proposal.runId);
      } finally {
        await runs.close();
      }
    }
  });

  test('another model picked on the card clears its "cannot run now"; Start says who started it', async () => {
    const { service: runs, hub } = service({ origin: { kind: 'user', typed: null }, unavailable: ['reviewer'] });
    try {
      const proposal = await runs.runTemplate(caller(), { name: 'review-twice', args: { task: 'check' } });
      assert.equal(runOf(hub, proposal.runId).scriptPlan?.roles[0].unavailable, true);
      await runs.edit(OWNER, proposal.runId, { script: RECIPE.replace("model: 'gpt-a'", "model: 'gpt-c'") });
      const plan = runOf(hub, proposal.runId).scriptPlan!;
      assert.equal(plan.roles[0].unavailable, undefined);
      assert.deepEqual(runOf(hub, proposal.runId).overrides, ['This run uses gpt-c instead of gpt-a']);
      await runs.start(OWNER, proposal.runId);
      await until(() => runOf(hub, proposal.runId).status === 'completed', 'the run to end');
      assert.deepEqual(runOf(hub, proposal.runId).startedBy, { by: 'user', recipe: 'review-twice' });
    } finally {
      await runs.close();
    }
  });

  test('this run\'s values that do not fit are refused before anything is created', async () => {
    const { service: runs } = service({ origin: { kind: 'user', typed: null } });
    try {
      await assert.rejects(runs.runTemplate(caller(), { name: 'review-twice', agents: { writer: { model: 'x' } } }), { code: 'invalid', message: /has no role "writer"/ });
      await assert.rejects(runs.runTemplate(caller(), { name: 'review-twice', agents: { reviewer: { tier: 'x' } } }), { code: 'invalid', message: /unknown field "tier"/ });
      await assert.rejects(runs.runTemplate(caller(), { name: 'review-twice', agents: { reviewer: { access: 'admin' } } }), { code: 'invalid' });
      await assert.rejects(runs.runTemplate(caller(), { name: 'review-twice', limits: { tokens: 0 } }), { code: 'invalid' });
      await assert.rejects(runs.runTemplate(caller(), { name: 'review-twice', limits: { tokens: 10 } }), { code: 'script_invalid', message: /This run's agents or limits do not fit/ });
      assert.equal(runs.store.proposedFor(caller()), null);
    } finally {
      await runs.close();
    }
  });
});

describe('workflow() in a recipe, with the library wired as server.ts wires it', () => {
  const OUTER = (call: string) => `export const meta = {
  name: 'outer', description: 'Asks, then runs a template',
  agents: { reviewer: { runtime: 'codex', model: 'gpt-a' } },
  phases: [{ title: 'Ask', agents: ['reviewer'] }],
}
const first = await agent('first', { role: 'reviewer', label: 'first' })
return first + ' ' + (await ${call})`;
  const INNER = (prompt = 'inner ask') => `export const meta = {
  name: 'inner', description: 'Asks once',
  agents: { asker: { runtime: 'kiro' } },
  phases: [{ title: 'Ask', agents: ['asker'] }],
}
return await agent('${prompt}', { role: 'asker' })`;
  let configDir: string;
  let previousConfigDir: string | undefined;
  const personal = () => path.join(configDir, 'workflows');
  const write = (name: string, script: string) => {
    fs.mkdirSync(personal(), { recursive: true });
    fs.writeFileSync(path.join(personal(), `${name}.js`), script);
  };
  const trust = (name: string) => {
    const template = findWorkflowTemplate(callerWorkflowLibrary(OWNER, WORKSPACE), name);
    assert.ok(template, name);
    trustWorkflowTemplate(OWNER, WORKSPACE, template);
  };
  const effectError = (runId: string) => (getDb().prepare("SELECT error FROM workflow_effects WHERE run_id = ? AND kind = 'workflow'").get(runId) as { error: string | null } | undefined)?.error;

  before(() => {
    previousConfigDir = process.env.MICHI_CONFIG_DIR;
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-workflow-nested-'));
    process.env.MICHI_CONFIG_DIR = configDir;
  });
  after(() => {
    if (previousConfigDir === undefined) delete process.env.MICHI_CONFIG_DIR;
    else process.env.MICHI_CONFIG_DIR = previousConfigDir;
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  function service(steps = new FakeSteps((call) => (call.prompt === 'first' ? 'A' : 'B'))) {
    getDb().exec('DELETE FROM workflow_trust');
    return makeService(steps, {
      approvalFor: () => ({ needsApproval: true, mode: 'yolo' }),
      recipes: callerWorkflowRecipe,
      executors: { templates: callerWorkflowTemplates },
      turnOrigin: () => ({ kind: 'user', typed: 'outer' }),
      unavailableRoles: async () => [],
    });
  }

  test('a trusted recipe whose workflow() names a trusted template runs at once, and the template runs from the library', async () => {
    write('outer', OUTER("workflow('inner', { task: 'x' })"));
    write('inner', INNER());
    const { service: runs, hub } = service();
    try {
      trust('outer');
      trust('inner');
      const started = await runs.runTemplate(caller(), { name: 'outer', args: {} });
      assert.equal(started.status, 'workflow_started');
      await until(() => runOf(hub, started.runId).status === 'completed', 'the run to end');
      assert.equal(runOf(hub, started.runId).result, 'A B');
    } finally {
      await runs.close();
    }
  });

  test('a template workflow() runs that is not trusted keeps the card; Start runs it as it is', async () => {
    write('outer', OUTER("workflow('inner', { task: 'x' })"));
    write('inner', INNER());
    const { service: runs, hub } = service();
    try {
      trust('outer');
      const proposal = await runs.runTemplate(caller(), { name: 'outer', args: {} });
      assert.equal(proposal.status, 'proposed');
      assert.match(runOf(hub, proposal.runId).scriptPlan?.needsStart ?? '', /^\/outer runs \/inner, which is not trusted yet/);
      await runs.start(OWNER, proposal.runId);
      await until(() => runOf(hub, proposal.runId).status === 'completed', 'the run to end');
      assert.equal(runOf(hub, proposal.runId).result, 'A B');
    } finally {
      await runs.close();
    }
  });

  test('a template name read only at run time, or one that is not there, keeps the card', async () => {
    write('inner', INNER());
    for (const [call, why] of [["workflow(args.which, {})", /known only when it runs/], ["workflow('ghost', {})", /runs \/ghost, which is not one of your workflows/]] as const) {
      write('outer', OUTER(call).replace("phases: [", "args: { which: { about: 'which', default: 'inner' } },\n  phases: ["));
      const { service: runs, hub } = service();
      try {
        trust('outer');
        trust('inner');
        const proposal = await runs.runTemplate(caller(), { name: 'outer', args: {} });
        assert.equal(proposal.status, 'proposed', call);
        assert.match(runOf(hub, proposal.runId).scriptPlan?.needsStart ?? '', why, call);
        await runs.cancel(OWNER, proposal.runId);
      } finally {
        await runs.close();
      }
    }
  });

  test('a template that changes after a recipe started without its card does not run', async () => {
    write('outer', OUTER("workflow('inner', { task: 'x' })"));
    write('inner', INNER());
    const steps = new FakeSteps((call) => (call.prompt === 'first' ? 'A' : 'B'));
    steps.hold = (call) => call.prompt === 'first';
    const { service: runs, hub } = service(steps);
    try {
      trust('outer');
      trust('inner');
      const started = await runs.runTemplate(caller(), { name: 'outer', args: {} });
      assert.equal(started.status, 'workflow_started');
      await until(() => steps.heldKeys().length === 1, 'the first step');
      write('inner', INNER('something else'));
      steps.release();
      await until(() => runOf(hub, started.runId).status === 'failed', 'the run to fail');
      assert.match(effectError(started.runId) ?? '', /^\/inner changed after \/outer started without its plan card/);
      assert.equal(steps.calls.some((call) => call.prompt === 'something else'), false);
    } finally {
      await runs.close();
    }
  });
});


describe('workflow approval decision table', () => {
  const cases: Array<[string, Partial<DirectRunInput>, boolean, boolean]> = [
    ['a script', { recipe: null }, true, false],
    ['a builtin', { recipe: { name: 'compare', source: 'builtin', trusted: true } }, true, false],
    ['an untrusted personal template', { recipe: { name: 'personal', source: 'personal', trusted: false } }, true, false],
    ['a changed personal template', { recipe: { name: 'personal', source: 'personal', trusted: false, changed: true } }, true, false],
    ['an untrusted repo template', { recipe: { name: 'repo', source: 'repo', trusted: false } }, false, false],
    ['a changed repo template', { recipe: { name: 'repo', source: 'repo', trusted: false, changed: true } }, false, false],
    ['a nested personal template', { nested: { dynamic: false, templates: [{ name: 'inner', found: { source: 'personal', trusted: false, changed: true } }] } }, true, false],
    ['a nested builtin', { nested: { dynamic: false, templates: [{ name: 'inner', found: { source: 'builtin', trusted: true } }] } }, true, false],
    ['a nested repo template', { nested: { dynamic: false, templates: [{ name: 'inner', found: { source: 'repo', trusted: false } }] } }, false, false],
    ['a changed nested repo template', { nested: { dynamic: false, templates: [{ name: 'inner', found: { source: 'repo', trusted: false, changed: true } }] } }, false, false],
    ['a missing nested template', { nested: { dynamic: false, templates: [{ name: 'missing', found: null }] } }, false, false],
    ['a dynamic nested name', { nested: { dynamic: true, templates: [] } }, false, false],
    ['a trusted recipe', {}, true, true],
    ...(['untrusted', 'checkin', 'background', 'thread', 'unknown'] as const).map((kind): [string, Partial<DirectRunInput>, boolean, boolean] => [kind, { origin: { kind } }, false, false]),
    ['an unavailable role', { unavailable: ['reviewer'] }, false, false],
    ['an escalation', { run: runWith({ limits: { tokens: 9000000 } }) }, false, false],
  ];
  for (const [name, fields, off, on] of cases) {
    for (const requireApproval of [false, true]) {
      test(`${name}, workflowsNeedApproval ${requireApproval ? 'on' : 'off'}`, () => {
        const decision = directRunDecision(input({ requireApproval, ...fields }));
        assert.equal(decision.direct, requireApproval ? on : off);
        if (!decision.direct && !fields.unavailable) assert.ok(decision.needsStart, 'every waiting case but an unavailable model explains Start');
      });
    }
  }

  test('Ask mode keeps the rules before 2026-12-21: a script waits and says why, a trusted recipe starts at once', () => {
    const ask = { requireApproval: true, approvalReason: 'ask' as const };
    const script = directRunDecision(input({ ...ask, recipe: null }));
    assert.equal(script.direct, false);
    assert.match(script.direct ? '' : script.needsStart ?? '', /^This chat is in Ask mode/);
    assert.equal(directRunDecision(input({ ...ask })).direct, true);
    assert.equal(directRunDecision(input({ ...ask, recipe: { name: 'compare', source: 'builtin', trusted: true } })).direct, false);
  });
});
