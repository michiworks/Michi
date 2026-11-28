/**
 * agent(prompt, { role, schema, isolation, timeoutMin }) as an Agent Run
 * (plan §3.1): the role's runtime profile and permission ceiling as an
 * ephemeral definition, started by the Agent Run coordinator with the
 * workflow run's id and the effect key (agent_runs.workflow_run_id and
 * workflow_effect_key), which keeps it off Background work and the chat's
 * cards (U11). A role that writes gets a git worktree unless the call or
 * role says isolation 'none' (a role from a worktree rule cannot), then it
 * writes in the checkout, one such step at a time (CheckoutWriteLock). Its
 * outcome comes from the Run's event bus: the final text, or with a schema
 * the value its Result Bundle holds (structuredResult.ts, through
 * runtimeRunExecutor).
 *
 * After a restart a step that had started (ctx.attach.agentRunId) follows
 * the same Run; one that had not spawns with the same operation id, which
 * the Run's operation receipt answers with the Run it created, if any.
 */
import { createHash } from 'node:crypto';
import {
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunInvocationMode,
  AgentRunStatus,
  isAgentRunTerminal,
  type AgentRunDtoV1,
  type AgentRunEventV1,
  type EffectiveCapabilitySnapshotV1,
  type JsonValue,
  type WorkflowUsage,
} from 'michi-shared';
import type { SpawnCoordinatedRunInput } from '../../../agents/runs/ports';
import { roleRunDefinition } from '../../../agents/spawnAgentRequest';
import type {
  WorkflowAgentExecutor,
  WorkflowAgentRequest,
  WorkflowEffectContext,
  WorkflowEffectOutcome,
  WorkflowRunRef,
} from '../executors';
import { roleEnvironment, stepIsolation } from '../roles';
import { checkStepSchema } from '../structuredResult';
import { CheckoutWriteLock, StepSlots } from './checkoutLock';

/** What the executor needs of Agent Runs (agents/agentRunAssembly.ts). */
export interface WorkflowAgentRunsPort {
  /** coordinator.spawn behind the assembly's admission. */
  spawn(input: SpawnCoordinatedRunInput): Promise<AgentRunDtoV1>;
  start(ownerUserId: string, runId: string): void;
  get(ownerUserId: string, runId: string): AgentRunDtoV1 | null;
  cancel(ownerUserId: string, runId: string, reason: string): Promise<unknown>;
  subscribe(runId: string, listener: (event: AgentRunEventV1) => void): () => void;
  /** Why the Run's last Attempt failed or was cancelled, if it says. */
  stopReason(ownerUserId: string, runId: string): string | null;
  /** The capabilities a Run of this runtime gets when its definition names none. */
  defaultCapabilities(ownerUserId: string, workspaceId: string, runtimeId: string, writes: boolean): EffectiveCapabilitySnapshotV1;
}

export interface RunExecutorDeps {
  /** Agent Runs, while they are on; null otherwise (Workflows requires them, so only while switching). */
  agentRuns(): WorkflowAgentRunsPort | null;
  /** How many of the run's Agent Runs may go at once. */
  concurrency(run: WorkflowRunRef): number;
  writeLock: CheckoutWriteLock;
  slots?: StepSlots;
}

const EMPTY_MANIFEST = { version: 1 as const, entries: [], assembledAt: 0, estimatedChars: 0 };
const LABEL = 120;

