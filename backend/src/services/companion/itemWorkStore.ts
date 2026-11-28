/**
 * The conversations Michi started for Today's items (companion_item_work,
 * migration 0109) and where each stands: the user's ✦ on a row (origin
 * `user`) or Michi's own step before anyone asked (`prework`, once per
 * work_key). Only the newest per item shows; its state is read at snapshot
 * time from the conversation's latest turn and, while that runs, the live
 * approval or question it waits on, so the row is never stored stale.
 *
 * These conversations are not "done" items of the Michi source (their
 * result is on the item's own row) and Michi does not follow them as
 * delegations: nothing reports them back into its own conversation.
 */

import { randomUUID } from 'node:crypto';
import { finalizeTurnContent, type CompanionItemDto, type CompanionItemWorkDto, type CompanionItemWorkOrigin, type CompanionItemWorkState } from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { getDb } from '../db';
import { serverLiveWait, type HomeLiveWaitReader } from '../pages/homeSections';

const OWNER = LOCAL_AGENT_OWNER_ID;
/** The row's line: a result's first sentence, or why it waits or failed. */
const SUMMARY_MAX = 120;

interface WorkRow {
  id: string;
  item_id: string;
  item_version: string;
  intent: string;
  label: string;
  origin: string;
  workspace_id: string;
  node_id: string;
  created_at: number;
}

interface TurnRow {
  node_id: string;
  deleted_at: number | null;
  status: string | null;
  stop_reason: string | null;
  error: string | null;
  completed_at: number | null;
  updated_at: number | null;
  reply: string | null;
  blocks: string | null;
}

interface CompanionItemWorkRecord {
  itemId: string;
  itemVersion: string;
  intent: string;
  label: string;
  origin: CompanionItemWorkOrigin;
  workKey?: string | null;
  workspaceId: string;
  nodeId: string;
  now: number;
}

/** Records a started conversation as the item's newest work. Returns its id. */
export function recordItemWork(input: CompanionItemWorkRecord): string {
  const id = `ciw-${randomUUID()}`;
  getDb().prepare(`INSERT INTO companion_item_work
      (id, owner_user_id, item_id, item_version, intent, label, origin, work_key, workspace_id, node_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, OWNER, input.itemId, input.itemVersion, input.intent, input.label, input.origin, input.workKey ?? null, input.workspaceId, input.nodeId, input.now);
  return id;
}

/** Michi already took its own step for this key (a CR's revision, a pipeline's failure). */
export function itemWorkKeyTaken(key: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM companion_item_work WHERE owner_user_id = ? AND work_key = ? LIMIT 1').get(OWNER, key);
}

/** Whether a conversation was started for a Today item (its turns move that item's row). */
export function isItemWorkNode(nodeId: string): boolean {
  if (!nodeId) return false;
  return !!getDb().prepare('SELECT 1 FROM companion_item_work WHERE node_id = ? LIMIT 1').get(nodeId);
}

/** The conversations started for items since `since`: not "done" items of their own (sources/michi.ts). */
export function itemWorkNodeIdsSince(since: number): Set<string> {
  const rows = getDb().prepare('SELECT node_id FROM companion_item_work WHERE owner_user_id = ? AND created_at >= ?')
    .all(OWNER, since) as Array<{ node_id: string }>;
  return new Set(rows.map((row) => row.node_id));
}

/** How many of Michi's own steps started since `since`, and how many of those still run. */
export function preworkCounts(since: number): { started: number; running: number; watched: number } {
  const rows = getDb().prepare(`SELECT w.node_id, (SELECT t.status FROM turns t WHERE t.node_id = w.node_id ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1) AS status,
      (SELECT i.subtype FROM companion_items i WHERE i.owner_user_id = w.owner_user_id AND i.id = w.item_id) AS subtype
      FROM companion_item_work w WHERE w.owner_user_id = ? AND w.origin = 'prework' AND w.created_at >= ?`).all(OWNER, since) as Array<{ status: string | null; subtype: string | null }>;
  return {
    started: rows.length,
    running: rows.filter((row) => row.status === 'active' || row.status === null).length,
    watched: rows.filter((row) => row.subtype === 'cr_watched').length,
  };
}

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

function clip(value: string, max = SUMMARY_MAX): string {
  const glyphs = Array.from(value);
  return glyphs.length <= max ? value : `${glyphs.slice(0, max - 1).join('').trimEnd()}…`;
}

/**
 * A reply's first line as the row shows it: the first line with words, its
 * Markdown marks (a heading's #, a list's bullet, bold and code) taken off.
 */
/**
 * What the reply concluded: its text after the last tool call. A reply's
 * stored content runs together everything it said, so its first line is
 * what it said before it started ("I'll look for the checklist…"), not its
 * result; the blocks keep the turns of speech apart (`answer` text, `tool`
 * calls). The title and follow-up lines the preamble asks for are taken off
 * as the stored content's are. Null when the blocks cannot be read or hold
 * no text after the last tool call.
 */
function finalAnswer(blocks: string | null): string | null {
  if (!blocks) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(blocks);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const list = parsed.filter((block): block is { kind?: unknown; rawText?: unknown } => !!block && typeof block === 'object');
  let start = 0;
  list.forEach((block, index) => { if (block.kind === 'tool') start = index + 1; });
  const text = list.slice(start).filter((block) => block.kind === 'answer' && typeof block.rawText === 'string').map((block) => block.rawText as string).join('');
  const visible = finalizeTurnContent(text);
  return visible.trim() ? visible : null;
}

function itemWorkResultLine(reply: string | null): string | null {
  for (const raw of (reply ?? '').split('\n')) {
    const line = oneLine(raw.replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '').replace(/\*\*|__|`/g, ''));
    if (line && !/^-{3,}$/.test(line)) return clip(line);
  }
  return null;
}

