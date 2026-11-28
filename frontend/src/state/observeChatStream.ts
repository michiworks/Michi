import type { StreamHandlers } from '../services/chatStreamEvents';
import { settleCancellationObservation } from '../services/api/stream';
import { rendererTimeOf } from '../services/backendClock';
import type { ChatAction } from './chatTypes';
import { subagentActivityAction, subagentListAction } from './subagentStreamActions';
import { createTurnStreamEffects, doneOutcome } from './turnStreamEffects';

type Ref<T> = { current: T };

interface ObserveOptions {
  chatId: string;
  nodeId: string;
  dispatch: (action: ChatAction) => void;
  lastTurnRef: Ref<string>;
  lastSeqRef: Ref<number>;
  onTerminal?: () => void;
  extraHandlers?: Omit<Partial<StreamHandlers>, 'onEnvelope' | 'onTurnStart' | 'onDone' | 'onError' | 'onErrorPayload'>;
  onTurnEnd?: (reason: 'done' | 'cancel' | 'error', nodeId: string) => void;
  onStreamComplete?: () => void;
  cursor?: 'foreground' | 'background';
  /** The node's workspace, whose pages the turn's writes refresh. */
  workspaceId?: () => string | undefined;
}

export interface BackgroundTurnBinding {
  nodeId: string;
  chatId: string;
  createHandlers(): StreamHandlers;
}

function toolState(tool: Parameters<NonNullable<StreamHandlers['onToolCall']>>[0]) {
  return {
    id: tool.toolCallId || `t-${Date.now()}`,
    title: tool.title,
    status: tool.status,
    kind: tool.kind,
    detail: tool.detail,
    inputJson: tool.inputJson,
    output: tool.output,
  };
}

