/**
 * Script workflow tests' harness: a database with one chat, the runner
 * service with fake executors (no Agent Runs, branches or real models), and
 * a hub of its own, so a test can drop a service and start another on the
 * same database, as a restart would.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DelegationPolicyV1, WorkflowRunDtoV1 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../../src/services/db';
import { WorkflowRunHub } from '../../src/services/workflowRunHub';
import type {
  WorkflowAgentRequest,
  WorkflowEffectContext,
  WorkflowEffectOutcome,
  WorkflowExecutors,
  WorkflowThreadRequest,
} from '../../src/services/workflows/executors';
import type { ScriptRunEndWakePort } from '../../src/services/workflows/endWake';
import { ScriptWorkflowService, type ScriptWorkflowServiceDeps } from '../../src/services/workflows/service';
import type { VmPool } from '../../src/services/workflows/runner/vmPool';

export const OWNER = 'local-user';
export const WORKSPACE = 'ws-wf';
export const CALLER = 'n-wf-caller';
export const THREAD_NODE = 'n-wf-thread';

export const POLICY: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: WORKSPACE, revision: 1, updatedAt: 1, nativeSubagents: 'prompt',
  profiles: {
    deep: { runtimeId: 'claude', modelId: 'claude-opus-5-5' },
    kiro: { runtimeId: 'kiro', modelId: 'claude-sonnet-5' },
    codex: { runtimeId: 'codex', modelId: 'openai.gpt-6.1' },
  },
  rules: [
    { taskClass: 'review', profile: 'kiro', access: 'read' },
    { taskClass: 'implement', profile: 'codex', access: 'write' },
  ],
};

export function readFixture(name: string): string {
  return fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'workflowRunner', name), 'utf8');
}

export function setupDb(): void {
  closeDb();
  initDb();
  getDb().exec(`
    INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('${WORKSPACE}', 'WF', NULL, 1, 1);
    INSERT INTO nodes (id, workspace_id, parent_node_id, kind, created_at) VALUES ('${CALLER}', '${WORKSPACE}', NULL, 'chat', 1),
      ('${THREAD_NODE}', '${WORKSPACE}', '${CALLER}', 'chat', 2);
  `);
}

export interface StepCall {
  kind: 'agent' | 'say';
  key: string;
  role: string;
  label: string | null;
  prompt: string;
  attached: boolean;
}

export type Answer = (call: StepCall) => unknown;

/**
 * agent() and say() that answer at once, or later for the calls `hold`
 * picks (release them with `release`); every start and re-attach recorded,
 * across services: the same instance stands in for the Agent Runs that
 * outlive a backend restart.
 */
export class FakeSteps {
  readonly calls: StepCall[] = [];
  private readonly held = new Map<string, () => void>();
  hold: (call: StepCall) => boolean = () => false;
  tokens = 1_000;

  constructor(public answer: Answer) {}

  get started(): string[] {
    return this.calls.filter((call) => !call.attached).map((call) => call.key);
  }

  heldKeys(): string[] {
    return [...this.held.keys()];
  }

  release(pick: (key: string) => boolean = () => true): void {
    for (const [key, release] of [...this.held]) {
      if (!pick(key)) continue;
      this.held.delete(key);
      release();
    }
  }

  private step(kind: 'agent' | 'say', ctx: WorkflowEffectContext, request: WorkflowAgentRequest | WorkflowThreadRequest): Promise<WorkflowEffectOutcome> {
    const call: StepCall = { kind, key: ctx.key, role: ctx.roleName, label: ctx.label, prompt: request.prompt, attached: ctx.attach !== null };
    this.calls.push(call);
    if (kind === 'say') ctx.progress({ threadNodeId: THREAD_NODE });
    const finish = (): WorkflowEffectOutcome => {
      const value = this.answer(call);
      return value === undefined ? { status: 'failed', error: 'The fake step failed' } : { status: 'completed', value, usage: { totalTokens: this.tokens } };
    };
    if (call.attached || !this.hold(call)) return new Promise((resolve) => setImmediate(() => resolve(finish())));
    return new Promise((resolve) => {
      this.held.set(ctx.key, () => resolve(finish()));
      ctx.signal.addEventListener('abort', () => { this.held.delete(ctx.key); resolve({ status: 'cancelled', error: 'cancelled' }); }, { once: true });
    });
  }

