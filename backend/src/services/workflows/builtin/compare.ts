/**
 * /compare: up to five models answer one question, each on its own, then a
 * model that did not answer writes a neutral synthesis (the user's design of
 * 2026-11-25; the v1 stopgap is 624bf7c90).
 *
 *  - t1…t5 answer once, in parallel and read-only, without seeing each other: no review rounds.
 *  - synth starts fresh and gets only the question, the brief and the answers, labelled
 *    A, B, C… in an order drawn with random() before any answer comes. random() is logged,
 *    so a replay or a retry keeps the order. It may check disputed facts with read-only tools.
 *  - The script adds which model each letter is and deliver()s the result, which the caller
 *    shows as it is.
 *
 * Retrying one branch re-runs it, and the synthesis, whose prompt holds its answer; the other
 * answers come from the log. A late answer rewrites the whole synthesis, with no addendum.
 * A branch the user stopped (its step cancelled) is no answer: once every branch settled, the
 * synthesis reads the others, and the legend says that branch was stopped. Only a run where
 * no branch answered fails. Replacing a branch's model after Start (service.ts compareReplace)
 * re-runs it in a new branch chat, as a retry, and the synthesis.
 *
 * A run has only the roles its args.branches name, and synth (compareScriptForRun): the others
 * cost nothing and show no step. Each role runs on its placeholder runtime until the run gives
 * it a model (run_workflow's `agents`, as propose_multi_model_plan does). The placeholders are
 * not a recipe's own models, so a run that replaces them shows no "uses X instead of Y" line
 * (library.ts placeholderRoles). The legend and step titles name each role's model with
 * roleLabel(), as the role resolved when the run started, so a model swapped on the plan card is named as it is.
 */
import type { ReadyModelsDto } from 'michi-shared';

/**
 * Compare's default engine: propose_multi_model_plan proposes this template
 * (agents/multiModelTool.ts) and the library lists it. MICHI_COMPARE_ON_WORKFLOW=0
 * goes back to the multi-model run (services/multiModel/), which also keeps
 * running the plans it proposed before.
 */
export function compareOnWorkflow(): boolean {
  return process.env.MICHI_COMPARE_ON_WORKFLOW !== '0';
}

/** The answering roles, in the order a branch added on the plan card takes the first free one. */
export const COMPARE_BRANCH_KEYS: readonly string[] = ['t1', 't2', 't3', 't4', 't5'];
const PLACEHOLDER: Readonly<Record<string, string>> = { t1: 'claude', t2: 'codex', t3: 'kiro', t4: 'pi', t5: 'claude' };

interface Branch {
  key: string;
  context: 'fork' | 'fresh';
}

const BODY = `
const KEYS = ['t1', 't2', 't3', 't4', 't5']
const branches = Array.isArray(args.branches) ? args.branches : []
if (typeof args.question !== 'string' || !args.question.trim()) throw new Error('args.question must be the question every model answers')
if (branches.length < 1 || branches.length > KEYS.length) throw new Error('args.branches must list 1-5 models, such as [{key: "t1", context: "fresh"}]')
branches.forEach((branch, i) => {
  if (!branch || !KEYS.includes(branch.key) || !meta.agents[branch.key] || branches.findIndex((other) => other && other.key === branch.key) !== i) {
    throw new Error('Each of args.branches needs a key of its own, t1 to t5, that meta.agents has')
  }
})
const question = args.question.trim()
const brief = typeof args.brief === 'string' ? args.brief.trim() : ''
// Each model as the run resolved its role (a model swapped on the plan card included), never as the proposal named it.
const labelOf = (branch) => roleLabel(branch.key)

// The order the synthesis reads the answers in, drawn before any answer comes.
const order = branches.map((_, i) => i)
for (let i = order.length - 1; i > 0; i--) {
  const j = Math.floor(random() * (i + 1))
  const swap = order[i]
  order[i] = order[j]
  order[j] = swap
}

phase('Answer')
const ask = brief ? \`\${brief}\\n\\n\${question}\` : question
// A stopped branch's say() is cancelled, which rejects: no answer, which the legend calls stopped.
const stopped = new Set()
const answers = await parallel(branches.map((branch, i) => () => thread(branch.key).say(ask, { label: labelOf(branch) }).catch((error) => {
  if (String(error && error.message) === 'cancelled') stopped.add(i)
  return null
})), { join: 'allSettled' })
const answered = order.filter((i) => typeof answers[i] === 'string' && answers[i].trim())
if (answered.length === 0) throw new Error('No model answered')
const letter = (n) => String.fromCharCode(65 + n)

phase('Synthesize')
const synthesis = await thread('synth').say([
  'Several models answered the question below, each on its own. Their answers follow as Answer A, Answer B and so on, in a random order. You are not told which model wrote which: do not guess.',
  '',
  'The question:',
  quote(question),
  ...(brief ? ['', 'The brief each model got with it:', quote(brief)] : []),
  ...answered.flatMap((i, n) => ['', \`Answer \${letter(n)}:\`, quote(answers[i], { from: \`Answer \${letter(n)}\` })]),
  '',
  'Write a neutral synthesis of these answers. Weigh each point by its reasons and evidence, not by how many answers make it. Where the answers disagree on a fact, check it with read-only tools before you decide. Name the answers by their letters. If this conversation already holds a synthesis, set it aside and write this one from these answers alone.',
  'Use these four sections, in this order:',
  '## Agreement',
  '## Disagreement',
  '## Points only one answer raised',
  '## Recommendation',
].join('\\n'), { label: 'Synthesis' })
// A stopped synthesis rejects with 'cancelled': left uncaught, it cancels the run (no wake), as stopping a v1 synthesis does.
if (typeof synthesis !== 'string' || !synthesis.trim()) throw new Error('The synthesis did not come back')

const legend = [answered.map((i, n) => \`\${letter(n)} = \${labelOf(branches[i])}\`).join(', ')]
const missing = branches.flatMap((branch, i) => (answered.includes(i) ? [] : [stopped.has(i) ? \`\${labelOf(branch)} (stopped)\` : labelOf(branch)]))
if (missing.length > 0) legend.push(\`No answer from \${missing.join(', ')}\`)
legend.push(\`Synthesis by \${roleLabel('synth')}\`)
const text = \`\${synthesis.trim()}\\n\\n---\\n\${legend.join('. ')}.\`
deliver(text)
return text
`;

