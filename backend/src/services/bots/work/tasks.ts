import { randomUUID } from 'node:crypto';
import { WORK_LIMITS, nodePermissionForTier, onlyAsks, type WorkTask, type WorkTaskDto } from 'michi-shared';
import { getDb, runAfterCommit, runInTransaction } from '../../db';
import { getWorkspace } from '../../dbRepository';
import { ownerMatchParams } from '../../agentOwner';
import { ensureDurableGraphNode } from '../../graphCommands';
import { BotError } from '../contract';
import { followBotSettings } from '../registry/settings';
import type { WorkTaskService } from './contract';
import { workDecisions } from './decisions';
import { taskDtos } from './snapshot';
import { botRow, decisionsOf, liveWorkspaceSql, publishWork, requireTask, subtree, tasksOf, text, timestamp, updateTask, wholeTree } from './rows';

const haltHooks = new Set<Parameters<WorkTaskService['onHalt']>[0]>();
const closedHooks = new Set<Parameters<WorkTaskService['onClosed']>[0]>();
const resumeHooks = new Set<Parameters<WorkTaskService['onResume']>[0]>();
/** Short: a model copies it into its next call. */
const newId = (letter: 'w' | 's') => `${letter}-${randomUUID().slice(0, 8)}`;
const outcomes = ['done', 'failed', 'dropped'];

function tree(owner: string, id: string): WorkTaskDto[] {
  const all = tasksOf(owner); requireTask(owner, id, all);
  return taskDtos(owner, wholeTree(all, id));
}
function dto(owner: string, id: string): WorkTaskDto { return tree(owner, id).find(task => task.id === id)!; }
function openTask(task: WorkTask): void {
  if (task.outcome) throw new BotError('conflict', `Reopen task "${task.title}" (${task.id}) first`);
}
function stepOf(owner: string, taskId: string, id: string, all = tasksOf(owner)): WorkTask {
  requireTask(owner, taskId, all);
  const step = all.find(task => task.id === id && task.parentId === taskId && task.place === 'inline');
  if (!step) throw new BotError('invalid', `Step ${id} is not an inline step of task ${taskId}`);
  return step;
}
function clearWait(owner: string, id: string): void { updateTask(owner, id, { waits_for: null, check_at: null }); }
function reopenRow(owner: string, task: WorkTask): void {
  updateTask(owner, task.id, { outcome: null, closed_at: null, result: null, seen_at: null,
    did: JSON.stringify(task.result ? [...task.did, task.result] : task.did) });
}
function stopAfterCommit(owner: string, tasks: WorkTask[]): void {
  for (const nodeId of new Set(tasks.map(task => task.nodeId).filter((id): id is string => !!id))) {
    runAfterCommit(() => { for (const hook of haltHooks) hook(owner, nodeId); }, `work-halt:${owner}:${nodeId}`);
  }
}
function closedAfterCommit(owner: string, task: WorkTaskDto): void {
  // It kept the model and permissions it began with; spoken to again, it runs on its Bot's own.
  if (task.place === 'own') followBotSettings(task.nodeId, task.botId);
  runAfterCommit(() => { for (const hook of closedHooks) hook(owner, task); }, `work-closed:${owner}:${task.id}`);
}
function appendSteps(owner: string, task: WorkTask, titles: readonly string[], afterStep?: string): void {
  if (titles.length === 0) return;
  const siblings = tasksOf(owner).filter(row => row.parentId === task.id).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
  if (siblings.length + titles.length > WORK_LIMITS.steps) throw new BotError('invalid', `Task may have at most ${WORK_LIMITS.steps} steps`);
  for (const title of titles) text(title, 'step title', WORK_LIMITS.title, true);
  let at = siblings.length;
  if (afterStep !== undefined) {
    at = siblings.findIndex(row => row.id === afterStep);
    if (at === -1) throw new BotError('invalid', `Step ${afterStep} is not in task ${task.id}`);
    at++;
  }
  for (const row of siblings.slice(at)) updateTask(owner, row.id, { position: row.position + titles.length });
  const position = at ? siblings[at - 1].position + 1 : 0;
  titles.forEach((title, i) => {
    getDb().prepare(`INSERT INTO tasks(id,owner_user_id,workspace_id,bot_id,parent_id,position,title,place,node_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'inline',?,?,?)`).run(newId('s'), owner, task.workspaceId, task.botId, task.id, position + i,
      title, task.nodeId, Date.now(), Date.now());
  });
}

