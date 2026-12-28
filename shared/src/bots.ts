/**
 * What a Bot is outside its work: the unit its texts are measured in, its
 * approval tiers, the model it runs on, and the event that says a Bot or its
 * work changed. Tasks, decisions and the tools are in botWork.ts.
 */

import type { WorkNow } from './botWork';

/** Length in Unicode code points, the unit every Bot limit uses. */
export function codePoints(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/** Trim to at most `max` code points; adds no ellipsis (callers that show a cut add their own). */
export function clipCodePoints(text: string, max: number): string {
  if (codePoints(text) <= max) return text;
  return Array.from(text).slice(0, max).join('');
}

/**
 * Approval tier (D16). Ask: the Bot can block or recommend, the user clicks.
 * Approve for me: the Bot approves local actions it can judge. Trust and YOLO
 * keep the chat modes of the same names for local actions. In every tier an
 * outbound action (send, post, publish, push, deploy) goes to the user.
 */
export const BOT_PERMISSION_TIERS = ['ask', 'approve_for_me', 'trust', 'yolo'] as const;
export type BotPermissionTier = (typeof BOT_PERMISSION_TIERS)[number];
/** New Bots, the built-in Michi included, start at Trust (owner 2026-12-18). */
export const BOT_DEFAULT_PERMISSION_TIER: BotPermissionTier = 'trust';

/** The node permission fields a tier maps to (nodes.permission_mode, nodes.permission_approve_for_me). */
export function nodePermissionForTier(tier: BotPermissionTier): { mode: 'ask' | 'trust' | 'yolo'; approveForMe: boolean } {
  switch (tier) {
    case 'ask': return { mode: 'ask', approveForMe: false };
    case 'approve_for_me': return { mode: 'ask', approveForMe: true };
    case 'trust': return { mode: 'trust', approveForMe: false };
    case 'yolo': return { mode: 'yolo', approveForMe: false };
  }
}

export interface BotRuntimeProfile {
  runtimeId: string;
  providerId?: string | null;
  modelId: string;
  reasoning?: string | null;
}

/**
 * Background feed event (POST /chats/background/subscribe) after a Bot or its
 * work changed. An invalidation only: open views refetch.
 */
export const BOTS_CHANGED_EVENT = 'bots_changed';

export interface BotsChangedEvent {
  /** work: tasks and decisions of the work model (botWork.ts). now: what one task is at; the frame carries it. */
  change: 'bot' | 'work' | 'now';
  botId: string;
  workspaceId: string;
  /** change 'now'. */
  now?: { taskId: string; now: WorkNow | null };
  at: number;
}

export function isBotsChangedEvent(value: unknown): value is BotsChangedEvent {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (e.change === 'bot' || e.change === 'work' || e.change === 'now')
    && typeof e.botId === 'string' && typeof e.workspaceId === 'string'
    && (e.change !== 'now' || (!!e.now && typeof (e.now as { taskId?: unknown }).taskId === 'string'));
}
