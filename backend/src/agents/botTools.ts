import { createHash } from 'node:crypto';
import {
  WORK_TOOL, taskMap, topTask,
  type CreateRoutine, type DecisionOption, type DecisionStakes, type WorkCardOutput, type WorkOutcome, type WorkTaskDto, type WorkToolName,
} from 'michi-shared';
import { BotError } from '../services/bots/contract';
import { isBotNode } from '../services/bots/nodeRows';
import { replyOf } from '../services/bots/work/asked';
import { liveBots, liveWorkspaces, mainNodeOf, workCaller, type WorkCaller } from '../services/bots/work/caller';
import { workDecisions } from '../services/bots/work/decisions';
import { workEdits } from '../services/bots/work/edits';
import { changeRoutine, createRoutine, routineChanges, routineFields, scheduleWords, type RoutineFields } from '../services/bots/work/routines';
import { sayToWork } from '../services/bots/work/speech';
import { workSuggestions } from '../services/bots/work/suggestions';
import { workTasks } from '../services/bots/work/tasks';
import { mayStart, oweWork } from '../services/bots/work/wakes';
import { systemTimeZone } from '../services/scheduledJobs/schedule';
import { activeTurnTrust } from '../services/turnTrust';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { JOB_SCHEDULE_FIELD, type BuiltinTool, type ParamField, type ParamSpec } from './builtinTools';
import { isScheduledJobToolName } from './scheduledJobToolNames';
import { describeJobSchedule } from './scheduledJobTools';
import { sendToThreadTool, threadMessagingDeps, type ThreadMessagingDeps } from './threadMessageTool';
import { CodedToolError, codedErrorResult, type McpTextResult } from './tools/types';

type BotTool = BuiltinTool & { name: WorkToolName };
const f = (type: ParamSpec, description: string, opts: Omit<ParamField, 'type' | 'description'> = {}): ParamField => ({ type, description, ...opts });
const opt = (type: ParamSpec, description: string, opts: Omit<ParamField, 'type' | 'description'> = {}): ParamField => f(type, description, { ...opts, optional: true });
const definition = (name: WorkToolName, description: string, object: Record<string, ParamField>): BotTool => ({ name, description, parameters: { object } });

