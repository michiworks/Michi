import { randomUUID } from 'node:crypto';
import {
  BOT_DEFAULT_PERMISSION_TIER, BOT_HUES, BOT_PERMISSION_TIERS, nodePermissionForTier, WORK_LIMITS,
  type BotProfile, type BotProfileInput, type BotRuntimeProfile, type BotScope,
} from 'michi-shared';
import { getRuntime } from '../../../agents/registry';
import { getDb, runInTransaction } from '../../db';
import { getAgentConfig, resolveRuntimeProfile } from '../../agentConfig';
import { ownerMatchParams, ownerMatchSql } from '../../agentOwner';
import { log } from '../../logger';
import { ensureDurableGraphNode } from '../../graphCommands';
import { resolveNewThreadProfile } from '../../threadProfile';
import { BotError } from '../contract';
import { latestLiveWorkspaceId } from '../nodeRows';
import { botEvents } from '../events';
import { queueBotProfileChange, writeBotPermission } from '../registry/settings';
import { botNameKey, validateBotRuntime } from '../registry/validation';
import { botRow, liveWorkspaceSql, publishWork, tasksOf, text, type BotRow } from './rows';
import { botProfile } from './snapshot';
import { workTasks } from './tasks';

const SEED_MAX = 200, PATH_MAX = 500, SCOPES_MAX = 20;

function scopeOf(owner: string, value: unknown): BotScope[] {
  if (!Array.isArray(value) || value.length > SCOPES_MAX) throw new BotError('invalid', 'Invalid scope');
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).some(key => key !== 'workspaceId' && key !== 'path')) throw new BotError('invalid', 'Invalid scope');
    const { workspaceId, path } = entry as { workspaceId?: unknown; path?: unknown };
    if (workspaceId !== null && typeof workspaceId !== 'string') throw new BotError('invalid', 'Invalid scope');
    if (workspaceId !== null) workspaceFor(owner, workspaceId);
    if (path === undefined) return { workspaceId };
    if (workspaceId === null || typeof path !== 'string' || !path.trim() || path.length > PATH_MAX || path.split(/[\\/]/).includes('..')) {
      throw new BotError('invalid', 'A scope path is a folder inside its workspace');
    }
    return { workspaceId, path };
  });
}
interface HomeWorkspace { id: string; name: string; cwd: string | null; created_at: number; active_tree_id: string | null; owner_user_id: string | null }
function workspaceFor(owner: string, id: unknown): HomeWorkspace {
  const row = typeof id === 'string' ? getDb().prepare(`SELECT w.* FROM workspaces w WHERE w.id=? AND ${liveWorkspaceSql}`)
    .get(id, ...ownerMatchParams(owner)) as unknown as HomeWorkspace | undefined : undefined;
  if (!row) throw new BotError('not_found', 'Workspace not found');
  return row;
}
function requireFreeName(owner: string, name: string, self = ''): void {
  if (getDb().prepare('SELECT 1 FROM bots WHERE owner_user_id=? AND name_key=? AND archived_at IS NULL AND id<>?').get(owner, botNameKey(name), self)) {
    throw new BotError('conflict', 'A Bot with this name already exists');
  }
}
/** The columns an input sets, each checked. */
function own(owner: string, input: Partial<BotProfileInput>): Array<[column: string, value: string | number]> {
  const columns: Array<[string, string | number]> = [];
  if (input.seed !== undefined) columns.push(['seed', text(input.seed, 'seed', SEED_MAX, true)]);
  if (input.hue !== undefined) {
    if (!Number.isInteger(input.hue) || input.hue < 0 || input.hue >= BOT_HUES) throw new BotError('invalid', 'Invalid hue');
    columns.push(['hue', input.hue]);
  }
  if (input.scope !== undefined) columns.push(['scope', JSON.stringify(scopeOf(owner, input.scope))]);
  if (input.name !== undefined) {
    const name = text(input.name, 'name', WORK_LIMITS.botName, true).trim();
    columns.push(['name', name], ['name_key', botNameKey(name)]);
  }
  if (input.charter !== undefined) columns.push(['role_text', text(input.charter, 'charter', WORK_LIMITS.charter)]);
  if (input.permissionTier !== undefined) {
    if (!BOT_PERMISSION_TIERS.includes(input.permissionTier)) throw new BotError('invalid', 'Invalid permissions');
    columns.push(['permission_tier', input.permissionTier]);
  }
  if (input.homeWorkspaceId !== undefined) columns.push(['default_workspace_id', workspaceFor(owner, input.homeWorkspaceId).id]);
  return columns;
}
/** What a new chat would run on. */
async function defaultRuntime(owner: string): Promise<BotRuntimeProfile> {
  const userId = process.env.MICHI_CLOUD === '1' ? owner : undefined;
  const runtimeId = getAgentConfig(userId).runtime, runtime = getRuntime(runtimeId);
  if (!runtime) throw new BotError('unavailable', 'Default chat runtime is not available');
  const profile = await resolveNewThreadProfile(runtime, resolveRuntimeProfile(runtimeId, runtime.capabilities.providerModels, {}, userId));
  if (!profile.modelId) throw new BotError('unavailable', 'Default chat model is not available');
  return { runtimeId, ...profile, modelId: profile.modelId };
}

