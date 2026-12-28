import type { ChatStreamPayloads, TokenCounts, RuntimeWarning, AgentSessionState } from 'michi-shared';
import type { AgentCommand, PlanEntry, SubagentActivityPayload, SubagentPatch, UserInputAnswer, UserInputQuestion } from "michi-shared";
import type { SteeringReport } from 'michi-shared';

export type { AgentCommand, FormField, FormFieldType, FormFieldValue, PermissionOption, PlanEntry, SubagentActivityPayload, SubagentInfo, SubagentPatch, UserInputAnswer, UserInputQuestion } from "michi-shared";
// The types the events' payloads name.
export type {
    UsageCharge, RuntimeWarning, SteeringReport, UserInputOption, SubagentActivity, SubagentActivityKind, SubagentOutcome,
    SubagentSource, SubagentStatus, SubagentUsage,
} from 'michi-shared';

/** Coarse category of a runtime failure. Hosts map it onto their own error vocabulary. */
export type RuntimeErrorCategory = 'auth' | 'incompatible' | 'capacity' | 'transient' | 'terminal';

export type NormalizedEvent =
    | { kind: "chunk"; text: string }
    | { kind: "thought"; text: string }
    | { kind: "plan"; entries: PlanEntry[] }
    | {
          kind: "tool_call" | "tool_call_update";
          toolCallId: string;
          title: string;
          status: string;
          kindType?: string;
          detail?: string;
          inputJson?: string;
          output?: string;
          /**
           * What the tool is, for host policy (not for display; `title` is
           * display text and can be prose): the runtime's own name for it,
           * or the adapter's name (shell, web_search, ...) when the runtime
           * reports only a kind of call. For an MCP tool, its name on its
           * server. Absent when the runtime does not say.
           */
          toolName?: string;
          /** The MCP server the tool belongs to, as the runtime names it. Absent for a tool of the runtime itself. */
          mcpServer?: string;
          /**
           * Set when the adapter knows whose tool it is: true for the host's
           * own tools (its MCP server's, or tools the host runs in process),
           * false for a tool of any other MCP server.
           */
          hostTool?: boolean;
      }
    /**
     * One file a tool call of this turn changed, as the runtime reported it
     * (Claude's Edit/Write results, an ACP `diff` block): its whole content
     * before and after that call. `null` is "the file did not exist" (before)
     * or "the call deleted it" (after); an absent side is unknown (the runtime
     * left it out, e.g. as too large). `path` is the runtime's own, usually
     * absolute. The host keeps the first `before` and the last `after` per
     * path as the turn's change; nothing of it goes to the chat stream.
     */
    | { kind: "file_change"; path: string; before?: string | null; after?: string | null; toolCallId?: string }
    /**
     * The turn's net unified diff so far, from a runtime that computes it
     * itself (Codex `turn/diff/updated`); the last one of a turn replaces the
     * ones before it. Not sent to the chat stream.
     */
    | { kind: "turn_diff"; diff: string }
    | { kind: "heartbeat"; idleMs: number }
    | { kind: "title"; title: string }
    | { kind: "session_state"; state: AgentSessionState }
    | { kind: "commands"; commands: AgentCommand[] }
    | { kind: "permission_resolved"; requestId: number }
    | ({ kind: "permission_request" } & ChatStreamPayloads['permission_request'])
    | { kind: "user_input_request"; requestId: number; interactionId?: string; questions: UserInputQuestion[] }
    | { kind: "user_input_resolved"; requestId: number; interactionId?: string; answers: UserInputAnswer[]; outcome?: "answered" | "skipped" }
    /** Patch semantics: entries merge onto the roster by sessionId. */
    | { kind: "subagent_list_update"; subagents: SubagentPatch[] }
    | ({ kind: "subagent_tool_activity" } & SubagentActivityPayload)
    /** `turnTokens`: the running turn's tokens so far, where the runtime reports them as it runs (Codex). */
    | { kind: "context_usage"; contextUsagePercentage: number; turnTokens?: TokenCounts }
    | ({
          kind: "usage_summary";
          /**
           * Whole-turn counts when the summary counts cover only the last request
           * (Codex uses those to size the active context). When absent, the
           * summary counts cover the whole turn.
           */
          turnTokens?: TokenCounts;
      } & ChatStreamPayloads['usage_summary'])
    | { kind: "cancel_phase"; phase: "requested" | "acknowledged" | "settled" }
    | { kind: "queue_update"; steering: string[]; followUp: string[] }
    | { kind: "steer_accepted"; text: string; pending?: boolean }
    | { kind: "steering_report"; reports: SteeringReport[] }
    | { kind: "compaction_start"; detail?: string }
    | { kind: "compaction_end"; detail?: string }
    | { kind: "retry_start"; detail?: string }
    | { kind: "retry_end"; detail?: string }
    | {
          kind: "harness_lifecycle";
          level: "run" | "turn" | "item";
          phase: "start" | "delta" | "completed" | "failed" | "cancelled";
          nativeType?: string;
      }
    | ({ kind: "warning" } & RuntimeWarning)
    | { kind: "mcp_server_error"; serverName: string; error: string }
    /**
     * An event the host's own tools report through the session. `type` and
     * `payload` belong to the host: the runtime forwards them unchanged and
     * never reads them.
     */
    | { kind: "host_event"; type: string; payload: unknown }
    /**
     * `code` is the runtime's own name for the failure, when it has one. It is
     * opaque to the package: each host reads it in its own vocabulary and
     * ignores values it does not know.
     * `category` is the package's coarse category of the failure; the headless
     * driver takes it when present and otherwise infers one from the message.
     * `retryable` says whether the same work may succeed if run again; hosts
     * use it instead of reading `error`. None of them says anything about
     * whether the turn's output was saved.
     * `resetsAt` (epoch ms): when the provider said the usage limit that
     * refused the turn resets, read from the provider's own report (Claude's
     * rate_limit_event, Codex's account rate limits); absent when it gave
     * none. Set only with the `provider_limited` code.
     */
    | { kind: "runtime_error"; error: string; recoveryRequired?: boolean; code?: string; category?: RuntimeErrorCategory; retryable?: boolean; resetsAt?: number }
    /**
     * `structuredOutput`: set only in a session given an outputSchema
     * (RuntimeSessionBootstrapOptions) by a runtime whose structured output
     * is native: the value the turn ended with, or null when its answer was
     * no JSON object. The host validates it.
     */
    | { kind: "turn_end"; stopReason?: string; structuredOutput?: unknown };
