/**
 * spawn_branches' children: a chat under the spawning chat, in its tree,
 * whose first turn the backend starts itself. The child's session is opened
 * right away, by a native fork of the spawning chat when its runtime can,
 * otherwise as a new session that names it as the parent, with the profile a
 * new thread of that runtime gets (threadProfile.ts) and the parent's own
 * permission setting.
 *
 * A topic that names a delegation policy taskClass or profile runs its
 * child on that rule's runtime, model, reasoning and speed tier instead
 * (branchProfile): a pane the user can talk to, where spawn_agent would
 * start a subagent. Its access stays the chat's own permission setting.
 *
 * Windows only show the child: the node reaches every window through the
 * structure feed and the turn through the child's own stream. No window
 * sends the prompt, so two windows open on the parent cannot both send it.
 */
import { randomUUID } from 'node:crypto';
import type { DelegationProfileV1 } from 'michi-shared';
import type { StartedRequestedSelfTurn, StartRequestedSelfTurnArgs } from '../agents/chatHub';
import { startUnderRestoreLock } from '../agents/requestedTurnStart';
import type { AgentToolBridgeDeps } from '../agents/toolBridge';
import type { AgentRuntime, AgentSession } from '../agents/types';
import { getRuntime } from '../agents/registry';
import { LOCAL_AGENT_OWNER_ID } from './agentOwner';
import { resolveModel, resolveProvider, resolveReasoning } from './agentConfig';
import { writeNodeServiceTier } from './chatServiceTier';
import { effectiveDelegationPolicyForChat } from './delegationPolicies';
import { readNodePermissionSetting, writeNodePermissionMode } from './chatPermissions';
import { insertChildThreadNode, openChildThreadSession } from './childThreadSession';
import { getNode, getNodeSessionBinding, getWorkspace, type NodeRow } from './dbRepository';
import { log } from './logger';
import { tryForkChatSession } from './nativeFork';
import { spawnBranchesRefusal } from './spawnLimits';
import { isDbOpen } from './db';
import { resolveExecutorProfile } from './runs/callerContext';
import { syncRunHeader } from './runs/runDualWrite';
import { chatBranchRunId } from './runs/runSources';
import { resolveNewThreadProfile } from './threadProfile';

export type SpawnChildArgs = Parameters<AgentToolBridgeDeps['createChild']>[0];

