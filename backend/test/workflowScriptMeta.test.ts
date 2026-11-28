/**
 * A workflow script's checks before it runs (services/workflows/scriptMeta.ts):
 * meta read as a plain literal without running the script, every field and
 * role checked, the primitives the body calls against meta.uses, and a
 * QuickJS compile, each problem with its path and fix.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { WORKFLOW_SCRIPT_MAX_BYTES, type WorkflowScriptProblem } from 'michi-shared';
import { compileScript, readMetaArgs, workflowCalls, type CompileScriptOptions } from '../src/services/workflows/scriptMeta';
import { POLICY, readFixture } from './helpers/scriptWorkflows';

const OPTIONS: CompileScriptOptions = { policy: POLICY, runtimeCheck: () => null };
const REVIEW_LOOP = readFixture('reviewLoop.js');

const meta = (body: string) => `export const meta = {
  name: 'tiny', description: 'One step',
  agents: { r: { runtime: 'codex' } },
  phases: [{ title: 'Ask', agents: ['r'] }],
  ${body}
}
`;

async function problems(script: unknown, options = OPTIONS): Promise<WorkflowScriptProblem[]> {
  const result = await compileScript(script, options);
  assert.equal(result.ok, false, 'expected problems');
  return result.ok ? [] : result.problems;
}

describe('workflow script meta', () => {
  test('a realistic template: meta as written, roles resolved under the policy, the body keeps meta', async () => {
    const result = await compileScript(REVIEW_LOOP, OPTIONS);
    assert.ok(result.ok, JSON.stringify(!result.ok && result.problems));
    const { meta: read, roles, body } = result.script;
    assert.equal(read.name, 'review-loop');
    assert.deepEqual(read.uses, ['loop', 'gate']);
    assert.deepEqual(read.limits, { tokens: 3_000_000, wallMin: 120, agents: 30 });
    assert.deepEqual(read.phases.map((phase) => phase.title), ['Draft', 'Review', 'Revise', 'Notes', 'Decide']);
    assert.deepEqual(read.args, { task: 'what to do', modules: 'modules to cover' });
    assert.deepEqual(roles.author.profile, POLICY.profiles.deep);
    assert.deepEqual([roles.author.access, roles.author.executor, roles.author.context, roles.author.isolation], ['write', 'thread', 'fork', 'none']);
    assert.deepEqual(roles.kiroRev.profile, POLICY.profiles.kiro);
    assert.deepEqual([roles.worker.access, roles.worker.isolation], ['write', 'worktree']);
    assert.deepEqual(roles.codexRev.profile, { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' });
    assert.match(body, /^\/\/ Design §4's review loop[^\n]*\nconst meta = \{/);
  });

  test('comments, trailing commas, numeric separators and plain templates are a plain literal', async () => {
    const result = await compileScript(`export const meta = {
  // the name
  name: 'tiny', description: \`One step\`, /* inline */
  agents: { "r": { runtime: 'codex', }, },
  limits: { tokens: 3_000_000 },
  phases: [{ title: 'Ask', detail: 'it\\'s one', agents: ['r'], },],
}
return await agent('hi', { role: 'r' })`, OPTIONS);
    assert.ok(result.ok, JSON.stringify(!result.ok && result.problems));
    assert.equal(result.script.meta.limits?.tokens, 3_000_000);
    assert.equal(result.script.meta.phases[0].detail, "it's one");
  });

  test('meta that is not a plain literal names its line', async () => {
    for (const [value, message] of [
      ['name: makeName(),', /"makeName" is not a plain value/],
      ['name: `tiny-${n}`,', /\$\{…\} in a template is not plain/],
      ['...defaults,', /spreads are not plain/],
      ['[key]: 1,', /computed keys are not plain/],
      ['tiny,', /"tiny" needs a value/],
    ] as const) {
      const [problem] = await problems(`const n = 1\nexport const meta = {\n  ${value}\n  description: 'x', agents: {}, phases: [{ title: 'A' }],\n}\n`);
      assert.equal(problem.path, 'script:3', value);
      assert.match(problem.message, message);
    }
  });

  test('every field is checked, and each problem says how to fix it', async () => {
    const found = await problems(`export const meta = {
  name: 'Bad Name', description: '', extra: 1,
  agents: { 'r!': { runtime: 'codex' }, a: { runtime: 'codex', profile: 'deep' }, t: { taskClass: 'nope' } },
  uses: ['loop', 'fly'],
  limits: { tokens: 10, agents: 0 },
  phases: [{ title: 'A', agents: ['ghost'] }, { title: 'A' }],
}
`);
    const paths = found.map((problem) => problem.path);
    for (const path of ['meta.extra', 'meta.name', 'meta.description', 'meta.agents.r!', 'meta.agents.a', 'meta.agents.t.taskClass',
      'meta.uses', 'meta.limits.tokens', 'meta.limits.agents', 'meta.phases[0].agents', 'meta.phases[1].title']) {
      assert.ok(paths.includes(path), `${path} in ${paths.join(', ')}`);
    }
    assert.ok(found.every((problem) => problem.fix.length > 0));
  });

  test('a role on a runtime this Michi cannot run is refused, never moved to another', async () => {
    const [problem] = await problems(meta(''), { policy: null, runtimeCheck: (runtimeId) => (runtimeId === 'codex' ? 'Runtime "codex" is not enabled here' : null) });
    assert.deepEqual([problem.path, problem.message], ['meta.agents.r.runtime', 'Runtime "codex" is not enabled here']);
  });

  test('loop, gate and waitFor must be in meta.uses; strings and comments do not count', async () => {
    const found = await problems(`${meta('')}// gate( in a comment\nconst text = 'loop('\nawait waitFor('time', { minutes: 1 })\nawait gate('ok?')\n`);
    assert.deepEqual(found.map((problem) => [problem.path, problem.fix]), [
      ['script:10', 'Add "gate" to meta.uses'],
      ['script:9', 'Add "waitFor" to meta.uses'],
    ]);
  });

  test('a syntax error is reported on the script\'s own line', async () => {
    const [problem] = await problems(`${meta('')}const a = 1\nconst b = = 2\n`);
    assert.equal(problem.path, 'script:8');
    assert.match(problem.message, /^The script does not compile: /);
  });

  test('size, control characters and the meta export itself', async () => {
    assert.match((await problems('x'.repeat(WORKFLOW_SCRIPT_MAX_BYTES + 1)))[0].message, /over 65536/);
    assert.equal((await problems(`${meta('')}const bell = '\u0007'\n`))[0].path, 'script:7');
    assert.match((await problems('const meta = {}\n'))[0].message, /no `export const meta/);
    assert.match((await problems(`${meta('')}${meta('')}`))[0].message, /more than once/);
    assert.equal((await problems(''))[0].path, 'script');
  });
});

describe('a script read without running or resolving it', () => {
  test('readMetaArgs reads meta.args even when its roles name a taskClass or profile no policy resolves', () => {
    const script = "export const meta = { name: 'ruled', description: 'd', args: { task: 'what', rounds: { about: 'most rounds', default: 3 } },\n"
      + "  agents: { fixer: { taskClass: 'implement', access: 'write' }, quick: { profile: 'nowhere' } }, phases: [{ title: 'One' }] }\nreturn 1\n";
    assert.deepEqual(readMetaArgs(script), { task: 'what', rounds: { about: 'most rounds', default: 3 } });
    assert.deepEqual(readMetaArgs("export const meta = { name: 'none', description: 'd', agents: {}, phases: [] }\n"), {});
    assert.equal(readMetaArgs('export const meta = { args: someVariable }\n'), null, 'not a plain literal');
    assert.equal(readMetaArgs("export const meta = { args: { rounds: { about: 'x', default: [1] } } }\n"), null, 'args that are not valid');
  });

  test('workflowCalls names the templates called with a literal name, and tells a name known only at run time', () => {
    assert.deepEqual(workflowCalls("// workflow('commented')\nconst a = await workflow('inner', { task: 1 })\nawait workflow( \"other\" )\nawait workflow(`inner`)\nconst s = 'workflow(x)'\n"),
      { names: ['inner', 'other'], dynamic: false });
    for (const code of [
      'await workflow(args.name)',
      'await workflow("a" + b)',
      'await workflow(`x-${n}`)',
      'const w = workflow; await w("inner")',
      'await globalThis.workflow("inner")',
    ]) {
      assert.equal(workflowCalls(code).dynamic, true, code);
    }
    assert.deepEqual(workflowCalls('return await agent("go")'), { names: [], dynamic: false });
  });
});
