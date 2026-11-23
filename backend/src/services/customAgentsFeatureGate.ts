import type { ServerPrefKey } from 'michi-shared';

/** The server pref behind Settings › Experimental › Agent Runs. */
export const AGENT_RUNS_PREF: ServerPrefKey = 'enableAgentRuns';

/** The one switch for Custom Agents — Agent definitions, Agent Runs, the
 *  Agent Run tools and delegation policies. */
export interface CustomAgentsFeatureControl {
  isEnabled(): boolean;
}

/**
 * Settings › Experimental turns the feature on and off without a restart, as
 * other server preferences. Off until the server
 * pref is exactly true.
 */
export class CustomAgentsFeatureGate implements CustomAgentsFeatureControl {
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Reads the switch from the server prefs; true when it changed. */
  apply(prefs: Record<string, unknown> | null): boolean {
    const on = prefs?.[AGENT_RUNS_PREF] === true;
    const changed = on !== this.enabled;
    this.enabled = on;
    return changed;
  }
}

/** The backend's gate: server.ts applies the prefs at boot and on every prefs write. */
export const customAgentsFeature = new CustomAgentsFeatureGate();
