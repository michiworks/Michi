import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  AGENT_RUN_LIMITS,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunEventType,
  availableServiceTier,
  type AgentRunServiceTierV1,
  type AgentRunPermissionApprovalV1,
  type JsonValue,
  type ResultBundleV1,
  type RuntimeProfileV1,
  type StructuredRunErrorV1,
} from 'michi-shared';
import {
  startHeadlessSession,
  type HeadlessDriverMessages,
  type HeadlessOutcome,
} from 'michi-runtime/internal/core/headless/driver';
import { classifyRuntimeError, type ClassifiedRuntimeError } from 'michi-runtime/internal/core/headless/errors';
import { decisionToOptionId } from 'michi-runtime/internal/contract/permissions';
import { getRuntime } from '../registry';
import { assertModelReasoningCompatible } from '../modelReasoning';
import type {
  AgentReasoning,
  AgentRuntime,
  AgentSession,
  RuntimePermissionBroker,
  RuntimePermissionDecision,
  RuntimeSessionOwner,
} from '../types';
import type { NormalizedEvent } from '../../services/chatEvents';
import { sha256Canonical } from '../../services/pages/canonicalJson';
import { log } from '../../services/logger';
import { decodeMichiHostEvent, type MichiHostEvent } from '../hostEvents';
import type {
  AgentRunExecutionEvent,
  AgentRunExecutionOutcome,
  AgentRunExecutor,
  AgentRunHandle,
  AgentRunSpec,
} from './ports';
import type { RuntimeRunAdapter } from './runtimeRunAdapter';
import { RuntimeRunAdapterRegistry } from './runtimeRunAdapterRegistry';
import { createRunResultCollector } from './runWorkerTools';
import { permissionAnswer } from './agentRunInteractions';
import { isAddressedPermissionReply } from './addressedPermissionReply';
import { isRunOwner, runOwner, sameHostOwner } from '../ownerMapping';
import { ExecutionEnvironmentError, runIsReadOnly, runWritesInPlace, type ExecutionEnvironmentLease } from './executionEnvironment';
import { isRunAwsReadOnlyProfile } from '../../services/runAwsProfiles';
import { awsReadOnlyCallProfile, callConsequence, pathsOf } from '../callConsequence';
import { readOnlyCallDecision } from '../permissionPolicy';
import { RUN_ARTIFACT_TOOLS } from '../taintedToolGate';
import { isWithinRoot, resolveToCwd } from '../tools/pathSandbox';
import { isBlockedAddress, normalizeHostname } from '../../services/webFetch/addressPolicy';
import { readOnlyCallReach, readOnlyRunReach, type ReadOnlyRunReach } from './readOnlyRunReach';
import {
  SUBMIT_RESULT_TOOL,
  checkStepSchema,
  openStepResult,
  resultInstructions,
  runResultSlots,
  structuredOutputOf,
  structuredRefusal,
  type StructuredStepResult,
} from '../../services/workflows/structuredResult';

/** A worktree Attempt can collect its files once its last turn ends. */
export interface RuntimeRunSpec extends AgentRunSpec {
  buildChangeSet?: ExecutionEnvironmentLease['buildChangeSet'];
}

export interface RuntimeRunExecutorDeps {
  externalToolReadOnly?: (server: string, tool: string) => boolean;
  /** The platform Runs run on (process.platform): on Linux a Run that writes gets a loopback of its own. */
  platform?: NodeJS.Platform;
  /** Whether a Run may read AWS with this profile (runAwsProfiles.ts). */
  awsReadOnlyProfile?: (name: string) => Promise<boolean>;
  resolveRuntime?: (runtimeId: string) => AgentRuntime | undefined;
  /** Preferred: supply a shared registry so Executor, readiness, and catalog
   * all consult the same adapter set. Falls back to `adapters` for backward
   * compatibility. */
  registry?: RuntimeRunAdapterRegistry;
  /** @deprecated Use `registry` instead. Kept for backward compatibility with
   * tests that inject an explicit adapter array. */
  adapters?: readonly RuntimeRunAdapter[];
  createPermissionBroker?: (input: {
    spec: AgentRunSpec;
    owner: RuntimeSessionOwner;
    emit: (event: AgentRunExecutionEvent) => Promise<void>;
    /** A read-only Run's reach (readOnlyRunReach), null for one that may write. */
    readOnlyReach: ReadOnlyRunReach | null;
  }) => RuntimePermissionBroker;
  /** Works out a read-only Run's reach when its Attempt opens; tests give their own home and Michi folders. */
  readOnlyReach?: (cwd: string) => ReadOnlyRunReach;
}

/**
 * System-neutral prefix prepended to supplemental input when delivered as a
 * new user turn (next_turn steering). Explains to the agent that this is not
 * a fresh task but additional guidance for the same ongoing Attempt.
 */
const SUPPLEMENTAL_INPUT_PREFIX =
  '[Supplemental instruction for the current task — do not treat this as a new task.]\n\n';

