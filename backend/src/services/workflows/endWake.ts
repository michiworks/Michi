/**
 * Plan §3.2 step 7: a script run that ended wakes the chat that started it,
 * with one turn Michi requests there: how it ended, its result in short (or
 * the text it deliver()ed, as compare.js delivers its synthesis) and its
 * Changes (U12). It is a wake (services/wakes/): the run owes it in the same
 * transaction as its terminal state (owe), so a crash before the end's apply
 * hook finished cannot lose it, and the wake dispatcher delivers it once
 * that hook is done (ready), or at the next boot. The prompt is rendered at
 * delivery from the run as stored, so it carries the Changes apply wrote.
 *
 * A run the user stopped wakes nothing; a Stop of the turn that started it
 * does not withdraw its wake (spec D3); a retry that reopens the run
 * withdraws the wake of the end it reopened, in the retry's transaction
 * (reopened), or cancels its turn when that wake's start is already
 * committing, and its next end owes one under a new turn id. A chat that can
 * no longer take a turn Michi starts (archived, in the Trash or moved:
 * chatTarget.ts) gets an undeliverable row, and a chat that is gone gets
 * none. A run that ended before this build has no wakes row, so it never
 * wakes its chat (spec R2). The turn is Michi's, not the user's, so nothing
 * it asks for runs a recipe without its plan card (turnOrigin.ts); a branch
 * step whose turn read outside content makes it untrusted too, as a
 * synthesis is.
 */
import { MULTI_MODEL_LIMITS, sanitizeThreadTitle, type DurableMessageMetadata, type WorkflowChangesDto } from 'michi-shared';
import type { ChatTargetUnavailable } from '../chatTarget';
import { log } from '../logger';
import { SYNTHESIS_TOTAL_MAX_CHARS } from '../multiModel/formatters';
import type { TurnRef } from '../turnTrust';
import type { RenderedWake, WakeSource, WakeVerdict } from '../wakes/wakeSources';
import { oweWake, type WakeRecord } from '../wakes/wakeStore';
import type { EffectRow } from './runner/effects';
import type { ScriptRunRecord } from './store';

/** The most of the run's result the wake carries; inspect_pane has the rest. */
const RESULT_MAX_CHARS = 4_000;
/** The conflicting files the wake names before it leaves the rest to the card. */
const CONFLICT_FILES_MAX = 10;
/** ThreadMessagePlanSource's stepId syntax: the caption names the workflow when its name fits. */
const PLAN_STEP_ID = /^[a-z][a-z0-9-]{0,23}$/;

interface ScriptRunEndWakeDeps {
  /** Why the chat cannot take a turn Michi starts there (chatTargetUnavailable); null when it can. */
  unavailable: (nodeId: string, workspaceId: string) => ChatTargetUnavailable | null;
  /** The run's effect rows: its branch steps' turns. */
  effects: (runId: string) => readonly EffectRow[];
  /** threadMessageWakes.ts carryReplyTrust: an untrusted step turn makes the wake untrusted. */
  carryTrust: (from: TurnRef, to: TurnRef, runtimeId: string) => void;
  titleOf: (nodeId: string) => string | null;
  /** The run as stored (ScriptRunStore.get), whatever Settings › Experimental says. */
  storedRun: (ownerUserId: string, runId: string) => ScriptRunRecord | null;
  /** WakeDispatcher.schedule. */
  schedule: (wakeId: string) => void;
  /** WakeDispatcher.withdrawSource for workflow_end: settles inside the caller's transaction, and returns what to do after it commits. */
  withdraw: (sourceRef: string, detail: string) => () => void;
}

/** What ScriptWorkflowService tells the end wake (its endWake dep). */
export interface ScriptRunEndWakePort {
  /** Inside the transaction that stores the run's end: owes the wake of a run that completed or failed. */
  owe(record: ScriptRunRecord): void;
  /** Once the end's apply hook is done, whether or not it worked: the owed wake is delivered. */
  ready(record: ScriptRunRecord): void;
  /**
   * Inside the transaction of a retry that reopens an ended run (the record
   * as it ended): that end's wake is no longer owed. Call what it returns
   * once that transaction commits: it cancels the wake's turn if its start
   * was already committing.
   */
  reopened(record: ScriptRunRecord): () => void;
}

