import type { SessionMode } from '../types';
import type { PermissionOption } from '../../services/chatEvents';

/**
 * Pi chat work modes, shown where Kiro lists its agents (the same contract as
 * Claude's, runtime/src/adapters/claude/claudeModes.ts). A work mode is
 * separate from the approval policy (Ask / Trust / YOLO): Plan refuses every
 * call that is not read-only until the user approves a plan.
 */
export type PiWorkMode = 'default' | 'plan';

export const PI_MODES: readonly (SessionMode & { id: PiWorkMode; label: string; description: string })[] = Object.freeze([
    { id: 'default', label: 'Default', description: 'Pi works under the chat\'s approval mode' },
    { id: 'plan', label: 'Plan', description: 'Pi explores read-only and proposes a plan; you approve it before it makes changes' },
]);

export function isPiWorkMode(value: unknown): value is PiWorkMode {
    return value === 'default' || value === 'plan';
}

/** The tool that ends planning: it shows the plan and asks the user to approve it. */
export const PI_EXIT_PLAN_TOOL = 'exit_plan_mode';

/** Reviewing a plan is the user's decision in every approval mode: no policy, grant or session trust answers it. */
export const PI_PLAN_REVIEW_OPTIONS: PermissionOption[] = [
    { optionId: 'reject_once', name: 'Keep planning', kind: 'reject_once' },
    { optionId: 'allow_once', name: 'Approve plan', kind: 'allow_once' },
];

export const PLAN_REJECTED = 'The user did not approve the plan. Stay in plan mode and wait for their feedback before continuing.';
export const PLAN_APPROVED = 'Plan approved; proceed.';
export const NOT_IN_PLAN_MODE = 'Not in plan mode';
export const PLAN_MODE_BLOCKED = 'Plan mode is read-only: present a plan and call exit_plan_mode before changing anything.';

/** The per-turn instruction of a chat in Plan mode, ahead of the person's message. */
export function planModeTurnNote(): string {
    return '[Plan mode is on. Explore read-only (read, grep, ls, find, read-only commands) and do not change anything. '
        + `When the plan is ready, call ${PI_EXIT_PLAN_TOOL} with the full plan; the user reviews it and approves before you make any change. `
        + 'If it is not approved, stay in plan mode and revise it from their feedback.]\n\n';
}