/** The descriptions, all but those of suggest_task, change_routine and stop_task, were measured with real tasks (docs/features/bots.md, Tools): change one only with a new measurement. */
export const BOT_TOOLS: readonly BotTool[] = [
  definition(WORK_TOOL.open, 'Start one piece of work with a conversation of its own. In a task, it becomes a part of that task; name another Bot to hand it over.', {
    title: f('string', 'A few words, in the user’s language.'),
    detail: f('string', 'The whole task in one or two sentences: what the user will have, and what they said that matters for it.'),
    bot: opt('string', 'The name of the Bot that does it; yourself when left out.'),
    after: opt('string', 'The id of a task or step of this task that has to end first.'),
    workspace: opt('string', 'The name or id of the project it is about, when it is not this one.'),
  }),
  definition(WORK_TOOL.say, 'Say something to a task that is going on.', {
    task: f('string', 'Its id.'), text: f('string', 'What to say, in the words of whoever said it.'),
  }),
  definition(WORK_TOOL.steps, 'Write down the steps of this task, before you start. 3 to 6, each a few words, in the user’s language. The user sees them. Call it again to add steps at the end.', {
    steps: { type: { array: { object: { title: f('string', 'A few words.') } } } },
  }),
  definition(WORK_TOOL.step, 'Say where a step stands: working when you begin it, done with a one-line result when it is finished, failed, or dropped when it is not needed any more. `did`: up to five short lines of what you did for it.', {
    id: f('string', 'The step’s id.'), state: f('string', 'Where it stands.', { enum: ['working', 'done', 'failed', 'dropped'] }),
    result: opt('string', 'What came of it, in one line.'), did: opt({ array: 'string' }, 'What you did for it, a short line each.'),
  }),
  definition(WORK_TOOL.change, 'Call this first, before any other tool, whenever the user says something while the task is going on. It puts what they said into the task where they can see that it arrived. `detail` is the whole task as it stands now, in one or two sentences, with what they just said worked in and what no longer holds taken out. Go through every step: a step you do not name still holds; `redo` has to be done again or differently because of this; `drop` is not needed any more; `add` is new. `withdraw` names questions you asked that no longer matter. `answers`: only when what they said answers an open question. If they only asked how it is going, or asked a question, leave the task and the steps alone and answer in `reply`.', {
    detail: opt('string', 'The whole task as it stands now.'),
    redo: opt({ array: { object: { id: f('string', 'The step’s id.'), title: opt('string', 'Its new words, when they change.'), because: f('string', 'Why, in a few words.') } } }, 'Steps to do again.'),
    drop: opt({ array: { object: { id: f('string', 'The step’s id.'), because: f('string', 'Why, in a few words.') } } }, 'Steps not needed any more.'),
    add: opt({ array: { object: { title: f('string', 'A few words.'), after: opt('string', 'The id of the step it comes after; at the end when left out.') } } }, 'New steps.'),
    withdraw: opt({ array: 'string' }, 'Ids of your questions that no longer matter.'),
    answers: opt({ object: { question: f('string', 'The id of the open question.'), answer: f('string', 'The answer, in their words or the option’s.') } }, 'The open question this answers.'),
    reply: opt('string', 'What you say back, in one or two sentences.'),
  }),
  definition(WORK_TOOL.edit, 'Change one place in the file of a page comment. old must be an exact passage that occurs once. If several ways are right, or a value comes from your guess rather than the user or the file, always give options: up to two other complete replacements, each with a name. Leave options out when only one way is right. The file comes from the comment, never from a path you choose.', {
    comment: f('string', 'The id of the comment in the task’s words.'),
    old: f('string', 'The exact passage in the file, including whitespace.'),
    new: f('string', 'The complete replacement you take first.'),
    options: opt({ array: 'string' }, 'Up to two other complete replacements.'),
    names: opt({ array: 'string' }, 'Always with options: what the user picks each one by, new first. For a change of words, the words as they will read, or what sets a long one apart. For a change of look, two or three words: "Warm grey".'),
  }),
  definition(WORK_TOOL.ask, 'Ask the user something only they can decide. It does not wait: go on with the steps that do not depend on the answer. The answer comes as a message. Anything that costs money, goes to other people, deletes or publishes something is always theirs. `decide: "me"` records a choice you make yourself, only when it can be undone and lies within your duty; the user sees it and can change it.', {
    step: opt('string', 'The id of the step it is about.'), question: f('string', 'One short question.'), why: opt('string', 'What they need to know to answer, in one line.'),
    options: opt({ array: { object: { label: f('string', 'A few words.'), facts: opt({ array: 'string' }, 'Up to four short facts to compare by, in the same order in every option: "Direct", "2 h 45", "¥52,400".') } } }, 'Two to four answers to choose from.'),
    pick: opt('string', 'The label of the option you would take.'), act: opt('string', 'The button’s words when the answer sets something going: "Book it".'),
    stakes: f('string', 'What a yes does that cannot be taken back.', { enum: ['none', 'pays', 'sends', 'deletes', 'publishes'] }),
    decide: f('string', 'Who decides.', { enum: ['user', 'me'] }), due: opt('string', 'When it is too late to answer: an ISO date-time.'),
  }),
  definition(WORK_TOOL.wait, 'You wait for someone or something outside: say who, and when to look again.', {
    step: opt('string', 'The id of the step that waits; the whole task when left out.'), who: f('string', 'Who or what, in a few words.'), check_at: opt('string', 'When to look again: an ISO date-time.'),
  }),
  definition(WORK_TOOL.finish, 'The whole task is done. `result` and `answer` are all the user gets: they do not read this conversation.', {
    result: f('string', 'What the user has now, in one line; empty when there is nothing new to tell.'),
    answer: f('string', 'What the user reads when they open the task, in Markdown: the whole answer to what they asked, then what they have to do and by when, with links to sources. When you made a page or file, the main findings in it, not a list of what it covers. Empty only when one line is the whole answer, or when the one you gave before still stands.'),
    outcome: opt('string', 'done when left out.'),
  }),
  definition(WORK_TOOL.askBot, 'Ask another Bot one question. The answer comes back here.', { bot: f('string', 'Its name.'), question: f('string', 'One question it can answer without this conversation.') }),
  definition(WORK_TOOL.routine, 'Create a scheduled routine you run.', {
    name: f('string', 'A few words.'), schedule: JOB_SCHEDULE_FIELD, prompt: f('string', 'What to do on every run. The run cannot see this conversation.'),
  }),
  definition(WORK_TOOL.changeRoutine, 'Pause a routine of yours, turn it on again, or change its name, times or instructions, when the user asks. Pausing takes effect at once; every other change waits for the user’s yes on a card. Pass only what changes; with the id alone it gives the routine as it is, instructions included.', {
    routine: f('string', 'Its id.'), state: opt('string', 'paused stops it from running; on lets it run again.', { enum: ['paused', 'on'] }),
    name: opt('string', 'Its new name.'), schedule: { ...JOB_SCHEDULE_FIELD, optional: true },
    prompt: opt('string', 'The new instructions for every run, whole. The run cannot see this conversation.'),
  }),
  definition(WORK_TOOL.stop, 'Stop a task of yours, or let a stopped one go on, when the user asks. It takes effect at once, for the parts of the task too.', {
    task: f('string', 'Its id.'), state: f('string', 'What the task does from now on.', { enum: ['stopped', 'going'] }),
  }),
  definition(WORK_TOOL.suggest, 'Leave the user one suggestion: a task you could do next, that nobody asked for and that this work showed is worth doing. It starts only if they say so. Only something concrete that you can do and that lies within your duty; never a question, a reminder or a part of this task. Most work leaves none.', {
    title: f('string', 'The task in a few words, in the user’s language.'),
    why: f('string', 'What you found that makes it worth doing, in one short line.'),
    detail: f('string', 'The whole task in one or two sentences, as it starts if they say yes.'),
    until: opt('string', 'When it is no longer worth doing: an ISO date-time.'),
  }),
];
export const BOT_TOOLS_READY: ReadonlySet<string> = new Set(BOT_TOOLS.map(tool => tool.name));
export const isBotTool = (name: string): boolean => BOT_TOOLS_READY.has(name);

