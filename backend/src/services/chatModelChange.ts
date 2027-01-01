import { isReasoningLevel, parsePendingChatModelChange, type ChatModelSelectionResponse, type PendingChatModelChange, type RuntimeWarning } from 'michi-shared';
import type { AgentSession } from '../agents/types';
import { getRuntime } from '../agents/registry';
import { getModelReasoningOptions } from '../agents/modelReasoning';
import { getNode, type NodeRow } from './repository/nodes';
import { getDb } from './db';
import { getAgentConfig, resolveRuntimeProfile } from './agentConfig';
import { acquireSessionRestoreLock } from './nativeResume';
import { persistResumeBinding } from './persistResumeBinding';
import { recordStructureChange } from './structureEvents';
import { userSentRunningTurn } from './turnGuard';
import { assertChatSettingsEditable, type BotPendingProfile } from './bots/registry/settings';

/** Kept separate from the settings dispatch table: these two keys share one pending selection. */
export async function applyChatModelChange(change: { key: 'chat.model' | 'chat.reasoning'; expected: string; value: string },
  nodeId: string, userId?: string) {
  const release = await acquireSessionRestoreLock(nodeId);
  try {
    const node = getNode(nodeId);
    if (!node || !userSentRunningTurn(nodeId)) return { key: change.key, status: 'unavailable' };
    if (node.bot_id) return { key: change.key, status: 'refused', code: 'bot_settings', error: 'This is a Bot’s conversation: change its model with edit_bot' };
    const selection = chatModelSelection(node, userId);
    const previous = change.key === 'chat.model' ? selection.modelId : selection.reasoning;
    if (change.expected !== String(previous) || pendingChatModel(node)?.source === 'user') {
      return { key: change.key, status: 'conflict', current: previous };
    }
    try {
      const next = await queueChatModelChange(node, change.key === 'chat.model'
        ? { modelId: change.value } : { reasoning: change.value === 'null' ? null : change.value }, 'agent', userId);
      return { key: change.key, status: 'applied', previous,
        value: change.key === 'chat.model' ? next.modelId : next.reasoning, applies: 'Next turn in this conversation' };
    } catch (error) {
      return { key: change.key, status: 'invalid', error: (error as Error).message };
    }
  } finally { release(); }
}

/** Synchronous, for the turn boundary: a turn with nothing pending starts without awaiting. */
export function hasPendingChatModel(nodeId: string): boolean {
  const node = getNode(nodeId);
  return !!node && pendingChatModel(node) !== null;
}

export function pendingChatModel(node: NodeRow): BotPendingProfile | null {
  const pending = parsePendingChatModelChange(node.pending_model_change);
  if (!pending || (!node.bot_id && pending.runtimeId !== node.runtime_id)) return null;
  if (!node.bot_id) return pending;
  const raw = JSON.parse(node.pending_model_change!);
  return { ...pending, ...(Object.hasOwn(raw, 'providerId') ? { providerId: raw.providerId } : {}) };
}

export function chatModelSelection(node: NodeRow, userId?: string) {
  const pending = pendingChatModel(node);
  const runtimeId = pending?.runtimeId ?? node.runtime_id ?? getAgentConfig(userId).runtime;
  const profile = resolveRuntimeProfile(runtimeId, getRuntime(runtimeId)?.capabilities.providerModels === true, {
    providerId: node.provider_id, modelId: node.model_id,
    reasoning: isReasoningLevel(node.reasoning) ? node.reasoning : null,
  }, userId);
  return { runtimeId, modelId: pending ? pending.modelId : profile.modelId,
    reasoning: pending ? pending.reasoning : profile.reasoning };
}

export function chatModelSelectionResponse(node: NodeRow): ChatModelSelectionResponse {
  return { currentModelId: node.model_id ?? null,
    reasoning: isReasoningLevel(node.reasoning) ? node.reasoning : null,
    pendingModelChange: pendingChatModel(node) };
}

function changed(node: NodeRow): void {
  recordStructureChange({ entity: 'node', op: 'updated', workspaceId: node.workspace_id,
    treeId: node.tree_id ?? undefined, nodeId: node.id });
}

export function clearPendingChatModel(node: NodeRow): void {
  if (!node.pending_model_change) return;
  getDb().prepare('UPDATE nodes SET pending_model_change = NULL WHERE id = ?').run(node.id);
  changed(node);
}

