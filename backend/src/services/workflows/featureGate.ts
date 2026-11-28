import type { ServerPrefKey, WorkflowScriptSource } from 'michi-shared';
import { AGENT_RUNS_PREF } from '../customAgentsFeatureGate';

/** The server pref behind Settings › Experimental › Workflows. */
const SCRIPT_WORKFLOWS_PREF: ServerPrefKey = 'enableScriptWorkflows';

export interface WorkflowRequirements {
  source: WorkflowScriptSource | null;
  usesAgentSteps: boolean;
}

export class ScriptWorkflowsFeatureGate {
  private scripts = false;
  private agentRuns = false;

  /** The existing agent tool catalog needs both features. */
  isEnabled(): boolean {
    return this.scripts && this.agentRuns;
  }

  allowsRun({ source, usesAgentSteps }: WorkflowRequirements): boolean {
    return (source === 'builtin' || this.scripts) && (!usesAgentSteps || this.agentRuns);
  }

  /** Either switch can change which live runs are allowed. */
  apply(prefs: Record<string, unknown> | null): boolean {
    const scripts = prefs?.[SCRIPT_WORKFLOWS_PREF] === true;
    const agentRuns = prefs?.[AGENT_RUNS_PREF] === true;
    const changed = scripts !== this.scripts || agentRuns !== this.agentRuns;
    this.scripts = scripts;
    this.agentRuns = agentRuns;
    return changed;
  }
}

/** The backend's gate: server.ts applies the prefs at boot and on every prefs write. */
export const scriptWorkflowsFeature = new ScriptWorkflowsFeatureGate();
