/**
 * Handing a Today item to Michi (owner, 2026-11-23): a conversation started
 * with the item's intent (shared companionIntents.ts) and a first message,
 * recorded as the item's work (itemWorkStore.ts) so its row shows how it
 * stands. Two ways in:
 *
 *   - the user's ✦ (POST /companion/items/:id/work): the message as the user
 *     left it after reading it (Q4), in the workspace they picked;
 *   - Michi's own step (runCompanionPrework, after a CR or pipeline poll):
 *     a review of a CR someone asked the user to review or by someone the
 *     user watches (owner, 2026-11-26), and the cause of a failing pipeline
 *     (Q3), once per CR revision or failure, while Michi is on and the
 *     source's `prework` switch is, at most PREWORK_RUNNING at a time and
 *     PREWORK_DAILY a day, PREWORK_WATCHED_DAILY of them watched CRs.
 *
 * Either way the conversation is Michi's work: what would leave the machine
 * there asks (start_conversation marks its first turn; turnGuard.ts), and
 * Michi does not follow it, so nothing reports back into its conversation.
 */

import {
  THREAD_MESSAGE_MAX_CHARS,
  companionIntentOf,
  companionPrework,
  isOpenCompanionItem,
  withIntentResultLine,
  type CompanionItemDto,
  type CompanionItemWorkDto,
  type CompanionItemWorkOrigin,
  type StartedFromSource,
} from 'michi-shared';
import { assistantTargetWorkspace } from '../../assistant/identity';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { getDb } from '../db';
import { log } from '../logger';
import { companionEvents, type CompanionEventBus } from './delivery';
import { CompanionError, invalidRequest, notFound } from './errors';
import { itemWorkFor, itemWorkKeyTaken, preworkCounts, recordItemWork } from './itemWorkStore';
import { getItem, listOpenItems } from './repository';
import { getCompanionSettings } from './settings';

const OWNER = LOCAL_AGENT_OWNER_ID;
/** Michi's own steps running at once; more wait for the next poll. */
const PREWORK_RUNNING = 2;
/** Michi's own steps started in a day (a rolling 24 hours). */
const PREWORK_DAILY = 12;
/** Of those, the reviews of watched CRs, so the reviews asked of the user always find room (owner, 2026-11-26). */
const PREWORK_WATCHED_DAILY = 6;
/** An item Michi first saw longer ago than this is not news enough to start on. */
const PREWORK_MAX_AGE_MS = 3 * 24 * 3_600_000;
/** The workspace every new conversation without a home goes to (frontend CHATS_WORKSPACE_ID). */
const CHATS_WORKSPACE_ID = 'chats-default';

interface CompanionStartedWork {
  workspaceId: string;
  nodeId: string;
  title: string;
}

interface CompanionItemWorkDeps {
  /**
   * Starts an ordinary conversation in one of the user's workspaces on the
   * user's own runtime settings, with `text` as its first message, that Michi
   * does not follow. Rejects with a user-safe message.
   */
  startConversation?(input: { workspaceId: string; title: string; text: string; startedFrom: StartedFromSource }): Promise<CompanionStartedWork>;
  events?: Pick<CompanionEventBus, 'emitChanged'>;
}

let workDeps: CompanionItemWorkDeps = {};

/** The server sets these once (server.ts); tests set fakes. Replaces what was set. */
export function setCompanionItemWorkDeps(deps: CompanionItemWorkDeps): void {
  workDeps = { ...deps };
}

/** Items whose conversation is starting in this process: a second click, or a poll meanwhile, starts nothing. */
const starting = new Set<string>();

function readable(settings: string | null): boolean {
  if (!settings) return true;
  try {
    const parsed = JSON.parse(settings) as { aiGlobalContext?: unknown };
    return parsed.aiGlobalContext !== false;
  } catch {
    return true;
  }
}

/** A workspace an item's work may run in: one of the user's own, live, not archived, not a system one. */
function workspaceRow(id: string): { id: string; name: string } | null {
  const workspace = assistantTargetWorkspace(OWNER, id);
  if (!workspace || workspace.archived_at != null) return null;
  return { id: workspace.id, name: workspace.name.replace(/\s+/g, ' ').trim() || 'Untitled' };
}

/**
 * Where an item's work runs unless the user picks another (snapshot
 * workWorkspace): Chats, the home of conversations that belong to no
 * workspace, when it exists; else the workspace the user wrote in last.
 */
export function companionWorkWorkspace(): { id: string; name: string } | null {
  const chats = workspaceRow(CHATS_WORKSPACE_ID);
  if (chats) return chats;
  const rows = getDb().prepare(`SELECT w.id, w.settings FROM workspaces w
      LEFT JOIN (SELECT n.workspace_id AS id, MAX(t.started_at) AS at FROM turns t JOIN nodes n ON n.id = t.node_id GROUP BY n.workspace_id) r ON r.id = w.id
      WHERE w.deleted_at IS NULL AND w.archived_at IS NULL
      ORDER BY COALESCE(r.at, w.updated_at, w.created_at) DESC LIMIT 25`).all() as Array<{ id: string; settings: string | null }>;
  for (const row of rows) {
    if (!readable(row.settings)) continue;
    const workspace = workspaceRow(row.id);
    if (workspace) return workspace;
  }
  return null;
}

/** An item's own workspace (a conversation's), else the default. */
function defaultWorkspaceFor(item: CompanionItemDto): { id: string; name: string } | null {
  if (item.target?.kind === 'node') {
    const own = workspaceRow(item.target.workspaceId);
    if (own) return own;
  }
  return companionWorkWorkspace();
}