/** The template with these branches as its answering roles, each in its context, and synth. */
function compareScript(branches: readonly Branch[]): string {
  const roles = branches.map(({ key, context }) => `    ${key}: { runtime: '${PLACEHOLDER[key]}', executor: 'thread', access: 'read-only', context: '${context}' },`);
  return `export const meta = {
  name: 'compare',
  description: 'Asks up to five models the same question, each on its own, then has a model that did not answer compare the answers without knowing which model wrote which',
  whenToUse: 'The user wants several models to answer one question, and one neutral synthesis of their answers',
  card: 'compare',
  args: {
    question: 'The question every model answers, self-contained',
    brief: 'Optional context every model gets before the question; the synthesis sees it too',
    branches: 'The models that answer, 1 to 5: [{key: "t1" to "t5", context: "fork" or "fresh"}]; agents gives each key its model, which the legend names',
  },
  agents: {
${roles.join('\n')}
    synth: { runtime: 'claude', executor: 'thread', access: 'read-only', context: 'fresh' },
  },
  limits: { tokens: 4000000, wallMin: 120, agents: 20 },
  phases: [
    { title: 'Answer', detail: 'Each model answers the question on its own, without seeing the others', agents: [${branches.map(({ key }) => `'${key}'`).join(', ')}] },
    { title: 'Synthesize', detail: 'A model that did not answer compares the answers, labelled A, B, C in a random order, checks disputed facts and recommends', agents: ['synth'] },
  ],
}
${BODY}`;
}

/** The template the library lists: every branch role, each fresh. */
export const COMPARE_WORKFLOW = compareScript(COMPARE_BRANCH_KEYS.map((key) => ({ key, context: 'fresh' })));

/**
 * The script a run with these args runs: the roles args.branches names, in
 * its order and each in its context, and synth. Null when args.branches is
 * not 1-5 distinct keys of t1…t5, each "fork" or "fresh" (or no context):
 * the whole template runs then, and says what is wrong with its args.
 */
export function compareScriptForRun(args: Readonly<Record<string, unknown>>): string | null {
  const given = args.branches;
  if (!Array.isArray(given) || given.length < 1 || given.length > COMPARE_BRANCH_KEYS.length) return null;
  const branches: Branch[] = [];
  for (const item of given) {
    const raw = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    const key = raw?.key;
    const context = raw?.context ?? 'fresh';
    if (typeof key !== 'string' || !COMPARE_BRANCH_KEYS.includes(key) || branches.some((branch) => branch.key === key)) return null;
    if (context !== 'fork' && context !== 'fresh') return null;
    branches.push({ key, context });
  }
  return compareScript(branches);
}

/** A runtime, provider and model, as a branch or the synthesis runs on them. */
export interface CompareModel {
  runtimeId: string;
  providerId: string | null;
  modelId: string | null;
}

/**
 * Who writes the synthesis, best first: each ready runtime's default model
 * that no branch answers with, in the ready list's order, then the
 * caller's own model; the first ready default when neither is there.
 */
export function compareSynthesisCandidates(ready: ReadyModelsDto, answering: readonly CompareModel[]): CompareModel[] {
  const same = (a: CompareModel, b: CompareModel) => a.runtimeId === b.runtimeId && a.providerId === b.providerId && a.modelId === b.modelId;
  const defaults = ready.runtimes.map((runtime): CompareModel => ({
    runtimeId: runtime.runtimeId, providerId: runtime.defaultProviderId, modelId: runtime.defaultModelId,
  }));
  const out = defaults.filter((model) => !answering.some((branch) => same(branch, model)));
  const own = ready.current;
  if (own && !out.some((model) => same(model, own))) out.push(own);
  if (out.length === 0 && defaults.length > 0) out.push(defaults[0]);
  return out;
}
