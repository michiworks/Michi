import { executionEnvironmentAccess, runtimeShortLabel } from 'michi-shared';
import type { AgentRunDtoV1, AgentRunStatus, RuntimeProfileV1 } from 'michi-shared';
import type {
  AgentResourceIdentity,
  LocatedAgentResource,
} from '../../../state/agentIdentity';
import { identityOf } from '../../../state/agentIdentity';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { folderCountLabel, taskClassLabel, tierLabel } from '../delegation/delegationPresentation';

export type LocatedAgentRun = LocatedAgentResource<AgentRunDtoV1>;

export const RUN_STATUS_LABEL: Record<AgentRunStatus, string> = {
  queued: 'Queued', preparing: 'Preparing', running: 'Running', waiting: 'Waiting',
  recovering: 'Recovering', completed: 'Done', failed: 'Failed', cancelled: 'Stopped',
};

export function runIdentity(run: LocatedAgentRun): AgentResourceIdentity {
  return identityOf(run);
}

/**
 * "Codex gpt-6.1-sol": the runtime's short name, then the model without its
 * vendor prefix. The provider is left to the Run's metadata (its Provider row).
 */
export function profileLabel(profile: RuntimeProfileV1): string {
  const runtime = runtimeShortLabel(profile.runtimeId) ?? profile.runtimeId;
  if (!profile.modelId) return runtime;
  // No catalog here (a card per run): the id reads as a name once "openai." or "us.amazon." is off it.
  const model = modelDisplayLabel(profile.runtimeId, profile.modelId, []).replace(/^(?:[a-z]+\.)+(?=[a-z])/, '');
  return `${runtime} ${model}`;
}

export function runtimeProfileLabel(run: AgentRunDtoV1): string {
  return profileLabel(run.effectiveDefinition.runtimeProfile);
}

/**
 * The Run's name as a title. A one-off Run under a delegation policy is named
 * for its task class (simple_research → "Simple research"); a saved agent's
 * name is someone's words and stays as written, "reviewer" included.
 */
export function runDisplayName(run: AgentRunDtoV1): string {
  const name = run.effectiveDefinition.name;
  return run.definitionId === null && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(name) ? taskClassLabel(name) : name;
}

/** Where the Run works: "Read-only", "Git worktree", or "In place" when it writes the workspace folder itself; with its folder count when it writes only some. */
export function environmentLabel(run: AgentRunDtoV1): string {
  const environment = run.executionEnvironment;
  if (executionEnvironmentAccess(environment) === 'read_only') return 'Read-only';
  const where = environment.kind === 'git_worktree' ? 'Git worktree' : 'In place';
  const folders = environment.writable?.length;
  return folders ? `${where} · ${folderCountLabel(folders)}` : where;
}

/**
 * The Run's speed tier: the one it asked for, or the standard speed it runs at
 * when its model does not offer that tier. Null for a Run at standard speed.
 */
export function serviceTierLabel(run: AgentRunDtoV1): string | null {
  const requested = run.serviceTier?.requested ?? run.effectiveDefinition.runtimeProfile.serviceTier;
  if (!requested) return null;
  const name = tierLabel(requested);
  return run.serviceTier?.actual === null ? `Standard (${name} unavailable)` : name;
}