/** Headless driver messages in the wording Agent Run callers already receive. */
const RUN_DRIVER_MESSAGES: HeadlessDriverMessages = {
  inputRejected: 'Attempt has already completed or is finalizing; supplemental input rejected',
  steeringUnsupported: (runtimeId) => `runtime ${runtimeId} does not support supplemental input`,
  steerUnavailable: (runtimeId) => `runtime ${runtimeId} does not support Attempt steering`,
  steerRejected: 'runtime rejected Attempt steering',
  interactionUnanswered: 'Attempt interaction has not been answered',
  cannotAnswerInteraction: (runtimeId, kind) => `runtime ${runtimeId} cannot answer a pending ${kind} interaction`,
  turnFailed: 'Runtime turn ended with an error',
};

/** The profile an Attempt runs; michiRuntimeHost's runServiceTier reads the tier of the same one. */
function profileFor(spec: AgentRunSpec): RuntimeProfileV1 {
  return spec.effectiveDefinition.runtimeProfile;
}

function bootstrap(spec: AgentRunSpec, structured: { schema: Record<string, unknown>; mode: 'native' | 'tool' } | null): string {
  return [
    'You are executing a durable Michi Agent Run. Do not assume any Parent conversation history.',
    `Agent instructions:\n${spec.effectiveDefinition.instructions}`,
    `Task:\n${spec.task}`,
    `Context manifest (immutable snapshots and inline context):\n${JSON.stringify(spec.contextManifest)}`,
    `Expected result contract:\n${JSON.stringify(spec.expectedResult)}`,
    `Recovery envelope:\n${JSON.stringify(spec.recoveryEnvelope)}`,
    structured
      ? `This Run is a step of a Michi workflow, which takes its result as data. ${resultInstructions(structured.schema, structured.mode)}`
      : 'Before finishing, call submit_agent_result with a version 1 Result Bundle. If unavailable, give a concise final answer for fallback inference.',
  ].join('\n\n');
}

/** A workflow step's schema (expectedResult json of a Run with a workflow run); null for any other Run. */
function workflowSchemaOf(spec: AgentRunSpec): unknown {
  return spec.workflowRunId && spec.expectedResult?.format === 'json' ? spec.expectedResult.jsonSchema ?? null : null;
}

/** A schema step's result and how its runtime hands it in; null without a schema, the refusal when it cannot. */
function structuredStepFor(spec: AgentRunSpec, runtime: AgentRuntime):
  { step: StructuredStepResult; mode: 'native' | 'tool' } | { error: string } | null {
  const schema = workflowSchemaOf(spec);
  if (schema === null) return null;
  const mode = structuredOutputOf(runtime.capabilities);
  if (!mode) return { error: structuredRefusal(runtime.label, runtime.capabilities)! };
  const checked = checkStepSchema(schema);
  if (!checked.ok) return { error: checked.message };
  return { step: openStepResult(checked.schema, checked.validate, mode), mode };
}

/** The Result Bundle of a schema step: its value, or why there is none. */
function structuredBundle(bundle: ResultBundleV1, step: StructuredStepResult | null): ResultBundleV1 {
  if (!step) return bundle;
  if (step.done) return { ...bundle, structuredResult: json(step.value) };
  const issue = step.failure();
  return {
    ...bundle, status: 'failed',
    handoff: { ...bundle.handoff, unresolvedIssues: [issue, bundle.handoff.unresolvedIssues].filter(Boolean).join('\n').slice(0, AGENT_RUN_LIMITS.receiptText) },
  };
}

function allowedTools(spec: AgentRunSpec): string[] {
  return spec.effectiveDefinition.capabilitySnapshot.entries
    .filter((entry) => entry.kind === 'tool').map((entry) => entry.id);
}

function replayHistory(spec: AgentRunSpec): Array<{ role: 'user' | 'assistant'; content: string }> | undefined {
  const recovery = spec.recoveryEnvelope;
  if (!recovery) return undefined;
  const summary = [recovery.completedWork, recovery.outstandingWork].filter(Boolean).join('\n');
  return summary ? [{ role: 'assistant', content: `Recovery handoff:\n${summary}` }] : undefined;
}

function runError(error: ClassifiedRuntimeError): StructuredRunErrorV1 {
  return { version: 1, code: `runtime_${error.category}`,
    category: error.category === 'auth' ? 'auth_permission' : error.category,
    message: error.message, retryable: error.retryable };
}

function classifyError(error: unknown): StructuredRunErrorV1 {
  return runError(classifyRuntimeError(error));
}

function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function eventFor(event: NormalizedEvent, approval?: AgentRunPermissionApprovalV1): AgentRunExecutionEvent | null {
  switch (event.kind) {
    case 'chunk': return { type: AgentRunEventType.Assistant, payload: { version: 1, text: event.text } };
    case 'thought': return { type: AgentRunEventType.Thought, payload: { version: 1, text: event.text } };
    case 'plan': return { type: AgentRunEventType.Plan, payload: { version: 1, entries: json(event.entries) } };
    case 'tool_call': return { type: AgentRunEventType.ToolCall, payload: { version: 1, ...json(event) as object } as JsonValue };
    case 'tool_call_update': return { type: AgentRunEventType.ToolCallUpdate, payload: { version: 1, ...json(event) as object } as JsonValue };
    case 'usage_summary': return { type: AgentRunEventType.Usage, payload: { version: 1, ...json(turnUsage(event)) as object } as JsonValue };
    case 'permission_request': return { type: AgentRunEventType.InteractionRequested, payload: { version: 1, kind: 'permission', request: json({ ...event, approval }) } };
    case 'user_input_request': return { type: AgentRunEventType.InteractionRequested, payload: { version: 1, kind: 'user_input', request: json(event) } };
    case 'runtime_error': return { type: AgentRunEventType.ToolCallUpdate, payload: { version: 1, runtimeError: event.error } };
    default: return null;
  }
}

