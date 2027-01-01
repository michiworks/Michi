import { randomUUID } from 'node:crypto';
import { WORK_LIMITS, clipCodePoints, stepsOf, storedFinalAnswerText, type DecisionDto, type DurableMessageMetadata, type WorkTask, type WorkTaskDto, type WorkWord } from 'michi-shared';
import { carrySenderTrust } from '../../../agents/threadMessageWakes';
import { getDb, runAfterCommit, runInTransaction } from '../../db';
import { log } from '../../logger';
import { getAssistantMessage } from '../../repository/messages';
import type { TurnRef } from '../../turnTrust';
import type { RenderedWake, WakeSource, WakeVerdict } from '../../wakes/wakeSources';
import { hasPendingWake, onWakeSettled, oweWake, settleWake, type WakeRecord } from '../../wakes/wakeStore';
import { botModeFeature } from '../featureGate';
import { typedBehind } from './asked';
import { workDecisions } from './decisions';
import { decisionsOf, tasksOf, updateTask, wholeTree } from './rows';
import { taskDtos, workLiveFacts } from './snapshot';
import { workTasks } from './tasks';
import { locatedWorkWord } from './words';

/**
 * The turns a task is owed. Nothing records why: a wake says what is new in
 * the rows when its turn starts, so several reasons make one turn, a reason
 * a turn already read makes none, and a restart loses nothing.
 */
const WAKE = 'work-wake-';
/** Rule R4's one nudge; a turn with this id that changes nothing becomes a question. */
const NUDGE = 'work-nudge-';
export const isWorkWakeTurn = (turnId: string | null | undefined): boolean => !!turnId && (turnId.startsWith(WAKE) || turnId.startsWith(NUDGE));
const STOPPED_HERE = 'Stopped here. Go on?';
const STOP = 'Stop';
const stalledRef = (taskId: string): string => `stalled:${taskId}`;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

let deliver: (wakeId: string) => void = () => {};
/** A failed turn Michi will carry on by itself (services/autoContinue.ts). */
let carriesOn: (nodeId: string) => boolean = () => false;
export function configureWorkWakes(ports: { carriesOn(nodeId: string): boolean }): void { carriesOn = ports.carriesOn; }

/** Wakes whose text is written: what is said from then on needs another. */
const sealed = new Set<string>();

// ---------------------------------------------------------------- what is new

export interface WorkView {
  task: WorkTaskDto;
  steps: WorkTaskDto[];
  parts: WorkTaskDto[];
  tree: WorkTaskDto[];
  decisions: DecisionDto[];
}

/** A task with its own conversation, as it stands apart from the turn running there. */
export function workView(owner: string, taskId: string): WorkView | null {
  const all = tasksOf(owner);
  const row = all.find(task => task.id === taskId && task.place === 'own');
  if (!row?.nodeId) return null;
  const decisions = decisionsOf(owner), nodeId = row.nodeId;
  const tree = taskDtos(owner, wholeTree(all, taskId), decisions, {
    activeTurns: workLiveFacts.activeTurns,
    busyNodes: owned => { const busy = new Set(workLiveFacts.busyNodes(owned)); busy.delete(nodeId); return busy; },
  });
  const inside = stepsOf(tree, taskId);
  return { task: tree.find(task => task.id === taskId)!, tree, decisions,
    steps: inside.filter(task => task.place === 'inline'), parts: inside.filter(task => task.place === 'own') };
}

interface TurnFact { turn_id: string; assistant_message_id: string; status: string; started_at: number; error: string | null }
/** Newest first. */
function turnsOf(nodeId: string, except: string | null): TurnFact[] {
  return getDb().prepare(`SELECT turn_id,assistant_message_id,status,started_at,error FROM turns WHERE node_id=? AND turn_id<>?
    ORDER BY started_at DESC,rowid DESC LIMIT 10`).all(nodeId, except ?? '') as unknown as TurnFact[];
}

export interface WorkNews {
  /** Not read, or read only by a turn that did not finish. */
  words: Array<{ task: WorkTask; word: WorkWord }>;
  answers: DecisionDto[];
  /** Parts, and the task it had to wait for. */
  closed: WorkTaskDto[];
  /** It is time to look again. */
  due: WorkTaskDto[];
  /** No turn ran here yet. */
  first: boolean;
  last: TurnFact | null;
}

