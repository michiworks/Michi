import type { WorkflowScriptSource } from 'michi-shared';
import { AGENT_RUNS_PREF } from '../customAgentsFeatureGate';

export interface WorkflowRequirements {
  source: WorkflowScriptSource | null;
  usesAgentSteps: boolean;
}

/** Workflows run while Settings › Agents › Use agents is on, as Agent Runs do. */
export class ScriptWorkflowsFeatureGate {
  private agents = false;
  private approval = false;

  /** Settings › Agents › Ask before multi-step work. */
  needsApproval(): boolean {
    return this.approval;
  }

  isEnabled(): boolean {
    return this.agents;
  }

  /** A built-in script that starts no Agent Run (a multi-model plan) runs with agents off too. */
  allowsRun({ source, usesAgentSteps }: WorkflowRequirements): boolean {
    return this.agents || (source === 'builtin' && !usesAgentSteps);
  }

  /** Reads both switches from the server prefs; true when which runs are allowed changed. */
  apply(prefs: Record<string, unknown> | null): boolean {
    this.approval = prefs?.workflowsNeedApproval === true;
    const agents = prefs?.[AGENT_RUNS_PREF] === true;
    const changed = agents !== this.agents;
    this.agents = agents;
    return changed;
  }
}

/** The backend's gate: server.ts applies the prefs at boot and on every prefs write. */
export const scriptWorkflowsFeature = new ScriptWorkflowsFeatureGate();
