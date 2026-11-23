import { envPositiveInt } from '../config/env';

/**
 * How long every runtime's approvals wait for an answer
 * (MICHI_APPROVE_TIMEOUT_MS, default 5 minutes). Questions (ask_user and
 * the cards that ask through it) wait for the user with no time limit.
 */
export function approveTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
    return envPositiveInt('MICHI_APPROVE_TIMEOUT_MS', 5 * 60 * 1000, env);
}
