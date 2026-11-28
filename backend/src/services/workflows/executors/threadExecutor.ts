/**
 * thread(role).say(prompt, { schema, timeoutMin }) as one turn in the role's
 * branch thread (plan §3.1): a real child chat of the chat that started the
 * run, made the first time the role speaks (v2's childThreads.ts: its
 * runtime and model, the chat's own permission setting, a fork of the chat
 * or nothing inherited), marked as the run's (nodes.multi_model_run_id), and
 * the same thread for every later say() of that role, one turn at a time.
 * The user can open it (U2) and keep talking there.
 *
 * Each turn starts as a v2 step turn does (turnRunner.ts) with an `mm-` id
 * the run records in multi_model_turns, its thread_key the role: that turn
 * is a workflow step for services/turnGuard.ts, so a read-only role runs
 * under HostTurnGuard 'readonly' and a writing one under its lane rules. A
 * writing role works in the checkout, one writer at a time there
 * (CheckoutWriteLock). Its permission asks are hosted on the run's card
 * (v2's approvalsMirror.ts).
 *
 * With a schema the turn hands its result in with submit_result
 * (structuredResult.ts); a turn that ends without a matching one is asked
 * again in a new turn of the thread, at most twice.
 */
import { randomUUID } from 'node:crypto';
import {
  CHAT_STREAM_EVENTS,
  sanitizeThreadTitle,
  type ChatStreamEvent,
  type DurableMessageMetadata,
  type MultiModelPermissionMode,
  type WorkflowUsage,
} from 'michi-shared';
import type { AgentSession } from '../../../agents/types';
import type { CreateChildInput, OpenedChild } from '../../multiModel/childThreads';
import type { MultiModelStore } from '../../multiModel/store';
import { startPlanTurn, type PlanTurnDeps, type PlanTurnOutcome } from '../../multiModel/turnRunner';
import type { ApprovalMirrorTarget } from '../../multiModel/approvalsMirror';
import { isDbOpen } from '../../db';
import { syncRunHeader } from '../../runs/runDualWrite';
import { SAY_STEP_RESTARTED, sayStepRunId } from '../../runs/runSources';
import type {
  WorkflowEffectContext,
  WorkflowEffectOutcome,
  WorkflowThreadExecutor,
  WorkflowThreadRequest,
} from '../executors';
import { checkStepSchema, openStepResult, resultInstructions, threadResultSlots, type StructuredStepResult } from '../structuredResult';
import { CheckoutWriteLock } from './checkoutLock';

export interface ThreadExecutorDeps {
  /** childThreads.createChildThread with the server's cwd and store. */
  createChild(input: CreateChildInput): Promise<OpenedChild>;
  turnDeps: PlanTurnDeps;
  store: Pick<MultiModelStore, 'recordTurn' | 'settleTurn' | 'readAnswer' | 'askMessageIdFor'>;
  /** chatHub.cancel: Stop of one turn of a chat. */
  cancelTurn(nodeId: string, turnId: string): void;
  /** chatHub.isShuttingDown: a step whose turn never began by then is left for the next process. */
  isShuttingDown?(): boolean;
  /** The branch exists, outside the archive and the Trash (childThreads.childAvailable). */
  childAvailable(nodeId: string): boolean;
  /** The role's branch in the run's log, from an earlier say() (also before a restart); null when it has none. */
  threadOf(runId: string, role: string): string | null;
  /** The chat's own permission setting, which a new branch is seeded with (readNodePermissionSetting). */
  permissionOf(callerNodeId: string, ownerUserId: string): { mode: MultiModelPermissionMode; approveForMe: boolean };
  /** The caller's title, for the branch's "From …" caption. */
  titleOf(nodeId: string): string | null;
  runtimeLabel(runtimeId: string): string;
  /** carrySenderTrust: the step turn holds what the caller's turn read from outside, if it did. */
  carryTrust?(fromNodeId: string, fromTurnId: string | null, to: { nodeId: string; turnId: string }, runtimeId: string): void;
  /** Chat frames of every turn (chatHub.subscribeBackground), for a step's tools and asks. */
  subscribeFrames?(listener: (event: ChatStreamEvent) => void): () => void;
  /** The branch's pending permission, hosted on the run's card (approvalsMirror). */
  mirror?: { mirror(target: ApprovalMirrorTarget): string | null; withdraw(nativeId: string, threadKey: string): void };
  writeLock: CheckoutWriteLock;
  now?: () => number;
  newId?: () => string;
}