/** Caller holds the restore lock. The provider and runtime always remain the chat's. */
export async function queueChatModelChange(node: NodeRow, patch: { modelId?: string; reasoning?: string | null },
  source: 'agent' | 'user', userId?: string): Promise<PendingChatModelChange> {
  assertChatSettingsEditable(node);
  const runtime = node.runtime_id && getRuntime(node.runtime_id);
  if (!runtime) throw new Error('This conversation has no available runtime.');
  const current = chatModelSelection(node, userId);
  const modelId = patch.modelId ?? current.modelId;
  const models = runtime.listModels ? await runtime.listModels({ provider: node.provider_id ?? undefined }) : [];
  if (patch.modelId !== undefined && (!modelId || !models.some(model => model.id === modelId))) {
    throw new Error('Choose a model listed for this conversation’s runtime and provider.');
  }
  const requested = patch.reasoning !== undefined ? patch.reasoning : current.reasoning;
  if (requested !== null && requested !== undefined && !isReasoningLevel(requested)) {
    throw new Error('Choose a supported reasoning effort.');
  }
  const options = await getModelReasoningOptions(runtime, modelId, node.provider_id, requested);
  if (options.modelId !== modelId || (isReasoningLevel(patch.reasoning) && !options.levels.includes(patch.reasoning))) {
    throw new Error('This model does not support the requested selection.');
  }
  if (source === 'agent' && !userSentRunningTurn(node.id)) throw new Error('The user’s turn has ended.');
  const selection: PendingChatModelChange = { runtimeId: runtime.id, modelId,
    reasoning: options.value ?? null, source };
  const running = chatModelSelection({ ...node, pending_model_change: null }, userId);
  // A model without reasoning levels resolves to null; it still matches the running selection.
  if (selection.modelId === running.modelId && (selection.reasoning === null || selection.reasoning === running.reasoning)) {
    clearPendingChatModel(node);
    return selection;
  }
  getDb().prepare('UPDATE nodes SET pending_model_change = ? WHERE id = ?').run(JSON.stringify(selection), node.id);
  changed(node);
  return selection;
}

export type RestoreChatModel = (nodeId: string, selection: PendingChatModelChange, ownerUserId: string | null) => Promise<AgentSession>;

/** The same model/binding write is used by the picker and next-turn application. Caller holds the restore lock. */
export async function setChatSessionModel(node: NodeRow, session: AgentSession, modelId: string): Promise<void> {
  assertChatSettingsEditable(node);
  return setSessionModel(node, session, modelId);
}

async function setSessionModel(node: NodeRow, session: AgentSession, modelId: string): Promise<void> {
  if (!session.setModel) throw new Error('Active session does not support runtime model switching');
  await session.setModel(modelId);
  await persistResumeBinding(node.id, session, { runtimeId: session.runtimeId, modelId,
    providerId: node.provider_id ?? null, reasoning: isReasoningLevel(node.reasoning) ? node.reasoning : null }, null);
}

/** Runs only at an admitted prompt boundary, never on renderer teardown or visible completion. */
export async function applyPendingChatModel(nodeId: string, session: AgentSession, ownerUserId: string | null,
  restore: RestoreChatModel, isCurrent: () => boolean = () => true): Promise<{ session: AgentSession; warning?: RuntimeWarning }> {
  const release = await acquireSessionRestoreLock(nodeId);
  try {
    if (!isCurrent()) return { session };
    const node = getNode(nodeId);
    const pending = node && pendingChatModel(node);
    if (!node || !pending) return { session };
    // Consume before any asynchronous runtime work: a failed application is never retried by another turn.
    clearPendingChatModel(node);
    try {
      if (session.runtimeId !== pending.runtimeId && !node.bot_id) throw new Error('The conversation runtime changed.');
      if (session.runtimeId === pending.runtimeId && (!node.bot_id || (pending.providerId ?? null) === (node.provider_id ?? null))
        && session.setModel && (node.reasoning ?? null) === pending.reasoning && pending.modelId) {
        await setSessionModel(node, session, pending.modelId);
      } else {
        session = await restore(nodeId, pending, ownerUserId);
      }
      return { session };
    } catch {
      // Restoring the old selection also undoes a setModel that succeeded before its binding write failed.
      const previous: BotPendingProfile = { runtimeId: session.runtimeId, modelId: node.model_id ?? null,
        reasoning: isReasoningLevel(node.reasoning) ? node.reasoning : null, source: 'user',
        ...(node.bot_id ? { providerId: node.provider_id ?? null } : {}) };
      session = await restore(nodeId, previous, ownerUserId);
      return { session, warning: { source: 'michi', category: 'configuration', code: 'model_change_failed',
        message: 'Could not apply the requested model or reasoning effort. This turn uses the previous selection.' } };
    }
  } finally { release(); }
}