function failed(error: string, usage?: WorkflowUsage): WorkflowEffectOutcome {
  return { status: 'failed', error, ...(usage ? { usage } : {}) };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function tokensOf(payload: JsonValue): number {
  const usage = record(payload);
  if (!usage) return 0;
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return count(usage.inputTokens) + count(usage.outputTokens);
}

function usageOf(run: AgentRunDtoV1): WorkflowUsage | undefined {
  const usage = run.resultBundle?.usage;
  return usage ? { totalTokens: usage.inputTokens + usage.outputTokens } : undefined;
}

/** The step's outcome once its Run ended. */
function outcomeOf(port: WorkflowAgentRunsPort, ctx: WorkflowEffectContext, run: AgentRunDtoV1, schema: boolean): WorkflowEffectOutcome {
  const usage = usageOf(run);
  const bundle = run.resultBundle;
  if (run.status === AgentRunStatus.Completed && bundle) {
    if (schema) {
      return bundle.structuredResult !== undefined
        ? { status: 'completed', value: bundle.structuredResult, ...(usage ? { usage } : {}) }
        : failed(bundle.handoff.unresolvedIssues.trim() || 'The step handed back no result', usage);
    }
    if (bundle.status === 'failed' || bundle.status === 'cancelled') return failed(bundle.handoff.conclusion, usage);
    return { status: 'completed', value: bundle.handoff.conclusion, ...(usage ? { usage } : {}) };
  }
  const reason = port.stopReason(ctx.run.ownerUserId, run.id);
  if (run.status === AgentRunStatus.Cancelled) return { status: 'cancelled', error: reason ?? 'The Agent Run was cancelled', ...(usage ? { usage } : {}) };
  return failed(reason ?? 'The Agent Run failed', usage);
}

/**
 * Follows the Run until it ends: its usage and tool calls while it works,
 * whether it waits on the user, and its outcome. Aborting the step, or
 * passing its timeout, cancels the Run.
 */
function follow(port: WorkflowAgentRunsPort, ctx: WorkflowEffectContext, runId: string, schema: boolean,
  timeoutMs: number | null): Promise<WorkflowEffectOutcome> {
  const owner = ctx.run.ownerUserId;
  return new Promise((resolve) => {
    let settled = false;
    let tokens = 0;
    let waiting = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (outcome: WorkflowEffectOutcome) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      ctx.signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      resolve(outcome);
    };
    const check = () => {
      const run = port.get(owner, runId);
      if (!run) return finish(failed('The Agent Run is gone'));
      if (isAgentRunTerminal(run.status)) return finish(outcomeOf(port, ctx, run, schema));
      const now = run.status === AgentRunStatus.Waiting;
      if (now !== waiting) {
        waiting = now;
        ctx.progress({ needsInput: now, statusMessage: now ? 'Waiting for your answer in its Agent Run' : '' });
      }
    };
    const unsubscribe = port.subscribe(runId, (event) => {
      if (settled) return;
      switch (event.type) {
        case AgentRunEventType.Usage:
          tokens += tokensOf(event.payload);
          ctx.progress({ usage: { totalTokens: tokens } });
          return;
        case AgentRunEventType.ToolCall: {
          const title = record(event.payload)?.title;
          if (typeof title === 'string' && title) ctx.progress({ currentTool: title.slice(0, LABEL) });
          return;
        }
        case AgentRunEventType.RunStatusChanged:
        case AgentRunEventType.InteractionRequested:
        case AgentRunEventType.InteractionResolved:
          check();
          return;
        default:
      }
    });
    const onAbort = () => {
      finish({ status: 'cancelled', error: 'cancelled' });
      void port.cancel(owner, runId, 'The workflow stopped this step').catch(() => undefined);
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs !== null) {
      const left = Math.max(0, (ctx.attach?.startedAt ?? Date.now()) + timeoutMs - Date.now());
      timer = setTimeout(() => {
        finish(failed(`The step did not finish within ${Math.round(timeoutMs / 60_000)} min`));
        void port.cancel(owner, runId, 'The step ran out of time').catch(() => undefined);
      }, left);
      timer.unref?.();
    }
    if (ctx.signal.aborted) onAbort();
    else check();
  });
}

export class RunExecutor implements WorkflowAgentExecutor {
  private readonly slots: StepSlots;

  constructor(private readonly deps: RunExecutorDeps) {
    this.slots = deps.slots ?? new StepSlots();
  }