export function createBackgroundTurnBinding({
  chatId,
  nodeId,
  dispatch,
  lastTurnRef,
  lastSeqRef,
  onTerminal,
  extraHandlers,
  onTurnEnd,
  onStreamComplete,
  cursor = 'background',
  workspaceId = () => undefined,
}: ObserveOptions): BackgroundTurnBinding {
  const makeHandlers = (): StreamHandlers => {
    let assistantId = '';
    let turnId = '';
    // Every window that shows a turn asks for sign-in on its credential error
    // and clears the notice when it completes, whichever window sent it.
    const effects = createTurnStreamEffects({ nodeId, workspaceId });

    const rememberEnvelope = (incomingAssistantId?: string, incomingTurnId?: string) => {
      if (incomingAssistantId) assistantId = incomingAssistantId;
      if (incomingTurnId) turnId = incomingTurnId;
    };

    const applySeq = (seq?: number, incomingTurnId?: string): boolean => {
      if (incomingTurnId) turnId = incomingTurnId;
      if (typeof seq !== 'number' || !turnId) return true;
      if (lastTurnRef.current === turnId && seq <= lastSeqRef.current) return false;
      lastTurnRef.current = turnId;
      lastSeqRef.current = seq;
      dispatch({ type: cursor === 'foreground' ? 'apply-seq' : 'apply-background-seq', nodeId, turnId, seq });
      return true;
    };

    const base: StreamHandlers = {
      onEnvelope: (envelope) => {
        rememberEnvelope(envelope.assistantId, envelope.turnId);
        return applySeq(envelope.seq, envelope.turnId);
      },
      onTurnStart: (data) => {
        rememberEnvelope(data.assistantId, data.turnId);
        dispatch({
          type: 'observer-turn-start',
          nodeId,
          turnId: data.turnId,
          assistantId: data.assistantId,
          userText: data.userText,
          ...(data.selfInitiated ? { selfInitiated: true } : {}),
          ...(data.userMetadata ? { userMetadata: data.userMetadata } : {}),
          ...(data.assistantMetadata ? { assistantMetadata: data.assistantMetadata } : {}),
          cursor,
        });
      },
      onChunk: (text, _seq, incomingAssistantId, incomingTurnId, observedAt) => {
        rememberEnvelope(incomingAssistantId, incomingTurnId);
        if (assistantId) {
          dispatch({ type: 'chunk', nodeId, assistantId, text, observedAt });
        }
      },
      onThought: (text, _seq, incomingAssistantId, incomingTurnId, observedAt) => {
        rememberEnvelope(incomingAssistantId, incomingTurnId);
        if (assistantId) {
          dispatch({ type: 'thought', nodeId, assistantId, text, observedAt });
        }
      },
      onPlan: (entries) => {
        if (assistantId) dispatch({ type: 'plan', nodeId, assistantId, entries });
      },
      onSteerAccepted: (data) => {
        rememberEnvelope(data.assistantId, data.turnId);
        if (assistantId) dispatch({ type: 'steer-accepted', nodeId, data: { ...data, assistantId } });
      },
      onSteeringReport: (data) => {
        rememberEnvelope(data.assistantId, data.turnId);
        if (assistantId) dispatch({ type: 'steering-report', nodeId, assistantId, reports: data.reports });
      },
      onToolCall: (tool) => {
        const env = tool as typeof tool & { assistantId?: string; turnId?: string; seq?: number };
        rememberEnvelope(env.assistantId, env.turnId);
        effects.tool(tool, turnId || assistantId);
        if (assistantId) {
          dispatch({ type: 'tool-call', nodeId, assistantId, tool: toolState(tool), observedAt: tool.observedAt });
        }
      },
      onToolCallUpdate: (tool) => {
        const env = tool as typeof tool & { assistantId?: string; turnId?: string; seq?: number };
        rememberEnvelope(env.assistantId, env.turnId);
        if (assistantId) {
          dispatch({ type: 'tool-call-update', nodeId, assistantId, tool: toolState(tool), observedAt: tool.observedAt });
        }
        effects.tool(tool, turnId || assistantId);
      },
      onImage: (data) => {
        if (assistantId) {
          dispatch({
            type: 'image-block', nodeId, assistantId,
            path: data.path, caption: data.caption, mimeType: data.mimeType, size: data.size, width: data.width, height: data.height,
          });
        }
      },
      onBlocks: (data) => {
        rememberEnvelope(data.assistantId, data.turnId);
        if (assistantId) {
          dispatch({
            type: 'chat-blocks', nodeId, assistantId,
            blocks: data.blocks, ...(data.title !== undefined ? { title: data.title } : {}),
            fallbackText: data.fallbackText, observedAt: data.observedAt,
          });
        }
      },
      onHeartbeat: (idleMs) => dispatch({ type: 'heartbeat', nodeId, idleMs }),
      onTitle: (title) => dispatch({ type: 'set-title', nodeId, title }),
      onBranchOverview: (overview, seq, incomingAssistantId, incomingTurnId) => {
        rememberEnvelope(incomingAssistantId, incomingTurnId);
        void seq;
        dispatch({ type: 'set-branch-overview', nodeId, overview, assistantId });
      },
      onFollowUps: (followUps) => dispatch({ type: 'set-follow-ups', nodeId, followUps }),
      onFollowUpsStatus: (status) => dispatch({ type: 'follow-ups-status', nodeId, status }),
      onSessionState: (state) => dispatch({ type: 'session-state', nodeId, state }),
      onCommands: (commands) => dispatch({ type: 'set-commands', nodeId, commands }),
      onPermissionResolved: (data) => dispatch({ type: 'permission-resolved', nodeId, requestId: data.requestId }),
      onPermissionRequest: (permission) => dispatch({ type: 'permission-request', nodeId, permission: { ...permission, since: rendererTimeOf(permission.observedAt, permission.assistantId) } }),
      onUserInputRequest: (data) =>
        dispatch({ type: 'user-input-request', nodeId, assistantId: data.assistantId, userInput: { requestId: data.requestId, interactionId: data.interactionId, questions: data.questions, answers: [], since: rendererTimeOf(data.observedAt, data.assistantId) } }),
      onUserInputResolved: (data) => dispatch({ type: 'user-input-resolved', nodeId, requestId: data.requestId, interactionId: data.interactionId, answers: data.answers, outcome: data.outcome }),
      onSubagentListUpdate: (data) => {
        const env = data as typeof data & { assistantId?: string; turnId?: string };
        rememberEnvelope(env.assistantId, env.turnId);
        dispatch(subagentListAction(nodeId, assistantId, data));
      },
      onSubagentToolActivity: (data) => {
        const env = data as typeof data & { assistantId?: string; turnId?: string };
        rememberEnvelope(env.assistantId, env.turnId);
        dispatch(subagentActivityAction(nodeId, assistantId, data));
      },
      onContextUsage: (data) =>
        dispatch({ type: 'context-usage', nodeId, contextUsagePercentage: data.contextUsagePercentage }),
      onUsageSummary: (data) =>
        dispatch({
          type: 'usage-summary',
          nodeId,
          assistantId,
          contextUsagePercentage: data.contextUsagePercentage,
          totalCredits: data.totalCredits,
          charge: data.charge,
          turnDurationMs: data.turnDurationMs,
          source: data.source,
          totalTokens: data.totalTokens,
          inputTokens: data.inputTokens,
          cachedInputTokens: data.cachedInputTokens,
          outputTokens: data.outputTokens,
          reasoningOutputTokens: data.reasoningOutputTokens,
        }),
      onCancelPhase: (data) => dispatch({ type: 'cancel-phase', nodeId, phase: data.phase }),
      onCompactionStart: () => dispatch({ type: 'compaction', nodeId, active: true }),
      onCompactionEnd: () => dispatch({ type: 'compaction', nodeId, active: false }),
      onRetryStart: (data) => dispatch({ type: 'runtime-activity', nodeId, assistantId, detail: data.detail ?? 'Reconnecting' }),
      onRetryEnd: () => dispatch({ type: 'runtime-activity', nodeId, assistantId }),
      onWarning: (warning) => {
        dispatch({ type: 'warning', nodeId, assistantId, warning });
        effects.runtimeMessage(warning.message);
      },
      onMcpServerError: (data) => {
        dispatch({ type: 'mcp-server-error', nodeId, serverName: data.serverName, error: data.error });
        effects.runtimeMessage(data.error);
      },
      onDone: (stopReason, incomingAssistantId, incomingTurnId, persisted, completedAt, completion) => {
        rememberEnvelope(incomingAssistantId, incomingTurnId);
        const { error, aborted } = doneOutcome(stopReason, persisted);
        settleCancellationObservation(chatId, turnId, error
          ? { state: 'error', detail: 'Cancellation cleanup failed. Retry to check the original session.' }
          : { state: 'settled', ...(stopReason ? { stopReason } : {}) });
        effects.end(!error && !aborted);
        if (!assistantId) return;
        if (error) {
          dispatch({ type: 'error', nodeId, assistantId, ...error, completedAt, turnId });
          onTurnEnd?.('error', nodeId);
          onTerminal?.();
          return;
        }
        dispatch({
          type: 'done', nodeId, assistantId, completedAt, aborted,
          ...(stopReason ? { stopReason } : {}),
          ...(turnId ? { turnId } : {}),
          ...(completion ? { completion } : {}),
        });
        onTurnEnd?.(aborted ? 'cancel' : 'done', nodeId);
        if (!aborted) onStreamComplete?.();
        onTerminal?.();
      },
      onErrorPayload: (data) => handleError(data.message, data.assistantId, data.turnId, data.code, data.recoverable, data.completedAt),
      onError: (message, incomingAssistantId, incomingTurnId, code) => handleError(message, incomingAssistantId, incomingTurnId, code),
    };
    function handleError(message: string, incomingAssistantId?: string, incomingTurnId?: string, code?: string, recoverable?: boolean, completedAt?: number) {
        rememberEnvelope(incomingAssistantId, incomingTurnId);
        settleCancellationObservation(chatId, turnId, { state: 'error', detail: message });
        effects.runtimeMessage(message);
        effects.end(false);
        if (assistantId) dispatch({ type: 'error', nodeId, assistantId, message, errorKind: code, recoverable, completedAt, turnId });
        onTurnEnd?.('error', nodeId);
        onTerminal?.();
    }
    return {
      ...base,
      ...extraHandlers,
      // Delivery identity and terminal orchestration are transport invariants;
      // shared feature handlers may not bypass their exactly-once gate.
      onEnvelope: base.onEnvelope,
      onTurnStart: base.onTurnStart,
      onDone: base.onDone,
      onError: base.onError,
      onErrorPayload: base.onErrorPayload,
    };
  };

  return {
    nodeId,
    chatId,
    createHandlers: makeHandlers,
  };
}