function turnRows(nodeIds: readonly string[]): Map<string, TurnRow> {
  const rows = new Map<string, TurnRow>();
  if (nodeIds.length === 0) return rows;
  const found = getDb().prepare(`SELECT n.id AS node_id, n.deleted_at, t.status, t.stop_reason, substr(t.error, 1, 300) AS error,
        t.completed_at, t.updated_at, substr(a.content, 1, 600) AS reply, a.blocks
      FROM nodes n
      LEFT JOIN turns t ON t.turn_id = (SELECT l.turn_id FROM turns l WHERE l.node_id = n.id ORDER BY l.started_at DESC, l.rowid DESC LIMIT 1)
      LEFT JOIN messages a ON a.id = t.assistant_message_id AND a.node_id = n.id
      WHERE n.id IN (${nodeIds.map(() => '?').join(',')})`).all(...nodeIds) as unknown as TurnRow[];
  for (const row of found) rows.set(row.node_id, row);
  return rows;
}

function stateOf(row: TurnRow | undefined, live: HomeLiveWaitReader): { state: CompanionItemWorkState; summary: string | null; endedAt: number | null } | null {
  // A conversation the user deleted takes its work off the row.
  if (!row || row.deleted_at !== null) return null;
  if (row.status === null || row.status === 'active') {
    const wait = row.status === 'active' ? live(row.node_id) : null;
    if (wait) return { state: 'waiting', summary: clip(oneLine(wait.kind === 'approval' ? 'Needs your approval' : 'Asks you something')), endedAt: null };
    return { state: 'running', summary: null, endedAt: null };
  }
  const endedAt = row.completed_at ?? row.updated_at;
  if (row.status === 'completed') return { state: 'done', summary: itemWorkResultLine(finalAnswer(row.blocks) ?? row.reply), endedAt };
  if (row.status === 'cancelled') return { state: 'failed', summary: 'Stopped', endedAt };
  return { state: 'failed', summary: row.error === 'backend_restarted' ? 'Interrupted when Michi stopped' : 'Couldn’t finish', endedAt };
}

/** Each item's newest work and where it stands, for the items given (the snapshot's). */
export function itemWorkFor(items: readonly Pick<CompanionItemDto, 'id' | 'version'>[], live: HomeLiveWaitReader = serverLiveWait): Map<string, CompanionItemWorkDto> {
  const out = new Map<string, CompanionItemWorkDto>();
  if (items.length === 0) return out;
  const ids = items.map((item) => item.id);
  const rows = getDb().prepare(`SELECT w.* FROM companion_item_work w
      WHERE w.owner_user_id = ? AND w.item_id IN (${ids.map(() => '?').join(',')})
      AND w.created_at = (SELECT MAX(x.created_at) FROM companion_item_work x WHERE x.owner_user_id = w.owner_user_id AND x.item_id = w.item_id)`)
    .all(OWNER, ...ids) as unknown as WorkRow[];
  const turns = turnRows([...new Set(rows.map((row) => row.node_id))]);
  const versions = new Map(items.map((item) => [item.id, item.version]));
  for (const row of rows) {
    if (out.has(row.item_id)) continue;
    const state = stateOf(turns.get(row.node_id), live);
    if (!state) continue;
    out.set(row.item_id, {
      id: row.id,
      intent: row.intent,
      label: row.label,
      origin: row.origin === 'prework' ? 'prework' : 'user',
      workspaceId: row.workspace_id,
      nodeId: row.node_id,
      startedAt: row.created_at,
      ...state,
      stale: versions.get(row.item_id) !== row.item_version,
    });
  }
  return out;
}

/** The items with their work on them (the snapshot's items). */
export function withItemWork(items: CompanionItemDto[], live?: HomeLiveWaitReader): CompanionItemDto[] {
  let work: Map<string, CompanionItemWorkDto>;
  try {
    work = itemWorkFor(items, live);
  } catch {
    // A table an older database lacks, or a read that failed: the rows show without it.
    return items;
  }
  return work.size === 0 ? items : items.map((item) => (work.has(item.id) ? { ...item, work: work.get(item.id)! } : item));
}