/** A turn's usage_summary counting the whole turn, where its top-level counts are the last request's (Codex). */
function turnUsage(event: Extract<NormalizedEvent, { kind: 'usage_summary' }>) {
  const { turnTokens, ...summary } = event;
  return turnTokens ? { ...summary, ...turnTokens } : summary;
}

/**
 * The Run's policy maxTokens, counted over all its Attempts (`tokensUsed`
 * holds the earlier ones'). Past it, a turn still running is interrupted
 * (Codex counts a turn as it runs) and no turn follows, so the Attempt ends
 * with what it did, and its Result Bundle says the budget ran out.
 */
function tokenBudget(spec: AgentRunSpec) {
  const max = spec.effectiveDefinition.permissionPolicy.maxTokens ?? null;
  const count = (usage: { inputTokens?: number; outputTokens?: number }) => (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  let ended = spec.tokensUsed ?? 0;
  let running = 0;
  let stop: 'interrupt' | 'finish' | null = null;
  return {
    /** The stop this event calls for, once: interrupt the running turn, or finish after the one that ended. */
    meter(event: NormalizedEvent): 'interrupt' | 'finish' | null {
      if (event.kind === 'context_usage' && event.turnTokens) running = count(event.turnTokens);
      else if (event.kind === 'usage_summary') { ended += count(turnUsage(event)); running = 0; }
      else return null;
      if (max === null || stop || ended + running <= max) return null;
      stop = event.kind === 'usage_summary' ? 'finish' : 'interrupt';
      return stop;
    },
    /** An inferred bundle of an interrupted turn is partial; any bundle names the overrun first among its open issues. */
    mark(bundle: ResultBundleV1): ResultBundleV1 {
      if (!stop) return bundle;
      const issue = `Token budget exceeded: used ${ended + running} of ${max} tokens${stop === 'interrupt' ? '; the Run stopped mid-turn' : ''}.`;
      return {
        ...bundle,
        status: stop === 'interrupt' && bundle.source === 'inferred' ? 'partial' : bundle.status,
        handoff: { ...bundle.handoff, unresolvedIssues: [issue, bundle.handoff.unresolvedIssues].filter(Boolean).join('\n')
          .slice(0, AGENT_RUN_LIMITS.receiptText) },
      };
    },
  };
}

/**
 * The tier the profile asks for and the one its model serves: the runtime
 * sends standard for a tier the model does not list, so the Run says so. Null
 * without a requested tier.
 */
async function serviceTierFor(runtime: AgentRuntime, profile: RuntimeProfileV1): Promise<AgentRunServiceTierV1 | null> {
  if (!profile.serviceTier) return null;
  const models = await runtime.listModels?.({ provider: profile.providerId ?? undefined }).catch(() => []) ?? [];
  const model = profile.modelId ? models.find((entry) => entry.id === profile.modelId) : models.find((entry) => entry.isDefault);
  return { requested: profile.serviceTier, actual: availableServiceTier(profile.serviceTier, model) };
}

type ArtifactEvent = Extract<MichiHostEvent, { type: 'artifact_saved' | 'artifact_updated' }>;

/** The artifact a runtime reported saving or updating, if this event reports one. */
function reportedArtifact(event: NormalizedEvent): ArtifactEvent | null {
  if (event.kind !== 'host_event') return null;
  const product = decodeMichiHostEvent(event);
  return product?.type === 'artifact_saved' || product?.type === 'artifact_updated' ? product : null;
}

/** Persisted Run events keep the artifact event's original form, its kind included. */
function artifactEventFor(artifact: ArtifactEvent): AgentRunExecutionEvent {
  return { type: AgentRunEventType.ResultBundleUpdated, payload: { version: 1, artifact: json({ kind: artifact.type, ...artifact.payload }) } };
}

// Moved to the runtime contract; re-exported for existing callers.
export { decisionToOptionId };

export class RuntimeRunExecutor implements AgentRunExecutor {
  private readonly platform: NodeJS.Platform;
  private readonly resolveRuntime: (runtimeId: string) => AgentRuntime | undefined;
  private readonly registry: RuntimeRunAdapterRegistry;
  private readonly createPermissionBroker: NonNullable<RuntimeRunExecutorDeps['createPermissionBroker']>;
  private readonly readOnlyReach: (cwd: string) => ReadOnlyRunReach;

  constructor(deps: RuntimeRunExecutorDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.resolveRuntime = deps.resolveRuntime ?? getRuntime;
    this.registry = deps.registry
      ?? new RuntimeRunAdapterRegistry(deps.adapters);
    this.readOnlyReach = deps.readOnlyReach ?? ((cwd) => readOnlyRunReach(cwd));
    this.createPermissionBroker = deps.createPermissionBroker ?? (({ spec, readOnlyReach }) => {
      // A bare name on an allowlisted Claude or Pi Run identifies its own registered tool.
      // A runtime with its own tool catalog must preserve Michi's qualified identity.
      const replyToolName = this.registry.get(profileFor(spec)?.runtimeId)?.nativeToolMode === 'allowlist'
        ? 'send_agent_input' : '@michi/send_agent_input';
      const awsReadOnlyProfile = deps.awsReadOnlyProfile ?? isRunAwsReadOnlyProfile;
      return { requestPermission: async ({ toolName, input, outsideSandbox }) => {
        const command = toolName === 'bash' ? (input as { command?: unknown } | null)?.command : undefined;
        const profile = typeof command === 'string' ? awsReadOnlyCallProfile(command) : null;
        const awsRead = profile !== null && await awsReadOnlyProfile(profile);
        return permissionDecisionForTool(spec, toolName, input, outsideSandbox === true, readOnlyReach, replyToolName,
          deps.externalToolReadOnly ?? (() => false), awsRead);
      } };
    });
  }

  start(spec: RuntimeRunSpec, emit: (event: AgentRunExecutionEvent) => Promise<void>): Promise<AgentRunHandle> {
    return this.open(spec, null, emit);
  }

  resume(spec: RuntimeRunSpec, nativeResumeToken: JsonValue,
    emit: (event: AgentRunExecutionEvent) => Promise<void>): Promise<AgentRunHandle> {
    return this.open(spec, nativeResumeToken, emit);
  }

  private async open(spec: RuntimeRunSpec, nativeResumeToken: JsonValue | null,
    emit: (event: AgentRunExecutionEvent) => Promise<void>): Promise<AgentRunHandle> {
    const profile = profileFor(spec);
    const adapter = this.registry.get(profile.runtimeId);
    if (!adapter) {
      const supported = this.registry.supportedRuntimeIds();
      const list = supported.length > 0 ? supported.join(', ') : '(none)';
      return this.failedHandle({ version: 1, code: 'runtime_unsupported', category: 'incompatible',
        message: `Agent Run runtime ${profile.runtimeId} is unsupported; supported runtimes are ${list}`, retryable: false }, spec.recoveryEnvelope);
    }
    const runtime = this.resolveRuntime(profile.runtimeId);
    if (!runtime) return this.failedHandle({ version: 1, code: 'runtime_unavailable', category: 'incompatible',
      message: `Agent Run runtime ${profile.runtimeId} is not registered`, retryable: false }, spec.recoveryEnvelope);
    try { adapter.assertCompatible(runtime); }
    catch (error) { return this.failedHandle(classifyError(error), spec.recoveryEnvelope); }
    try {
      await assertModelReasoningCompatible(runtime, profile.modelId, profile.providerId,
        profile.reasoning as AgentReasoning | null);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'model_unsupported' || code === 'reasoning_unsupported') {
        return this.failedHandle({ version: 1, code, category: 'incompatible',
          message: (error as Error).message, retryable: false }, spec.recoveryEnvelope);
      }
      return this.failedHandle({ version: 1, code: 'model_capabilities_unavailable', category: 'transient',
        message: `Unable to verify Agent Run model capabilities: ${(error as Error).message}`, retryable: true }, spec.recoveryEnvelope);
    }
    const readOnly = runIsReadOnly(spec.executionEnvironment, spec.effectiveDefinition.permissionPolicy);
    const owner: RuntimeSessionOwner = runOwner(spec.runId, spec.attemptId, readOnly);
    // A workflow step's schema: the runtime's own structured output, or submit_result (services/workflows/structuredResult.ts).
    const schemaStep = structuredStepFor(spec, runtime);
    if (schemaStep && 'error' in schemaStep) {
      return this.failedHandle({ version: 1, code: 'structured_result_unavailable', category: 'incompatible',
        message: schemaStep.error, retryable: false }, spec.recoveryEnvelope);
    }
    const step = schemaStep?.step ?? null;
    const structured = schemaStep ? { schema: schemaStep.step.schema, mode: schemaStep.mode } : null;
    const instructions = bootstrap(spec, structured);
    const collector = createRunResultCollector(owner);
    const budget = tokenBudget(spec);
    const toolProfile = collector.createToolProfile([...allowedTools(spec), ...(structured?.mode === 'tool' ? [SUBMIT_RESULT_TOOL] : [])],
      json(spec.effectiveDefinition.capabilitySnapshot));
    // What a read-only Run never reads, and where it reads without asking (A2): its broker and, for Codex, its sandbox.
    // A Run that writes in place, or only its folders, never touches those locations either.
    let readOnlyReach: ReadOnlyRunReach | null = null;
    if (readOnly || spec.executionEnvironment.writable || runWritesInPlace(spec.executionEnvironment)) {
      try { readOnlyReach = this.readOnlyReach(spec.executionEnvironment.cwd); }
      catch (error) { return this.failedHandle(classifyError(error), spec.recoveryEnvelope); }
    }
    const writableRoots = readOnly ? undefined : spec.executionEnvironment.writable?.map((folder) => path.resolve(spec.executionEnvironment.cwd, folder));
    if (writableRoots && readOnlyReach && writableRoots.some((root) => resolveExistingPrefix(root) !== root
      || readOnlyCallReach(readOnlyReach, 'write', { path: root }).reach === 'denied')) {
      return this.failedHandle({ version: 1, code: 'permission_denied', category: 'auth_permission',
        message: 'A writable folder moved or resolves to a protected location.', retryable: false }, spec.recoveryEnvelope);
    }
    const broker = this.createPermissionBroker({ spec, owner, emit, readOnlyReach });
    const asks: Array<{ id?: string; approval: AgentRunPermissionApprovalV1 }> = [];
    let unidentifiedAsksAmbiguous = false;
    let waitingApproval: AgentRunPermissionApprovalV1 | undefined;
    const permissionBroker: RuntimePermissionBroker = {
      async requestPermission(request) {
        const decision = await broker.requestPermission(request);
        if (decision === 'ask' && request.toolName !== 'ask_user') {
          const { toolName, input } = request;
          const { consequence, danger, why } = callConsequence({ toolName, input });
          asks.push({ id: request.toolCallId, approval: {
            version: 1, approver: 'user',
            toolName, input: json(input ?? null), consequence, ...(danger && { danger }), ...(why && { reason: why }),
          } });
        }
        return decision;
      },
    };
    const profileHash = sha256Canonical({ profile, cwd: spec.executionEnvironment.cwd,
      environment: spec.executionEnvironment, instructions, capabilitySnapshot: spec.effectiveDefinition.capabilitySnapshot });
    const common = {
      sessionId: spec.attemptId,
      owner,
      cwd: spec.executionEnvironment.cwd,
      workspaceId: spec.workspaceId,
      ownerUserId: spec.ownerUserId,
      bootstrapInstructions: instructions,
      replayHistory: replayHistory(spec),
      toolProfile,
      permissionBroker,
      profileHash,
      model: profile.modelId ?? null,
      provider: profile.providerId ?? null,
      reasoning: (profile.reasoning ?? null) as AgentReasoning | null,
      enableFollowUps: false,
      // A runtime with a sandbox of its own (Codex) holds a read-only Run and a denied shell there too.
      workspaceAccess: readOnly ? 'read_only' as const : 'read_write' as const,
      ...(writableRoots && { workspaceWritableRoots: writableRoots }),
      // On Linux a Run that writes can start local servers for its tests on a loopback of its own (Codex's network
      // proxy and namespace); this machine's services and the internet stay closed. Elsewhere its shell stays offline.
      ...(!readOnly && this.platform === 'linux' ? { workspacePrivateLoopback: true } : {}),
      // and keeps a read-only Run from the locations its broker refuses (RuntimeRunAdapter.readOnlyIsolation).
      ...(readOnlyReach && adapter.readOnlyIsolation === 'runtime_sandbox' ? { readOnlyDeniedPaths: readOnlyReach.deniedPaths } : {}),
      ...(decisionFor(spec, AgentPolicyCategory.ShellExec) === AgentPolicyDecision.Deny ? { nativeShell: false as const } : {}),
      // Ask counts as off: a native web search never sends a permission request, so there is nothing to ask through.
      ...(decisionFor(spec, AgentPolicyCategory.Browse) !== AgentPolicyDecision.Allow ? { nativeWebSearch: false as const } : {}),
      ...(structured?.mode === 'native' ? { outputSchema: structured.schema } : {}),
    };
    // submit_result of this Attempt's session finds its step here until the session is released.
    if (step && structured?.mode === 'tool') runResultSlots.open(spec.attemptId, step);
    let session: AgentSession;
    try {
      // The adapters that resume assert capabilities.nativeResume in assertCompatible; Pi keeps that
      // capability false for chats and resumes Runs by its own token, so the adapter's flag decides.
      if (nativeResumeToken !== null && adapter.supportsNativeResume && runtime.loadSession) {
        session = await runtime.loadSession({ ...common, nativeResumeToken });
      } else {
        await runtime.warm(spec.executionEnvironment.cwd, { model: profile.modelId ?? null });
        session = await runtime.newSession(common);
      }
      if (profile.modeId) {
        if (!session.setMode) throw new Error(`runtime ${runtime.id} does not support requested mode ${profile.modeId}`);
        await session.setMode(profile.modeId);
      }
      if (session.id !== spec.attemptId || !session.owner || !isRunOwner(session.owner)
        || !sameHostOwner(session.owner, owner)) {
        throw new Error('runtime returned a session with the wrong Agent Run Attempt owner');
      }
      if (session.runtimeProfileHash != null && session.runtimeProfileHash !== profileHash) {
        throw new Error('runtime returned a session with an incompatible profile hash');
      }
    } catch (error) {
      if (step) runResultSlots.close(spec.attemptId, step);
      return this.failedHandle(classifyError(error), spec.recoveryEnvelope);
    }
    const serviceTier = await serviceTierFor(runtime, profile);
    if (serviceTier) await emit({ type: AgentRunEventType.ServiceTier, payload: { version: 1, ...serviceTier }, serviceTier });

    // The package driver owns the turn loop, durable interactions,
    // supplemental input, cancellation, release and checkpoints; the
    // callbacks below record the Run's events and Result Bundle.
    const run = startHeadlessSession<ResultBundleV1>({
      session,
      runtimeId: runtime.id,
      initialPrompt: spec.restartNote ? `${spec.task}\n\n${spec.restartNote}` : spec.task,
      steering: adapter.steering,
      immediateSteering: adapter.immediateSteering,
      supplementalPrefix: SUPPLEMENTAL_INPUT_PREFIX,
      onEvent: (event) => {
        if (event.kind === 'usage_summary') {
          const turn = turnUsage(event);
          collector.addUsage({
            inputTokens: turn.inputTokens ?? 0,
            outputTokens: turn.outputTokens ?? 0,
            ...(turn.cachedInputTokens === undefined ? {} : { cachedTokens: turn.cachedInputTokens }),
          });
        }
        const stop = budget.meter(event);
        if (stop) void run.finish(stop === 'interrupt').catch(() => undefined);
        // A native step's turn ended with its value (Claude's outputFormat, Codex's outputSchema).
        if (step && structured?.mode === 'native' && event.kind === 'turn_end' && 'structuredOutput' in event) step.offer(event.structuredOutput);
        const artifact = reportedArtifact(event);
        if (artifact) {
          const { contextId, name, filePath, size } = artifact.payload;
          collector.recordArtifact({ id: contextId ?? `${spec.attemptId}:${name}`, name,
            kind: 'runtime_artifact', uri: filePath, sha256: null, size: size ?? null });
        }
        if (event.kind === 'permission_request') {
          // ACP carries the call ID. Other adapters omit it. If two id-less events
          // could correspond to different calls, leave their approvals with the user.
          if (!event.toolCallId && asks.length > 1) unidentifiedAsksAmbiguous = true;
          const index = event.toolCallId ? asks.findIndex(ask => ask.id === event.toolCallId) : 0;
          const ask = index >= 0 ? asks.splice(index, 1)[0] : undefined;
          waitingApproval = event.toolCallId || !unidentifiedAsksAmbiguous ? ask?.approval : undefined;
        }
        const mapped = artifact ? artifactEventFor(artifact) : eventFor(event, waitingApproval);
        return mapped ? emit(mapped) : undefined;
      },
      onCheckpoint: (token) => emit({ type: AgentRunEventType.Checkpoint,
        payload: { version: 1, runtimeId: runtime.id }, nativeResumeToken: token }),
      onSteering: ({ phase, text, mode, interrupted }) => emit(phase === 'applied'
        ? { type: AgentRunEventType.SteeringApplied, payload: { version: 1, text, mode } }
        : { type: AgentRunEventType.SteeringQueued,
          payload: interrupted ? { version: 1, text, mode, interrupted } : { version: 1, text, mode } }),
      finalize: async (assistantText) => {
        let bundle: ResultBundleV1 | undefined;
        if (spec.buildChangeSet) {
          try {
            collector.recordChangeSet(await spec.buildChangeSet());
            bundle = collector.finalize(assistantText);
          } catch (error) {
            // A diff can fail to build or exceed the Result Bundle's file limits.
            log.warn('chat', 'Agent Run could not record its worktree change set', {
              runId: spec.runId, attemptId: spec.attemptId, error: error instanceof Error ? error.message : String(error),
            });
            collector.recordChangeSet(null);
            if (spec.executionEnvironment.writable && error instanceof ExecutionEnvironmentError && error.code === 'unsupported_change') {
              bundle = collector.finalize(assistantText);
              bundle = { ...bundle, status: 'failed', handoff: { ...bundle.handoff,
                unresolvedIssues: [error.message, bundle.handoff.unresolvedIssues].filter(Boolean).join('\n').slice(0, AGENT_RUN_LIMITS.receiptText) } };
            }
          }
        }
        const resultBundle = structuredBundle(budget.mark(bundle ?? collector.finalize(assistantText)), step);
        await emit({ type: AgentRunEventType.ResultBundleUpdated, payload: json(resultBundle) });
        return resultBundle;
      },
      // A schema step asks again, at most twice, until its result matches (StructuredStepResult.nextTurn).
      ...(step ? { nextTurn: () => step.nextTurn() } : {}),
      release: () => {
        if (step) runResultSlots.close(spec.attemptId, step);
        return runtime.releaseSession(spec.attemptId, owner);
      },
      // The coordinator passes only explicit answers (permissionAnswer).
      answerPermission: (text) => decisionToOptionId(permissionAnswer(text) ?? 'deny'),
      messages: RUN_DRIVER_MESSAGES,
    });

    const outcomeFor = (outcome: HeadlessOutcome<ResultBundleV1>): AgentRunExecutionOutcome => {
      switch (outcome.status) {
        case 'completed': return { status: 'completed', resultBundle: outcome.result };
        case 'waiting': return outcome.kind === 'permission' && waitingApproval
          ? { ...outcome, request: json({ ...outcome.request as object, approval: waitingApproval }) } : outcome;
        case 'cancelled': return outcome.error ? { status: 'cancelled', error: runError(outcome.error) } : { status: 'cancelled' };
        case 'failed': return { status: 'failed', error: runError(outcome.error), recoveryEnvelope: spec.recoveryEnvelope };
      }
    };

    return {
      completion: run.completion.then(outcomeFor),
      // Throws synchronously while the interaction is unanswered.
      continueAfterInput: () => run.continueAfterInput().then(outcomeFor),
      input: (text, mode) => run.input(text, mode),
      cancel: () => run.cancel(),
    };
  }

  private failedHandle(error: StructuredRunErrorV1, recoveryEnvelope: AgentRunSpec['recoveryEnvelope']): AgentRunHandle {
    return {
      completion: Promise.resolve({ status: 'failed', error, recoveryEnvelope }),
      input: async () => { throw new Error('cannot steer a failed Agent Run Attempt'); },
      cancel: async () => {},
    };
  }
}

