import { USER_INSTRUCTIONS_MAX_LENGTH } from 'michi-shared';
import { readPrefs } from '../services/prefsConfig';
import { isMaintenanceProfile } from './maintenancePolicy';
import { isCompanionProfile } from '../assistant/policy';
import type { RuntimeToolProfile } from './types';

/**
 * Settings › Runtime & model › Your instructions: how the user wants agents
 * to work with them, kept in this machine's config.json prefs. Read when a
 * session starts, so an edit reaches new chats, not running ones.
 */
export function readUserInstructions(): string | null {
  const value = readPrefs()?.userInstructions;
  if (typeof value !== 'string') return null;
  const text = value.trim().slice(0, USER_INSTRUCTIONS_MAX_LENGTH).trim();
  return text || null;
}

/**
 * The user's instructions for a session that works with the user: every
 * chat, the Michi assistant included, on any runtime. Pages upkeep and
 * check-ins get none; a check-in follows the rules in Settings › <name>.
 */
export function userInstructionsFor(profile: RuntimeToolProfile | null | undefined): string | null {
  if (isMaintenanceProfile(profile) || isCompanionProfile(profile)) return null;
  return readUserInstructions();
}
