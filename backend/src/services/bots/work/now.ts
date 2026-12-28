import path from 'node:path';
import { CHAT_STREAM_EVENTS, WORK_TOOL, extractToolUsePurpose, type ToolCallStreamPayload, type WorkNow } from 'michi-shared';
import type { BackgroundSubscriber } from '../../../agents/chatHubTypes';
import { getDb } from '../../db';
import { botEvents } from '../events';
import { setWorkNow } from './snapshot';

const FRAME_MS = 400;
const TEXT_MAX = 80;
const WORK_TOOLS: ReadonlySet<string> = new Set(Object.values(WORK_TOOL));
const KIND_WORDS: Readonly<Record<string, string>> = {
  search: 'Searching', fetch: 'Reading the web', execute: 'Running a command', subagent: 'Working with a helper',
  read: 'Reading', edit: 'Editing', delete: 'Deleting', move: 'Moving files',
};

/** A file's path in an input, which is cut short past a size and is then no JSON. */
const FILE_IN_INPUT = /"(?:file_path|filePath|path)"\s*:\s*"((?:[^"\\]|\\.)+)"/;
/** What a command line starts with before its program: a shell around it, a folder to go to, variables. */
const BEFORE_PROGRAM = /^\s*(?:(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+['"]?|cd\s+\S+\s*(?:&&|;)|[A-Za-z_]\w*=[^\s'"$`]*\s+)\s*/;

/** The program a command runs, by name alone: its arguments can hold anything. */
export function programOf(command: string): string | null {
  let rest = command;
  for (let next = rest.replace(BEFORE_PROGRAM, ''); next !== rest; next = rest.replace(BEFORE_PROGRAM, '')) rest = next;
  const word = /^(?!(?:for|while|until|if|case|function|set|export|source)\b)[\w./@+-]+(?=\s|$|['";|&])/.exec(rest)?.[0];
  return word ? path.basename(word) : null;
}

/** The words of one action, from the call itself; null for what is not work (the task's own bookkeeping). */
export function actionText(call: ToolCallStreamPayload): string | null {
  if (WORK_TOOLS.has(call.title.split(/__|\.|\//).at(-1)!.trim())) return null;
  const purpose = extractToolUsePurpose(call.inputJson);
  let input: Record<string, unknown> = {};
  try { input = JSON.parse(call.inputJson ?? '{}') as Record<string, unknown>; } catch { /* Cut short. */ }
  const said = purpose ?? (typeof input?.description === 'string' ? input.description.replace(/\s+/g, ' ').trim() : '');
  if (said) { const points = [...said]; return points.length <= TEXT_MAX ? said : `${points.slice(0, TEXT_MAX - 1).join('')}…`; }
  const words = call.kind ? KIND_WORDS[call.kind] : undefined;
  if (!words) return null;
  if (call.kind === 'read' || call.kind === 'edit') {
    const file = FILE_IN_INPUT.exec(call.inputJson ?? '')?.[1];
    return file ? `${words} ${path.basename(file)}` : words;
  }
  const program = call.kind === 'execute' && typeof input?.command === 'string' ? programOf(input.command) : null;
  return program ? `Running ${program}` : words;
}

interface Work { owner: string; botId: string; workspaceId: string; taskId: string }
interface Turn {
  work: Work | null;
  /** Each call by what it opened with: an update names only what changed of it. */
  calls: Map<string, Pick<ToolCallStreamPayload, 'title' | 'kind'>>;
  /** Calls counted already, so an update of one is not another. */
  counted: Set<string>;
  counts: Map<string, number>;
  shown: Set<string>;
}

/** The open task whose conversation, or whose branch, this turn runs in. */
function workOfTurn(turnId: string): Work | null {
  const row = getDb().prepare(`WITH RECURSIVE chain(id,parent_node_id,workspace_id,depth) AS (
      SELECT n.id,n.parent_node_id,n.workspace_id,0 FROM turns t JOIN nodes n ON n.id=t.node_id WHERE t.turn_id=? AND n.bot_id IS NOT NULL
      UNION ALL SELECT n.id,n.parent_node_id,n.workspace_id,c.depth+1 FROM nodes n JOIN chain c ON n.id=c.parent_node_id AND n.workspace_id=c.workspace_id
        WHERE c.depth<100
    ) SELECT k.owner_user_id AS owner,k.bot_id AS botId,k.workspace_id AS workspaceId,k.id AS taskId
      FROM chain c JOIN tasks k ON k.node_id=c.id AND k.place='own' AND k.outcome IS NULL ORDER BY c.depth LIMIT 1`)
    .get(turnId) as Work | undefined;
  return row ?? null;
}
const stepOfTurn = (taskId: string, turnId: string): string | null =>
  (getDb().prepare("SELECT id FROM tasks WHERE parent_id=? AND turn_id=? AND place='inline' AND outcome IS NULL LIMIT 1")
    .get(taskId, turnId) as { id: string } | undefined)?.id ?? null;

/**
 * Rule D8: what a task is at, read from the actions its turns take. Kept in
 * memory; a window that opens later reads the last one with the snapshot.
 */
export function watchWorkNow(hub: { subscribeBackground(sub: BackgroundSubscriber): () => void }): () => void {
  const turns = new Map<string, Turn>();
  const frames = new Map<string, { work: Work; now: WorkNow | null; timer: ReturnType<typeof setTimeout> | null }>();
  const publish = (work: Work, taskId: string, now: WorkNow | null) =>
    botEvents.publish(work.owner, { change: 'now', botId: work.botId, workspaceId: work.workspaceId, now: { taskId, now } });
  const show = (work: Work, taskId: string, now: WorkNow | null) => {
    setWorkNow(taskId, now);
    const waiting = frames.get(taskId);
    if (waiting) { waiting.now = now; waiting.work = work; return; }
    publish(work, taskId, now);
    const frame = { work, now, timer: null as ReturnType<typeof setTimeout> | null };
    frame.timer = setTimeout(() => {
      frames.delete(taskId);
      if (frame.now !== now) publish(frame.work, taskId, frame.now);
    }, FRAME_MS);
    frame.timer.unref?.();
    frames.set(taskId, frame);
  };
  const detach = hub.subscribeBackground({
    includeForeground: true,
    close() {},
    send(_chatId, event) {
      const turnId = event.data.turnId;
      if (!turnId) return;
      if (event.event === CHAT_STREAM_EVENTS.done || event.event === CHAT_STREAM_EVENTS.error) {
        const ended = turns.get(turnId);
        turns.delete(turnId);
        if (ended?.work) for (const taskId of ended.shown) show(ended.work, taskId, null);
        return;
      }
      if (event.event !== CHAT_STREAM_EVENTS.toolCall && event.event !== CHAT_STREAM_EVENTS.toolCallUpdate) return;
      const sent = event.data as ToolCallStreamPayload;
      let turn = turns.get(turnId);
      if (!turn) turns.set(turnId, turn = { work: workOfTurn(turnId), calls: new Map(), counted: new Set(), counts: new Map(), shown: new Set() });
      if (!turn.work) return;
      const opened = turn.calls.get(sent.toolCallId);
      const call = { ...sent, title: sent.title || opened?.title || '', kind: sent.kind ?? opened?.kind };
      turn.calls.set(call.toolCallId, { title: call.title, kind: call.kind });
      // An update carries the input a call opened without; one that only reports its result says nothing new.
      if (event.event === CHAT_STREAM_EVENTS.toolCallUpdate && !call.inputJson) return;
      const text = actionText(call);
      if (!text) return;
      const taskId = stepOfTurn(turn.work.taskId, turnId) ?? turn.work.taskId;
      const key = `${taskId}:${call.kind ?? 'other'}`;
      if (!turn.counted.has(call.toolCallId)) {
        turn.counted.add(call.toolCallId);
        turn.counts.set(key, (turn.counts.get(key) ?? 0) + 1);
      }
      for (const other of turn.shown) if (other !== taskId) { turn.shown.delete(other); show(turn.work, other, null); }
      turn.shown.add(taskId);
      show(turn.work, taskId, { text, n: turn.counts.get(key) ?? 1, at: Date.now() });
    },
  });
  return () => { detach(); for (const frame of frames.values()) if (frame.timer) clearTimeout(frame.timer); frames.clear(); };
}
