import type { Response } from 'express';
import { getNode, type NodeRow } from '../../repository/nodes';
import { getNodeSessionBinding } from '../../repository/ownership';

export class BotSettingsError extends Error {
  readonly code = 'bot_settings';
  constructor() { super('Change it in Bot settings'); }
}

export function assertChatSettingsEditable(node: NodeRow | null): void {
  if (node?.bot_id) throw new BotSettingsError();
}

export function refuseBotSettings(res: Response, identifier: string, userId?: string | null): boolean {
  const binding = getNodeSessionBinding(identifier, userId);
  if (!binding || !getNode(binding.nodeId)?.bot_id) return false;
  res.status(409).json({ error: 'Change it in Bot settings', code: 'bot_settings' });
  return true;
}

/**
 * A Bot's conversation opens on the settings stored for it. A window repeats
 * the ones it last read, which the Bot's page or another window may have
 * changed since: that is no choice, so the stored ones take their place in
 * `body`. One made for this conversation alone is refused.
 */
export function openOnBotSettings(res: Response, node: NodeRow, body: Record<string, unknown>, userId?: string | null): boolean {
  if (!node.bot_id) return false;
  if (body.agentDefinitionId || body.modeId || body.manualModelSelection === true) return refuseBotSettings(res, node.id, userId);
  const stored: Record<string, unknown> = {
    runtimeId: node.runtime_id, providerId: node.provider_id, modelId: node.model_id, model: node.model_id,
    reasoning: node.reasoning, permissionMode: node.permission_mode, approveForMe: node.permission_approve_for_me === 1,
  };
  for (const [key, value] of Object.entries(stored)) {
    if (value == null) delete body[key]; else body[key] = value;
  }
  return false;
}