async function runtimeOf(owner: string, asked: BotRuntimeProfile | undefined): Promise<BotRuntimeProfile> {
  if (asked === undefined) return defaultRuntime(owner);
  const profile = validateBotRuntime(asked), runtime = getRuntime(profile.runtimeId);
  if (!runtime) throw new BotError('unavailable', 'Bot runtime is not available');
  const resolved = await resolveNewThreadProfile(runtime, profile);
  return { runtimeId: profile.runtimeId, ...resolved, modelId: resolved.modelId ?? profile.modelId };
}

/** The conversation with a Bot, on the Bot's own model and permissions. In the transaction that makes the Bot, so no Bot is seen without one. */
function openMain(owner: string, botId: string, workspace: HomeWorkspace): void {
  const bot = botRow(owner, botId), nodeId = `n-${randomUUID()}`, treeId = `t-${randomUUID()}`, now = Date.now();
  ensureDurableGraphNode({
    ownerUserId: workspace.owner_user_id,
    workspace: { id: workspace.id, name: workspace.name, cwd: workspace.cwd, createdAt: workspace.created_at, activeTreeId: workspace.active_tree_id },
    tree: { id: treeId, rootNodeId: nodeId, name: bot.name, lastActiveAt: now, createdAt: now },
    node: { id: nodeId, treeId, parentNodeId: null, kind: 'chat', title: bot.name, createdAt: now },
    edges: [],
  }, { botId });
  const profile = JSON.parse(bot.runtime_profile) as BotRuntimeProfile, permission = nodePermissionForTier(bot.permission_tier);
  getDb().prepare(`UPDATE nodes SET bot_id=?,runtime_id=?,provider_id=?,model_id=?,reasoning=?,permission_mode=?,permission_approve_for_me=? WHERE id=?`)
    .run(botId, profile.runtimeId, profile.providerId ?? null, profile.modelId, profile.reasoning ?? null, permission.mode, permission.approveForMe ? 1 : 0, nodeId);
  getDb().prepare('UPDATE bots SET main_node_id=?,default_workspace_id=? WHERE id=?').run(nodeId, workspace.id, botId);
}

