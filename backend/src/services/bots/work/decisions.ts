import { randomUUID } from 'node:crypto';
import { DECISION_SOURCES, DECISION_STAKES, WORK_LIMITS } from 'michi-shared';
import { getDb, runAfterCommit, runInTransaction } from '../../db';
import { ownerMatchParams } from '../../agentOwner';
import { BotError } from '../contract';
import type { AskInput, DecisionService } from './contract';
import { botRow, decisionsOf, liveWorkspaceSql, publishWork, requireDecision, requireTask, text, timestamp } from './rows';

const answerHooks = new Set<Parameters<DecisionService['onAnswer']>[0]>();
const openHooks = new Set<Parameters<DecisionService['onOpen']>[0]>();

function nodeFor(owner: string, id: string): { workspace_id: string; bot_id: string | null } {
  const node = getDb().prepare(`SELECT n.workspace_id,n.bot_id FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    WHERE n.id=? AND ${liveWorkspaceSql} AND n.deleted_at IS NULL AND n.purged_at IS NULL`)
    .get(id, ...ownerMatchParams(owner)) as { workspace_id: string; bot_id: string | null } | undefined;
  if (!node) throw new BotError('not_found', `Conversation ${id} not found`);
  return node;
}
function validate(input: AskInput): void {
  text(input.question, 'question', WORK_LIMITS.question, true);
  if (input.why != null) text(input.why, 'why', WORK_LIMITS.why);
  if (input.act != null) text(input.act, 'act', WORK_LIMITS.optionLabel);
  if (!DECISION_SOURCES.includes(input.source) || !DECISION_STAKES.includes(input.stakes ?? 'none')) throw new BotError('invalid', 'Invalid source or stakes');
  const options = input.options ?? [];
  if (options.length > WORK_LIMITS.options) throw new BotError('invalid', `At most ${WORK_LIMITS.options} options`);
  for (const option of options) {
    text(option.label, 'option label', WORK_LIMITS.optionLabel, true);
    if ((option.facts?.length ?? 0) > WORK_LIMITS.optionFacts) throw new BotError('invalid', `At most ${WORK_LIMITS.optionFacts} option facts`);
    for (const fact of option.facts ?? []) text(fact, 'option fact', WORK_LIMITS.optionFact, true);
  }
  if (input.pick != null && (!Number.isInteger(input.pick) || !options[input.pick])) throw new BotError('invalid', 'pick must name an option');
  timestamp(input.dueAt, 'dueAt');
}