function clamp(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function boundDeliveredText(text: string): string {
  return clamp(text, SYNTHESIS_TOTAL_MAX_CHARS);
}

function resultText(result: unknown): string {
  if (result === undefined || result === null) return '';
  const text = typeof result === 'string' ? result : JSON.stringify(result) ?? String(result);
  return clamp(text.trim(), RESULT_MAX_CHARS);
}

/** The Changes line: where the writing steps' files went. */
function changesText(changes: WorkflowChangesDto | undefined): string | null {
  if (!changes) return null;
  const count = changes.files.length + (changes.moreFiles?.count ?? 0);
  const added = changes.files.reduce((sum, file) => sum + file.added, 0) + (changes.moreFiles?.added ?? 0);
  const removed = changes.files.reduce((sum, file) => sum + file.removed, 0) + (changes.moreFiles?.removed ?? 0);
  const files = `${count} ${count === 1 ? 'file' : 'files'} (+${added} −${removed})`;
  switch (changes.status) {
    case 'applied': return `Its changes are in this checkout: ${files}.`;
    case 'pending': return `Its changes (${files}) wait for Apply or Discard on its card.`;
    case 'discarded': return 'Its changes were discarded.';
    case 'conflict': {
      const left = (changes.conflicts ?? []).flatMap((conflict) => conflict.files);
      const named = left.length > 0
        ? ` (${left.slice(0, CONFLICT_FILES_MAX).join(', ')}${left.length > CONFLICT_FILES_MAX ? ', …' : ''})` : '';
      return `Some of its changes did not apply: they conflict with this checkout${named}. Its card lists each step's files.`;
    }
  }
}

/** What the wake says; null for a run that wakes nothing (the user stopped it, or it has not ended). */
function scriptRunEndText(record: ScriptRunRecord): string | null {
  const { phase } = record.state;
  if (phase !== 'completed' && phase !== 'failed') return null;
  if (record.state.deliveredText !== undefined) return boundDeliveredText(record.state.deliveredText);
  const name = record.plan.recipe?.name ?? record.plan.meta.name;
  const result = phase === 'completed' ? resultText(record.state.result) : '';
  const changes = changesText(record.state.changes);
  return [
    phase === 'completed'
      ? `The workflow /${name} started from this chat has completed.`
      : `The workflow /${name} started from this chat has failed: ${clamp(record.state.error ?? 'unknown error', MULTI_MODEL_LIMITS.error)}`,
    ...(result ? ['', 'Its result:', result] : []),
    ...(changes ? ['', changes] : []),
    '',
    (phase === 'completed'
      ? 'Tell the user in a few sentences what it found and what changed.'
      : 'Tell the user in a sentence or two what went wrong.')
      + ` inspect_pane { workflowRunId: "${record.id}" } shows each step.`,
  ].join('\n');
}

/** A run whose end wakes its chat: it completed or failed (a run the user stopped wakes nothing). */
function endsWithWake(record: ScriptRunRecord): boolean {
  return record.state.phase === 'completed' || record.state.phase === 'failed';
}

/** The wake's turn id, one per end of the run: a retry that reopens it ends under the next generation. */
function scriptRunEndWakeId(record: ScriptRunRecord): string {
  const generation = record.state.endGeneration ?? 0;
  return `wf-${record.nativeId.replace(/^wfs_/, '')}-end${generation ? `-${generation}` : ''}`;
}

/** wakes.source_ref of a workflow_end wake: `<runId>:<endGeneration>`. */
function sourceRefOf(record: ScriptRunRecord): string {
  return `${record.id}:${record.state.endGeneration ?? 0}`;
}

function parseSourceRef(sourceRef: string): { runId: string; generation: number } | null {
  const at = sourceRef.lastIndexOf(':');
  const generation = Number(sourceRef.slice(at + 1));
  return at > 0 && Number.isSafeInteger(generation) && generation >= 0 ? { runId: sourceRef.slice(0, at), generation } : null;
}

/**
 * The end wake: the port the script workflow service tells, and the
 * workflow_end wake source the dispatcher renders it with.
 */
export function createScriptRunEndWake(deps: ScriptRunEndWakeDeps): { port: ScriptRunEndWakePort; source: WakeSource } {
  /** The run a wake is owed for, and whether that end is still the run's latest. */
  const lookup = (wake: WakeRecord): { record: ScriptRunRecord } | WakeVerdict => {
    const ref = parseSourceRef(wake.sourceRef);
    const record = ref && wake.ownerUserId ? deps.storedRun(wake.ownerUserId, ref.runId) : null;
    if (!ref || !record) return { state: 'undeliverable', detail: 'run_gone' };
    // A retry reopened the run (it runs again, or ended again under the next generation): this end is history.
    if (record.status === 'running' || record.status === 'proposed' || (record.state.endGeneration ?? 0) !== ref.generation
      || !endsWithWake(record)) {
      return { state: 'withdrawn', detail: 'superseded' };
    }
    return { record };
  };

  const port: ScriptRunEndWakePort = {
    owe(record) {
      if (!endsWithWake(record)) return;
      const why = deps.unavailable(record.callerNodeId, record.workspaceId);
      if (why === 'gone') {
        // Nothing left to wake, or to record a wake for (wakes.target_node_id references the chat).
        log.info('chat', 'script workflow end wake skipped', { runId: record.id, nodeId: record.callerNodeId, why });
        return;
      }
      oweWake({
        id: scriptRunEndWakeId(record),
        ownerUserId: record.ownerUserId,
        workspaceId: record.workspaceId,
        targetNodeId: record.callerNodeId,
        sourceKind: 'workflow_end',
        sourceRef: sourceRefOf(record),
        callerTurnId: record.callerTurnId,
        ...(why ? { state: 'undeliverable' as const, detail: why } : {}),
      });
    },
    ready(record) {
      if (endsWithWake(record)) deps.schedule(scriptRunEndWakeId(record));
    },
    reopened(record) {
      // Through the dispatcher: a delivery already committing would otherwise begin with the end this retry reopened.
      return deps.withdraw(sourceRefOf(record), 'reopened');
    },
  };

  const source: WakeSource = {
    kind: 'workflow_end',
    // Delivered whatever Settings › Experimental says: the run already ended.
    enabled: () => true,
    // Spec D3: a Stop of the turn that started the run does not withdraw its end wake.
    withdrawOnCallerStop: false,
    stillWanted(wake) {
      const found = lookup(wake);
      return 'record' in found ? null : found;
    },
    async render(wake): Promise<RenderedWake | WakeVerdict> {
      const found = lookup(wake);
      if (!('record' in found)) return found;
      const { record } = found;
      const text = scriptRunEndText(record);
      if (text === null) return { state: 'withdrawn', detail: 'superseded' };
      const nodeId = wake.targetNodeId;
      const name = record.plan.recipe?.name ?? record.plan.meta.name;
      const userMetadata: DurableMessageMetadata = {
        threadMessage: {
          fromNodeId: nodeId,
          fromTitle: sanitizeThreadTitle(deps.titleOf(nodeId)),
          hop: 2,
          plan: { runId: record.id, step: 'deliver', ...(PLAN_STEP_ID.test(name) ? { stepId: name } : {}) },
        },
      };
      const sources = deps.effects(record.id).flatMap((row) => (row.kind === 'say' && row.threadNodeId && row.turnId
        ? [{ nodeId: row.threadNodeId, turnId: row.turnId }] : []));
      return {
        text,
        displayText: text,
        userMetadata,
        // Under the restore lock, before the turn starts: an untrusted branch turn makes the wake untrusted.
        beforeStart: (session) => {
          const target = { nodeId, turnId: wake.id };
          for (const from of sources) deps.carryTrust(from, target, session.runtimeId);
        },
      };
    },
  };

  return { port, source };
}