/** The user's to ask for, in the Bot's own conversation. */
const MAIN_ONLY: ReadonlySet<string> = new Set([WORK_TOOL.routine, WORK_TOOL.changeRoutine, WORK_TOOL.stop]);
const MAIN_TOOLS: ReadonlySet<string> = new Set([WORK_TOOL.open, WORK_TOOL.say, WORK_TOOL.askBot, ...MAIN_ONLY]);
/** What a Bot's own conversation keeps of an ordinary one's tools: it hands work out and does none, and it changes what the user asks it to about Michi, itself and what it remembers. */
export const MAIN_ORDINARY_TOOLS: readonly string[] = [
  'list_tasks', 'memory_search', 'memory_save', 'memory_update', 'memory_delete', 'michi_docs', 'read_settings', 'update_settings', 'edit_bot',
];
export const BOT_MAIN_TOOL_NAMES: readonly string[] = [...MAIN_TOOLS, ...MAIN_ORDINARY_TOOLS];
const ROUTINE_TOOLS: ReadonlySet<string> = new Set([WORK_TOOL.open, WORK_TOOL.askBot, WORK_TOOL.suggest]);
/** Other ways to start work, to show steps or to ask: a task has one of each, and its page shows only that one. */
const NOT_IN_WORK: ReadonlySet<string> = new Set([
  'send_to_thread', 'spawn_branches', 'manage_threads', 'propose_multi_model_plan',
  'list_workflows', 'propose_workflow', 'run_workflow', 'save_workflow', 'propose_delegation_policy',
  'steps', 'ask_user', 'show_blocks',
  // Asked for in a conversation with the user.
  'edit_bot',
]);

