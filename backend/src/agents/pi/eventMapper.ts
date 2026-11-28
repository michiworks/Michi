import { extractToolUsePurpose } from "michi-shared";
import { omitInlineImages, truncateToolOutput, truncateToolPayload } from "michi-runtime/internal/contract/toolPayload";
import { contextFillPercentage } from "michi-runtime/internal/contract/usage";
import type { NormalizedEvent } from "../../services/chatEvents";
import type { SpawnedBranch } from "../toolBridge";
import { PI_TODO_TOOL_NAME, todoPlanFromResult } from "./piTodoTool";
import { parseMcpToolName } from "./mcpToolBridge";

/**
 * Translate a single pi-agent-core AgentEvent into 0+ michi NormalizedEvents.
 *
 * pi-agent-core emits:
 *   agent_start → agent_end (run-level)
 *   turn_start → turn_end (one LLM call + its tool batch)
 *   message_start / message_update / message_end (any message)
 *   tool_execution_start / tool_execution_update / tool_execution_end
 *
 * michi expects:
 *   chunk / thought (assistant text/reasoning streamed)
 *   tool_call / tool_call_update (chips for tool calls)
 *   host events spawn_branches / artifact_saved / artifact_updated / artifact_deleted (tool side effects with payload)
 *   plan (the todo tool's list after each change)
 *   context_usage (after each model call and compaction) / usage_summary (one-shot at run end)
 *   turn_end (closes SSE)
 *
 * Title and follow-ups are emitted as inline `[TITLE:]` / `[FOLLOW-UP n/3:]`
 * sentinels in the assistant's text stream and parsed by the frontend; they
 * do NOT come through tool calls. This mapper only cares about the two
 * side-effect tools (spawn_branches, save_artifact, update_artifact).
 */
/**
 * A Pi tool's identity for host policy: every Pi tool is Michi's own
 * (buildPiTools), except a bridged MCP tool, `mcp__<server>__<tool>`.
 */
function toolIdentity(name: unknown): { toolName?: string; mcpServer?: string; hostTool?: boolean } {
    if (typeof name !== "string" || !name) return {};
    const mcp = parseMcpToolName(name);
    return mcp ? { toolName: mcp.toolName, mcpServer: mcp.serverName, hostTool: false } : { toolName: name, hostTool: true };
}

export interface MappedTurnUsage {
    /** Every prompt token the provider processed: fresh input plus cache reads and writes, as for Claude. */
    inputTokens: number;
    /** Of inputTokens, those read from the provider's prompt cache. */
    cachedInputTokens?: number;
    outputTokens: number;
    totalCost: number;
}

/**
 * pi-ai reports cache reads and writes beside `input`, not inside it, so
 * counting `input` alone undercounts every cached request (DeepSeek and
 * Anthropic cache most of a long turn's prompt).
 */
function addUsage(cumulative: MappedTurnUsage, usage: { input?: number; cacheRead?: number; cacheWrite?: number; output?: number; cost?: { total?: number } }): void {
    const cacheRead = usage.cacheRead ?? 0;
    cumulative.inputTokens += (usage.input ?? 0) + cacheRead + (usage.cacheWrite ?? 0);
    cumulative.cachedInputTokens = (cumulative.cachedInputTokens ?? 0) + cacheRead;
    cumulative.outputTokens += usage.output ?? 0;
    cumulative.totalCost += usage.cost?.total ?? 0;
}

export interface MapperContext {
    /** Mutated as turns accumulate within one Agent run. */
    cumulative: MappedTurnUsage;
    /** The context the next call sends: the latest call's prompt and output, or the compacted size. */
    contextTokens?: number;
    /** Provided by the caller; used for the run-end context_usage event. */
    contextWindow?: number;
    /** Wall-clock ms of when prompt() began. Set by the caller. */
    runStartMs: number;
    /** Provider error captured from the terminal assistant message. */
    terminalError?: string;
}