function insert(owner: string, columns: Array<[string, string | number]>, runtime: BotRuntimeProfile, workspace: HomeWorkspace, builtin = false): BotProfile {
  const id = `bot-${randomUUID()}`, now = Date.now(), given = new Map(columns);
  const row: Array<[string, string | number]> = [
    ['id', id], ['owner_user_id', owner], ['permission_tier', BOT_DEFAULT_PERMISSION_TIER],
    // The face stays its own when the Bot is renamed.
    ['seed', `${given.get('name')}-${randomUUID().slice(0, 8)}`],
    ['runtime_profile', JSON.stringify(runtime)], ['builtin', builtin ? 1 : 0], ['created_at', now], ['updated_at', now],
    ['position', (getDb().prepare('SELECT COALESCE(MAX(position),-1)+1 AS at FROM bots WHERE owner_user_id=?').get(owner) as { at: number }).at],
  ];
  const values = new Map([...row, ...columns, ['default_workspace_id', workspace.id] as [string, string]]);
  getDb().prepare(`INSERT INTO bots(${[...values.keys()].join(',')}) VALUES(${[...values].map(() => '?').join(',')})`).run(...values.values());
  openMain(owner, id, workspace);
  botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: workspace.id });
  return botProfile(botRow(owner, id));
}

export async function createProfile(owner: string, input: BotProfileInput): Promise<BotProfile> {
  const home = input.homeWorkspaceId ?? (input.scope === undefined ? undefined : scopeOf(owner, input.scope).find(scope => scope.workspaceId)?.workspaceId) ?? latestLiveWorkspaceId(owner);
  if (!home) throw new BotError('unavailable', 'Open a workspace first');
  const checked = () => {
    const columns = own(owner, { ...input, name: input.name ?? '' });
    requireFreeName(owner, input.name);
    return { columns, workspace: workspaceFor(owner, home) };
  };
  checked();
  const runtime = await runtimeOf(owner, input.runtime);
  // The runtime was asked meanwhile: another Bot may have taken the name.
  return runInTransaction(() => { const { columns, workspace } = checked(); return insert(owner, columns, runtime, workspace); });
}

/**
 * What Bot mode needs before it is read: the built-in Michi Bot, and a
 * conversation for a Bot whose own went with its workspace.
 */
export async function readyBots(owner: string): Promise<void> {
  const lost = getDb().prepare(`SELECT b.id,(SELECT w.id FROM workspaces w WHERE w.id=b.default_workspace_id AND ${liveWorkspaceSql}) AS home
    FROM bots b WHERE b.owner_user_id=? AND b.archived_at IS NULL AND b.main_node_id IS NULL`)
    .all(...ownerMatchParams(owner), owner) as Array<{ id: string; home: string | null }>;
  const builtin = () => getDb().prepare('SELECT 1 FROM bots WHERE owner_user_id=? AND builtin=1').get(owner) !== undefined;
  const latest = latestLiveWorkspaceId(owner);
  if (!latest) return;
  for (const { id, home } of lost) runInTransaction(() => {
    openMain(owner, id, workspaceFor(owner, home ?? latest));
    botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: home ?? latest });
  });
  if (builtin()) return;
  let runtime: BotRuntimeProfile;
  try { runtime = await defaultRuntime(owner); } catch (error) {
    // The other Bots are still there to be read; the next read tries again.
    log.warn('chat', 'no model for the built-in Bot yet', { error: String(error) });
    return;
  }
  runInTransaction(() => {
    if (!builtin()) insert(owner, own(owner, { name: 'Michi', charter: 'Talks about anything and finds the right Bot for you.' }), runtime, workspaceFor(owner, latest), true);
  });
}

/** Every Bot of an owner, the archived ones last. */
export function profilesOf(owner: string): BotProfile[] {
  return (getDb().prepare('SELECT * FROM bots WHERE owner_user_id=? ORDER BY archived_at IS NOT NULL,position,created_at,id').all(owner) as unknown as BotRow[]).map(botProfile);
}

/** An open task finishes on the model and permissions it began with (owner 2026-12-18); every other conversation of the Bot takes the new ones from its next turn. */
function followingNow(owner: string, botId: string): string[] {
  return (getDb().prepare(`SELECT n.id FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    WHERE n.bot_id=? AND ${ownerMatchSql()} AND n.deleted_at IS NULL AND n.purged_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.node_id=n.id AND t.place='own' AND t.outcome IS NULL)`)
    .all(botId, ...ownerMatchParams(owner)) as Array<{ id: string }>).map(row => row.id);
}

