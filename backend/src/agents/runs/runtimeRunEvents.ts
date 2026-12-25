import { AgentRunEventType, type AgentRunPermissionApprovalV1, type JsonValue } from 'michi-shared';
import type { NormalizedEvent } from '../../services/chatEvents';
import type { AgentRunExecutionEvent } from './ports';

function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function eventFor(event: NormalizedEvent, approval?: AgentRunPermissionApprovalV1): AgentRunExecutionEvent | null {
  switch (event.kind) {
    case 'chunk': return { type: AgentRunEventType.Assistant, payload: { version: 1, text: event.text } };
    case 'thought': return { type: AgentRunEventType.Thought, payload: { version: 1, text: event.text } };
    case 'plan': return { type: AgentRunEventType.Plan, payload: { version: 1, entries: json(event.entries) } };
    case 'tool_call': return { type: AgentRunEventType.ToolCall, payload: { version: 1, ...json(event) as object } as JsonValue };
    case 'tool_call_update': return { type: AgentRunEventType.ToolCallUpdate, payload: { version: 1, ...json(event) as object } as JsonValue };
    case 'usage_summary': return { type: AgentRunEventType.Usage, payload: { version: 1, ...json(turnUsage(event)) as object, ...(event.turnTokens ? { summary: json(event) } : {}) } as JsonValue };
    case 'permission_request': return { type: AgentRunEventType.InteractionRequested, payload: { version: 1, kind: 'permission', request: json({ ...event, approval }) } };
    case 'user_input_request': return { type: AgentRunEventType.InteractionRequested, payload: { version: 1, kind: 'user_input', request: json(event) } };
    case 'runtime_error': return { type: AgentRunEventType.ToolCallUpdate, payload: { version: 1, runtimeError: event.error, errorEvent: json(event) } };
    default: return null;
  }
}

/** Inverse of eventFor. Older stored summaries retain their whole-turn counts. */
export function normalizedRunEvent(event: Pick<AgentRunExecutionEvent, 'type' | 'payload'>): NormalizedEvent | null {
  const p = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload) ? event.payload : {};
  switch (event.type) {
    case AgentRunEventType.Assistant: return typeof p.text === 'string' ? { kind: 'chunk', text: p.text } : null;
    case AgentRunEventType.Thought: return typeof p.text === 'string' ? { kind: 'thought', text: p.text } : null;
    case AgentRunEventType.Plan: return { kind: 'plan', entries: p.entries as unknown as Extract<NormalizedEvent, { kind: 'plan' }>['entries'] };
    case AgentRunEventType.ToolCall:
    case AgentRunEventType.ToolCallUpdate: {
      if (typeof p.runtimeError === 'string') return p.errorEvent as unknown as NormalizedEvent ?? { kind: 'runtime_error', error: p.runtimeError };
      const value = { ...p };
      delete value.version;
      return value as unknown as NormalizedEvent;
    }
    case AgentRunEventType.Usage: {
      if (p.summary) return p.summary as unknown as NormalizedEvent;
      const value = { ...p };
      delete value.version;
      return { ...value, kind: 'usage_summary' } as NormalizedEvent;
    }
    case AgentRunEventType.InteractionRequested: {
      if (!p.request || typeof p.request !== 'object' || Array.isArray(p.request)) return null;
      const request = { ...p.request };
      delete request.approval;
      return request as unknown as NormalizedEvent;
    }
    default: return null;
  }
}

/** A turn's usage_summary counting the whole turn, where its top-level counts are the last request's (Codex). */
export function turnUsage(event: Extract<NormalizedEvent, { kind: 'usage_summary' }>) {
  const { turnTokens, ...summary } = event;
  return turnTokens ? { ...summary, ...turnTokens } : summary;
}