/** One policy for listing and executing, whatever the runtime or the permission tier. */
export function botToolAllowed(name: string, caller: WorkCaller | null): boolean {
  if (isBotTool(name)) {
    if (!caller || caller.role === 'branch') return false;
    return caller.role === 'main' ? MAIN_TOOLS.has(name) : caller.role === 'routine' ? ROUTINE_TOOLS.has(name) : !MAIN_ONLY.has(name);
  }
  if (!caller || caller.role === 'branch') return true;
  if (caller.role === 'main') return MAIN_ORDINARY_TOOLS.includes(name);
  return !isScheduledJobToolName(name) && !NOT_IN_WORK.has(name);
}
export function assertBotToolAllowed(name: string, caller: WorkCaller | null): void {
  if (!botToolAllowed(name, caller)) throw new BotError('layer', `${name} is not available in this ${caller?.role ?? 'non-Bot'} session.`);
}

/** Who calls is always the runtime's binding, never tool input. */
export function botCallerForSession(binding: { nodeId?: string | null; ownerUserId?: string | null; turnId?: string | null }): WorkCaller | null {
  if (!binding.nodeId) return null;
  const caller = workCaller(binding.nodeId, binding.ownerUserId);
  // An ordinary conversation goes on as one; a Bot's that cannot be read (archived, another owner's) gets no tools of either kind.
  if (!caller) { if (isBotNode(binding.nodeId)) throw new BotError('unavailable', 'This Bot is not available.'); return null; }
  return { ...caller, turnId: binding.turnId ?? caller.turnId ?? activeTurnTrust(caller.nodeId)?.turnId ?? null };
}

export function botToolFailure(error: unknown): McpTextResult {
  if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
  if (!(error instanceof BotError)) throw error;
  return { content: [{ type: 'text', text: error.message }], isError: true };
}
export interface BotToolContext {
  toolCallId?: string | null;
  /** The card a change to a routine waits for. */
  approve?: HostApprover;
  /** Tests pass the port server.ts configures at boot. */
  messaging?: ThreadMessagingDeps | null;
}

// ---------------------------------------------------------------- running one