export { classifyError as classifyRuntimeRunError };

function decisionFor(spec: AgentRunSpec, category: AgentPolicyCategory): AgentPolicyDecision {
  return spec.effectiveDefinition.permissionPolicy.categories[category] ?? AgentPolicyDecision.Deny;
}

/**
 * Adapters send canonical tool names (bash, edit, write, read, ...). A
 * read-only Run (runIsReadOnly) also runs only what the rule of work that
 * may only read allows (readOnlyCallDecision), with its shell kept offline;
 * what that rule would ask is refused. Its calls keep to the reach its
 * Attempt opened with (readOnlyRunReach, A2): one that names a credential
 * store or Michi's own data is refused whoever approves, and one that reads
 * outside its cwd and the folders it reads freely asks, as does a call its
 * runtime would run outside its sandbox (a Codex escalation, which runs
 * unsandboxed once approved). The user or the parent agent answers those.
 * Its artifacts (RUN_ARTIFACT_TOOLS) are ArtifactWrite's alone, a denied
 * location aside. A Run that may write asks before a call that does not
 * keep to its cwd (keepsToRoots); one that writes in place or only its
 * folders is refused the denied locations too, as its cwd may hold them
 * (a workspace that is the home folder).
 */
function permissionDecisionForTool(spec: AgentRunSpec, canonical: string, input: unknown, outsideSandbox: boolean,
  readOnlyReach: ReadOnlyRunReach | null, replyToolName: string, externalToolReadOnly: (server: string, tool: string) => boolean,
  awsRead: boolean): RuntimePermissionDecision {
  if (canonical === 'submit_agent_result' || canonical === SUBMIT_RESULT_TOOL) return 'allow_once';
  const fields = input as Record<string, unknown> | null;
  const externalRead = canonical === 'external_list_tools' || (canonical === 'external_call_tool'
    && typeof fields?.server === 'string' && typeof fields.tool === 'string' && externalToolReadOnly(fields.server, fields.tool));
  const category = (() => {
    if (externalRead) return AgentPolicyCategory.Read;
    if (canonical === 'spawn_agent') return AgentPolicyCategory.SpawnAgent;
    if (['bash'].includes(canonical)) return AgentPolicyCategory.ShellExec;
    if (['write', 'edit'].includes(canonical)) return AgentPolicyCategory.FilesystemWrite;
    if (['save_artifact', 'update_artifact', 'spawn_branches'].includes(canonical)) return AgentPolicyCategory.ArtifactWrite;
    // Claude's own WebSearch and WebFetch are Browse too: its Runs have no other web tool.
    if (canonical === 'web_search' || canonical === 'fetch_content' || canonical === 'WebSearch' || canonical === 'WebFetch') return AgentPolicyCategory.Browse;
    // `glob`: Kiro's name search.
    if (['grep', 'find', 'glob', 'search_messages', 'search_artifacts'].includes(canonical)) return AgentPolicyCategory.Search;
    if (['read', 'ls', 'read_node', 'read_node_overview', 'read_conversation_updates', 'list_threads', 'list_artifacts', 'show_image', 'list_agents', 'check_agent', 'wait_agent',
      // Read-only pane and docs tools; the pane layer itself authorizes a Run by its Read policy.
      'inspect_pane', 'read_pane_output', 'list_panes', 'wait_pane', 'michi_docs', 'michi_skills'].includes(canonical)) {
      return AgentPolicyCategory.Read;
    }
    // Everything else, delete_artifact included (chat-only today; it would
    // not be ArtifactWrite, which Runs allow by default).
    return AgentPolicyCategory.ExternalAction;
  })();
  const decision = decisionFor(spec, category);
  if (decision === AgentPolicyDecision.Deny) return 'deny';
  if ((spec.executionEnvironment.writable || runWritesInPlace(spec.executionEnvironment)) && readOnlyReach
    && readOnlyCallReach(readOnlyReach, canonical, input).reach === 'denied') return 'deny';
  // Claude's WebFetch has no address guard of its own: loopback, link-local and metadata hosts are Pi's refusals too.
  if (canonical === 'WebFetch' && !fetchesPublicUrl(fields)) {
    return runIsReadOnly(spec.executionEnvironment, spec.effectiveDefinition.permissionPolicy) ? 'deny' : 'ask';
  }
  if (runIsReadOnly(spec.executionEnvironment, spec.effectiveDefinition.permissionPolicy)) {
    const artifact = RUN_ARTIFACT_TOOLS.has(canonical);
    if (!externalRead && !awsRead && !artifact && readOnlyCallDecision(canonical, callConsequence({ toolName: canonical, input }),
      category === AgentPolicyCategory.ShellExec ? 'deny' : 'allow') !== 'allow') return 'deny';
    // The Attempt opened with its reach; worked out here only if it did not.
    const reach = readOnlyCallReach(readOnlyReach ?? readOnlyRunReach(spec.executionEnvironment.cwd), canonical, input).reach;
    if (reach === 'denied') return 'deny';
    if ((outsideSandbox && !awsRead) || (reach === 'outside' && !artifact)) return 'ask';
  } else if (!spec.workflowRunId && !outsideSandbox && canonical === replyToolName && isAddressedPermissionReply(input)) {
    // The Run bridge validates the original parent attempt and current interaction at dispatch.
    return 'allow_once';
  } else if (!(awsRead && !spec.executionEnvironment.writable) && !(externalRead && !outsideSandbox) && !keepsToRoots(spec.executionEnvironment, canonical, category, input, outsideSandbox)) return 'ask';
  return awsRead || decision === AgentPolicyDecision.Allow ? 'allow_once' : 'ask';
}

