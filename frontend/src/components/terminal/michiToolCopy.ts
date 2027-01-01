import { michiBareToolName, parseMultiModelProposalResult } from 'michi-shared';
import { normalizeToolResultEnvelope } from '../../lib/turnPageReceipt';
import { knownConnectionName, knownWorkspaceName } from '../../config/backendConnections';
import { remoteEntityIdentity } from '../../config/backendIdentity';
import type { PhraseVerb } from './toolCallGrouping';

/**
 * What the tools Michi knows say they do, written per tool rather than inferred
 * (VS Code's invocationMessage/pastTenseMessage idea): a verb from Michi's
 * vocabulary (VERB_PAST gives its past) and an object. A step says "Save
 * @plan", a run's sentence "Saved @plan". Michi's own tools, and the agent
 * CLIs' built-ins that have no purpose of their own (WebFetch, Skill…).
 * A tool missing here falls back to "Use <tool>".
 */
interface MichiToolCopy {
  verb: PhraseVerb;
  /** What it acts on when the input names nothing specific: "a thread". */
  object: string;
  /** A count of calls: `#` is the number ("panes # times"), else it leads ("3 threads"). */
  many: string;
  /** The object the input names, when it names one a reader would recognize. IDs never qualify. */
  from?: (input: ToolInput) => string | undefined;
  /**
   * The object the call's result names, which wins over `from`: a result
   * stays short and whole, while an input past the 16 KB cut no longer parses.
   */
  fromResult?: (results: readonly unknown[], input: ToolInput) => string | undefined;
  /** The verb, when the input calls for another than `verb` (a send to another machine is handed). */
  verbOf?: (input: ToolInput) => PhraseVerb | undefined;
  /**
   * The kind of thing the input asks for ("a simple research agent"), where
   * each call makes a new one. One call says the kind; repeats still count
   * calls ("Started 3 agents"), since two of a kind are two things.
   */
  kind?: (input: ToolInput) => string | undefined;
}

type ToolInput = Readonly<Record<string, unknown>>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const text = (input: ToolInput, key: string): string | undefined => {
  const v = input[key];
  return typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : undefined;
};
const quoted = (input: ToolInput, key: string, before: string) => {
  const v = text(input, key);
  return v ? `${before} “${clip(v, 40)}”` : undefined;
};
const host = (input: ToolInput, key: string) => {
  try { const v = text(input, key); return v ? new URL(v).host : undefined; } catch { return undefined; }
};
const file = (input: ToolInput, key: string) => text(input, key)?.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
/** How many items an array field holds ("questions", "topics"), 0 when absent. */
const countOf = (input: ToolInput, key: string) => (Array.isArray(input[key]) ? (input[key] as unknown[]).length : 0);
/** What delete_artifact names: one artifact (name, or a names of one) as @name, several by count. */
const deletedArtifacts = (input: ToolInput) => {
  const names = Array.isArray(input.names) ? input.names.filter((n): n is string => typeof n === 'string' && !!n.trim()) : [];
  const one = text(input, 'name') ?? (names.length === 1 ? names[0].trim() : undefined);
  return one ? `@${one.replace(/^@/, '')}` : names.length > 1 ? `${names.length} artifacts` : undefined;
};
const isWorkflowPlanResult = (value: unknown) => { const result = parseMultiModelProposalResult(value); return !!result && 'shape' in result; };

/**
 * A send_to_thread to another machine (cross-machine P1), from where it went:
 * "to devbox · New thread in michi-dev", "to devbox · “Soak test r3”". It
 * names the place, never how it went there, so the row reads the same at
 * launch and after the reply comes back (the reply is a row of its own).
 */