export function* mapAgentEvent(event: any, ctx: MapperContext): Iterable<NormalizedEvent> {
    switch (event.type) {
        case "message_update": {
            // Only assistant message updates carry deltas.
            const e = event.assistantMessageEvent;
            if (!e) return;
            if (e.type === "text_delta") {
                yield { kind: "chunk", text: e.delta };
            } else if (e.type === "thinking_delta") {
                yield { kind: "thought", text: e.delta };
            }
            return;
        }

        case "message_end": {
            const m = event.message;
            if (m?.role === "assistant" && m.usage) {
                addUsage(ctx.cumulative, m.usage);
                const prompt = (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0);
                // A failed call reports no prompt; the context it would have sent is unchanged.
                if (prompt > 0) {
                    const tokens: number = prompt + (m.usage.output ?? 0);
                    ctx.contextTokens = tokens;
                    const pct = contextFillPercentage(tokens, ctx.contextWindow);
                    if (pct !== undefined) yield { kind: "context_usage", contextUsagePercentage: pct };
                }
            }
            if (m?.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") ctx.terminalError = undefined;
            if (m?.role === "assistant" && m.stopReason === "error") {
                ctx.terminalError = formatAssistantError(m.errorMessage);
            } else if (m?.role === "assistant" && m.stopReason === "aborted") {
                // A user Stop never reaches here: the PiSession subscriber drops events once
                // its turn signal is aborted, and cancel/dispose abort that signal before
                // agent.abort(). So an abort seen here is not the user's (a provider
                // AbortError, or an extension's ctx.abort()) and the turn must not read as success.
                ctx.terminalError = formatAssistantError(m.errorMessage || "The model request was aborted before it finished.");
            }
            return;
        }

        case "tool_execution_start": {
            const args = event.args;
            const purpose = extractToolUsePurpose(args);
            yield {
                kind: "tool_call",
                toolCallId: event.toolCallId,
                title: event.toolName,
                detail: purpose,
                status: "pending",
                kindType: "execute",
                inputJson: truncateToolPayload(args),
                ...toolIdentity(event.toolName),
            };
            return;
        }

        case "tool_execution_end": {
            const name: string = event.toolName;
            const result = event.result;
            const isError: boolean = !!event.isError;

            // Side-effect events that carry tool payload.
            if (name === "spawn_branches" && !isError) {
                const created: SpawnedBranch[] = result?.details?.created ?? [];
                yield { kind: "host_event", type: "spawn_branches", payload: { topics: created } };
            } else if (name === "spawn_agent" && !isError && Array.isArray(result?.details?.created)) {
                // Branch chats spawn_agent opened with surface "thread" (piTools.ts buildPiAgentRunTools).
                yield { kind: "host_event", type: "spawn_branches", payload: { topics: result.details.created as SpawnedBranch[] } };
            } else if (name === "save_artifact" && !isError) {
                const d = result?.details;
                if (d?.name && d?.filePath) {
                    yield {
                        kind: "host_event",
                        type: "artifact_saved",
                        payload: {
                            contextId: typeof d.id === "string" ? d.id : undefined,
                            name: d.name,
                            filePath: d.filePath,
                            size: d.size,
                            ...(typeof d.pageId === "string" && d.pageId ? { pageId: d.pageId } : {}),
                        },
                    };
                }
            } else if (name === "update_artifact" && !isError) {
                const d = result?.details;
                if (d?.name && d?.filePath) {
                    yield {
                        kind: "host_event",
                        type: "artifact_updated",
                        payload: {
                            contextId: typeof d.id === "string" ? d.id : undefined,
                            name: d.name,
                            filePath: d.filePath,
                            size: d.size,
                            ...(typeof d.pageId === "string" && d.pageId ? { pageId: d.pageId } : {}),
                        },
                    };
                }
            } else if (name === "delete_artifact" && !isError) {
                const d = result?.details?.deleted;
                if (typeof d?.name === "string" && d.name) {
                    yield {
                        kind: "host_event",
                        type: "artifact_deleted",
                        payload: {
                            contextId: typeof d.contextId === "string" ? d.contextId : undefined,
                            name: d.name,
                        },
                    };
                }
            } else if (name === PI_TODO_TOOL_NAME && !isError) {
                // The whole list after the change, like ACP's session/update plan.
                const entries = todoPlanFromResult(result);
                if (entries) yield { kind: "plan", entries };
            }

            yield {
                kind: "tool_call_update",
                toolCallId: event.toolCallId,
                title: name,
                status: isError ? "failed" : "completed",
                detail: isError ? extractErrorText(result) : undefined,
                // The agent loop keeps the original result for the model; the chip's copy drops its images.
                output: truncateToolOutput(omitInlineImages(result)),
                ...toolIdentity(name),
            };
            return;
        }

        case "agent_end": {
            // One-shot end-of-run summary, then the SSE-closing turn_end.
            const ctxPct = contextFillPercentage(ctx.contextTokens ?? 0, ctx.contextWindow) ?? 0;
            yield { kind: "context_usage", contextUsagePercentage: ctxPct };
            yield {
                kind: "usage_summary",
                contextUsagePercentage: ctxPct,
                inputTokens: ctx.cumulative.inputTokens,
                ...(ctx.cumulative.cachedInputTokens ? { cachedInputTokens: ctx.cumulative.cachedInputTokens } : {}),
                outputTokens: ctx.cumulative.outputTokens,
                totalTokens: ctx.cumulative.inputTokens + ctx.cumulative.outputTokens,
                charge: { amount: ctx.cumulative.totalCost, unit: "USD", provenance: "sdk_estimate" },
                turnDurationMs: Date.now() - ctx.runStartMs,
                source: "estimated",
            };
            if (ctx.terminalError) {
                yield { kind: "runtime_error", error: ctx.terminalError };
                yield { kind: "turn_end", stopReason: "error" };
            } else {
                yield { kind: "turn_end" };
            }
            return;
        }

        case "turn_start":
            yield {
                kind: "harness_lifecycle",
                level: "turn",
                phase: "start",
                nativeType: "turn_start",
            };
            return;

        case "turn_end":
            // Pi turn_end is one LLM call, not the ChatHub done boundary.
            yield {
                kind: "harness_lifecycle",
                level: "turn",
                phase: "completed",
                nativeType: "turn_end",
            };
            return;

        case "tool_execution_update":
            yield {
                kind: "tool_call_update",
                toolCallId: event.toolCallId,
                title: event.toolName ?? "",
                status: "in_progress",
                kindType: "execute",
                output: truncateToolOutput(omitInlineImages(event.args ?? event.partialResult ?? event.result)),
                ...toolIdentity(event.toolName),
            };
            return;

        case "compaction_start":
        case "session_compaction_start":
            yield { kind: "compaction_start", detail: typeof event.detail === "string" ? event.detail : event.type };
            return;

        case "compaction_end":
        case "session_compaction_end":
            if (event.result?.usage) addUsage(ctx.cumulative, event.result.usage);
            if (typeof event.result?.estimatedTokensAfter === "number") {
                const tokens: number = event.result.estimatedTokensAfter;
                ctx.contextTokens = tokens;
                const pct = contextFillPercentage(tokens, ctx.contextWindow);
                if (pct !== undefined) yield { kind: "context_usage", contextUsagePercentage: pct };
            }
            if (typeof event.errorMessage === "string" && event.errorMessage && !event.aborted) {
                yield { kind: "warning", source: "pi", category: "runtime", code: "PI_COMPACTION_FAILED", message: event.errorMessage };
            }
            yield { kind: "compaction_end", detail: typeof event.detail === "string" ? event.detail : event.type };
            return;

        case "auto_retry_start":
        case "retry_start":
            yield { kind: "retry_start", detail: typeof event.detail === "string" ? event.detail : event.type };
            return;

        case "auto_retry_end":
        case "retry_end":
            yield { kind: "retry_end", detail: typeof event.detail === "string" ? event.detail : event.type };
            return;

        default:
            return;
    }
}

/** The user-facing text for a prompt() rejection that produced no agent_end. */
export function formatPiTurnFailure(err: unknown): string {
    const message = err instanceof Error ? err.message : (err as { message?: unknown } | null | undefined)?.message;
    return formatAssistantError(typeof message === "string" ? message : String(err ?? ""));
}

function formatAssistantError(value: unknown): string {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return "The model failed without returning an error message.";

    const jsonStart = raw.indexOf("{");
    if (jsonStart < 0) return raw;

    try {
        const parsed = JSON.parse(raw.slice(jsonStart)) as Record<string, any>;
        const body = parsed.error && typeof parsed.error === "object"
            ? parsed.error
            : parsed;
        const detail = typeof body.metadata?.raw === "string"
            ? body.metadata.raw.trim()
            : typeof body.message === "string"
                ? body.message.trim()
                : raw;
        const remedy = typeof body.metadata?.remedy_hint === "string"
            ? body.metadata.remedy_hint.trim()
            : "";
        const prefixCode = raw.slice(0, jsonStart).match(/\b\d{3}\b/)?.[0];
        const code = body.code != null ? String(body.code) : prefixCode;
        const headline = code && !detail.startsWith(`${code}:`)
            ? `${code}: ${detail}`
            : detail;
        return remedy && remedy !== detail
            ? `${headline}\n${remedy}`
            : headline;
    } catch {
        return raw;
    }
}

function extractErrorText(result: any): string | undefined {
    if (!result) return undefined;
    const c = result.content;
    if (Array.isArray(c) && c.length > 0 && c[0]?.type === "text") return c[0].text;
    return undefined;
}