/** What changed since the turn before `turnId` started (rule R9): a query, not a ledger. */
export function workNews(view: WorkView, turnId: string | null, now = Date.now()): WorkNews {
  const turns = turnsOf(view.task.nodeId!, turnId), last = turns[0] ?? null, since = last?.started_at ?? 0;
  const unfinished = new Set<string | null>([null, turnId]);
  for (const turn of turns) { if (turn.status === 'completed') break; unfinished.add(turn.turn_id); }
  const own = [view.task, ...view.steps], ids = new Set(own.map(task => task.id));
  return {
    words: own.flatMap(task => task.words.filter(word => unfinished.has(word.turnId)).map(word => ({ task, word }))).sort((a, b) => a.word.at - b.word.at),
    answers: view.decisions.filter(d => d.source === 'question' && d.taskId !== null && ids.has(d.taskId)
      && d.status === 'answered' && d.answeredBy === 'user' && d.answeredAt! > since),
    closed: view.tree.filter(task => task.closedAt !== null && task.closedAt > since
      && (task.id === view.task.afterId || view.parts.some(part => part.id === task.id))),
    due: own.filter(task => task.outcome === null && task.waitsFor !== null && task.checkAt !== null && task.checkAt <= now),
    first: last === null, last,
  };
}

/** The turn that wrote a task's result, for the trust its words carry. */
export function workedBy(task: WorkTask): TurnRef[] {
  const turn = task.nodeId ? turnsOf(task.nodeId, null)[0] : undefined;
  return turn ? [{ nodeId: task.nodeId!, turnId: turn.turn_id }] : [];
}
/** Nothing it had to wait for is still open. After one that failed, whoever opened it says whether it goes on. */
export function mayStart(task: WorkTask, all: readonly WorkTask[]): boolean {
  const before = task.afterId ? all.find(row => row.id === task.afterId) : undefined;
  return !before || before.outcome === 'done' || before.outcome === 'dropped';
}

// ---------------------------------------------------------------- owing one

/** Owes the task's conversation one turn, joined to one already owed. Null when it is closed. */
export function oweWork(owner: string, taskId: string, options: { nudge?: boolean; from?: TurnRef } = {}): string | null {
  return runInTransaction(() => {
    const all = tasksOf(owner);
    let task = all.find(row => row.id === taskId);
    while (task?.place === 'inline') task = all.find(row => row.id === task!.parentId);
    if (!task?.nodeId || task.outcome) return null;
    const owed = getDb().prepare(`SELECT id,not_before FROM wakes WHERE source_kind='bot' AND source_ref=? AND state='pending'
      AND NOT EXISTS(SELECT 1 FROM turns t WHERE t.turn_id=wakes.id) ORDER BY created_at,id`)
      .all(task.id) as unknown as Array<{ id: string; not_before: number | null }>;
    let id: string | undefined;
    for (const wake of owed) {
      if (sealed.has(wake.id)) continue;
      // A nudge gives way to a real reason, and one that waits out a failure to one that should start now.
      if (!options.nudge && (wake.id.startsWith(NUDGE) || (wake.not_before ?? 0) > Date.now())) settleWake(wake.id, 'withdrawn', 'replaced');
      else id ??= wake.id;
    }
    if (!id) {
      id = `${options.nudge ? NUDGE : WAKE}${randomUUID()}`;
      oweWake({ id, ownerUserId: owner, workspaceId: task.workspaceId, targetNodeId: task.nodeId, sourceKind: 'bot', sourceRef: task.id, callerTurnId: null });
    }
    if (options.from) {
      const bot = getDb().prepare('SELECT runtime_profile FROM bots WHERE id=?').get(task.botId) as { runtime_profile: string };
      carrySenderTrust(options.from.nodeId, options.from.turnId, { nodeId: task.nodeId, turnId: id }, (JSON.parse(bot.runtime_profile) as { runtimeId: string }).runtimeId);
    }
    const wakeId = id;
    runAfterCommit(() => deliver(wakeId), `work-wake:${wakeId}`);
    return wakeId;
  });
}

// ---------------------------------------------------------------- delivering one

const withdrawn = (detail: string): WakeVerdict => ({ state: 'withdrawn', detail });

function verdict(wake: WakeRecord): WakeVerdict | null {
  const view = wake.ownerUserId ? workView(wake.ownerUserId, wake.sourceRef) : null;
  if (!view) return withdrawn('task_gone');
  if (view.task.outcome) return withdrawn('task_closed');
  const news = workNews(view, wake.id);
  const unread = news.words.some(({ word }) => word.turnId === null || word.turnId === wake.id);
  if (view.task.state === 'stopped') return unread ? null : withdrawn('task_stopped');
  if (wake.id.startsWith(NUDGE)) return view.task.wait?.on === 'nobody' ? null : withdrawn('moving_again');
  // A turn that started meanwhile, such as one the person typed, read what this was for.
  const read = news.last !== null && news.last.started_at > wake.createdAt;
  return read && !unread && !news.answers.length && !news.closed.length && !news.due.length ? withdrawn('already_read') : null;
}