  async run(ctx: WorkflowEffectContext, request: WorkflowAgentRequest): Promise<WorkflowEffectOutcome> {
    const port = this.deps.agentRuns();
    if (!port) return failed('Agent Runs are off: turn them on in Settings › Experimental');
    const schema = request.schema === null ? null : checkStepSchema(request.schema);
    if (schema && !schema.ok) return failed(`agent(): ${schema.message}`);
    const { role, run } = ctx;
    const writes = role.access === 'write';
    const isolation = stepIsolation(role, request.isolation);
    const attached = ctx.attach?.agentRunId ?? null;
    let releaseSlot: (() => void) | null = null;
    let releaseCheckout: (() => void) | null = null;
    try {
      releaseSlot = await this.slots.acquire(run.runId, this.deps.concurrency(run), ctx.signal, attached !== null);
      if (writes && isolation !== 'worktree') releaseCheckout = await this.deps.writeLock.acquire(run.workspaceId, ctx.signal, attached !== null);
    } catch {
      releaseSlot?.();
      return { status: 'cancelled', error: 'cancelled' };
    }
    try {
      let runId = attached;
      if (!runId) {
        const spawned = await port.spawn(this.spawnInput(port, ctx, request, schema?.ok ? schema.schema : null, isolation));
        runId = spawned.id;
        ctx.progress({ agentRunId: runId });
        if (ctx.signal.aborted) {
          await port.cancel(run.ownerUserId, runId, 'The workflow stopped this step').catch(() => undefined);
          return { status: 'cancelled', error: 'cancelled' };
        }
        port.start(run.ownerUserId, runId);
      }
      const timeoutMs = request.timeoutMin !== null && request.timeoutMin > 0 ? request.timeoutMin * 60_000 : null;
      return await follow(port, ctx, runId, schema !== null, timeoutMs);
    } catch (error) {
      return failed(`The Agent Run could not start: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      releaseCheckout?.();
      releaseSlot?.();
    }
  }

  private spawnInput(port: WorkflowAgentRunsPort, ctx: WorkflowEffectContext, request: WorkflowAgentRequest,
    schema: Record<string, unknown> | null, isolation: 'worktree' | 'none'): SpawnCoordinatedRunInput {
    const { role, run } = ctx;
    const writes = role.access === 'write';
    const writable = role.environment.kind === 'auto' ? undefined : role.environment.writable;
    // A delegated Run is anchored to the chat's turn and message that proposed the workflow; without both, it is a manual one.
    const anchor = run.callerTurnId && run.callerMessageId ? { turnId: run.callerTurnId, messageId: run.callerMessageId } : null;
    const name = (ctx.label ?? (ctx.roleName || 'agent')).slice(0, LABEL);
    return {
      // One Run per step: the same key spawns the same Run again (its operation receipt). Path-safe: it names the Run's context folder.
      operationId: `workflow-${run.runId}-${createHash('sha256').update(ctx.key).digest('hex').slice(0, 32)}`,
      ownerUserId: run.ownerUserId,
      workspaceId: run.workspaceId,
      definitionId: null,
      ephemeralDefinition: roleRunDefinition({
        name,
        description: `A step of a Michi workflow${ctx.phase ? ` (${ctx.phase})` : ''}`.slice(0, LABEL),
        profile: role.profile,
        permissionPolicy: role.permissionPolicy,
        writes, writable,
        inWorktree: isolation === 'worktree',
        capabilitySnapshot: port.defaultCapabilities(run.ownerUserId, run.workspaceId, role.profile.runtimeId, writes),
      }),
      invocationMode: anchor ? AgentRunInvocationMode.Delegated : AgentRunInvocationMode.Manual,
      // The workflow takes the result itself: no watch, no notice.
      completionMode: AgentRunCompletionMode.Detach,
      parentRunId: null,
      parentAttemptId: null,
      parentNodeId: anchor ? run.callerNodeId : null,
      parentTurnId: anchor?.turnId ?? null,
      parentMessageId: anchor?.messageId ?? null,
      parentToolCallId: null,
      task: request.prompt,
      contextManifest: EMPTY_MANIFEST,
      permissionRestriction: null,
      environment: roleEnvironment(role.access, isolation, role.environment.kind === 'git_worktree' ? role.environment.base : undefined, writable),
      expectedResult: schema ? { version: 1, format: 'json', jsonSchema: schema as JsonValue } : null,
      runTtlMs: null,
      workflow: { runId: run.runId, effectKey: ctx.key },
    };
  }
}