export const workDecisions: DecisionService = {
  ask(owner, input) {
    return runInTransaction(() => {
      botRow(owner, input.botId);
      const node = nodeFor(owner, input.nodeId);
      if (node.bot_id !== input.botId) throw new BotError('invalid', 'Conversation belongs to another Bot');
      if (input.taskId) {
        const task = requireTask(owner, input.taskId);
        if (task.botId !== input.botId || task.workspaceId !== node.workspace_id) throw new BotError('invalid', `Task ${task.id} belongs to another Bot or workspace`);
        if (task.outcome) throw new BotError('conflict', `Reopen task ${task.title} before asking`);
        const ancestor = getDb().prepare(`WITH RECURSIVE ancestors(id,parent_node_id) AS (
          SELECT id,parent_node_id FROM nodes WHERE id=? UNION SELECT n.id,n.parent_node_id FROM nodes n JOIN ancestors a ON n.id=a.parent_node_id
        ) SELECT 1 FROM ancestors WHERE id=?`).get(input.nodeId, task.nodeId);
        if (!ancestor) throw new BotError('invalid', `Conversation is not in task ${task.id}`);
      }
      if (input.ref != null) {
        const prior = decisionsOf(owner).find(d => d.status === 'open' && d.source === input.source && d.ref === input.ref);
        if (prior) return prior;
      }
      validate(input);
      const id = `d-${randomUUID().slice(0, 8)}`;
      getDb().prepare(`INSERT INTO decisions(id,owner_user_id,workspace_id,bot_id,node_id,task_id,source,ref,question,why,options,pick,act,stakes,asked_at,due_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, owner, node.workspace_id, input.botId, input.nodeId, input.taskId,
        input.source, input.ref ?? null, input.question, input.why ?? null, JSON.stringify(input.options ?? []), input.pick ?? null,
        input.act ?? null, input.stakes ?? 'none', Date.now(), input.dueAt ?? null);
      const decision = requireDecision(owner, id);
      runAfterCommit(() => { for (const hook of openHooks) hook(owner, decision); }, `work-asked:${id}`);
      publishWork(owner);
      return decision;
    });
  },
  explain(owner, id, why) {
    runInTransaction(() => {
      const decision = requireDecision(owner, id);
      if (decision.status !== 'open') throw new BotError('conflict', `Decision ${id} is ${decision.status}`);
      text(why, 'why', WORK_LIMITS.why);
      if (why === decision.why) return;
      getDb().prepare('UPDATE decisions SET why=? WHERE owner_user_id=? AND id=?').run(why, owner, id);
      publishWork(owner);
    });
  },
  take(owner, input) {
    return runInTransaction(() => {
      if ((input.stakes ?? 'none') !== 'none') throw new BotError('forbidden', 'Only the person can decide when this pays, sends, deletes or publishes');
      const decision = this.ask(owner, input);
      return this.answer(owner, decision.id, { option: input.pick, by: 'bot' });
    });
  },
  get(owner, id) { return decisionsOf(owner).find(row => row.id === id) ?? null; },
  open(owner) { return decisionsOf(owner).filter(row => row.status === 'open'); },
  answer(owner, id, input) {
    return runInTransaction(() => {
      const decision = requireDecision(owner, id);
      if (input.by !== 'user' && input.by !== 'bot') throw new BotError('invalid', 'Invalid answer author');
      if (input.by === 'bot' && decision.stakes !== 'none') throw new BotError('forbidden', 'This decision needs the person to answer');
      if (input.option !== undefined && (!Number.isInteger(input.option) || !decision.options[input.option])) throw new BotError('invalid', 'option must name an option');
      const answer = input.option !== undefined ? decision.options[input.option].label : text(input.text!, 'answer', WORK_LIMITS.detail, true);
      if (decision.status === 'answered' && decision.answer === answer && (decision.answeredBy === input.by || decision.answeredBy === 'user')) return decision;
      const changed = decision.status === 'answered' && decision.answeredBy === 'bot' && input.by === 'user';
      if (decision.status !== 'open' && !changed) throw new BotError('conflict', `Decision ${id} is ${decision.status}`);
      getDb().prepare(`UPDATE decisions SET status='answered',answer=?,answered_by=?,answered_at=?,seen_at=NULL,pick=? WHERE owner_user_id=? AND id=?`)
        .run(answer, input.by, Date.now(), input.option ?? decision.pick, owner, id);
      const result = requireDecision(owner, id);
      for (const hook of answerHooks) hook(owner, result, { changed, heard: input.heard === true });
      publishWork(owner);
      return result;
    });
  },
  withdraw(owner, ids) {
    runInTransaction(() => {
      const rows = ids.map(id => requireDecision(owner, id));
      for (const row of rows) if (row.status === 'open') {
        getDb().prepare("UPDATE decisions SET status='withdrawn' WHERE owner_user_id=? AND id=?").run(owner, row.id);
        publishWork(owner);
      }
    });
  },
  expire(owner, nodeId) {
    runInTransaction(() => {
      nodeFor(owner, nodeId);
      const result = getDb().prepare(`UPDATE decisions SET status='expired' WHERE owner_user_id=? AND node_id=? AND status='open' AND source IN ('card','approval')`).run(owner, nodeId);
      if (result.changes) publishWork(owner);
    });
  },
  settled(owner, source, ref, answer) {
    runInTransaction(() => {
      const row = decisionsOf(owner).find(d => d.status === 'open' && d.source === source && d.ref === ref);
      if (!row) return;
      text(answer, 'answer', WORK_LIMITS.detail, true);
      getDb().prepare("UPDATE decisions SET status='answered',answer=?,answered_by='user',answered_at=? WHERE owner_user_id=? AND id=?")
        .run(answer, Date.now(), owner, row.id);
      publishWork(owner);
    });
  },
  onAnswer(hook) { answerHooks.add(hook); return () => { answerHooks.delete(hook); }; },
  onOpen(hook) { openHooks.add(hook); return () => { openHooks.delete(hook); }; },
};
