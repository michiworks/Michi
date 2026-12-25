import { createHash } from 'node:crypto';
import { nodePermissionForTier, type BotPermissionTier, type EffectiveAgentDefinitionV1 } from 'michi-shared';
import type { PrimaryAgentBinding } from '../services/chatManager';
import { BotError } from '../services/bots/contract';
import { isBotNode } from '../services/bots/nodeRows';
import { workCaller } from '../services/bots/work/caller';
import { botRow } from '../services/bots/work/rows';
import { botProfile } from '../services/bots/work/snapshot';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import { botInstructions } from './botInstructions';
import { BOT_MAIN_TOOL_NAMES } from './botTools';

/**
 * The session of a Bot's conversation, opened where a primary agent's is;
 * who it is and what it may do come from the rows. A side talk opened from
 * one is an ordinary conversation in the Bot's runtime.
 */
export function botSessionBinding(nodeId: string, ownerUserId: string): (PrimaryAgentBinding & {
  permission: ReturnType<typeof nodePermissionForTier>; permissionTier: BotPermissionTier;
}) | null {
  const caller = workCaller(nodeId, ownerUserId);
  // An archived Bot's, or another owner's: never opened as an ordinary conversation with every tool.
  if (!caller && isBotNode(nodeId)) throw new BotError('unavailable', 'This Bot is archived.');
  if (!caller || caller.role === 'branch') return null;
  const bot = botProfile(botRow(caller.ownerUserId, caller.botId)), { role } = caller;
  const layer = role === 'main' ? 'main' : 'task', instructions = botInstructions(bot, role);
  const profileHash = createHash('sha256').update(JSON.stringify([bot.runtime, bot.permissionTier, layer, instructions, BOT_MAIN_TOOL_NAMES])).digest('hex');
  const effectiveDefinition: EffectiveAgentDefinitionV1 = {
    version: 1, name: bot.name, description: bot.charter, instructions,
    runtimeProfile: { version: 1, ...bot.runtime, reasoning: bot.runtime.reasoning as EffectiveAgentDefinitionV1['runtimeProfile']['reasoning'] },
    fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: DEFAULT_PLATFORM_POLICY,
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: layer === 'task', allowArtifactContext: layer === 'task', maxEstimatedChars: 10000 },
  };
  return {
    definitionId: null, definitionRevision: bot.revision, effectiveDefinition, profileHash,
    permission: nodePermissionForTier(bot.permissionTier), permissionTier: bot.permissionTier,
    sessionOptions: {
      bootstrapInstructions: instructions, profileHash,
      enableFollowUps: false,
      toolProfile: {
        capabilitySnapshot: { bot: { layer, instructions } },
        ...(layer === 'main' ? { restricted: true, allowedToolNames: [...BOT_MAIN_TOOL_NAMES] } : {}),
      },
    },
  };
}