type Args = Record<string, unknown>;
const said = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
function required(args: Args, key: string): string {
  const value = args[key];
  if (!said(value)) throw new BotError('invalid', `${key} is required`);
  return value.trim();
}
const optional = (args: Args, key: string): string | undefined => said(args[key]) ? (args[key] as string).trim() : undefined;
const list = <T>(args: Args, key: string): T[] => {
  const value = args[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BotError('invalid', `${key} must be a list`);
  return value as T[];
};
function moment(args: Args, key: string): number | null {
  const value = optional(args, key);
  if (value === undefined) return null;
  const at = Date.parse(value);
  if (Number.isNaN(at)) throw new BotError('invalid', `${key} must be an ISO date-time`);
  return at;
}
const answer = (value: string | object): McpTextResult => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
const card = (task: WorkTaskDto, more: object = {}): McpTextResult => answer({ taskId: task.id, title: task.title, ...more } satisfies WorkCardOutput);
const stepList = (steps: readonly WorkTaskDto[]) => steps.map(step => ({ id: step.id, title: step.title, state: step.outcome ?? (step.state === 'working' ? 'working' : 'open') }));

function operationId(caller: WorkCaller, ctx: BotToolContext, name: string): string {
  if (!caller.turnId || !ctx.toolCallId) throw new BotError('unavailable', `${name} needs a running turn.`);
  return `bot:${createHash('sha256').update(JSON.stringify([caller.nodeId, caller.turnId, ctx.toolCallId, name])).digest('hex')}`;
}
function botNamed(owner: string, label: string): { id: string; name: string } {
  const bots = liveBots(owner), key = label.toLocaleLowerCase();
  const found = bots.find(bot => bot.id === label) ?? bots.find(bot => bot.name.toLocaleLowerCase() === key);
  if (!found) throw new BotError('not_found', `There is no Bot “${label}”. There are: ${bots.map(bot => bot.name).join(', ')}.`);
  return found;
}
function workspaceNamed(owner: string, label: string): string {
  const all = liveWorkspaces(owner), key = label.toLocaleLowerCase(), named = all.filter(one => one.name.toLocaleLowerCase() === key);
  const found = all.find(one => one.id === label) ?? (named.length === 1 ? named[0] : undefined);
  if (!found) throw new BotError('not_found', named.length ? `Several projects are called “${label}”: name one by its id (${named.map(one => one.id).join(', ')}).` : `There is no project “${label}”.`);
  return found.id;
}
function thisTask(caller: WorkCaller): string {
  if (caller.role !== 'task' || !caller.taskId) throw new BotError('layer', 'This conversation is not a task.');
  return caller.taskId;
}

async function openTask(caller: WorkCaller, args: Args, ctx: BotToolContext): Promise<McpTextResult> {
  const { ownerUserId: owner } = caller, bot = optional(args, 'bot'), workspace = optional(args, 'workspace');
  const task = await workTasks.open(owner, {
    botId: bot ? botNamed(owner, bot).id : caller.botId, title: required(args, 'title'), detail: required(args, 'detail'),
    parentId: caller.role === 'task' ? caller.taskId : null, afterId: optional(args, 'after') ?? null,
    ...(workspace ? { workspaceId: workspaceNamed(owner, workspace) } : {}),
    routineId: caller.routineId, from: { nodeId: caller.nodeId, turnId: caller.turnId! }, operationId: operationId(caller, ctx, WORK_TOOL.open),
  });
  if (task.state !== 'stopped' && mayStart(task, workTasks.tree(owner, task.id))) oweWork(owner, task.id, { from: { nodeId: caller.nodeId, turnId: caller.turnId! } });
  return card(task);
}

function taskOfMine(caller: WorkCaller, args: Args): WorkTaskDto {
  const { ownerUserId: owner } = caller, task = workTasks.get(owner, required(args, 'task'));
  const mine = task && (caller.role === 'main' ? task.botId === caller.botId || topTask(taskMap(workTasks.tree(owner, task.id)), task.id)?.botId === caller.botId
    : task.parentId === caller.taskId);
  if (!task || !mine) throw new BotError('not_found', `There is no task ${String(args.task)} of yours.`);
  return task;
}

async function sayToTask(caller: WorkCaller, args: Args): Promise<McpTextResult> {
  const { ownerUserId: owner } = caller, task = taskOfMine(caller, args);
  const from = caller.role === 'main' ? replyOf(caller.nodeId, caller.turnId!) : null;
  const { how } = await sayToWork(owner, task.id, { text: required(args, 'text'), by: 'bot', ...(from ? { from } : {}) }, { nodeId: caller.nodeId, turnId: caller.turnId! });
  return card(task, how === 'kept_stopped' ? { note: 'The user stopped this task. It takes this in and stays stopped until they say go on.' } : {});
}

/** Stopping is the user's: only in a turn they sent. */
function stopTask(caller: WorkCaller, args: Args): McpTextResult {
  requireChatEdit({ ...caller, isAgentRun: false });
  const { ownerUserId: owner } = caller, task = taskOfMine(caller, args), state = required(args, 'state');
  if (state !== 'stopped' && state !== 'going') throw new BotError('invalid', 'state must be stopped or going');
  if (task.outcome) throw new BotError('conflict', 'This task is closed.');
  if (state === 'going' && task.haltedAt === null) throw new BotError('conflict', `This task is not stopped. Tell it what the user said with ${WORK_TOOL.say}.`);
  return card(state === 'stopped' ? workTasks.halt(owner, task.id) : workTasks.resume(owner, task.id));
}

const ROUTINE_LABEL: Record<keyof RoutineFields, string> = { name: 'Name', schedule: 'Runs', enabled: 'State', prompt: 'Instructions' };
function routineFieldText(key: keyof RoutineFields, fields: RoutineFields): string {
  if (key === 'schedule') return fields.schedule.kind === 'at' ? describeJobSchedule(fields.schedule, systemTimeZone()) : scheduleWords(fields.schedule);
  return key === 'enabled' ? (fields.enabled ? 'on' : 'paused') : quotedChangeText(fields[key]);
}

async function changeMyRoutine(caller: WorkCaller, args: Args, ctx: BotToolContext): Promise<McpTextResult> {
  const { ownerUserId: owner, botId } = caller, id = required(args, 'routine'), state = optional(args, 'state');
  if (state !== undefined && state !== 'paused' && state !== 'on') throw new BotError('invalid', 'state must be paused or on');
  const name = optional(args, 'name'), prompt = optional(args, 'prompt'), schedule = args.schedule as RoutineFields['schedule'] | undefined;
  const asked: Partial<RoutineFields> = { ...(name ? { name } : {}), ...(schedule ? { schedule } : {}), ...(state ? { enabled: state === 'on' } : {}), ...(prompt ? { prompt } : {}) };
  const before = routineFields(owner, botId, id), told = (now: RoutineFields) => ({ jobId: id, name: now.name, schedule: now.schedule, state: now.enabled ? 'on' : 'paused' });
  if (!Object.keys(asked).length) return answer({ ...told(before), prompt: before.prompt });
  const turn = { ...caller, isAgentRun: false }, from = requireChatEdit(turn);
  const changes = routineChanges(owner, botId, id, asked), changed = (Object.keys(ROUTINE_LABEL) as Array<keyof RoutineFields>).filter(key => key in changes);
  if (!changed.length) return answer({ ...told(before), note: 'It is that way already.' });
  if (changed.length > 1 || changes.enabled !== false) {
    if (!ctx.approve) return declinedChatEdit({ approved: false, reason: 'unavailable' });
    const after = { ...before, ...changes }, resumed = changed.length === 1 && changes.enabled;
    const approval = await ctx.approve({
      toolName: WORK_TOOL.changeRoutine, title: `${resumed ? 'Turn on' : 'Change'} routine “${before.name}”?`,
      lines: [...chatEditNote(caller.nodeId), ...changed.map(key => `${ROUTINE_LABEL[key]}: ${routineFieldText(key, before)} → ${routineFieldText(key, after)}`)],
      approveLabel: resumed ? 'Turn on' : 'Save', presentation: { verb: resumed ? 'Turn on' : 'Change', subject: before.name },
    });
    if (!approval.approved) return declinedChatEdit(approval);
    requireSameChatEditTurn(turn, from);
    if (JSON.stringify(routineFields(owner, botId, id)) !== JSON.stringify(before)) return chatEditConflict();
  }
  changeRoutine(owner, botId, id, changes);
  return answer(told(routineFields(owner, botId, id)));
}

function changeTask(caller: WorkCaller, args: Args): McpTextResult {
  const { ownerUserId: owner } = caller, taskId = thisTask(caller);
  const answers = args.answers as { question?: string; answer?: string } | undefined;
  let answered: { decisionId: string; answer: string; option?: number } | undefined;
  if (answers && said(answers.question) && said(answers.answer)) {
    const option = workDecisions.get(owner, answers.question)?.options.findIndex(one => one.label === answers.answer!.trim()) ?? -1;
    answered = { decisionId: answers.question, answer: answers.answer.trim(), ...(option >= 0 ? { option } : {}) };
  }
  const detail = optional(args, 'detail'), reply = optional(args, 'reply');
  const tree = workTasks.change(owner, taskId, {
    ...(detail ? { detail } : {}), redo: list(args, 'redo'), drop: list(args, 'drop'),
    add: list<{ title: string; after?: string }>(args, 'add').map(step => ({ title: step.title, ...(said(step.after) ? { afterStep: step.after } : {}) })),
    withdraw: list(args, 'withdraw'), ...(answered ? { answers: answered } : {}), ...(reply ? { reply } : {}),
  }, caller.turnId);
  const steps = tree.filter(task => task.parentId === taskId && task.place === 'inline').sort((a, b) => a.position - b.position);
  return answer({ steps: stepList(steps), ...(tree.find(task => task.id === taskId)!.state === 'stopped' ? { note: 'The task is stopped: end the turn here.' } : {}) });
}

function askUser(caller: WorkCaller, args: Args): McpTextResult {
  const { ownerUserId: owner } = caller, own = thisTask(caller), step = optional(args, 'step'), question = required(args, 'question');
  if (step && workTasks.get(owner, step)?.parentId !== own) throw new BotError('invalid', `Step ${step} is not in this task`);
  const options = list<DecisionOption>(args, 'options'), pick = optional(args, 'pick'), picked = pick === undefined ? -1 : options.findIndex(one => one.label === pick);
  if (pick !== undefined && picked < 0) throw new BotError('invalid', 'pick must be the label of one of the options');
  const taskId = step ?? own, why = optional(args, 'why'), act = optional(args, 'act');
  const input = {
    botId: caller.botId, nodeId: caller.nodeId, taskId, source: 'question' as const, question, options,
    // The same question while it is open is the same question.
    ref: `ask:${own}:${createHash('sha256').update(question).digest('hex').slice(0, 16)}`,
    why: why ?? null, act: act ?? null, stakes: args.stakes as DecisionStakes, dueAt: moment(args, 'due'),
  };
  if (args.decide !== 'me') return answer({ question: workDecisions.ask(owner, { ...input, pick: picked < 0 ? null : picked }).id, next: 'Go on with what does not depend on it. The answer comes as a message.' });
  if (picked < 0) throw new BotError('invalid', 'To decide yourself, give the options and pick one.');
  return answer({ question: workDecisions.take(owner, { ...input, pick: picked }).id, next: `You decided “${pick}”. The user sees it and can change it.` });
}

async function askBot(caller: WorkCaller, args: Args, ctx: BotToolContext): Promise<McpTextResult> {
  const { ownerUserId: owner } = caller, target = botNamed(owner, required(args, 'bot')), question = required(args, 'question');
  if (target.id === caller.botId) throw new BotError('invalid', 'That is you.');
  const nodeId = mainNodeOf(owner, target.id);
  if (!nodeId) throw new BotError('unavailable', `${target.name} has no conversation yet.`);
  const result = await sendToThreadTool({ ownerUserId: owner, workspaceId: caller.workspaceId, nodeId: caller.nodeId, isAgentRun: false }, { nodeId, text: question, wake: true },
    async () => ({ approved: true }), ctx.messaging === undefined ? threadMessagingDeps() : ctx.messaging,
    { bot: { targetBotId: target.id, turnId: operationId(caller, ctx, WORK_TOOL.askBot) } });
  if (!result.isError && caller.role === 'task') workTasks.waitFor(owner, thisTask(caller), { who: target.name, checkAt: null });
  return result;
}

export async function runBotTool(name: string, caller: WorkCaller | null, args: Args, ctx: BotToolContext): Promise<McpTextResult> {
  try {
    assertBotToolAllowed(name, caller);
    if (!caller || !isBotTool(name)) throw new BotError('layer', `${name} requires a Bot session.`);
    if (!caller.turnId) throw new BotError('unavailable', `${name} needs a running turn.`);
    const owner = caller.ownerUserId;
    switch (name as WorkToolName) {
      case WORK_TOOL.open: return await openTask(caller, args, ctx);
      case WORK_TOOL.say: return await sayToTask(caller, args);
      case WORK_TOOL.steps: {
        const taskId = thisTask(caller), steps = workTasks.addSteps(owner, taskId, list<{ title: string }>(args, 'steps').map(step => step.title));
        return card(workTasks.get(owner, taskId)!, { steps: stepList(steps) });
      }
      case WORK_TOOL.step: {
        const result = optional(args, 'result'), did = args.did === undefined ? undefined : list<string>(args, 'did');
        workTasks.step(owner, thisTask(caller), required(args, 'id'), { state: args.state as 'working' | WorkOutcome, ...(result ? { result } : {}), ...(did ? { did } : {}) }, caller.turnId);
        return answer('ok');
      }
      case WORK_TOOL.change: return changeTask(caller, args);
      case WORK_TOOL.edit: {
        const { versions } = workEdits.change(owner, thisTask(caller), {
          wordId: required(args, 'comment'), old: args.old as string,
          versions: [args.new as string, ...list<string>(args, 'options')], names: list<string>(args, 'names'),
        });
        return answer(versions.length > 1 ? `Changed. The user can pick between ${versions.length} versions.` : 'Changed.');
      }
      case WORK_TOOL.ask: return askUser(caller, args);
      case WORK_TOOL.wait: {
        const own = thisTask(caller), step = optional(args, 'step');
        if (step && workTasks.get(owner, step)?.parentId !== own) throw new BotError('invalid', `Step ${step} is not in this task`);
        workTasks.waitFor(owner, step ?? own, { who: required(args, 'who'), checkAt: moment(args, 'check_at') });
        return answer('ok');
      }
      case WORK_TOOL.finish: {
        const outcome = (optional(args, 'outcome') ?? 'done') as WorkOutcome;
        const reply = optional(args, 'answer');
        workTasks.close(owner, thisTask(caller), { outcome, result: optional(args, 'result') ?? '', ...(reply ? { answer: reply } : {}), by: 'bot' });
        return answer(outcome);
      }
      case WORK_TOOL.askBot: return await askBot(caller, args, ctx);
      case WORK_TOOL.routine: {
        const routine = createRoutine(owner, caller.botId, { name: required(args, 'name'), prompt: required(args, 'prompt'), schedule: args.schedule as CreateRoutine['schedule'] },
          { nodeId: caller.nodeId, turnId: caller.turnId });
        return answer({ jobId: routine.jobId, name: routine.name, schedule: routine.schedule });
      }
      case WORK_TOOL.changeRoutine: return await changeMyRoutine(caller, args, ctx);
      case WORK_TOOL.stop: return stopTask(caller, args);
      case WORK_TOOL.suggest: {
        workSuggestions.add(owner, {
          botId: caller.botId, workspaceId: caller.workspaceId, from: caller.role === 'routine' ? { routineId: caller.routineId! } : { taskId: thisTask(caller) },
          title: required(args, 'title'), why: required(args, 'why'), detail: required(args, 'detail'), until: moment(args, 'until'),
          turn: { nodeId: caller.nodeId, turnId: caller.turnId },
        });
        return answer('ok');
      }
    }
  } catch (error) {
    return botToolFailure(error);
  }
}

/** list_tasks in a Bot's conversation: its own tasks, open ones first. */
export function listBotTasks(caller: WorkCaller): object[] {
  const { ownerUserId: owner, botId } = caller, closed = workTasks.closedOf(owner, botId, 20);
  return [...workTasks.openOf(owner, botId), ...closed].map(task => ({
    id: task.id, title: task.title, detail: task.detail, state: task.state, ...(task.result ? { result: task.result } : {}),
    ...(task.wait?.on === 'you' ? { question: workDecisions.get(owner, task.wait.decisionId)?.question } : {}),
    steps: stepList(workTasks.tree(owner, task.id).filter(step => step.parentId === task.id)),
  }));
}
