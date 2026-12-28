import { WORK_LIMITS, clipCodePoints, onlyAsks } from 'michi-shared';
import { configureBotTurns, type BotTurnPort } from '../../../agents/botTurnPort';
import { chatHub } from '../../../agents/chatHub';
import type { TurnFinalizedEvent } from '../../../agents/chatHubTypes';
import { getDb, runInTransaction } from '../../db';
import { log } from '../../logger';
import { runningWorkIndex } from '../../runningWork/runningWorkService';
import { getTurnTrust } from '../../turnTrust';
import { botModeFeature } from '../featureGate';
import { nodeWork } from './caller';
import { workDecisions } from './decisions';
import { isTyped } from './asked';
import { workHeader } from './header';
import { actionApproved, answerLiveRequest, approvedActionEvent, forgetTurnRequests, workRequestEvent } from './interactions';
import { botRoutines } from './routines';
import { publishWork, tasksOf } from './rows';
import { SAID_HERE } from './speech';
import { workTasks } from './tasks';
import { configureWorkWakes, isStopAnswer, isWorkWakeTurn, mayStart, oweWork, settleWork, sweepWork, watchFailedWakes } from './wakes';

export { actionApproved };

const SWEEP_MS = 60_000;
const hasTurn = (turnId: string): boolean => !!getDb().prepare('SELECT 1 FROM turns WHERE turn_id=?').get(turnId);

/** Typed into the task's own conversation: it is something said to the task, read by the turn it starts or joins. */
function typedInto(owner: string, taskId: string, turnId: string, text: string): void {
  if (!text.trim()) return;
  const { wordId } = workTasks.hear(owner, taskId, { text: clipCodePoints(text, WORK_LIMITS.detail), by: 'user' });
  workTasks.read(owner, taskId, [wordId], turnId);
}

const port: BotTurnPort = {
  begin(snapshot, begin) {
    const caller = nodeWork(snapshot.nodeId);
    if (caller?.role !== 'task') return false;
    runInTransaction(() => {
      // Replaying an accepted message says nothing twice.
      const known = hasTurn(snapshot.turnId);
      begin();
      if (known) return;
      const { userMessage } = snapshot, metadata = userMessage?.metadata;
      if (userMessage && !isWorkWakeTurn(snapshot.turnId) && isTyped(metadata)) typedInto(caller.ownerUserId, caller.taskId!, snapshot.turnId, userMessage.content);
      // Another Bot's reply is what a task that asked it waited for.
      else if (metadata?.threadMessage && workTasks.get(caller.ownerUserId, caller.taskId!)?.waitsFor) workTasks.waitFor(caller.ownerUserId, caller.taskId!, null);
      publishWork(caller.ownerUserId);
    });
    return true;
  },
  event(turn, event) {
    approvedActionEvent(turn.nodeId, event);
    if (event.event === 'steer_accepted') {
      if (event.data.queueId?.startsWith(SAID_HERE)) return;
      const caller = nodeWork(turn.nodeId);
      if (caller?.role === 'task') typedInto(caller.ownerUserId, caller.taskId!, turn.turnId, event.data.text);
      return;
    }
    workRequestEvent(turn, event);
  },
  context: turn => workHeader(turn),
};

function turnEnded(turn: Pick<TurnFinalizedEvent, 'nodeId' | 'turnId' | 'assistantText'>): void {
  forgetTurnRequests(turn.nodeId, turn.turnId);
  const caller = nodeWork(turn.nodeId);
  if (!caller || caller.role === 'branch') return;
  const { ownerUserId: owner, nodeId, taskId } = caller;
  // A newer turn's questions are its own.
  const running = chatHub.activeTurnIdForNode(nodeId);
  if (!running || running === turn.turnId) workDecisions.expire(owner, nodeId);
  if (caller.role !== 'task' || !taskId) { publishWork(owner); return; }
  // Asked how it goes, and answered in the conversation instead of with task_change: the page shows that answer.
  const asked = workTasks.get(owner, taskId)?.words.filter(word => word.turnId === turn.turnId).at(-1);
  if (asked && !asked.reply && onlyAsks(asked.text) && turn.assistantText.trim()) {
    workTasks.reply(owner, taskId, turn.turnId, clipCodePoints(turn.assistantText.trim(), WORK_LIMITS.result));
  }
  // Busy until its cleanup is done; only then can it be said who the task waits for.
  void chatHub.whenFree(nodeId).then(state => {
    if (state !== 'free') return;
    settleWork(owner, taskId);
    publishWork(owner);
  }).catch(error => log.warn('chat', 'task not settled after its turn', { taskId, error: String(error) }));
}