/** False for a WebFetch to a non-http(s) URL, localhost or a blocked IP literal; an absent or unparsable url falls through. */
function fetchesPublicUrl(input: Record<string, unknown> | null): boolean {
  if (typeof input?.url !== 'string' || input.url === '') return true;
  let url: URL;
  try { url = new URL(input.url); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = normalizeHostname(url.hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  return !(net.isIP(host) !== 0 && isBlockedAddress(host));
}

/**
 * A Run that may write keeps to its cwd (its worktree, or the workspace) and
 * offline, whatever its policy allows: a call that would reach past them
 * asks. That is a call its runtime would run outside its sandbox (a Codex
 * escalation, which runs unsandboxed once approved), a write to a file
 * that is outside the cwd once its symlinks resolve, and a call that reads
 * a credential, reaches the network or is what Michi cannot read
 * (callConsequence). Its Browse tools keep their policy. Claude, Kiro and Pi
 * have no sandbox: their commands are judged by the command line alone.
 */
function keepsToRoots({ cwd, writable }: AgentRunSpec['executionEnvironment'], canonical: string, category: AgentPolicyCategory, input: unknown, outsideSandbox: boolean): boolean {
  if (outsideSandbox) return false;
  if (category === AgentPolicyCategory.Browse) return true;
  const { consequence } = callConsequence({ toolName: canonical, input });
  if (consequence !== 'read' && consequence !== 'local') return false;
  const scopedShellWrite = writable && category === AgentPolicyCategory.ShellExec && consequence === 'local';
  if (category !== AgentPolicyCategory.FilesystemWrite && !scopedShellWrite) return true;
  const targets = pathsOf(input);
  if (scopedShellWrite && !shellWritesNamedTargets(input, targets, cwd)) return false;
  if (!writable) return targets.length > 0 && targets.every((target) => resolvesInside(target, cwd));
  const roots = writable.map((folder) => path.resolve(cwd, folder));
  return targets.length > 0 && targets.every((target) => !target.split(path.sep).includes('..')
    && roots.some((root) => resolveExistingPrefix(root) === root && resolvesInside(target, cwd, root)));
}

/** A path field alone cannot identify what a shell program will change. Match literal operands for file operations. */
function shellWritesNamedTargets(input: unknown, targets: string[], cwd: string): boolean {
  const fields = input as Record<string, unknown>;
  for (const key of ['cwd', 'working_dir', 'workdir']) {
    if (fields[key] !== undefined && fields[key] !== cwd && fields[key] !== '.') return false;
  }
  const command = fields.command ?? fields.cmd ?? fields.script ?? fields.commandLine;
  // Only literal arguments here. Quoting, expansion, scripts and compound commands need review.
  const text = typeof command === 'string' ? command.trim() : '';
  const redirect = /^(?:echo|printf)(?: +[\w./-]+)* *>>? *([\w./-]+)$/.exec(text);
  if (redirect) return targets.includes(redirect[1]);
  const argv = Array.isArray(command) ? command : text.split(/ +/);
  const [program, ...args] = argv;
  if (!['touch', 'mkdir', 'rmdir', 'rm', 'unlink'].includes(program)) return false;
  const operands = args.filter((arg) => arg !== '--' && !(program === 'mkdir' && arg === '-p'));
  return operands.length > 0 && operands.every((arg) => typeof arg === 'string' && /^[\w./][\w./-]*$/.test(arg) && targets.includes(arg));
}

/**
 * `target` (relative to `cwd`) is in `cwd` once the symlinks of its longest existing prefix resolve; a dangling link is not.
 * The cwd resolves the same way, so a cwd not made yet under a linked folder (macOS /tmp, /var) still contains its own files.
 */
function resolvesInside(target: string, cwd: string, writableRoot = cwd): boolean {
  const root = resolveExistingPrefix(path.resolve(writableRoot));
  const candidate = resolveExistingPrefix(resolveToCwd(target, cwd));
  return root !== null && candidate !== null && isWithinRoot(candidate, root);
}

/** `absolute` with the symlinks of its longest existing prefix resolved; null at a dangling link. */
function resolveExistingPrefix(absolute: string): string | null {
  let cursor = absolute;
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cursor), ...missing.reverse());
    } catch {
      if (fs.lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
      const parent = path.dirname(cursor);
      if (parent === cursor) return null;
      missing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}