/** Written at the wake's place in the queue, in one transaction with the marks that these words were read. */
function compose(wake: WakeRecord): RenderedWake | WakeVerdict {
  return runInTransaction(() => {
    const no = verdict(wake);
    if (no) return no;
    sealed.add(wake.id);
    const owner = wake.ownerUserId!, view = workView(owner, wake.sourceRef)!, { task } = view, news = workNews(view, wake.id);
    for (const { id, words } of [task, ...view.steps]) {
      const unread = words.filter(word => word.turnId === null).map(word => word.id);
      if (unread.length) workTasks.read(owner, id, unread, wake.id);
    }
    const waited = news.due.map(row => row.waitsFor!);
    for (const row of news.due) workTasks.waitFor(owner, row.id, null);
    const stopped = task.state === 'stopped';
    const said = news.words.map(({ word }) => {
      const question = word.decisionId ? view.decisions.find(d => d.id === word.decisionId) : undefined;
      const text = locatedWorkWord(owner, word);
      return question ? `(under your question ${question.id}, “${question.question}”)\n${text}` : text;
    });
    const answered = news.answers.map(d => `${d.question} → ${d.answer}`);
    // A routine that failed asks before anything ran in its task: what is said there is about that.
    const openQuestion = view.decisions.some(d => d.taskId === task.id && d.status === 'open');
    const text = [
      ...said, ...news.answers.map(d => `The user answered ${d.id}, “${d.question}”: ${d.answer}`),
      `[Michi] ${stopped ? 'The user stopped this task. Put what they said into it with task_change, answer in a sentence, and end the turn. Do none of the work.'
        : news.first && !openQuestion ? 'Start this task.'
          : said.length ? 'This was said while the task is going on: call task_change first, then go on.'
            : answered.length ? 'Go on with this task.'
              : waited.length ? `You were waiting for ${waited.join(', ')}. Look again now; if it is still not there, say so with task_wait.`
                : wake.id.startsWith(NUDGE) ? 'This task is open and nobody is working on it. Go on with the next step, or say what it waits for with task_ask or task_wait, or end it with task_finish.'
                  : 'Go on with this task. If the user had stopped it, that is over: do not ask them whether to go on.'}`,
    ].join('\n\n');
    // What the person said or answered reads as theirs in the conversation; what its Bot passed on, as a message from there.
    const byUser = news.words.filter(({ word }) => word.by === 'user');
    // Also the files of a message its Bot opened this for or passed on: its own conversation cannot open them.
    const attachments = [...(news.first ? typedBehind(task.from, task.createdAt).flatMap(asked => asked.attachments) : []),
      ...news.words.flatMap(({ word }) => word.by === 'user' ? word.attachments ?? [] : typedBehind(word.from, word.at).flatMap(asked => asked.attachments))];
    const files = attachments.length ? { attachments } : {};
    const theirs = [...byUser.map(({ word }) => word.text), ...answered].join('\n\n');
    const sources = [...news.closed.flatMap(workedBy), ...(news.first ? openedBy(task) : [])];
    const beforeStart: RenderedWake['beforeStart'] = session => {
      for (const from of sources) carrySenderTrust(from.nodeId, from.turnId, { nodeId: task.nodeId!, turnId: wake.id }, session.runtimeId);
    };
    if (theirs) return { text, displayText: theirs, beforeStart, ...(attachments.length ? { userMetadata: files } : {}) };
    const passed = news.words.map(({ word }) => word.text).join('\n\n') || (news.first ? task.detail || task.title : '');
    return { text, displayText: passed, beforeStart, ...(passed || attachments.length ? { userMetadata: { ...(passed ? sentFrom(view) : {}), ...files } } : {}) };
  });
}

/** The turn that opened it: a task that waited its turn still starts from that turn's words. */
function openedBy(task: WorkTask): TurnRef[] {
  const turn = task.from ? getDb().prepare('SELECT turn_id AS turnId FROM turns WHERE assistant_message_id=? AND node_id=?')
    .get(task.from.messageId, task.from.nodeId) as { turnId: string } | undefined : undefined;
  return turn ? [{ nodeId: task.from!.nodeId, turnId: turn.turnId }] : [];
}

function sentFrom(view: WorkView): DurableMessageMetadata | undefined {
  const parent = view.tree.find(task => task.id === view.task.parentId);
  const from = getDb().prepare('SELECT n.id,n.title FROM nodes n WHERE n.id=COALESCE(?,(SELECT main_node_id FROM bots WHERE id=?))')
    .get(view.task.from?.nodeId ?? parent?.nodeId ?? null, view.task.botId) as { id: string; title: string | null } | undefined;
  return from ? { threadMessage: { fromNodeId: from.id, ...(from.title ? { fromTitle: from.title } : {}), hop: 1 } } : undefined;
}