interface StartItemWorkInput {
  itemId: string;
  intent: string;
  text: string;
  workspaceId?: string;
  origin: CompanionItemWorkOrigin;
  workKey?: string | null;
  now: number;
}

/**
 * Starts the conversation an item's intent asks for and records it as the
 * item's work. Refuses an item that is not open, an intent it does not
 * offer, an empty or oversized message, and a workspace Michi cannot start
 * in; rejects with the start's own reason when it could not start.
 */
export async function startItemWork(input: StartItemWorkInput): Promise<CompanionItemWorkDto> {
  const item = getItem(input.itemId);
  if (!item || !isOpenCompanionItem(item, input.now)) throw notFound('That item is no longer on Today');
  const intent = companionIntentOf(item, input.intent);
  if (!intent) throw invalidRequest(`intent: ${input.intent} is not something Michi can do with this item`);
  const typed = input.text.trim();
  if (!typed) throw invalidRequest('text is required');
  const text = withIntentResultLine(typed);
  if (text.length > THREAD_MESSAGE_MAX_CHARS) throw invalidRequest(`text is at most ${THREAD_MESSAGE_MAX_CHARS} characters`);
  const workspace = input.workspaceId ? workspaceRow(input.workspaceId) : defaultWorkspaceFor(item);
  if (!workspace) throw invalidRequest(input.workspaceId ? 'workspaceId: Michi can’t start a conversation in that workspace' : 'There is no workspace for Michi to work in');
  const start = workDeps.startConversation;
  if (!start) throw new CompanionError(409, 'companion_busy', 'Starting conversations is not available on this backend');
  if (starting.has(item.id)) throw new CompanionError(409, 'companion_busy', 'Michi is already starting on this');
  starting.add(item.id);
  let started: CompanionStartedWork;
  try {
    started = await start({
      workspaceId: workspace.id, title: intent.title, text,
      // Its first message names Today: Michi's own step, or the user's ✦.
      startedFrom: { kind: 'today', itemId: item.id, auto: input.origin === 'prework' },
    });
  } catch (error) {
    throw new CompanionError(409, 'start_failed', error instanceof Error && error.message ? error.message : 'The conversation could not start');
  } finally {
    starting.delete(item.id);
  }
  const id = recordItemWork({
    itemId: item.id, itemVersion: item.version, intent: intent.id, label: intent.label, origin: input.origin, workKey: input.workKey ?? null,
    workspaceId: started.workspaceId, nodeId: started.nodeId, now: input.now,
  });
  (workDeps.events ?? companionEvents).emitChanged('items');
  return itemWorkFor([item]).get(item.id) ?? {
    id, intent: intent.id, label: intent.label, origin: input.origin, workspaceId: started.workspaceId, nodeId: started.nodeId,
    startedAt: input.now, state: 'running', summary: null, endedAt: null, stale: false,
  };
}

/** Who goes first: a failing pipeline, then a review asked of the user, then a CR the user only watches. */
const preworkRank = (item: CompanionItemDto): number => (item.subtype === 'pipeline_blocked' ? 0 : item.subtype === 'cr_watched' ? 2 : 1);

/**
 * Michi's own steps (Q3): for each open item that has one and whose key it
 * has not taken yet, failing pipelines first, then the reviews asked of the
 * user, then watched CRs, the newest first within each, start it while fewer
 * than PREWORK_RUNNING run and the day's PREWORK_DAILY (watched CRs:
 * PREWORK_WATCHED_DAILY) is not used up. Only while Michi is on, and
 * never for an item the user already handed over or Michi first saw days
 * ago. Returns how many it started; a start that fails is logged and its key
 * stays free for the next poll.
 */
export async function runCompanionPrework(now: number): Promise<number> {
  if (!workDeps.startConversation) return 0;
  const settings = getCompanionSettings();
  if (settings.paused) return 0;
  const counts = preworkCounts(now - 24 * 3_600_000);
  let room = Math.min(PREWORK_RUNNING - counts.running, PREWORK_DAILY - counts.started);
  if (room <= 0) return 0;
  let watchedRoom = PREWORK_WATCHED_DAILY - counts.watched;
  // A failing pipeline blocks more than a review waits, so it goes first; a review asked of the user before a CR it only watches;
  // then the newest change, then the id, so the order never depends on ties.
  const { cr, pipeline } = settings.sources;
  const items = listOpenItems(now).filter((item) => ((cr.prework && (item.subtype === 'cr_review_requested' || item.subtype === 'cr_review_stale' || item.subtype === 'cr_watched'))
    || (pipeline.prework && item.subtype === 'pipeline_blocked'))
    && item.status !== 'snoozed' && now - item.firstSeenAt <= PREWORK_MAX_AGE_MS)
    .sort((a, b) => preworkRank(a) - preworkRank(b) || b.changedAt - a.changedAt || a.id.localeCompare(b.id));
  const handed = itemWorkFor(items);
  let started = 0;
  for (const item of items) {
    if (room <= 0) break;
    if (handed.has(item.id) && !handed.get(item.id)!.stale) continue;
    const step = companionPrework(item);
    if (!step || itemWorkKeyTaken(step.key) || starting.has(item.id)) continue;
    const watched = item.subtype === 'cr_watched';
    if (watched && watchedRoom <= 0) continue;
    room -= 1;
    if (watched) watchedRoom -= 1;
    try {
      await startItemWork({ itemId: item.id, intent: step.intent.id, text: step.intent.prompt, origin: 'prework', workKey: step.key, now });
      started += 1;
    } catch (error) {
      log.warn('scheduler', 'companion prework did not start', { itemId: item.id, intent: step.intent.id, err: error instanceof Error ? error.message : String(error) });
    }
  }
  return started;
}