  executors(): WorkflowExecutors {
    return {
      agent: { run: (ctx, request) => this.step('agent', ctx, request) },
      thread: { say: (ctx, request) => this.step('say', ctx, request) },
    };
  }
}

export function makeService(steps: FakeSteps, options: {
  enabled?: () => boolean; executors?: WorkflowExecutors; pool?: VmPool; recipes?: ScriptWorkflowServiceDeps['recipes'];
  turnOrigin?: ScriptWorkflowServiceDeps['turnOrigin']; unavailableRoles?: ScriptWorkflowServiceDeps['unavailableRoles'];
  /** The end wake's port (endWake.ts); a method left out does nothing. */
  endWake?: Partial<ScriptRunEndWakePort>;
  allowsRun?: ScriptWorkflowServiceDeps['allowsRun'];
  runtimeCheck?: ScriptWorkflowServiceDeps['runtimeCheck'];
  roleLabels?: ScriptWorkflowServiceDeps['roleLabels'];
  callerProfile?: ScriptWorkflowServiceDeps['callerProfile'];
  readyModels?: ScriptWorkflowServiceDeps['readyModels'];
  permissionOf?: ScriptWorkflowServiceDeps['permissionOf'];
} = {}): {
  service: ScriptWorkflowService;
  hub: WorkflowRunHub;
} {
  const hub = new WorkflowRunHub();
  const service = new ScriptWorkflowService({
    hub,
    allowsRun: options.allowsRun ?? options.enabled ?? (() => true),
    policyFor: () => POLICY,
    runtimeCheck: options.runtimeCheck ?? (() => null),
    callerProfile: options.callerProfile ?? (() => ({ runtimeId: 'claude', modelId: 'claude-opus-5-5' })),
    workspaceOfNode: (nodeId) => (nodeId === CALLER ? WORKSPACE : null),
    executors: { ...steps.executors(), ...options.executors },
    snapshotEvery: { ms: 0, effects: 1 },
    ...(options.pool ? { pool: options.pool } : {}),
    ...(options.recipes ? { recipes: options.recipes } : {}),
    ...(options.turnOrigin ? { turnOrigin: options.turnOrigin } : {}),
    ...(options.unavailableRoles ? { unavailableRoles: options.unavailableRoles } : {}),
    ...(options.endWake ? { endWake: { owe: () => {}, ready: () => {}, reopened: () => () => {}, ...options.endWake } } : {}),
    ...(options.roleLabels ? { roleLabels: options.roleLabels } : {}),
    ...(options.readyModels ? { readyModels: options.readyModels } : {}),
    ...(options.permissionOf ? { permissionOf: options.permissionOf } : {}),
  });
  return { service, hub };
}

/** Answers every gate the run asks with `pick(title, options)`. */
export function answerGates(hub: WorkflowRunHub, pick: (title: string, options: string[]) => string | null): () => void {
  const answered = new Set<string>();
  return hub.subscribe((ownerUserId, run) => {
    for (const approval of run.approvals ?? []) {
      if (approval.kind !== 'question' || answered.has(approval.id)) continue;
      const name = pick(approval.title, approval.options.map((option) => option.name));
      const option = approval.options.find((candidate) => candidate.name === name);
      if (!option) continue;
      answered.add(approval.id);
      setImmediate(() => { void hub.answerApproval(ownerUserId, run.id, approval.id, option.optionId).catch(() => {}); });
    }
  });
}

export async function until<T>(read: () => T | null | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function runOf(hub: WorkflowRunHub, runId: string): WorkflowRunDtoV1 {
  const run = hub.get(OWNER, runId);
  if (!run) throw new Error(`no run ${runId}`);
  return run;
}

export function caller() {
  return { ownerUserId: OWNER, workspaceId: WORKSPACE, nodeId: CALLER, turnId: null, isAgentRun: false };
}