const TITLE = 80;

function failed(error: string, usage?: WorkflowUsage): WorkflowEffectOutcome {
  return { status: 'failed', error, ...(usage ? { usage } : {}) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a step's turn shows while it runs: the frames of its own turn id. */
interface LiveTurn {
  ctx: WorkflowEffectContext;
  nodeId: string;
  /** The approvals mirror's key for this step. */
  threadKey: string;
}

export class ThreadExecutor implements WorkflowThreadExecutor {
  /** One say() at a time per role and run: the thread is one conversation. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** The role's branch, once known in this process. */
  private readonly threads = new Map<string, string>();
  private readonly live = new Map<string, LiveTurn>();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: ThreadExecutorDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    deps.subscribeFrames?.((event) => this.onFrame(event));
  }

  say(ctx: WorkflowEffectContext, request: WorkflowThreadRequest): Promise<WorkflowEffectOutcome> {
    const key = `${ctx.run.runId}\0${ctx.roleName}`;
    // The step's thread Run header (runs/runSources.ts) as the runner has just
    // marked the step running; a failed header write is only logged.
    const header = sayStepRunId(ctx.run.runId, ctx.key);
    syncRunHeader(header);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.sayNow(ctx, request, header));
    const tail = next.catch(() => undefined);
    this.queues.set(key, tail);
    void tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    // The runner records the outcome on the step as this promise settles: the
    // header follows once that has run, unless the database closed meanwhile
    // (shutdown), which getDb() would open again.
    const settled = () => { setImmediate(() => { if (isDbOpen()) syncRunHeader(header); }); };
    void next.then(settled, settled);
    return next;
  }

  private async sayNow(ctx: WorkflowEffectContext, request: WorkflowThreadRequest, header: string): Promise<WorkflowEffectOutcome> {
    if (ctx.signal.aborted) return { status: 'cancelled', error: 'cancelled' };
    const schema = request.schema === null ? null : checkStepSchema(request.schema);
    if (schema && !schema.ok) return failed(`say(): ${schema.message}`);
    let releaseCheckout: (() => void) | null = null;
    if (ctx.role.access === 'write') {
      try {
        releaseCheckout = await this.deps.writeLock.acquire(ctx.run.workspaceId, ctx.signal, ctx.attach !== null);
      } catch {
        return { status: 'cancelled', error: 'cancelled' };
      }
    }
    const step = schema?.ok ? openStepResult(schema.schema, schema.validate, 'tool') : null;
    let nodeId: string | null = null;
    try {
      const opened = await this.branch(ctx);
      nodeId = opened.nodeId;
      // branch() has put the thread on the step (progress): the header names its node.
      syncRunHeader(header);
      if (step) threadResultSlots.open(nodeId, step);
      return await this.turns(ctx, request, opened, step);
    } catch (error) {
      return failed(`The branch thread could not start: ${errorText(error)}`);
    } finally {
      if (step && nodeId) threadResultSlots.close(nodeId, step);
      releaseCheckout?.();
    }
  }

  /** The role's branch: the one it has, else a new one (with its session open for the first turn). */
  private async branch(ctx: WorkflowEffectContext): Promise<{ nodeId: string; opened?: { session: AgentSession; release(): void } }> {
    const key = `${ctx.run.runId}\0${ctx.roleName}`;
    const known = this.threads.get(key) ?? ctx.attach?.threadNodeId ?? this.deps.threadOf(ctx.run.runId, ctx.roleName);
    if (known && this.deps.childAvailable(known)) {
      this.threads.set(key, known);
      ctx.progress({ threadNodeId: known });
      return { nodeId: known };
    }
    const { run, role } = ctx;
    const runtimeLabel = this.deps.runtimeLabel(role.profile.runtimeId);
    const permission = this.deps.permissionOf(run.callerNodeId, run.ownerUserId);
    const fork = role.context === 'fork';
    const childNodeId = `n-${this.newId()}`;
    const child = await this.deps.createChild({
      ownerUserId: run.ownerUserId,
      callerNodeId: run.callerNodeId,
      runId: run.runId,
      childNodeId,
      permissionMode: permission.mode,
      approveForMe: permission.approveForMe,
      choice: {
        runtimeId: role.profile.runtimeId,
        providerId: role.profile.providerId ?? null,
        modelId: role.profile.modelId ?? null,
        reasoning: role.profile.reasoning ?? null,
        runtimeLabel,
        modelLabel: role.profile.modelId ?? 'default',
      },
      context: fork ? 'fork' : 'fresh',
      askMessageId: fork ? this.deps.store.askMessageIdFor(run.callerNodeId, run.callerTurnId ?? null) : null,
      title: `${ctx.roleName} · ${runtimeLabel}`.slice(0, TITLE),
    });
    this.threads.set(key, child.childNodeId);
    ctx.progress({ threadNodeId: child.childNodeId });
    return { nodeId: child.childNodeId, opened: { session: child.session, release: () => child.release() } };
  }

  /** The step's turns: the prompt, then at most two that ask again for its result. */
  private async turns(ctx: WorkflowEffectContext, request: WorkflowThreadRequest,
    branch: { nodeId: string; opened?: { session: AgentSession; release(): void } }, step: StructuredStepResult | null): Promise<WorkflowEffectOutcome> {
    const { nodeId } = branch;
    let opened = branch.opened;
    let tokens = 0;
    const usage = (): WorkflowUsage | undefined => (tokens > 0 ? { totalTokens: tokens } : undefined);
    const deadline = request.timeoutMin !== null && request.timeoutMin > 0
      ? (ctx.attach?.startedAt ?? this.now()) + request.timeoutMin * 60_000 : null;
    // A step taken up again after a restart whose turn completed: its answer, unless it owes a result.
    if (ctx.attach?.turnId && ctx.attach.threadNodeId === nodeId && !step
      && this.deps.turnDeps.requestedTurnStatus(ctx.attach.turnId) === 'completed') {
      const answer = this.deps.store.readAnswer(nodeId, ctx.attach.turnId);
      if (answer) return { status: 'completed', value: answer.content, ...(answer.totalTokens ? { usage: { totalTokens: answer.totalTokens } } : {}) };
    }
    let text = step ? `${request.prompt}\n\n${resultInstructions(step.schema, 'tool')}` : request.prompt;
    for (let attempt = 1; ; attempt += 1) {
      if (ctx.signal.aborted) return { status: 'cancelled', error: 'cancelled', ...(usage() ? { usage: usage() } : {}) };
      const turnId = `mm-wf-${this.newId()}`;
      const outcome = await this.runTurn(ctx, nodeId, turnId, text, attempt, opened, deadline);
      opened = undefined;
      // Shutdown is not a Stop: the step stays unsettled, the run's detach() drops it and the next boot attaches it again.
      if (outcome === 'unstarted_at_shutdown') return new Promise<never>(() => {});
      const answer = this.deps.store.readAnswer(nodeId, turnId);
      tokens += answer?.totalTokens ?? 0;
      if (outcome === 'timed_out') return failed(`The step did not finish within ${request.timeoutMin} min`, usage());
      if (outcome.kind === 'cancelled' || outcome.kind === 'withdrawn' || outcome.kind === 'interrupted') {
        return { status: 'cancelled', error: outcome.kind === 'interrupted' ? SAY_STEP_RESTARTED : 'cancelled', ...(usage() ? { usage: usage() } : {}) };
      }
      if (outcome.kind === 'failed') return failed(outcome.error, usage());
      if (!step) return { status: 'completed', value: answer?.content ?? '', ...(usage() ? { usage: usage() } : {}) };
      if (step.done) return { status: 'completed', value: step.value, ...(usage() ? { usage: usage() } : {}) };
      const again = step.nextTurn();
      if (again === null) return failed(step.failure(), usage());
      text = again;
    }
  }

  /** One turn of the step: recorded as the run's, started like a v2 step turn, cancelled with the step or at its deadline. */
  private async runTurn(ctx: WorkflowEffectContext, nodeId: string, turnId: string, text: string, attempt: number,
    opened: { session: AgentSession; release(): void } | undefined, deadline: number | null): Promise<PlanTurnOutcome | 'timed_out' | 'unstarted_at_shutdown'> {
    const { run, role } = ctx;
    this.deps.store.recordTurn({ turnId, runId: run.runId, nodeId, threadKey: ctx.roleName, role: 'answer', round: 0, attempt, createdAt: this.now() });
    const threadKey = `${ctx.nodeId}:${turnId}`;
    this.live.set(turnId, { ctx, nodeId, threadKey });
    let timedOut = false;
    let began = false;
    // The step's stop and its deadline end the turn, and a wait for its busy branch before it starts.
    const step = new AbortController();
    const stop = () => {
      step.abort();
      this.deps.cancelTurn(nodeId, turnId);
    };
    const onAbort = () => stop();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    if (ctx.signal.aborted) step.abort();
    const timer = deadline === null ? null : setTimeout(() => { timedOut = true; stop(); }, Math.max(0, deadline - this.now()));
    timer?.unref?.();
    const userMetadata: DurableMessageMetadata = {
      threadMessage: {
        fromNodeId: run.callerNodeId,
        fromTitle: sanitizeThreadTitle(this.deps.titleOf(run.callerNodeId)),
        hop: 1,
        plan: { runId: run.runId, step: 'step', stepId: ctx.roleName, laneKey: ctx.roleName, laneLabel: ctx.label ?? ctx.roleName, access: role.access, attempt },
      },
    };
    try {
      const handle = startPlanTurn(this.deps.turnDeps, {
        ownerUserId: run.ownerUserId,
        workspaceId: run.workspaceId,
        nodeId,
        turnId,
        text,
        userMetadata,
        ...(opened ? { opened } : {}),
        shouldStart: () => !ctx.signal.aborted && !timedOut,
        signal: step.signal,
        beforeStart: (session) => this.deps.carryTrust?.(run.callerNodeId, run.callerTurnId ?? null, { nodeId, turnId }, session.runtimeId),
        onBegan: () => {
          began = true;
          ctx.progress({ threadNodeId: nodeId, turnId });
        },
      });
      const outcome = await handle.outcome;
      this.deps.store.settleTurn(turnId, outcome.kind === 'withdrawn' ? 'withdrawn' : outcome.kind, outcome.kind === 'failed' ? outcome.error : null, this.now());
      if (!began && outcome.kind !== 'completed' && this.deps.isShuttingDown?.()) return 'unstarted_at_shutdown';
      return timedOut ? 'timed_out' : outcome;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      this.live.delete(turnId);
      if (run.nativeId) this.deps.mirror?.withdraw(run.nativeId, threadKey);
    }
  }

  /** A frame of a step's turn: the tool it runs, and an ask of the user, hosted on the run's card. */
  private onFrame(event: ChatStreamEvent): void {
    const turnId = event.data.turnId;
    if (!turnId?.startsWith('mm-wf-')) return;
    const live = this.live.get(turnId);
    if (!live || event.data.nodeId !== live.nodeId) return;
    const { ctx } = live;
    switch (event.event) {
      case CHAT_STREAM_EVENTS.toolCall:
        if (event.data.title) ctx.progress({ currentTool: event.data.title.slice(0, 120) });
        return;
      case CHAT_STREAM_EVENTS.permissionRequest: {
        ctx.progress({ needsInput: true, statusMessage: 'Waiting for your approval in its branch' });
        const nativeId = ctx.run.nativeId;
        if (nativeId) {
          this.deps.mirror?.mirror({ ownerUserId: ctx.run.ownerUserId, nativeId, threadKey: live.threadKey, leafId: ctx.nodeId, childNodeId: live.nodeId, turnId });
        }
        return;
      }
      case CHAT_STREAM_EVENTS.permissionResolved:
        ctx.progress({ needsInput: false, statusMessage: '' });
        if (ctx.run.nativeId) this.deps.mirror?.withdraw(ctx.run.nativeId, live.threadKey);
        return;
      case CHAT_STREAM_EVENTS.userInputRequest:
        ctx.progress({ needsInput: true, statusMessage: 'Waiting for your answer in its branch' });
        return;
      case CHAT_STREAM_EVENTS.userInputResolved:
        ctx.progress({ needsInput: false, statusMessage: '' });
        return;
      default:
    }
  }
}
