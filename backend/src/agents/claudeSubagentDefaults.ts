import { CLAUDE_SUBAGENT_EFFORTS, type ClaudeSubagentEffort } from 'michi-shared';
import { readPrefs } from '../services/prefsConfig';

/**
 * Settings › Runtime & model › Claude subagent defaults, as the variables the Claude
 * CLI reads: CLAUDE_CODE_SUBAGENT_MODEL and CLAUDE_CODE_SUBAGENT_EFFORT. They
 * give a subagent or workflow agent its model and effort only when nothing
 * else names one (the spawning call, the agent's definition), so a chat's
 * own model and effort stay as they are. A running CLI keeps the values it
 * started with.
 */
interface ClaudeSubagentDefaults {
  model: string | null;
  effort: ClaudeSubagentEffort | null;
}

// A model id or alias as the CLI takes it ('sonnet', 'claude-opus-5-5[1m]', an inference-profile ARN).
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;

function readDefaults(prefs: Record<string, unknown> | null): ClaudeSubagentDefaults {
  const model = typeof prefs?.claudeSubagentModel === 'string' ? prefs.claudeSubagentModel.trim() : '';
  const effort = prefs?.claudeSubagentEffort;
  return {
    model: MODEL_ID.test(model) ? model : null,
    effort: (CLAUDE_SUBAGENT_EFFORTS as readonly unknown[]).includes(effort) ? effort as ClaudeSubagentEffort : null,
  };
}

/**
 * The variables for a Claude spawn, read from the prefs at each one. An
 * unset default adds none, so a value the user exported in their own
 * environment still applies.
 */
export function claudeSubagentEnv(prefs: Record<string, unknown> | null = readPrefs()): Record<string, string> {
  const { model, effort } = readDefaults(prefs);
  return {
    ...(model ? { CLAUDE_CODE_SUBAGENT_MODEL: model } : {}),
    ...(effort ? { CLAUDE_CODE_SUBAGENT_EFFORT: effort } : {}),
  };
}

/**
 * Follows the setting across PUT /prefs: changed() is true once per new
 * value, so the host replaces the warm processes started with the old one.
 */
export function claudeSubagentDefaultsTracker(prefs: Record<string, unknown> | null = readPrefs()): { changed(prefs: Record<string, unknown> | null): boolean } {
  let last = readDefaults(prefs);
  return {
    changed(next) {
      const value = readDefaults(next);
      if (value.model === last.model && value.effort === last.effort) return false;
      last = value;
      return true;
    },
  };
}
