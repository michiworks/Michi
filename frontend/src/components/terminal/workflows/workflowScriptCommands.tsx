import { createContext, useContext, useMemo } from 'react';
import type { WorkflowScriptSource, WorkflowTemplateShapeV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import type { WorkflowSaveTarget } from './WorkflowSaveRow';

/**
 * The script-workflow commands the cards offer and the backend carries out:
 * the seams the cards read, filled from the workflow domain by
 * WorkflowScriptProviders (save on POST /workflows/save, Apply and Discard
 * on /workflow-scripts/:runId/apply|discard, Check now and Stop waiting as
 * the run's check_wait and stop_wait actions; the library on GET /workflows
 * with trust and revoke). A card shows a control only for a command it is
 * given, so nothing here pretends to act. Start, Cancel and the plan's model
 * edits are not here: the plan card has its own (useWorkflowPlanCommands).
 * Refresh Authentication has no provider: Michi cannot sign in to Authentication for the
 * user, so the paused row has no button for it.
 */

/** One run's commands. Each is optional: a missing one is a control the card leaves out. */
export interface WorkflowScriptRunCommands {
  /** U13: save the run's script as /name in the repo or for the user, trusting this version. */
  save?: (target: WorkflowSaveTarget) => void;
  /** U12: put every worktree's changes into this checkout; a conflicting step is left out. */
  apply?: () => void;
  discard?: () => void;
  /** U12: open the changes in the diff pane. */
  reviewDiff?: () => void;
  /** U5: check a wait now, or stop waiting (the run goes on without it). */
  checkWait?: (nodeId: string) => void;
  stopWait?: (nodeId: string) => void;
  /** U5: sign in to Authentication again, so paused waits resume. */
  refreshAuthentication?: () => void;
  /** U16: run one failed step again; the rest replays from the log. */
  retryStep?: (nodeId: string) => void;
}

export interface WorkflowScriptCommandSource {
  commandsFor(identity: AgentResourceIdentity): WorkflowScriptRunCommands;
}

export const WorkflowScriptCommandsContext = createContext<WorkflowScriptCommandSource | null>(null);

const NONE: WorkflowScriptRunCommands = {};

/** The run's commands; none without a provider. Identity-stable per run. */
export function useWorkflowScriptCommands(identity: AgentResourceIdentity | null): WorkflowScriptRunCommands {
  const source = useContext(WorkflowScriptCommandsContext);
  const conn = identity?.backendConnectionId;
  const id = identity?.id;
  return useMemo(() => (source && conn !== undefined && id !== undefined ? source.commandsFor({ backendConnectionId: conn, id }) : NONE), [source, conn, id]);
}

/** A template in the library (Settings › Skills), as the page lists it. */
export interface WorkflowLibraryEntry {
  name: string;
  description: string;
  source: WorkflowScriptSource;
  /** A same-name template higher up (repo over personal over built-in) hides this one. */
  shadowed?: boolean;
  /**
   * trusted: this version runs without a plan card. changed: trusted once,
   * the file changed since. untrusted: never trusted. Built-ins are never
   * trusted: they come with Michi and start directly unless another
   * approval rule applies.
   */
  trust: 'trusted' | 'changed' | 'untrusted';
  /** The trust record, for Revoke. */
  trustId?: string;
  /** Of the file as listed. */
  sha256?: string;
  /** When an agent should pick it (meta.whenToUse). */
  whenToUse?: string;
  /** Relative to its source directory: `<name>.js`. */
  relPath?: string;
  /** Its steps and roles as meta writes them; absent when meta is not a plain literal. */
  shape?: WorkflowTemplateShapeV1;
}

/**
 * What to review before trusting: a unified diff, the version's sha256 that
 * Trust then sends, and `whole` when the diff is the whole file (the backend
 * keeps no copy of a trusted version to compare with).
 */
export interface WorkflowLibraryReview {
  diff: string;
  sha256?: string;
  whole?: boolean;
}

/** What Settings › Skills reads and changes; only this page changes trust (the UI token). */
export interface WorkflowLibrarySource {
  list(workspaceId: string | null): Promise<WorkflowLibraryEntry[]>;
  review(entry: WorkflowLibraryEntry, workspaceId: string | null): Promise<WorkflowLibraryReview>;
  /** Trusts the version reviewed: `sha256` from its review, else the one listed. */
  trust(entry: WorkflowLibraryEntry, workspaceId: string | null, sha256: string): Promise<void>;
  revoke(entry: WorkflowLibraryEntry, workspaceId: string | null): Promise<void>;
}

export const WorkflowLibraryContext = createContext<WorkflowLibrarySource | null>(null);

/** The library's source; null where none is provided (the group is left out). */
export function useWorkflowLibrarySource(): WorkflowLibrarySource | null {
  return useContext(WorkflowLibraryContext);
}