export interface SpawnChildDeps {
  /** ChatHub.startRequestedSelfTurn. */
  startTurn(args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn>;
  /** Whether the opened session is still the live one (requestedTurnStart.isRegisteredLiveSession). */
  isLiveSession?: (session: AgentSession) => boolean;
  newTurnId?: () => string;
}

/** The spawning chat's node: the session's binding, or on the desktop the id itself. */
function spawnParentNode(parentChatId: string, ownerUserId: string | null | undefined): NodeRow | null {
  const binding = getNodeSessionBinding(parentChatId, ownerUserId ?? undefined);
  if (binding) return getNode(binding.nodeId);
  return process.env.MICHI_CLOUD === '1' ? null : getNode(parentChatId);
}

/** AgentToolBridgeDeps.spawnRefusal: the limits of services/spawnLimits.ts for the spawning chat. */
export function spawnRefusal(args: { parentChatId: string; ownerUserId?: string | null; requested: number }): string | null {
  const parent = spawnParentNode(args.parentChatId, args.ownerUserId);
  return parent ? spawnBranchesRefusal(parent.id, args.requested) : null;
}

type BranchRole = NonNullable<SpawnChildArgs['role']>;

const BRANCH_ROLE_FIX = 'Name a taskClass or a profile of the chat\'s delegation policy, or leave both out to branch on this chat\'s runtime';

/** What a topic's taskClass or profile picks under the spawning chat's delegation policy, or why it cannot. */
function branchProfile(parent: NodeRow, ownerUserId: string | null | undefined, role: BranchRole): { profile: DelegationProfileV1 } | { refusal: string } {
  const refuse = (message: string, fix = BRANCH_ROLE_FIX) => ({ refusal: `spawn_branches: ${message}. Fix: ${fix}` });
  if (role.taskClass && role.profile) return refuse('a topic names both taskClass and profile', 'Name one of them');
  const owner = process.env.MICHI_CLOUD === '1' ? ownerUserId ?? '' : LOCAL_AGENT_OWNER_ID;
  const policy = effectiveDelegationPolicyForChat(owner, parent.id);
  if (!policy) return refuse('this chat has no delegation policy', 'Leave taskClass and profile out');
  const target = role.profile ? { profile: role.profile } : { taskClass: role.taskClass ?? '' };
  const resolved = resolveExecutorProfile(policy, target);
  if (!resolved.ok) {
    const field = role.profile ? 'profile' : 'taskClass';
    const choices = role.profile ? Object.keys(policy.profiles) : policy.rules.map((rule) => rule.taskClass);
    return refuse(`the delegation policy has no ${field} "${role[field]}"`, `Use one of: ${choices.join(', ') || 'none'}`);
  }
  const { profile } = resolved;
  if (!getRuntime(profile.runtimeId)) return refuse(`the runtime ${profile.runtimeId} is not available`, 'Branch without taskClass or profile, or turn that runtime on');
  return { profile };
}

/** AgentToolBridgeDeps.branchRoleRefusal: whether a topic's taskClass or profile resolves for the spawning chat. */
export function branchRoleRefusal(args: { parentChatId: string; ownerUserId?: string | null; role: BranchRole }): string | null {
  const parent = spawnParentNode(args.parentChatId, args.ownerUserId);
  if (!parent) return null;
  const resolved = branchProfile(parent, args.ownerUserId, args.role);
  return 'refusal' in resolved ? resolved.refusal : null;
}

export async function createSpawnChild(
  parentRuntime: AgentRuntime,
  args: SpawnChildArgs,
  deps: SpawnChildDeps,
): Promise<{ chatId: string; nodeId: string }> {
  const parentNode = spawnParentNode(args.parentChatId, args.ownerUserId);
  if (!parentNode) throw new Error(`spawn parent node not found for ${args.parentChatId}`);
  const workspace = getWorkspace(parentNode.workspace_id);
  if (!workspace) throw new Error(`spawn workspace ${parentNode.workspace_id} not found`);
  const owner = workspace.owner_user_id ?? null;
  const userId = process.env.MICHI_CLOUD === '1' ? owner ?? undefined : undefined;
  const role = args.role ? branchProfile(parentNode, args.ownerUserId, args.role) : null;
  if (role && 'refusal' in role) throw new Error(role.refusal);
  const chosen = role?.profile;
  const runtime = chosen ? getRuntime(chosen.runtimeId) ?? parentRuntime : parentRuntime;
  const profile = await resolveNewThreadProfile(runtime, {
    providerId: chosen?.providerId ?? (resolveProvider(runtime.id, userId) || null),
    modelId: chosen?.modelId ?? (resolveModel(runtime.id, userId) || null),
    reasoning: chosen?.reasoning ?? resolveReasoning(runtime.id, userId) ?? null,
  });
  const nodeId = `n-${randomUUID()}`;
  // The child copies the parent's own setting, not its effective mode, as a
  // multi-model branch does: it follows the global setting while the parent does.
  const permission = readNodePermissionSetting(parentNode.id, userId);
  insertChildThreadNode({ parent: parentNode, childNodeId: nodeId, title: args.title, createdAt: Date.now() });
  const { session, release } = await openChildThreadSession({
    runtime, childNodeId: nodeId, workspaceId: parentNode.workspace_id, owner, profile,
    seed: () => {
      writeNodePermissionMode(nodeId, permission.mode, userId, false, permission.approveForMe);
      // The rule's speed tier (Codex: Ultrafast); the runtime sends it only while the model lists it.
      if (chosen?.serviceTier) writeNodeServiceTier(nodeId, chosen.serviceTier, userId);
    },
    open: async () => {
      const sessionOptions = {
        cwd: args.cwd,
        parentChatId: args.parentChatId,
        enableFollowUps: args.enableFollowUps,
        sessionId: nodeId,
        workspaceId: parentNode.workspace_id,
        ownerUserId: owner,
        model: profile.modelId, provider: profile.providerId, reasoning: profile.reasoning,
      };
      return await tryForkChatSession(runtime, sessionOptions) ?? await runtime.newSession(sessionOptions);
    },
  });
  // The child's thread Run header (runs/runSources.ts): queued now, running
  // once its first turn began, and settled with that turn alone; the user's
  // later chat there leaves it. A failed header write is only logged.
  const header = chatBranchRunId(nodeId);
  const syncHeader = () => { if (isDbOpen()) syncRunHeader(header); };
  syncHeader();
  const turnId = (deps.newTurnId ?? randomUUID)();
  // The turn registers while the restore lock is still held, so a POST
  // /message for the child in between gets 409 instead of starting first.
  const start = startUnderRestoreLock(release, session, deps.isLiveSession, () => deps.startTurn({
    chatId: session.id,
    nodeId,
    ownerUserId: args.ownerUserId ?? owner,
    turnId,
    text: args.prompt,
    displayText: args.prompt,
    // Its first message names the chat that spawned it.
    userMetadata: { startedFrom: { kind: 'thread', fromNodeId: parentNode.id, fromTitle: parentNode.title ?? '' } },
    session,
  }));
  try {
    const started = await start;
    syncHeader();
    void started.done.then(syncHeader, syncHeader);
  } catch (error) {
    // The child stays, empty, for the user to write in.
    log.warn('chat', 'spawned child turn failed to begin', {
      nodeId, turnId, error: error instanceof Error ? error.message : String(error),
    });
  }
  return { chatId: session.id, nodeId };
}