const elsewhere = (i: ToolInput, kind = 'New thread') => {
  const workspaceId = text(i, 'workspaceId');
  const identity = remoteEntityIdentity(workspaceId ?? text(i, 'nodeId') ?? '');
  if (!identity) return undefined;
  const machine = knownConnectionName(identity.connectionId) ?? 'another machine';
  if (!workspaceId) return { machine };
  const workspace = knownWorkspaceName(workspaceId);
  return { machine, place: workspace ? `${kind} in ${workspace}` : kind };
};
const handedTo = (i: ToolInput, results: readonly unknown[] = [], kind?: string) => {
  const to = elsewhere(i, kind);
  if (!to) return undefined;
  if (to.place) return `to ${to.machine} · ${to.place}`;
  const title = results.map((value) => (value as { target?: { title?: unknown } } | null)?.target?.title).find((value) => typeof value === 'string' && value.trim());
  return `to ${to.machine} · ${title ? `“${clip(String(title).trim(), 40)}”` : 'a thread'}`;
};

const readThreadTitle = (results: readonly unknown[]) => {
  for (const value of results) {
    if (typeof value !== 'string') continue;
    const body = value.replace(/^\[Read on [^\r\n]+, another machine\. Ids below route there; pass them on as they are\.\]\r?\n\r?\n/, '');
    const title = body.match(/^# \[([^\]\r\n]+)\]\(michi:\/\/node\/[^\s)]+\) \([^\r\n)]+\)(?=[ \t]|\r?\n|$)/)?.[1].trim();
    if (title && title !== '(untitled)') return `“${clip(title, 40)}”`;
  }
  return undefined;
};

const MICHI_TOOL_COPY: Readonly<Record<string, MichiToolCopy>> = {
  // Bots
  open_task: { verb: 'open', object: 'a task', many: 'tasks', from: (i) => quoted(i, 'title', 'task') },
  say_to_task: { verb: 'send', object: 'a message to a task', many: 'messages to tasks' },
  task_steps: { verb: 'write', object: 'the steps', many: 'the steps # times' },
  task_step: { verb: 'update', object: 'a step', many: 'steps' },
  task_change: { verb: 'update', object: 'the task', many: 'the task # times' },
  task_ask: { verb: 'ask', object: 'you a question', many: 'you # times', from: (i) => quoted(i, 'question', 'you') },
  task_wait: { verb: 'wait', object: 'for someone', many: 'for someone # times', from: (i) => quoted(i, 'who', 'for') },
  task_finish: { verb: 'report', object: 'the result', many: 'results' },
  ask_bot: { verb: 'ask', object: 'a Bot', many: 'Bots', from: (i) => quoted(i, 'bot', 'Bot') },
  edit_place: { verb: 'edit', object: 'a commented place', many: 'commented places' },
  suggest_task: { verb: 'suggest', object: 'a task', many: 'tasks', from: (i) => quoted(i, 'title', 'task') },
  create_routine: { verb: 'create', object: 'a routine', many: 'routines', from: (i) => quoted(i, 'name', 'routine') },
  change_routine: { verb: 'update', object: 'a routine', many: 'routines' },
  stop_task: { verb: 'update', object: 'a task', many: 'tasks' },
  edit_bot: {
    verb: 'update', object: 'a Bot', many: 'Bots',
    verbOf: (i) => (i.action === 'list' ? 'list' : i.action === 'create' ? 'create' : undefined),
    from: (i) => (i.action === 'list' ? 'Bots' : quoted(i, 'bot', 'Bot')),
  },
  // Threads and panes
  list_threads: { verb: 'list', object: 'threads', many: 'threads # times' },
  search_messages: { verb: 'search', object: 'messages', many: 'messages # times', from: (i) => quoted(i, 'query', 'messages for') },
  read_node: { verb: 'read', object: 'a thread', many: 'threads', fromResult: readThreadTitle },
  read_node_overview: { verb: 'read', object: 'a thread overview', many: 'thread overviews', fromResult: readThreadTitle },
  read_conversation_updates: { verb: 'read', object: 'conversation updates', many: 'conversation updates # times' },
  report_conversation_no_change: { verb: 'report', object: 'no change', many: 'no change # times' },
  inspect_pane: { verb: 'inspect', object: 'a pane', many: 'panes' },
  read_pane_output: { verb: 'read', object: 'pane output', many: 'pane outputs' },
  list_panes: { verb: 'list', object: 'panes', many: 'panes # times' },
  wait_pane: { verb: 'wait', object: 'for a pane', many: 'for panes # times' },
  send_to_thread: {
    verb: 'send', object: 'a message to a thread', many: 'messages to threads',
    verbOf: (i) => (elsewhere(i) ? 'hand' : undefined), from: (i) => handedTo(i), fromResult: (results, i) => handedTo(i, results),
  },
  show_to_user: { verb: 'send', object: 'a message to you', many: 'messages to you' },
  spawn_branches: { verb: 'start', object: 'branches', many: 'branches # times', from: (i) => (countOf(i, 'topics') > 1 ? `${countOf(i, 'topics')} branches` : countOf(i, 'topics') === 1 || text(i, 'title') ? 'a branch' : undefined) },
  ask_user: { verb: 'ask', object: 'you a question', many: 'you # times', from: (i) => (countOf(i, 'questions') > 1 ? `you ${countOf(i, 'questions')} questions` : undefined) },
  // Multi-model plans
  propose_multi_model_plan: {
    verb: 'create', object: 'a multi-model plan', many: 'multi-model plans',
    // A call from before workflow plans retired proposed a workflow plan (written out, or from a preset) or a preset's draft;
    // threads keep the generic copy.
    fromResult: (results) => (results.some((value) => (value as { status?: unknown } | null)?.status === 'preset_proposed') ? 'a workflow preset draft'
      : results.some(isWorkflowPlanResult) ? 'a workflow plan' : undefined),
    from: (i) => (i.presetDraft ? 'a workflow preset draft' : i.plan || i.preset ? 'a workflow plan' : undefined),
  },
  list_ready_models: { verb: 'list', object: 'ready models', many: 'ready models # times' },
  // Artifacts, media and the web
  save_artifact: { verb: 'save', object: 'an artifact', many: 'artifacts', from: (i) => (text(i, 'name') ? `@${text(i, 'name')}` : file(i, 'path')) },
  update_artifact: { verb: 'update', object: 'an artifact', many: 'artifacts', from: (i) => (text(i, 'name') ? `@${text(i, 'name')}` : undefined) },
  list_artifacts: { verb: 'list', object: 'artifacts', many: 'artifacts # times' },
  search_artifacts: { verb: 'search', object: 'artifacts', many: 'artifacts # times', from: (i) => quoted(i, 'query', 'artifacts for') },
  delete_artifact: { verb: 'delete', object: 'an artifact', many: 'artifacts', from: deletedArtifacts },
  show_image: { verb: 'show', object: 'an image', many: 'images', from: (i) => file(i, 'path') },
  steps: { verb: 'update', object: 'the steps', many: 'the steps # times' },
  show_blocks: { verb: 'show', object: 'blocks', many: 'blocks # times', from: (i) => (text(i, 'title') ? `“${clip(text(i, 'title')!, 40)}”`
    : countOf(i, 'blocks') > 1 ? `${countOf(i, 'blocks')} blocks` : countOf(i, 'blocks') === 1 ? 'a block' : undefined) },
  open_url: { verb: 'open', object: 'a link', many: 'links', from: (i) => host(i, 'url') },
  michi_docs: { verb: 'read', object: 'Michi docs', many: 'Michi docs # times', from: (i) => quoted(i, 'query', 'Michi docs about') ?? (text(i, 'docId') ? `Michi doc ${text(i, 'docId')}` : undefined) },
  michi_skills: { verb: 'read', object: 'Michi skills', many: 'Michi skills # times', from: (i) => (text(i, 'name') ? `skill ${text(i, 'name')}` : undefined) },
  web_search: { verb: 'search', object: 'the web', many: 'the web # times', from: (i) => quoted(i, 'query', 'the web for') },
  fetch_content: { verb: 'fetch', object: 'a page', many: 'pages', from: (i) => host(i, 'url') },
  // Memory
  memory_search: { verb: 'search', object: 'memory', many: 'memory # times', from: (i) => quoted(i, 'query', 'memory for') },
  memory_save: { verb: 'save', object: 'a memory', many: 'memories' },
  memory_update: { verb: 'update', object: 'a memory', many: 'memories' },
  memory_delete: { verb: 'delete', object: 'a memory', many: 'memories' },
  // Scheduled jobs
  list_scheduled_jobs: { verb: 'list', object: 'scheduled jobs', many: 'scheduled jobs # times' },
  create_scheduled_job: {
    verb: 'create', object: 'a scheduled job', many: 'scheduled jobs',
    verbOf: (i) => (elsewhere(i) ? 'hand' : undefined),
    from: (i) => handedTo(i, [], 'Scheduled job') ?? quoted(i, 'name', 'scheduled job'),
  },
  update_scheduled_job: { verb: 'update', object: 'a scheduled job', many: 'scheduled jobs', from: (i) => quoted(i, 'name', 'scheduled job') },
  run_scheduled_job: { verb: 'run', object: 'a scheduled job', many: 'scheduled jobs' },
  delete_scheduled_job: { verb: 'delete', object: 'a scheduled job', many: 'scheduled jobs' },
  // Pages, databases and tasks
  read_home: { verb: 'read', object: 'Home', many: 'Home # times' },
  edit_home: { verb: 'edit', object: 'Home', many: 'Home # times' },
  list_pages: { verb: 'list', object: 'pages', many: 'pages # times' },
  read_page: { verb: 'read', object: 'a page', many: 'pages' },
  edit_page: { verb: 'edit', object: 'a page', many: 'pages' },
  create_page: { verb: 'create', object: 'a page', many: 'pages', from: (i) => quoted(i, 'title', 'page') },
  create_database: { verb: 'create', object: 'a database', many: 'databases', from: (i) => quoted(i, 'title', 'database') },
  configure_database: { verb: 'configure', object: 'a database', many: 'databases' },
  read_database: { verb: 'read', object: 'a database', many: 'databases' },
  edit_database: { verb: 'edit', object: 'a database', many: 'databases' },
  configure_database_view: { verb: 'configure', object: 'a database view', many: 'database views' },
  preview_page: { verb: 'open', object: 'a page preview', many: 'page previews' },
  list_page_components: { verb: 'list', object: 'page components', many: 'page components # times' },
  read_page_component: { verb: 'read', object: 'a page component', many: 'page components' },
  save_page_component: { verb: 'save', object: 'a page component', many: 'page components' },
  open_task_database: { verb: 'open', object: 'the task database', many: 'the task database # times' },
  list_tasks: { verb: 'list', object: 'tasks', many: 'tasks # times' },
  list_workspaces: { verb: 'list', object: 'workspaces', many: 'workspaces # times' },
  // Workspace upkeep (the meta agent)
  maintenance_read_workspace_home: { verb: 'read', object: 'workspace Home', many: 'workspace Home # times' },
  maintenance_read_page: { verb: 'read', object: 'a page', many: 'pages' },
  maintenance_read_source: { verb: 'read', object: 'the source conversation', many: 'the source conversation # times' },
  maintenance_write_page: { verb: 'update', object: 'a page', many: 'pages' },
  maintenance_list_resources: { verb: 'list', object: 'pages and databases', many: 'pages and databases # times' },
  maintenance_route_source: { verb: 'route', object: 'the conversation', many: 'conversations' },
  maintenance_no_change: { verb: 'report', object: 'no change', many: 'no change # times' },
  maintenance_list_tasks: { verb: 'list', object: 'tasks', many: 'tasks # times' },
  maintenance_read_database: { verb: 'read', object: 'a database', many: 'databases' },
  maintenance_write_database: { verb: 'update', object: 'a database', many: 'databases' },
  maintenance_list_tools: { verb: 'list', object: 'tools', many: 'tools # times' },
  maintenance_call_tool: { verb: 'run', object: 'a tool', many: 'tools', from: (i) => (text(i, 'tool') ? text(i, 'tool') : undefined) },
  // Claude's own tools
  WebFetch: { verb: 'fetch', object: 'a page', many: 'pages', from: (i) => host(i, 'url') },
  WebSearch: { verb: 'search', object: 'the web', many: 'the web # times', from: (i) => quoted(i, 'query', 'the web for') },
  TaskStop: { verb: 'stop', object: 'a background task', many: 'background tasks' },
  Skill: { verb: 'load', object: 'a skill', many: 'skills', from: (i) => (text(i, 'skill') ? `skill ${text(i, 'skill')!.split(':').pop()}` : undefined) },
  ToolSearch: { verb: 'load', object: 'tools', many: 'tools # times', from: (i) => { const q = text(i, 'query'); const n = q?.startsWith('select:') ? q.slice(7).split(',').length : 0; return n > 1 ? `${n} tools` : n === 1 ? 'a tool' : undefined; } },
  TodoWrite: { verb: 'update', object: 'the plan', many: 'the plan # times' },
  // Code Mode's script: the calls it made follow as rows of their own.
  REPL: { verb: 'run', object: 'a script', many: 'scripts' },
  // Kiro's own: a docs lookup ("Introspecting")
  KiroIntrospect: { verb: 'search', object: 'Kiro docs', many: 'Kiro docs # times', from: (i) => quoted(i, 'query', 'Kiro docs for') },
  // Agent runs
  list_agents: { verb: 'list', object: 'agents', many: 'agents # times' },
  // Under a delegation policy the call names its task class: "Start a simple research agent".
  spawn_agent: {
    verb: 'start', object: 'an agent', many: 'agents',
    verbOf: (i) => (elsewhere(i) ? 'hand' : undefined), from: (i) => handedTo(i, [], 'Agent Run'),
    kind: (i) => { const task = text(i, 'taskClass')?.replace(/[_-]+/g, ' ').trim(); return task ? `${article(task)} ${clip(task, 40)} agent` : undefined; },
  },
  check_agent: { verb: 'check', object: 'an agent', many: 'agents' },
  wait_agent: { verb: 'wait', object: 'for an agent', many: 'for agents # times' },
  send_agent_input: { verb: 'send', object: 'input to an agent', many: 'inputs to agents' },
  cancel_agent: { verb: 'cancel', object: 'an agent', many: 'agents' },
  watch_agent_runs: { verb: 'watch', object: 'agent runs', many: 'agent runs # times' },
  update_agent_watch: { verb: 'update', object: 'an agent watch', many: 'agent watches' },
  // A draft on a card: nothing applies until the user confirms it there.
  propose_delegation_policy: { verb: 'create', object: 'a delegation policy draft', many: 'delegation policy drafts' },
};

/**
 * "an" before a vowel sound, by spelling: a task class is a few plain words,
 * so the common "yoo" and "wun" openings are enough (a unit test agent, a
 * user research agent, a one off agent; an update agent, an exploration agent).
 * "un-" before an i-word is not one of them (an uninstall agent, an
 * unimplemented agent, an unidentified agent; but a unidirectional agent).
 */
function article(words: string): 'a' | 'an' {
  if (/^(?:uni(?!n|mp|dent)|us[aeu]|ut[ei]|ur[aeio]|eu|one\b|once\b)/i.test(words)) return 'a';
  return /^[aeiou]/i.test(words) ? 'an' : 'a';
}

/** The tool's name when it is one of Michi's own (or a runtime built-in above), in any runtime's spelling. */
export function michiToolName(title: string): string | undefined {
  const name = michiBareToolName(title);
  return name !== undefined && Object.hasOwn(MICHI_TOOL_COPY, name) ? name : undefined;
}

/** A call's copy: verb and object, `generic` when neither its result nor its input named anything specific. */
export function michiToolPhrase(name: string, input: ToolInput | null, output?: string): { verb: PhraseVerb; object: string; many: string; generic: boolean } | undefined {
  // Thread spawns and their deprecated name share the branch copy in chat history.
  const copy = MICHI_TOOL_COPY[name === 'spawn_agent' && input?.surface === 'thread' ? 'spawn_branches' : name];
  if (!copy) return undefined;
  const specific = (copy.fromResult && output ? copy.fromResult(normalizeToolResultEnvelope(output), input ?? {}) : undefined)
    ?? (input ? copy.from?.(input) : undefined);
  // A kind names no one thing, so the call stays generic and its repeats are counted.
  const kind = !specific && input ? copy.kind?.(input) : undefined;
  return { verb: (input ? copy.verbOf?.(input) : undefined) ?? copy.verb, object: specific ?? kind ?? copy.object, many: copy.many, generic: !specific };
}