export const workTasks: WorkTaskService = {
  async open(owner, input) {
    return runInTransaction(() => {
      const bot = botRow(owner, input.botId);
      text(input.operationId, 'operationId', 500, true);
      const previous = getDb().prepare('SELECT id,bot_id FROM tasks WHERE owner_user_id=? AND operation_id=?')
        .get(owner, input.operationId) as { id: string; bot_id: string } | undefined;
      if (previous) {
        if (previous.bot_id !== input.botId) throw new BotError('conflict', 'operationId already belongs to another Bot');
        return dto(owner, previous.id);
      }
      text(input.title, 'title', WORK_LIMITS.title, true); text(input.detail, 'detail', WORK_LIMITS.detail);
      const all = tasksOf(owner), parent = input.parentId ? requireTask(owner, input.parentId, all) : null;
      if (parent) openTask(parent);
      if (input.afterId) {
        requireTask(owner, input.afterId, all);
        if (!parent || !wholeTree(all, parent.id).some(t => t.id === input.afterId)) throw new BotError('invalid', `Only parts of one task can follow each other: tell task ${input.afterId} what comes next and which Bot does it`);
        for (let ancestor: WorkTask | undefined = parent; ancestor; ancestor = all.find(t => t.id === ancestor!.parentId)) {
          if (ancestor.id === input.afterId) throw new BotError('invalid', `Task cannot wait for its own ancestor ${input.afterId}`);
        }
      }
      const scoped = [...new Set((JSON.parse(bot.scope) as Array<{ workspaceId: string | null }>).map(scope => scope.workspaceId).filter((id): id is string => !!id))];
      const workspaceId = input.workspaceId ?? parent?.workspaceId ?? (scoped.length === 1 ? scoped[0] : bot.default_workspace_id);
      if (!workspaceId) throw new BotError('not_found', 'Bot has no home workspace');
      if (!getDb().prepare(`SELECT 1 FROM workspaces w WHERE w.id=? AND ${liveWorkspaceSql}`).get(workspaceId, ...ownerMatchParams(owner))) {
        throw new BotError('not_found', `Live workspace ${workspaceId} not found`);
      }
      if (parent && all.filter(t => t.parentId === parent.id).length >= WORK_LIMITS.steps) throw new BotError('invalid', `Task may have at most ${WORK_LIMITS.steps} parts`);
      if (input.routineId && !getDb().prepare('SELECT 1 FROM scheduled_jobs WHERE id=? AND owner_user_id=?').get(input.routineId, owner)) {
        throw new BotError('not_found', `Routine ${input.routineId} not found`);
      }
      const ws = getWorkspace(workspaceId)!;
      const now = Date.now(), id = newId('w'), nodeId = `n-${randomUUID()}`;
      const parentNode = parent?.workspaceId === workspaceId && parent.nodeId
        ? getDb().prepare('SELECT id,tree_id FROM nodes WHERE id=? AND deleted_at IS NULL AND purged_at IS NULL').get(parent.nodeId) as { id: string; tree_id: string | null } | undefined
        : undefined;
      const parentNodeId = parentNode?.tree_id ? parentNode.id : null;
      const treeId = parentNode?.tree_id ?? `t-${randomUUID()}`;
      ensureDurableGraphNode({
        workspace: { id: ws.id, name: ws.name, cwd: ws.cwd, createdAt: ws.created_at, activeTreeId: ws.active_tree_id },
        ...(parentNodeId ? {} : { tree: { id: treeId, rootNodeId: nodeId, name: null, lastActiveAt: now, createdAt: now } }),
        node: { id: nodeId, treeId, parentNodeId, kind: 'chat', title: input.title, createdAt: now },
        edges: parentNodeId ? [{ id: `e-${randomUUID()}`, sourceNodeId: parentNodeId, targetNodeId: nodeId, kind: 'branch', createdAt: now }] : [],
        ownerUserId: owner,
      }, { botId: bot.id });
      const profile = JSON.parse(bot.runtime_profile), permission = nodePermissionForTier(bot.permission_tier);
      getDb().prepare(`UPDATE nodes SET bot_id=?,runtime_id=?,provider_id=?,model_id=?,reasoning=?,permission_mode=?,permission_approve_for_me=? WHERE id=? AND workspace_id=?`)
        .run(bot.id, profile.runtimeId, profile.providerId ?? null, profile.modelId, profile.reasoning ?? null, permission.mode, permission.approveForMe ? 1 : 0, nodeId, workspaceId);
      // The caller's own turn, in any Bot's conversation of this owner: work can be handed to another Bot.
      const from = input.from ? getDb().prepare(`SELECT t.assistant_message_id FROM turns t JOIN nodes n ON n.id=t.node_id
        JOIN bots b ON b.id=n.bot_id AND b.owner_user_id=? JOIN workspaces w ON w.id=n.workspace_id WHERE t.turn_id=? AND n.id=?
        AND n.deleted_at IS NULL AND n.purged_at IS NULL AND ${liveWorkspaceSql}`)
        .get(owner, input.from.turnId, input.from.nodeId, ...ownerMatchParams(owner)) as { assistant_message_id: string } | undefined : undefined;
      const position = parent ? Math.max(-1, ...all.filter(t => t.parentId === parent.id).map(t => t.position)) + 1 : 0;
      getDb().prepare(`INSERT INTO tasks(id,owner_user_id,workspace_id,bot_id,parent_id,after_id,position,title,detail,place,node_id,routine_id,from_node_id,from_message_id,operation_id,halted_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,'own',?,?,?,?,?,?,?,?)`).run(id, owner, workspaceId, bot.id, parent?.id ?? null, input.afterId ?? null,
        position, input.title, input.detail, nodeId, input.routineId ?? null, from?.assistant_message_id ? input.from!.nodeId : null,
        from?.assistant_message_id ?? null, input.operationId, parent?.haltedAt ?? null, now, now);
      publishWork(owner);
      return dto(owner, id);
    });
  },
  get(owner, id) { return tasksOf(owner).some(t => t.id === id) ? dto(owner, id) : null; },
  byNode(owner, nodeId) {
    const ancestors = getDb().prepare(`WITH RECURSIVE chain(id,parent_node_id,workspace_id,depth) AS (
      SELECT n.id,n.parent_node_id,n.workspace_id,0 FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
        WHERE n.id=? AND ${liveWorkspaceSql} AND n.deleted_at IS NULL AND n.purged_at IS NULL
      UNION ALL SELECT n.id,n.parent_node_id,n.workspace_id,c.depth+1 FROM nodes n JOIN chain c ON n.id=c.parent_node_id AND n.workspace_id=c.workspace_id
        WHERE n.deleted_at IS NULL AND n.purged_at IS NULL AND c.depth<100
    ) SELECT id FROM chain ORDER BY depth`).all(nodeId, ...ownerMatchParams(owner)) as Array<{ id: string }>;
    const all = tasksOf(owner);
    for (const node of ancestors) {
      const task = all.find(t => t.place === 'own' && t.nodeId === node.id);
      if (task) return taskDtos(owner, wholeTree(all, task.id)).find(t => t.id === task.id)!;
    }
    return null;
  },
  tree,
  openOf(owner, botId) {
    botRow(owner, botId);
    const all = tasksOf(owner);
    return taskDtos(owner, all).filter(t => t.botId === botId && t.parentId === null && !t.outcome).sort((a, b) => a.createdAt - b.createdAt);
  },
  closedOf(owner, botId, limit) {
    botRow(owner, botId);
    return taskDtos(owner, tasksOf(owner)).filter(t => t.botId === botId && t.parentId === null && t.closedAt !== null)
      .sort((a, b) => b.closedAt! - a.closedAt! || a.id.localeCompare(b.id)).slice(0, limit);
  },
  addSteps(owner, taskId, titles) {
    return runInTransaction(() => {
      const task = requireTask(owner, taskId); openTask(task);
      appendSteps(owner, task, titles);
      if (titles.length) publishWork(owner);
      return tree(owner, taskId).filter(t => t.parentId === taskId && t.place === 'inline').sort((a, b) => a.position - b.position);
    });
  },
  step(owner, taskId, stepId, write, turnId) {
    return runInTransaction(() => {
      const all = tasksOf(owner), task = requireTask(owner, taskId, all), step = stepOf(owner, taskId, stepId, all);
      openTask(task);
      if (write.state !== 'working' && !outcomes.includes(write.state)) throw new BotError('invalid', 'Invalid step state');
      if (write.result !== undefined) text(write.result, 'result', WORK_LIMITS.result);
      if (write.state === 'done') text(write.result!, 'result', WORK_LIMITS.result, true);
      if (write.did !== undefined) {
        if (write.did.length > WORK_LIMITS.did) throw new BotError('invalid', `At most ${WORK_LIMITS.did} did lines`);
        for (const line of write.did) text(line, 'did', WORK_LIMITS.didLine, true);
      }
      if (write.state === 'working') {
        if (!turnId) throw new BotError('invalid', 'A working step needs the running turn id');
        if (task.haltedAt !== null) throw new BotError('conflict', 'The person stopped this task: change its plan if they asked to, and do not work on it');
        let at: WorkTask | undefined = step;
        while (at) {
          const before = all.find(t => t.id === at!.afterId);
          if (before && !before.outcome) throw new BotError('conflict', `Finish "${before.title}" (${before.id}) before starting "${step.title}"`);
          at = all.find(t => t.id === at!.parentId);
        }
        getDb().prepare('UPDATE tasks SET turn_id=NULL,updated_at=? WHERE owner_user_id=? AND parent_id=? AND turn_id IS NOT NULL').run(Date.now(), owner, taskId);
        clearWait(owner, taskId);
      }
      const did = write.did ?? (write.state === 'working' && step.outcome && step.result ? [...step.did, step.result] : step.did);
      updateTask(owner, stepId, { turn_id: write.state === 'working' ? turnId : null,
        outcome: write.state === 'working' ? null : write.state, closed_at: write.state === 'working' ? null : Date.now(),
        result: write.result ?? null, did: JSON.stringify(did), seen_at: null, waits_for: null, check_at: null });
      publishWork(owner);
      const result = dto(owner, stepId);
      if (write.state !== 'working' && !step.outcome) closedAfterCommit(owner, result);
      return result;
    });
  },
  change(owner, taskId, change, turnId) {
    return runInTransaction(() => {
      const all = tasksOf(owner), task = requireTask(owner, taskId, all); openTask(task);
      if (change.title !== undefined) {
        text(change.title, 'title', WORK_LIMITS.title, true);
        updateTask(owner, taskId, { title: change.title });
        // Its conversation was named after it, and keeps a name the person gave it.
        getDb().prepare('UPDATE nodes SET title=? WHERE id=? AND title=?').run(change.title, task.nodeId, task.title);
      }
      if (change.detail !== undefined) {
        text(change.detail, 'detail', WORK_LIMITS.detail);
        if (change.detail !== task.detail) updateTask(owner, taskId, { detail: change.detail, detail_was: task.detailWas ?? task.detail });
      }
      const named = new Set<string>();
      for (const edit of [...(change.redo ?? []), ...(change.drop ?? [])]) {
        stepOf(owner, taskId, edit.id, all);
        if (named.has(edit.id)) throw new BotError('invalid', `Step ${edit.id} is named twice`);
        named.add(edit.id); text(edit.because, 'because', WORK_LIMITS.why, true);
      }
      for (const edit of change.redo ?? []) {
        if (edit.title !== undefined) text(edit.title, 'title', WORK_LIMITS.title, true);
        const step = stepOf(owner, taskId, edit.id, all);
        // A step nobody has begun is not done "again": it only takes the new title.
        const begun = step.outcome !== null || step.turnId !== null || step.did.length > 0;
        updateTask(owner, edit.id, { title: edit.title ?? step.title, outcome: null, closed_at: null, turn_id: null,
          result: null, why: begun ? edit.because : step.why, seen_at: null, waits_for: null, check_at: null });
      }
      for (const edit of change.drop ?? []) {
        updateTask(owner, edit.id, { outcome: 'dropped', closed_at: Date.now(), turn_id: null, why: edit.because, waits_for: null, check_at: null, seen_at: null });
      }
      for (const add of change.add ?? []) appendSteps(owner, task, [add.title], add.afterStep);
      const ids = new Set(subtree(all, taskId).map(t => t.id)), questions = decisionsOf(owner);
      for (const id of [...(change.withdraw ?? []), ...(change.answers ? [change.answers.decisionId] : [])]) {
        const decision = questions.find(d => d.id === id);
        if (!decision?.taskId || !ids.has(decision.taskId)) throw new BotError('invalid', `Decision ${id} is not in task ${taskId}`);
        // A live request is answered by the person where it is asked, never by the turn that waits on it.
        if (decision.source !== 'question') throw new BotError('forbidden', `Decision ${id} is not a question of yours`);
      }
      // R5: its Bot may say which words were the answer, never answer for the person.
      if (change.answers && questions.find(d => d.id === change.answers!.decisionId)!.stakes !== 'none'
        && !task.words.some(word => word.by === 'user' && word.turnId !== null && word.turnId === turnId)) {
        throw new BotError('forbidden', 'Only the person can answer this one; nothing they said in this turn answers it');
      }
      if (change.answers) workDecisions.answer(owner, change.answers.decisionId, { text: change.answers.answer, option: change.answers.option, by: 'user', heard: true });
      workDecisions.withdraw(owner, change.withdraw ?? []);
      if (change.reply?.trim() && turnId) this.reply(owner, taskId, turnId, change.reply);
      publishWork(owner);
      const result = tree(owner, taskId);
      for (const edit of change.drop ?? []) if (!all.find(t => t.id === edit.id)!.outcome) closedAfterCommit(owner, result.find(t => t.id === edit.id)!);
      return result;
    });
  },
  close(owner, taskId, input) {
    return runInTransaction(() => {
      const all = tasksOf(owner), task = requireTask(owner, taskId, all);
      if (!outcomes.includes(input.outcome) || !['user', 'bot'].includes(input.by)) throw new BotError('invalid', 'Invalid outcome or author');
      if (input.result !== undefined) text(input.result, 'result', WORK_LIMITS.result);
      if (input.answer !== undefined) text(input.answer, 'answer', WORK_LIMITS.answer);
      if (task.outcome) return dto(owner, taskId);
      const inside = subtree(all, taskId), ids = new Set(inside.map(t => t.id));
      const questions = decisionsOf(owner).filter(d => d.taskId && ids.has(d.taskId) && d.status === 'open');
      if (input.by === 'bot') {
        const unread = inside.flatMap(t => t.words).find(word => word.turnId === null);
        if (unread) throw new BotError('conflict', `Read word ${unread.id}: "${unread.text}" before closing`);
        if (questions.length) throw new BotError('conflict', `Answer or withdraw "${questions[0].question}" (${questions[0].id}) before closing`);
        const step = inside.find(t => t.id !== taskId && !t.outcome);
        if (step) throw new BotError('conflict', `Finish or drop "${step.title}" (${step.id}) before closing`);
      } else {
        workDecisions.withdraw(owner, questions.map(d => d.id));
        stopAfterCommit(owner, inside);
      }
      const closed = inside.filter(t => !t.outcome);
      for (const child of closed) updateTask(owner, child.id, { outcome: child.id === taskId ? input.outcome : 'dropped',
        result: child.id === taskId ? input.result ?? null : child.result, closed_at: Date.now(), turn_id: null, halted_at: null,
        waits_for: null, check_at: null, seen_at: null });
      if (input.answer?.trim()) updateTask(owner, taskId, { answer: input.answer });
      publishWork(owner);
      const result = tree(owner, taskId);
      for (const child of closed) closedAfterCommit(owner, result.find(t => t.id === child.id)!);
      return result.find(t => t.id === taskId)!;
    });
  },
  reopen(owner, taskId) {
    return runInTransaction(() => {
      const task = requireTask(owner, taskId);
      if (task.outcome) { reopenRow(owner, task); publishWork(owner); }
      return dto(owner, taskId);
    });
  },
  waitFor(owner, taskId, wait) {
    return runInTransaction(() => {
      const task = requireTask(owner, taskId); openTask(task);
      if (wait) { text(wait.who, 'who', WORK_LIMITS.who, true); timestamp(wait.checkAt, 'checkAt'); }
      updateTask(owner, taskId, { waits_for: wait?.who ?? null, check_at: wait?.checkAt ?? null });
      publishWork(owner);
      return dto(owner, taskId);
    });
  },
  halt(owner, taskId) {
    return runInTransaction(() => {
      const all = tasksOf(owner); requireTask(owner, taskId, all);
      const inside = subtree(all, taskId), changed = inside.filter(t => !t.outcome && t.haltedAt === null), at = Date.now();
      for (const task of changed) updateTask(owner, task.id, { halted_at: at, turn_id: null });
      if (changed.length) { stopAfterCommit(owner, inside); publishWork(owner); }
      return dto(owner, taskId);
    });
  },
  resume(owner, taskId) {
    return runInTransaction(() => {
      const all = tasksOf(owner), task = requireTask(owner, taskId, all);
      // A part that was stopped on its own before stays stopped.
      const changed = task.haltedAt === null ? [] : subtree(all, taskId).filter(t => t.haltedAt === task.haltedAt);
      for (const task of changed) updateTask(owner, task.id, { halted_at: null });
      if (changed.length) {
        publishWork(owner);
        runAfterCommit(() => { for (const hook of resumeHooks) hook(owner, changed.map(t => t.id)); }, `work-resume:${owner}:${taskId}`);
      }
      return dto(owner, taskId);
    });
  },
  onHalt(hook) { haltHooks.add(hook); return () => { haltHooks.delete(hook); }; },
  onResume(hook) { resumeHooks.add(hook); return () => { resumeHooks.delete(hook); }; },
  onClosed(hook) { closedHooks.add(hook); return () => { closedHooks.delete(hook); }; },
  hear(owner, taskId, word) {
    return runInTransaction(() => {
      const task = requireTask(owner, taskId);
      text(word.text, 'word', WORK_LIMITS.detail, true);
      if (!['user', 'bot'].includes(word.by)) throw new BotError('invalid', 'Invalid word author');
      if (word.decisionId) {
        const decision = workDecisions.get(owner, word.decisionId);
        if (decision?.taskId !== taskId) throw new BotError('invalid', `Decision ${word.decisionId} is not in task ${taskId}`);
      }
      const all = tasksOf(owner);
      for (let at: WorkTask | undefined = task; at; at = all.find(t => t.id === at!.parentId)) if (at.outcome) reopenRow(owner, at);
      const wordId = `word-${randomUUID()}`;
      updateTask(owner, taskId, { words: JSON.stringify([...task.words, { id: wordId, text: word.text, by: word.by, at: Date.now(), turnId: null,
        ...(word.decisionId ? { decisionId: word.decisionId } : {}),
        ...(word.on ? { on: word.on } : {}), ...(word.from ? { from: word.from } : {}),
        ...(word.attachments?.length ? { attachments: word.attachments.map(({ name, absPath }) => ({ name, absPath })) } : {}) }]), waits_for: null, check_at: null });
      publishWork(owner);
      return { task: dto(owner, taskId), wordId };
    });
  },
  reply(owner, taskId, turnId, said) {
    runInTransaction(() => {
      const task = requireTask(owner, taskId);
      // Of several things it read, the question is what it answers.
      const read = task.words.filter(one => one.turnId === turnId), word = read.filter(one => onlyAsks(one.text)).at(-1) ?? read.at(-1);
      if (!word || word.reply) return;
      text(said, 'reply', WORK_LIMITS.result, true);
      updateTask(owner, taskId, { words: JSON.stringify(task.words.map(one => one === word ? { ...one, reply: said.trim() } : one)) });
      publishWork(owner);
    });
  },
  read(owner, taskId, wordIds, turnId) {
    runInTransaction(() => {
      const task = requireTask(owner, taskId);
      if (!turnId) throw new BotError('invalid', 'turnId is required');
      for (const id of wordIds) if (!task.words.some(w => w.id === id)) throw new BotError('invalid', `Word ${id} is not in task ${taskId}`);
      const ids = new Set(wordIds);
      if (task.words.some(w => ids.has(w.id) && w.turnId === null)) {
        updateTask(owner, taskId, { words: JSON.stringify(task.words.map(w => ids.has(w.id) && w.turnId === null ? { ...w, turnId } : w)) });
        publishWork(owner);
      }
    });
  },
  seen(owner, input) {
    runInTransaction(() => {
      const tasks = (input.taskIds ?? []).map(id => requireTask(owner, id));
      const decisions = decisionsOf(owner);
      const chosen = (input.decisionIds ?? []).map(id => {
        const decision = decisions.find(d => d.id === id);
        if (!decision) throw new BotError('not_found', `Decision ${id} not found`);
        return decision;
      });
      for (const task of tasks) if (task.seenAt === null) { updateTask(owner, task.id, { seen_at: Date.now() }); publishWork(owner); }
      for (const decision of chosen) if (decision.seenAt === null) {
        getDb().prepare('UPDATE decisions SET seen_at=? WHERE owner_user_id=? AND id=?').run(Date.now(), owner, decision.id);
        publishWork(owner);
      }
    });
  },
  textSeen(owner, taskId) {
    runInTransaction(() => {
      const task = requireTask(owner, taskId);
      if (task.detailWas !== null) { updateTask(owner, taskId, { detail_was: null }); publishWork(owner); }
    });
  },
};
