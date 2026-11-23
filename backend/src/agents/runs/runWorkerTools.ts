import {
  assertSecretFreePublicPayload,
  isRecord,
  parseResultBundleV1,
  type ExternalActionReceiptV1,
  type GitChangeSetRefV1,
  type JsonValue,
  type ResourceMutationReceiptV1,
  type ResultArtifactRefV1,
  type ResultBundleV1,
  type RunUsageSummaryV1,
} from 'michi-shared';
import type { RuntimeSessionOwner } from '../types';
import { isRunOwner, sameHostOwner } from '../ownerMapping';
import { canonicalString } from '../../services/pages/canonicalJson';
import { SUBMIT_AGENT_RESULT_TOOL, type RunWorkerToolProfile } from 'michi-runtime/internal/contract/tools';

// The result tool's name and profile shape live in michi-runtime
// (runtime/src/contract/tools.ts); re-exported so existing imports keep
// working. The collector stays here: it builds Michi's Result Bundles.
export { SUBMIT_AGENT_RESULT_TOOL } from 'michi-runtime/internal/contract/tools';
export type { RunWorkerToolProfile } from 'michi-runtime/internal/contract/tools';

/**
 * A Run worker's system prompt (PromptPolicyPort.headlessSystemPrompt). The
 * task, its context and its result contract come in the bootstrap
 * (runtimeRunExecutor); a chat's reply metadata has no place in a Run.
 */
export const RUN_WORKER_SYSTEM_PROMPT = 'You are the worker of a Michi Agent Run: you carry out one task Michi delegated to you, '
  + 'and no person watches the work as it happens. The task, its context and the result Michi expects come in the first message. '
  + 'When the environment or Michi refuses a command, a write or a tool, take that as a limit of the task: '
  + 'report what you could not do instead of working around it.';

function trimConclusion(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return 'The worker completed without a final assistant summary.';
  return trimmed.slice(0, 16_000);
}

/**
 * The Result Bundle a submission stands for. Models often leave out what
 * Michi can supply: the version, empty handoff sections and lists, and each
 * entry's id, kind and empty fields. Anything else still fails
 * parseResultBundleV1, which names the field.
 */
function completeSubmission(payload: Record<string, unknown>): Record<string, unknown> {
  const entries = (value: unknown, prefix: string, complete: (item: Record<string, unknown>) => Record<string, unknown>) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) return value;
    return value.map((item, index) => isRecord(item)
      ? { ...item, ...complete(item), id: item.id ?? `${prefix}-${index + 1}`, kind: item.kind ?? 'unspecified' }
      : item);
  };
  const receipt = (item: Record<string, unknown>) => ({ idempotencyKey: item.idempotencyKey ?? null, details: item.details ?? null });
  return {
    ...payload,
    version: payload.version ?? 1,
    source: 'submitted',
    handoff: isRecord(payload.handoff)
      ? { ...payload.handoff, artifactsOrChanges: payload.handoff.artifactsOrChanges ?? '', unresolvedIssues: payload.handoff.unresolvedIssues ?? '' }
      : payload.handoff,
    artifacts: entries(payload.artifacts, 'artifact', (item) => ({ uri: item.uri ?? null, sha256: item.sha256 ?? null, size: item.size ?? null })),
    resourceMutations: entries(payload.resourceMutations, 'mutation', receipt),
    externalActions: entries(payload.externalActions, 'action', (item) => ({
      ...receipt(item), provider: item.provider ?? 'unspecified', externalId: item.externalId ?? null })),
  };
}

export class RunResultCollector {
  private submitted: ResultBundleV1 | null = null;
  private submittedCanonical: string | null = null;
  private readonly artifacts: ResultArtifactRefV1[] = [];
  private readonly resourceMutations: ResourceMutationReceiptV1[] = [];
  private readonly externalActions: ExternalActionReceiptV1[] = [];
  private changeSet: GitChangeSetRefV1 | undefined;
  private usage: RunUsageSummaryV1 | undefined;

