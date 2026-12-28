import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import {
  AgentRunEventType, isAgentRunTerminal, isDelegatedSubagentRun,
  type AgentRunDtoV1, type AgentRunEventV1, type JsonValue,
} from 'michi-shared';
import { interactiveOwner } from 'michi-runtime/internal/contract/types';
import type { AgentSession, SteerResult } from '../types';
import type { NormalizedEvent } from '../../services/chatEvents';
import type { AgentRunsRepository } from '../../services/agentRunsRepository';
import type { AgentRunCoordinator } from './agentRunCoordinator';
import type { AgentRunEventBus } from './agentRunEventBus';
import { normalizedRunEvent } from './runtimeRunEvents';

type Source = Pick<AgentRunsRepository, 'getRun' | 'listEvents' | 'getInteraction'>;
type Control = Pick<AgentRunCoordinator, 'inputResult' | 'respondInteraction' | 'cancel'>;

/** Owns only a chat's view of a Run. Detaching this view never stops its worker. */
export class AgentRunChatSession implements AgentSession {
  readonly owner;
  readonly runtimeId: string;
  readonly currentModelId: string | null;
  readonly currentModeId?: undefined;
  readonly getSessionState?: undefined;
  private detached = false;
  private wake?: () => void;
  private readonly interactions = new Map<number, string>();
  private readonly requestIds = new Map<string, number>();
  private nextRequestId = 1;
  private lastError: string | undefined;

  constructor(readonly id: string, private readonly run: AgentRunDtoV1,
    private readonly source: Source, private readonly events: AgentRunEventBus,
    private readonly control: Control, profile = run.effectiveDefinition.runtimeProfile) {
    this.owner = interactiveOwner(id);
    this.runtimeId = profile.runtimeId;
    this.currentModelId = profile.modelId ?? null;
  }

  getHistory(): [] { return []; }
  getPendingAssistant(): undefined { return undefined; }
  isAlive(): boolean { return !this.detached; }
  detach(): void { this.detached = true; this.wake?.(); }

  async steer(text: string): Promise<SteerResult> {
    if (this.detached) return { accepted: false, reason: 'This Run is no longer connected to the conversation.' };
    const result = await this.control.inputResult(this.run.ownerUserId, this.run.id,
      { version: 1, text, mode: 'immediate', expectedAttemptId: null }, randomUUID(), false);
    return result.accepted ? { accepted: true, pending: true }
      : { accepted: false, reason: result.message };
  }

  async cancel(): Promise<void> {
    await this.control.cancel(this.run.ownerUserId, this.run.id, 'Stopped by you');
  }

  respondToPermission(requestId: number, optionId: string): void {
    const id = this.interactions.get(requestId);
    const interaction = id ? this.source.getInteraction(this.run.ownerUserId, id) : null;
    const request = interaction?.request as { options?: Array<{ optionId: string; kind: string }> } | undefined;
    const option = request?.options?.find(value => value.optionId === optionId);
    const decision = optionId === 'allow_always' || option?.kind === 'allow_always' ? 'allow_always'
      : optionId === 'allow_once' || option?.kind === 'allow_once' ? 'allow_once' : 'deny';
    this.answer(requestId, { version: 1, text: decision });
  }
  cancelPermission(requestId: number): void { this.answer(requestId, { version: 1, text: 'deny' }); }
  respondToUserInput(requestId: number, answers: Array<{ question: string; answer: string }>): void {
    this.answer(requestId, { version: 1, answers, text: answers.map(answer => `${answer.question}: ${answer.answer}`).join('\n') });
  }
  skipUserInput(requestId: number): void { this.answer(requestId, { version: 1, text: '[Skipped]', skipped: true }); }

  private answer(requestId: number, response: JsonValue): void {
    const id = this.interactions.get(requestId);
    if (!id || this.detached) return;
    // A refused/stale answer leaves the card pending; only a committed resolution closes it.
    void this.control.respondInteraction(this.run.ownerUserId, this.run.id, id, response, randomUUID()).catch(() => {});
  }

