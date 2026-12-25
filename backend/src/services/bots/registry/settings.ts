import { nodePermissionForTier, type BotPermissionTier, type BotRuntimeProfile, type PendingChatModelChange } from 'michi-shared';
import { getDb } from '../../db';
import { getNode } from '../../repository/nodes';
import { recordStructureChange } from '../../structureEvents';
import { revokeNodePermissionTrust } from '../../chatPermissions';

export { assertChatSettingsEditable, openOnBotSettings, refuseBotSettings, BotSettingsError } from './chatSettingsGuard';

/** Extra provider field remains internal until the shared pending-profile contract grows it. */
export type BotPendingProfile = PendingChatModelChange & { providerId?: string | null };

export function queueBotProfileChange(nodeId: string, profile: BotRuntimeProfile): void {
  const selection: BotPendingProfile = { runtimeId: profile.runtimeId, modelId: profile.modelId,
    reasoning: (profile.reasoning ?? null) as PendingChatModelChange['reasoning'],
    providerId: profile.providerId ?? null, source: 'user' };
  getDb().prepare('UPDATE nodes SET pending_model_change=? WHERE id=? AND bot_id IS NOT NULL')
    .run(JSON.stringify(selection), nodeId);
  const node = getNode(nodeId)!;
  recordStructureChange({ entity: 'node', op: 'updated', workspaceId: node.workspace_id, nodeId });
}

export function writeBotPermission(nodeId: string, tier: BotPermissionTier): void {
  const permission = nodePermissionForTier(tier);
  getDb().prepare('UPDATE nodes SET permission_mode=?, permission_approve_for_me=? WHERE id=? AND bot_id IS NOT NULL')
    .run(permission.mode, permission.approveForMe ? 1 : 0, nodeId);
  revokeNodePermissionTrust(nodeId);
}

/** Makes a conversation a Bot's, on the Bot's permissions. Its model is the caller's to have set. */
export function joinBot(nodeId: string, botId: string): void {
  const bot = getDb().prepare('SELECT permission_tier FROM bots WHERE id=?').get(botId) as { permission_tier: BotPermissionTier } | undefined;
  if (!bot) throw new Error('Bot not found');
  getDb().prepare('UPDATE nodes SET bot_id=? WHERE id=?').run(botId, nodeId);
  writeBotPermission(nodeId, bot.permission_tier);
}

/**
 * Brings one Bot conversation to its Bot's current model and tier, from its
 * next turn on. Writes only what differs, so an unchanged tier keeps the
 * session's grants.
 */
export function followBotSettings(nodeId: string | null, botId: string): void {
  if (!nodeId) return;
  const bot = getDb().prepare('SELECT runtime_profile, permission_tier FROM bots WHERE id=?').get(botId) as
    { runtime_profile: string; permission_tier: BotPermissionTier } | undefined;
  const node = getNode(nodeId);
  if (!bot || !node || node.bot_id !== botId) return;
  const profile = JSON.parse(bot.runtime_profile) as BotRuntimeProfile;
  const pending = node.pending_model_change ? JSON.parse(node.pending_model_change) as BotPendingProfile : null;
  const next = pending
    ? { runtimeId: pending.runtimeId, modelId: pending.modelId, reasoning: pending.reasoning ?? null, providerId: pending.providerId ?? null }
    : { runtimeId: node.runtime_id, modelId: node.model_id, reasoning: node.reasoning ?? null, providerId: node.provider_id ?? null };
  if (next.runtimeId !== profile.runtimeId || next.modelId !== profile.modelId
    || next.reasoning !== (profile.reasoning ?? null) || next.providerId !== (profile.providerId ?? null)) {
    queueBotProfileChange(nodeId, profile);
  }
  const permission = nodePermissionForTier(bot.permission_tier);
  if (node.permission_mode !== permission.mode || (node.permission_approve_for_me === 1) !== permission.approveForMe) {
    writeBotPermission(nodeId, bot.permission_tier);
  }
}