  constructor(readonly owner: RuntimeSessionOwner) {
    if (!isRunOwner(owner)) throw new Error('submit_agent_result is available only to Agent Run sessions');
  }

  createToolProfile(allowedToolNames: readonly string[], capabilitySnapshot?: JsonValue): RunWorkerToolProfile {
    return {
      allowedToolNames: [...new Set([...allowedToolNames, SUBMIT_AGENT_RESULT_TOOL])],
      capabilitySnapshot,
      runWorkerTools: { submitAgentResult: (owner, payload) => this.submit(owner, payload) },
    };
  }

  submit(owner: RuntimeSessionOwner, payload: unknown): ResultBundleV1 {
    if (!sameHostOwner(this.owner, owner)) throw new Error('submit_agent_result owner does not match the active Run Attempt');
    assertSecretFreePublicPayload(payload, 'submit_agent_result');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('submit_agent_result payload must be a Result Bundle object');
    }
    // Usage the worker writes is not kept: the Attempt's is measured (addUsage).
    const { usage: _written, ...bundle } = parseResultBundleV1(completeSubmission(payload as Record<string, unknown>), 'submit_agent_result');
    const serialized = canonicalString(bundle);
    if (this.submittedCanonical !== null) {
      if (serialized !== this.submittedCanonical) throw new Error('submit_agent_result already received a different Result Bundle');
      return this.submitted!;
    }
    this.submitted = bundle;
    this.submittedCanonical = serialized;
    return bundle;
  }

  recordArtifact(artifact: ResultArtifactRefV1): void { this.artifacts.push({ ...artifact }); }
  recordResourceMutation(receipt: ResourceMutationReceiptV1): void { this.resourceMutations.push({ ...receipt }); }
  recordExternalAction(receipt: ExternalActionReceiptV1): void { this.externalActions.push({ ...receipt }); }
  recordChangeSet(changeSet: GitChangeSetRefV1 | null): void { this.changeSet = changeSet ? { ...changeSet, changedFiles: [...changeSet.changedFiles] } : undefined; }
  /** Adds one turn's usage to the Attempt's. */
  addUsage(usage: RunUsageSummaryV1): void {
    const total = this.usage;
    if (!total) { this.usage = { ...usage }; return; }
    const cachedTokens = total.cachedTokens === undefined && usage.cachedTokens === undefined
      ? undefined : (total.cachedTokens ?? 0) + (usage.cachedTokens ?? 0);
    this.usage = { inputTokens: total.inputTokens + usage.inputTokens, outputTokens: total.outputTokens + usage.outputTokens,
      ...(cachedTokens === undefined ? {} : { cachedTokens }) };
  }

  finalize(finalAssistantText: string): ResultBundleV1 {
    if (this.submitted) return this.usage ? { ...this.submitted, usage: this.usage } : this.submitted;
    const artifactsOrChanges = [
      this.artifacts.length ? `${this.artifacts.length} artifact(s)` : '',
      this.resourceMutations.length ? `${this.resourceMutations.length} resource mutation(s)` : '',
      this.externalActions.length ? `${this.externalActions.length} external action(s)` : '',
      this.changeSet?.summary ?? '',
    ].filter(Boolean).join('; ');
    return parseResultBundleV1({
      version: 1,
      status: 'completed',
      source: 'inferred',
      handoff: {
        conclusion: trimConclusion(finalAssistantText),
        artifactsOrChanges,
        unresolvedIssues: '',
      },
      artifacts: this.artifacts,
      resourceMutations: this.resourceMutations,
      externalActions: this.externalActions,
      ...(this.changeSet ? { changeSet: this.changeSet } : {}),
      ...(this.usage ? { usage: this.usage } : {}),
    });
  }
}

export function createRunResultCollector(owner: RuntimeSessionOwner): RunResultCollector {
  return new RunResultCollector(owner);
}

export function discoverRunWorkerTools(owner: RuntimeSessionOwner): readonly string[] {
  return isRunOwner(owner) ? [SUBMIT_AGENT_RESULT_TOOL] : [];
}