  private translate(event: AgentRunEventV1): NormalizedEvent | null {
    const p = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload : {};
    if (event.type === AgentRunEventType.InteractionRequested || event.type === AgentRunEventType.InteractionResolved) {
      // The executor's raw request precedes the coordinator's durable interaction id.
      if (typeof p.interactionId !== 'string') return null;
      const interaction = this.source.getInteraction(this.run.ownerUserId, p.interactionId);
      if (!interaction || interaction.runId !== this.run.id || (interaction.kind === 'permission' && isDelegatedSubagentRun(this.run))) return null;
      let requestId = this.requestIds.get(interaction.id);
      if (requestId === undefined) {
        requestId = this.nextRequestId++;
        this.requestIds.set(interaction.id, requestId);
      }
      if (event.type === AgentRunEventType.InteractionResolved) {
        this.interactions.delete(requestId);
        if (interaction.kind === 'permission') return { kind: 'permission_resolved', requestId };
        const response = interaction.response as { answers?: Array<{ question: string; answer: string }>; text?: string; skipped?: boolean } | null;
        return { kind: 'user_input_resolved', requestId, interactionId: interaction.id,
          answers: response?.answers ?? (response?.text ? [{ question: '', answer: response.text }] : []),
          outcome: response?.skipped || interaction.status !== 'resolved' ? 'skipped' : 'answered' };
      }
      const request = normalizedRunEvent({ type: AgentRunEventType.InteractionRequested,
        payload: { kind: interaction.kind, request: interaction.request } });
      if (request?.kind !== 'permission_request' && request?.kind !== 'user_input_request') return null;
      this.interactions.set(requestId, interaction.id);
      return { ...request, requestId, interactionId: interaction.id,
        ...(request.kind === 'permission_request' && request.toolCallId && interaction.attemptId
          ? { toolCallId: `${interaction.attemptId}:${request.toolCallId}` } : {}) };
    }
    // The Run accounts for usage once. An attempt error can precede a successful fallback.
    if (event.type === AgentRunEventType.Usage) return null;
    const normalized = normalizedRunEvent(event);
    if (normalized?.kind === 'runtime_error') { this.lastError = normalized.error; return null; }
    if (normalized && (normalized.kind === 'tool_call' || normalized.kind === 'tool_call_update') && event.attemptId) {
      return { ...normalized, toolCallId: `${event.attemptId}:${normalized.toolCallId}` };
    }
    return normalized;
  }

  async *send(text: string): AsyncIterableIterator<NormalizedEvent> {
    void text;
    const queued: AgentRunEventV1[] = [];
    const unsubscribe = this.events.subscribe(this.run.id, event => { queued.push(event); this.wake?.(); });
    let seq = -1;
    let content = false;
    try {
      if (this.run.eventsClearedAt !== undefined) yield { kind: 'chunk', text: 'Earlier activity is no longer retained.\n\n' };
      // Subscribe before the first read. Every event is committed first; seq fences the overlap.
      for (;;) {
        const page = this.source.listEvents(this.run.ownerUserId, this.run.id, seq, 256);
        if (!page.length) break;
        // Coalesce adjacent token deltas in each page, retaining all tools and interaction boundaries.
        let pending = null as Extract<NormalizedEvent, { kind: 'chunk' | 'thought' }> | null;
        for (const event of page) {
          if (event.seq <= seq) continue;
          seq = event.seq;
          const next = this.translate(event);
          if (!next) continue;
          if (next.kind === 'chunk') content = true;
          if ((next.kind === 'chunk' || next.kind === 'thought') && (!pending || pending.kind === next.kind) && (pending?.text.length ?? 0) < 32_000) {
            pending = { kind: next.kind, text: (pending?.text ?? '') + next.text };
          } else {
            if (pending) yield pending;
            pending = next.kind === 'chunk' || next.kind === 'thought' ? next : null;
            if (!pending) yield next;
          }
        }
        if (pending) yield pending;
        if (this.detached) return;
        await yieldToLoop();
      }
      for (;;) {
        if (this.detached) return;
        const next = queued.shift();
        if (next) {
          if (next.seq <= seq) continue;
          seq = next.seq;
          const event = this.translate(next);
          if (event?.kind === 'chunk') content = true;
          if (event) yield event;
          continue;
        }
        const current = this.source.getRun(this.run.ownerUserId, this.run.id);
        if (!current) throw new Error('This Agent Run is no longer available.');
        if (isAgentRunTerminal(current.status)) {
          if (!content && current.resultBundle?.handoff.conclusion) yield { kind: 'chunk', text: current.resultBundle.handoff.conclusion };
          const resultStatus = current.resultBundle?.status;
          if (current.status === 'cancelled' || resultStatus === 'cancelled') yield { kind: 'turn_end', stopReason: 'cancelled' };
          else if (current.status === 'failed' || resultStatus === 'failed' || resultStatus === 'blocked') {
            throw new Error(current.stopReason?.message || current.resultBundle?.handoff.unresolvedIssues || this.lastError || 'The Agent Run could not finish.');
          } else yield { kind: 'turn_end', stopReason: 'end_turn' };
          return;
        }
        await new Promise<void>(resolve => { this.wake = resolve; if (queued.length || this.detached) resolve(); });
        this.wake = undefined;
      }
    } finally {
      unsubscribe();
      this.detached = true;
      this.wake = undefined;
    }
  }
}