/** A command, a subagent or a Run that ends on its own changes a task's state without a write. */
function watchRunningWork(owner: string): () => void {
  let running = new Set<string>();
  return runningWorkIndex.subscribe(owner, frame => {
    if (frame.type === 'snapshot') { running = new Set(frame.entries.map(entry => entry.nodeId)); return; }
    const nodeId = frame.type === 'upsert' ? frame.entry.nodeId : frame.nodeId, was = running.has(nodeId), is = frame.type === 'upsert';
    if (was === is) return;
    if (is) running.add(nodeId); else running.delete(nodeId);
    const task = tasksOf(owner).find(row => row.place === 'own' && row.nodeId === nodeId && !row.outcome);
    if (!task) return;
    publishWork(owner);
    if (!is) void chatHub.whenFree(nodeId).then(state => { if (state === 'free') settleWork(owner, task.id); })
      .catch(error => log.warn('chat', 'task not settled after its background work', { taskId: task.id, error: String(error) }));
  });
}

/** What follows from a write to the store, whoever made it. */
function followStore(): Array<() => void> {
  return [
    workDecisions.onAnswer((owner, decision, { heard }) => {
      if (decision.answeredBy !== 'user') return;
      if (decision.source !== 'question') { answerLiveRequest(owner, decision); return; }
      // A routine's own cause is routines.ts's to settle; words its turn already read owe nothing.
      if (!decision.taskId || heard || decision.ref?.startsWith('routine:')) return;
      if (isStopAnswer(decision)) { workTasks.close(owner, decision.taskId, { outcome: 'dropped', by: 'user' }); return; }
      const task = workTasks.get(owner, decision.taskId);
      if (task && task.state !== 'stopped') oweWork(owner, task.id);
    }),
    workTasks.onClosed((owner, task) => {
      const all = tasksOf(owner), parent = all.find(row => row.id === task.parentId);
      if (task.place === 'own' && parent && !parent.outcome && !halted(owner, parent.id)) oweWork(owner, parent.id);
      for (const next of all) if (next.afterId === task.id && next.place === 'own' && !next.outcome && mayStart(next, all) && !halted(owner, next.id)) oweWork(owner, next.id);
    }),
    workTasks.onHalt((owner, nodeId) => {
      const turnId = chatHub.activeTurnIdForNode(nodeId);
      if (turnId) chatHub.cancel(nodeId, turnId);
    }),
    workTasks.onResume((owner, ids) => {
      const all = tasksOf(owner);
      for (const id of ids) {
        const task = all.find(row => row.id === id);
        if (task?.place === 'own' && !task.outcome && mayStart(task, all)) oweWork(owner, id);
      }
    }),
  ];
}
const halted = (owner: string, taskId: string): boolean => workTasks.get(owner, taskId)?.state === 'stopped';

/** What a turn that died with the last process asked can no longer be answered. */
function expireLeftovers(): void {
  const rows = getDb().prepare(`SELECT DISTINCT d.owner_user_id AS owner,d.node_id AS nodeId FROM decisions d WHERE d.status='open' AND d.source IN ('card','approval')
    AND NOT EXISTS(SELECT 1 FROM turns t WHERE t.node_id=d.node_id AND t.status='active')`).all() as unknown as Array<{ owner: string; nodeId: string }>;
  for (const row of rows) {
    try { workDecisions.expire(row.owner, row.nodeId); }
    catch (error) { log.warn('chat', 'old request not expired', { nodeId: row.nodeId, error: String(error) }); }
  }
}

/** Joins the Bots' work to the chat hub, once at boot. Returns what undoes it. */
export function installWorkTurns(options: { carriesOn: (nodeId: string) => boolean; sweepMs?: number }): { boot(): void; close(): void } {
  configureWorkWakes({ carriesOn: options.carriesOn });
  configureBotTurns(port);
  botRoutines.postNewsWith(async ({ owner, mainNodeId, turnId, text, from }) => {
    await chatHub.postSelfMessage({ chatId: mainNodeId, nodeId: mainNodeId, turnId, text, ownerUserId: owner,
      ...(getTurnTrust(from).untrusted ? { untrusted: { tool: 'routine', detail: `thread:${from.nodeId}` } } : {}) });
  });
  const watched = new Map<string, () => void>();
  const watchOwners = () => {
    for (const { owner } of getDb().prepare('SELECT DISTINCT owner_user_id AS owner FROM tasks WHERE outcome IS NULL').all() as unknown as Array<{ owner: string }>) {
      if (!watched.has(owner)) watched.set(owner, watchRunningWork(owner));
    }
  };
  const undo = [...followStore(), watchFailedWakes(), chatHub.onTurnFinalized(turnEnded)];
  const sweep = () => {
    if (!botModeFeature.isEnabled()) return;
    try { watchOwners(); sweepWork(); } catch (error) { log.warn('chat', 'open tasks not swept', { error: String(error) }); }
  };
  const timer = setInterval(sweep, options.sweepMs ?? SWEEP_MS);
  timer.unref?.();
  return {
    boot() { expireLeftovers(); sweep(); },
    close() { clearInterval(timer); configureBotTurns(null); for (const stop of [...undo, ...watched.values()]) stop(); },
  };
}