export function updateProfile(owner: string, id: string, input: Partial<BotProfileInput> & { expectRevision: number }): BotProfile {
  return runInTransaction(() => {
    const row = botRow(owner, id), columns = own(owner, input);
    if (input.expectRevision !== row.revision) throw new BotError('conflict', 'Bot settings changed; reload them');
    if (row.builtin && (input.name !== undefined || input.seed !== undefined || input.hue !== undefined)) throw new BotError('forbidden', 'Michi keeps its name and face');
    if (input.name !== undefined) requireFreeName(owner, input.name, id);
    let runtime: BotRuntimeProfile | undefined;
    if (input.runtime !== undefined) {
      runtime = validateBotRuntime(input.runtime);
      if (!getRuntime(runtime.runtimeId)) throw new BotError('unavailable', 'Bot runtime is not available');
      columns.push(['runtime_profile', JSON.stringify(runtime)]);
    }
    getDb().prepare(`UPDATE bots SET ${columns.map(([key]) => `${key}=?,`).join('')}revision=revision+1,updated_at=? WHERE id=? AND owner_user_id=?`)
      .run(...columns.map(([, value]) => value), Date.now(), id, owner);
    if (runtime || input.permissionTier) for (const nodeId of followingNow(owner, id)) {
      if (runtime) queueBotProfileChange(nodeId, runtime);
      if (input.permissionTier) writeBotPermission(nodeId, input.permissionTier);
    }
    const bot = botProfile(botRow(owner, id));
    botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: bot.homeWorkspaceId });
    return bot;
  });
}

/**
 * Rule C13: its open tasks stop with it and come back with it. They carry the
 * moment it was archived as their halt, so one its person had stopped before
 * stays stopped.
 */
export function archiveProfile(owner: string, id: string, archived: boolean): BotProfile {
  return runInTransaction(() => {
    const row = getDb().prepare('SELECT * FROM bots WHERE id=? AND owner_user_id=?').get(id, owner) as unknown as BotRow | undefined;
    if (!row) throw new BotError('not_found', 'Bot not found');
    if (archived === (row.archived_at !== null)) return botProfile(row);
    if (row.builtin) throw new BotError('forbidden', 'Michi stays');
    if (archived) {
      const before = new Set(tasksOf(owner).filter(task => task.haltedAt !== null).map(task => task.id));
      for (const task of tasksOf(owner)) if (task.botId === id && task.place === 'own' && !task.outcome) workTasks.halt(owner, task.id);
      const stopped = tasksOf(owner).filter(task => task.haltedAt !== null && !before.has(task.id));
      const at = Date.now();
      getDb().prepare('UPDATE bots SET archived_at=?,updated_at=?,revision=revision+1 WHERE id=? AND owner_user_id=?').run(at, at, id, owner);
      botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: row.default_workspace_id ?? '' });
      const stamp = getDb().prepare('UPDATE tasks SET halted_at=? WHERE id=? AND owner_user_id=?');
      for (const task of stopped) stamp.run(at, task.id, owner);
    } else {
      requireFreeName(owner, row.name);
      getDb().prepare('UPDATE bots SET archived_at=NULL,updated_at=?,revision=revision+1 WHERE id=? AND owner_user_id=?').run(Date.now(), id, owner);
      const tasks = tasksOf(owner), stopped = new Set(tasks.filter(task => task.haltedAt === row.archived_at).map(task => task.id));
      for (const task of tasks) if (stopped.has(task.id) && !(task.parentId && stopped.has(task.parentId))) workTasks.resume(owner, task.id);
      botEvents.publish(owner, { change: 'bot', botId: id, workspaceId: row.default_workspace_id ?? '' });
    }
    publishWork(owner);
    return botProfile(getDb().prepare('SELECT * FROM bots WHERE id=?').get(id) as unknown as BotRow);
  });
}