export function createWorkWakeSource(schedule: (wakeId: string) => void): WakeSource {
  deliver = schedule;
  return {
    // Parked while Settings › Experimental › Bots is off; server.ts resumes them when it comes back on.
    kind: 'bot', enabled: () => botModeFeature.isEnabled(), withdrawOnCallerStop: false,
    stillWanted: verdict,
    async render(wake) {
      // An attempt that wrote its text and then failed is over: this one writes it again.
      sealed.delete(wake.id);
      return verdict(wake) ?? { text: '', prepareAtStart: () => compose(wake) };
    },
  };
}

// ---------------------------------------------------------------- rule R4

/** "Stopped here. Go on?", once: an open one is not asked again. */
function askToGoOn(owner: string, task: WorkTask, why: string): void {
  workDecisions.ask(owner, { botId: task.botId, nodeId: task.nodeId!, taskId: task.id, source: 'question', ref: stalledRef(task.id),
    question: STOPPED_HERE, why: clipCodePoints(oneLine(why), WORK_LIMITS.why) || null, options: [{ label: 'Go on' }, { label: STOP }], pick: 0 });
}
export const isStopAnswer = (decision: DecisionDto): boolean => decision.answer === STOP && !!decision.taskId && decision.ref === stalledRef(decision.taskId);

/** Its reply to another Bot's question is still out. */
const asksABot = (nodeId: string): boolean =>
  !!getDb().prepare("SELECT 1 FROM thread_message_wakes WHERE caller_node_id=? AND state IN ('pending','delivering') LIMIT 1").get(nodeId);

/**
 * An open task says who it waits for. One that waits for nobody is woken
 * once, and then asks its person. Safe to run at any time: it reads the rows.
 */
export function settleWork(owner: string, taskId: string): void {
  const view = workView(owner, taskId);
  if (!view || view.task.outcome || view.task.state === 'stopped') return;
  const { task } = view, nodeId = task.nodeId!;
  if (workLiveFacts.busyNodes(owner).has(nodeId) || hasPendingWake(nodeId) || asksABot(nodeId) || carriesOn(nodeId)) return;
  const news = workNews(view, null);
  if (news.words.some(({ word }) => word.turnId === null) || news.due.length) { oweWork(owner, taskId); return; }
  if (task.wait?.on !== 'nobody') return;
  if (news.first) { if (mayStart(task, view.tree)) oweWork(owner, taskId); return; }
  // A part that waits for nobody is settled itself; the whole goes on when it ends.
  if (view.parts.some(part => part.wait?.on === 'nobody') && !view.steps.some(step => step.outcome === null)) return;
  // A person's Stop is not something to ask about.
  if (news.last!.status === 'cancelled') return;
  if (!news.last!.turn_id.startsWith(NUDGE)) { oweWork(owner, taskId, { nudge: true }); return; }
  const reply = getAssistantMessage(nodeId, news.last!.assistant_message_id);
  askToGoOn(owner, task, news.last!.error ?? (reply ? storedFinalAnswerText(reply.content, reply.blocks ?? null, reply.tool_calls ?? null) : ''));
}

/** The safety net behind the events: a restart, a Run that ended without a wake, and what is due now. */
export function sweepWork(): void {
  if (!botModeFeature.isEnabled()) return;
  const owners = getDb().prepare('SELECT DISTINCT owner_user_id AS owner FROM tasks WHERE outcome IS NULL').all() as unknown as Array<{ owner: string }>;
  for (const { owner } of owners) for (const task of tasksOf(owner)) {
    if (task.place !== 'own' || task.outcome || task.haltedAt !== null) continue;
    try { settleWork(owner, task.id); }
    catch (error) { log.warn('chat', 'open task not settled', { taskId: task.id, error: String(error) }); }
  }
}

/** A turn that could not start: what it was to read is unread again, and its person is asked. */
export function watchFailedWakes(): () => void {
  return onWakeSettled((wake, outcome) => {
    if (wake.sourceKind !== 'bot') return;
    sealed.delete(wake.id);
    if (outcome.kind !== 'undeliverable' || !wake.ownerUserId) return;
    try {
      const owner = wake.ownerUserId, view = workView(owner, wake.sourceRef);
      if (!view || view.task.outcome) return;
      for (const task of [view.task, ...view.steps]) if (task.words.some(word => word.turnId === wake.id)) {
        updateTask(owner, task.id, { words: JSON.stringify(task.words.map(word => word.turnId === wake.id ? { ...word, turnId: null } : word)) });
      }
      askToGoOn(owner, view.task, outcome.detail);
    } catch (error) { log.warn('chat', 'task that could not start not asked about', { taskId: wake.sourceRef, error: String(error) }); }
  });
}
