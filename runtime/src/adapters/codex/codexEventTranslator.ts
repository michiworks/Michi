import type { NormalizedEvent } from '../../contract/events';
import { omitInlineImages, truncateToolOutput, truncateToolPayload } from '../../contract/toolPayload';
import { contextFillPercentage } from '../../contract/usage';
import { parseJsonAnswer } from '../../core/structuredAnswer';
import {
  CODEX_COLLAB_ITEM,
  CODEX_SUBAGENT_ACTIVITY_ITEM,
  codexCollabInput,
  codexSubagentSpawnInput,
  codexSubagentSpawnRoster,
  isCodexSubagentSpawn,
  codexCollabKind,
  codexCollabRoster,
  codexCollabTitle,
} from './codexCollab';
import { CODEX_HOST_MCP_SERVER } from './codexProtocol';

// Wire names are checked against the pinned official schema by codexContract.test.
const N = {
  agentMessageDelta: 'item/agentMessage/delta',
  reasoningTextDelta: 'item/reasoning/textDelta',
  reasoningSummaryTextDelta: 'item/reasoning/summaryTextDelta',
  itemStarted: 'item/started',
  itemCompleted: 'item/completed',
  commandOutputDelta: 'item/commandExecution/outputDelta',
  fileChangeOutputDelta: 'item/fileChange/outputDelta',
  mcpToolCallProgress: 'item/mcpToolCall/progress',
  planDelta: 'item/plan/delta',
  turnPlanUpdated: 'turn/plan/updated',
  tokenUsageUpdated: 'thread/tokenUsage/updated',
  turnStarted: 'turn/started',
  turnCompleted: 'turn/completed',
  // `thread/compacted` is the only compaction *notification* in the
  // app-server ServerNotification union, and it is documented as deprecated in
  // favour of the `contextCompaction` thread item. `thread/compact/start` is a
  // ClientRequest method and `thread/compact/completed` does not exist at all,
  // so the previous names here could never match an inbound notification.
  compacted: 'thread/compacted',
  error: 'error',
  mcpStartupStatus: 'mcpServer/startupStatus/updated',
} as const;

/**
 * Codex's own image tools. `imageView` is the model looking at a file;
 * `imageGeneration` carries the generated image as base64 in `result`, which
 * never goes into a chip (the host shows the saved file instead).
 */
const IMAGE_VIEW_ITEM = 'imageView';
const IMAGE_GENERATION_ITEM = 'imageGeneration';

const TOOL_ITEM_TYPES = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch']);

/**
 * The proposed plan of a Plan-mode turn. Codex streams it as `item/plan/delta`
 * but says the deltas need not add up to the completed item, so the answer
 * shows the completed item's text.
 */
const PLAN_ITEM_TYPE = 'plan';

/**
 * ThreadItem's compaction variant is camelCase `contextCompaction`. The
 * snake_case spellings live on ResponseItem (delivered via
 * `rawResponseItem/completed`, which we do not subscribe to) and are kept here
 * only so a daemon that echoes either spelling is still understood.
 */
const COMPACTION_ITEM_TYPES = new Set(['contextCompaction', 'compaction', 'context_compaction']);

// Codex reserves an initial portion of the model context window for its
// baseline prompt. Mirror the Codex TUI normalization so the indicator tracks
// the effective context the conversation can consume.
const CODEX_CONTEXT_BASELINE_TOKENS = 12_000;

/**
 * Grapheme-safe 200-character cap on a detail string.
 * Array.from() correctly segments Unicode surrogate pairs and combining marks.
 */
function cap(detail: unknown): string {
  return Array.from(String(detail)).slice(0, 200).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stringField(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberField(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

interface CodexTokenUsageSnapshot {
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}

function tokenUsageSnapshot(value: unknown): CodexTokenUsageSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const snapshot: CodexTokenUsageSnapshot = {
    totalTokens: numberField(value, 'totalTokens'),
    inputTokens: numberField(value, 'inputTokens'),
    cachedInputTokens: numberField(value, 'cachedInputTokens'),
    outputTokens: numberField(value, 'outputTokens'),
    reasoningOutputTokens: numberField(value, 'reasoningOutputTokens'),
  };
  return Object.values(snapshot).some((field) => field !== undefined) ? snapshot : undefined;
}

/** `total` less `base`, field by field: what the thread spent since `base`. */
function tokensSince(total: CodexTokenUsageSnapshot, base: CodexTokenUsageSnapshot | undefined): CodexTokenUsageSnapshot {
  const out: CodexTokenUsageSnapshot = {};
  for (const key of Object.keys(total) as Array<keyof CodexTokenUsageSnapshot>) {
    const value = total[key];
    if (value !== undefined) out[key] = Math.max(0, value - (base?.[key] ?? 0));
  }
  return out;
}

function contextUsagePercentage(activeTokens: number, modelContextWindow: number): number {
  if (modelContextWindow <= CODEX_CONTEXT_BASELINE_TOKENS) return 100;
  const effectiveWindow = modelContextWindow - CODEX_CONTEXT_BASELINE_TOKENS;
  return contextFillPercentage(activeTokens - CODEX_CONTEXT_BASELINE_TOKENS, effectiveWindow) ?? 100;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value;
  if (!isRecord(value)) return undefined;
  const message = stringField(value, 'message');
  const details = stringField(value, 'additionalDetails');
  if (message && details && details !== message) return `${message}: ${details}`;
  return message ?? details;
}

function extractCodexPurpose(item: Record<string, unknown>): string | undefined {
  const itemType = stringField(item, 'type') ?? '';
  if (itemType === 'commandExecution') {
    const cmd = stringField(item, 'command');
    if (cmd) return cmd;
  }
  if (itemType === 'webSearch') {
    const query = stringField(item, 'query');
    if (query) return `Search: ${query}`;
  }
  return undefined;
}

function pathBasename(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1];
}

function pathParentBasename(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}

function readablePathTarget(path: string | undefined, fallback: string | undefined): string | undefined {
  const base = pathBasename(path) ?? fallback;
  if (base?.toLowerCase() === 'skill.md') {
    return pathParentBasename(path) ?? base;
  }
  return fallback && fallback.toLowerCase() !== 'skill.md' ? fallback : base;
}

interface ToolPresentation {
  title: string;
  kindType: string;
  detail: string;
}

function commandActionPresentation(action: Record<string, unknown>): Pick<ToolPresentation, 'title' | 'kindType'> | null {
  const actionType = stringField(action, 'type');
  if (actionType === 'read') {
    const target = readablePathTarget(stringField(action, 'path'), stringField(action, 'name'));
    return { title: target ? `Read ${target}` : 'Read file', kindType: 'read' };
  }
  if (actionType === 'listFiles') {
    const target = pathBasename(stringField(action, 'path'));
    return { title: target ? `List ${target}` : 'List files', kindType: 'glob' };
  }
  if (actionType === 'search') {
    const query = stringField(action, 'query');
    return { title: query ? `Search ${query}` : 'Search files', kindType: 'grep' };
  }
  if (actionType === 'unknown') {
    return { title: 'Shell', kindType: 'bash' };
  }
  return null;
}

function firstCommandAction(item: Record<string, unknown>): Record<string, unknown> | null {
  const actions = item['commandActions'];
  if (!Array.isArray(actions)) return null;
  const first = actions.find(isRecord);
  return first ?? null;
}

function fileChangeTitle(item: Record<string, unknown>): string {
  const changes = item['changes'];
  if (!Array.isArray(changes) || changes.length === 0) return 'Edit files';
  const first = changes.find(isRecord);
  const path = first ? stringField(first, 'path') : undefined;
  const target = pathBasename(path);
  if (changes.length === 1 && target) return `Edit ${target}`;
  return `Edit ${changes.length} files`;
}

function webSearchTitle(item: Record<string, unknown>): string {
  const query = stringField(item, 'query');
  if (query) return `Search ${query}`;
  const action = item['action'];
  if (isRecord(action)) {
    const actionQuery = stringField(action, 'query');
    if (actionQuery) return `Search ${actionQuery}`;
    const url = stringField(action, 'url');
    if (url) return `Open ${url}`;
  }
  return 'Web search';
}

function toolPresentation(item: Record<string, unknown>): ToolPresentation {
  const itemType = stringField(item, 'type') ?? 'tool';
  if (itemType === 'commandExecution') {
    const action = firstCommandAction(item);
    const presentation = action ? commandActionPresentation(action) : null;
    return {
      title: presentation?.title ?? 'Shell',
      kindType: presentation?.kindType ?? 'bash',
      detail: item['command'] !== undefined ? cap(item['command']) : '',
    };
  }
  if (itemType === 'fileChange') {
    return {
      title: fileChangeTitle(item),
      kindType: 'edit',
      detail: item['changes'] !== undefined ? cap(safeJson(item['changes'])) : '',
    };
  }
  if (itemType === 'mcpToolCall') {
    const tool = stringField(item, 'tool') ?? 'MCP tool';
    const server = stringField(item, 'server');
    return {
      // Another server's tool keeps its server in the title, as Claude's do, so a
      // reader can tell it from Michi's tool of the same name.
      title: server && server !== CODEX_HOST_MCP_SERVER ? `mcp__${server}__${tool}` : tool,
      kindType: 'tool',
      detail: item['arguments'] !== undefined
        ? cap(safeJson(item['arguments']))
        : item['args'] !== undefined
          ? cap(safeJson(item['args']))
          : '',
    };
  }
  if (itemType === 'dynamicToolCall') {
    const tool = stringField(item, 'tool') ?? 'Tool';
    const namespace = stringField(item, 'namespace');
    return {
      title: namespace ? `${namespace}.${tool}` : tool,
      kindType: 'tool',
      detail: item['arguments'] !== undefined ? cap(safeJson(item['arguments'])) : '',
    };
  }
  if (itemType === 'webSearch') {
    return {
      title: webSearchTitle(item),
      kindType: 'tool',
      detail: item['query'] !== undefined ? cap(item['query']) : '',
    };
  }
  return { title: itemType, kindType: 'tool', detail: '' };
}

/** The chip of an image item, built only from fields that are safe to show (never `result`, the image bytes). */
function imageItemChip(item: Record<string, unknown>, completed: boolean): {
  title: string; kindType: string; detail?: string; status: 'in_progress' | 'completed' | 'failed'; inputJson?: string; output?: string;
} {
  if (item['type'] === IMAGE_VIEW_ITEM) {
    const path = stringField(item, 'path');
    const base = pathBasename(path);
    return {
      title: base ? `View image ${base}` : 'View image',
      kindType: 'read',
      ...(path ? { detail: cap(path) } : {}),
      status: completed ? 'completed' : 'in_progress',
      inputJson: truncateToolPayload({ path: path ?? null }),
    };
  }
  const revisedPrompt = stringField(item, 'revisedPrompt');
  const savedPath = stringField(item, 'savedPath') ?? null;
  const failed = completed && (item['failure'] != null || item['status'] === 'failed');
  const summary = { revisedPrompt: revisedPrompt ?? null, savedPath, status: stringField(item, 'status') ?? null };
  return {
    title: 'Generate image',
    kindType: 'tool',
    ...(revisedPrompt ? { detail: cap(revisedPrompt) } : {}),
    status: !completed ? 'in_progress' : failed ? 'failed' : 'completed',
    inputJson: truncateToolPayload(summary),
    ...(completed ? { output: truncateToolOutput(summary) } : {}),
  };
}

type ToolIdentity = Pick<Extract<NormalizedEvent, { kind: 'tool_call' | 'tool_call_update' }>, 'toolName' | 'mcpServer' | 'hostTool'>;

/** The read-only command actions codex parses a shell command into, by the name of the tool that does the same. */
const READ_ONLY_COMMAND_ACTIONS: Record<string, string> = { read: 'read', listFiles: 'ls', search: 'grep' };

/**
 * What a tool item is, for host policy. codex reports kinds of call, not
 * tool names: a shell command codex parsed entirely into read-only actions
 * (cat, ls, rg, ...) is named after the action, any other is `shell`. An MCP
 * call names its server; the host's own is CODEX_HOST_MCP_SERVER.
 */
function toolIdentity(item: Record<string, unknown>): ToolIdentity {
  const itemType = stringField(item, 'type') ?? '';
  if (itemType === 'commandExecution') {
    const actions = Array.isArray(item['commandActions']) ? item['commandActions'] : [];
    const names = actions.map((action) => isRecord(action) ? READ_ONLY_COMMAND_ACTIONS[stringField(action, 'type') ?? ''] : undefined);
    return { toolName: names.length > 0 && names.every(Boolean) ? names[0] : 'shell' };
  }
  if (itemType === 'fileChange') return { toolName: 'apply_patch' };
  if (itemType === 'webSearch') return { toolName: 'web_search' };
  if (itemType === IMAGE_VIEW_ITEM) return { toolName: 'view_image' };
  if (itemType === IMAGE_GENERATION_ITEM) return { toolName: 'image_gen' };
  if (itemType === 'mcpToolCall') {
    const tool = stringField(item, 'tool');
    const server = stringField(item, 'server');
    return {
      ...(tool ? { toolName: tool } : {}),
      ...(server ? { mcpServer: server, hostTool: server === CODEX_HOST_MCP_SERVER } : {}),
    };
  }
  if (itemType === 'dynamicToolCall') {
    const tool = stringField(item, 'tool');
    const namespace = stringField(item, 'namespace');
    return tool ? { toolName: namespace ? `${namespace}.${tool}` : tool } : {};
  }
  if (itemType === CODEX_COLLAB_ITEM) {
    const tool = stringField(item, 'tool');
    return tool ? { toolName: tool } : {};
  }
  if (itemType === CODEX_SUBAGENT_ACTIVITY_ITEM) return { toolName: 'spawnAgent' };
  return itemType ? { toolName: itemType } : {};
}

export interface CodexTranslatorHandle {
  feed: (method: string, params: Record<string, unknown>) => void;
  startTurn: () => void;
}

export interface CodexTranslatorOptions {
  /**
   * The session's turns carry an outputSchema (an Agent Run's): turn_end
   * reports the final agentMessage as structuredOutput, the JSON object it
   * holds or null.
   */
  structuredOutput?: boolean;
}

/**
 * Creates a stateful translator that converts codex app-server wire
 * notifications into Michi NormalizedEvents.
 *
 * Pure in terms of side-effects: the only observable output is through `emit`.
 * No I/O; state is limited to a turn-start timestamp.
 */
export function createCodexTranslator(emit: (ev: NormalizedEvent) => void, options: CodexTranslatorOptions = {}): CodexTranslatorHandle {
  let turnStartMs: number = Date.now();
  let lastRuntimeError: string | undefined;
  let lastReasoningSummaryPartKey: string | undefined;
  // The agentMessage item whose text streamed last this turn. Codex sends a
  // commentary message ("I'll check…") and the answer as separate items, often
  // with tool calls between; their deltas would otherwise run together
  // ("…`ls ~`.I can't…"), so a new item starts a new paragraph (as Claude's
  // translator does between text blocks).
  let lastAgentMessageItemId: string | undefined;
  // That item's text: with an outputSchema, the turn's final one is its structured output.
  let lastAgentMessageText = '';
  // Last context-window fill % observed from tokenUsageUpdated this turn, so
  // the turn-end usage_summary can report it instead of a hardcoded 0
  // (matches claudeEventTranslator). Persists across turns because the
  // context window is cumulative — a turn with no token update should still
  // report the last known fill.
  let lastContextUsagePercentage = 0;
  let lastTurnTokenUsage: CodexTokenUsageSnapshot | undefined;
  // The thread's cumulative `total` before this turn (its first update's
  // `total` less that request's `last`) and its latest: the turn's tokens
  // are the difference, `last` being only the latest request's.
  let turnBaseTokens: CodexTokenUsageSnapshot | undefined;
  let threadTokens: CodexTokenUsageSnapshot | undefined;
  const outputBuffers = new Map<string, string>();
  const toolPresentations = new Map<string, ToolPresentation>();

  function startTurn(): void {
    turnStartMs = Date.now();
    lastRuntimeError = undefined;
    lastReasoningSummaryPartKey = undefined;
    lastAgentMessageItemId = undefined;
    lastAgentMessageText = '';
    lastTurnTokenUsage = undefined;
    turnBaseTokens = undefined;
    threadTokens = undefined;
    outputBuffers.clear();
    toolPresentations.clear();
  }

  function appendOutput(itemId: string, delta: string): string {
    const prev = outputBuffers.get(itemId) ?? '';
    const next = prev + delta;
    outputBuffers.set(itemId, next);
    return cap(next.length > 200 ? next.slice(-200) : next);
  }

  function feed(method: string, params: Record<string, unknown>): void {
    // Guard: always treat params as a plain object, never throw on missing keys.
    const p = params ?? {};

    switch (method) {
      // ── Text streaming ──────────────────────────────────────────────────────

      case N.agentMessageDelta: {
        const text = typeof p['delta'] === 'string' ? p['delta'] : '';
        if (!text) break;
        const itemId = typeof p['itemId'] === 'string' && p['itemId'] ? p['itemId'] : undefined;
        if (itemId && lastAgentMessageItemId !== undefined && itemId !== lastAgentMessageItemId) {
          emit({ kind: 'chunk', text: '\n\n' });
        }
        if (itemId !== lastAgentMessageItemId) lastAgentMessageText = '';
        if (itemId) lastAgentMessageItemId = itemId;
        lastAgentMessageText += text;
        emit({ kind: 'chunk', text });
        break;
      }

      case N.reasoningSummaryTextDelta: {
        const text = typeof p['delta'] === 'string' ? p['delta'] : '';
        if (!text) break;

        // summaryIndex is scoped to a reasoning item and commonly resets to 0
        // after a tool call. The item + index pair identifies the real summary
        // part boundary, including transitions between separate reasoning items.
        const itemId = typeof p['itemId'] === 'string' ? p['itemId'] : '';
        const summaryIndex = typeof p['summaryIndex'] === 'number' ? p['summaryIndex'] : 0;
        const partKey = `${itemId}:${summaryIndex}`;
        if (lastReasoningSummaryPartKey !== undefined && lastReasoningSummaryPartKey !== partKey) {
          emit({ kind: 'thought', text: '\n' });
        }
        lastReasoningSummaryPartKey = partKey;
        emit({ kind: 'thought', text });
        break;
      }

      case N.reasoningTextDelta: {
        const text = typeof p['delta'] === 'string' ? p['delta'] : '';
        if (text) emit({ kind: 'thought', text });
        break;
      }

      // ── Item lifecycle ──────────────────────────────────────────────────────

      case N.itemStarted: {
        const item = (p['item'] ?? p) as Record<string, unknown>;
        const itemType = typeof item['type'] === 'string' ? item['type'] : '';
        if (COMPACTION_ITEM_TYPES.has(itemType)) {
          emit({ kind: 'compaction_start', detail: itemType });
          break;
        }
        if (itemType === CODEX_SUBAGENT_ACTIVITY_ITEM) {
          // Only the spawn is a chip; the other kinds are notices (codexCollab).
          if (isCodexSubagentSpawn(item)) {
            emit({
              kind: 'tool_call',
              toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
              title: 'Spawn agent',
              status: 'in_progress',
              kindType: 'subagent',
              inputJson: truncateToolPayload(codexSubagentSpawnInput(item)),
              ...toolIdentity(item),
            });
          }
          break;
        }
        if (itemType === CODEX_COLLAB_ITEM) {
          emit({
            kind: 'tool_call',
            toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
            title: codexCollabTitle(item),
            status: 'in_progress',
            kindType: codexCollabKind(item),
            inputJson: truncateToolPayload(codexCollabInput(item)),
            ...toolIdentity(item),
          });
          break;
        }
        if (itemType === IMAGE_VIEW_ITEM || itemType === IMAGE_GENERATION_ITEM) {
          const chip = imageItemChip(item, false);
          emit({
            kind: 'tool_call',
            toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
            ...chip,
            ...toolIdentity(item),
          });
          break;
        }
        if (!TOOL_ITEM_TYPES.has(itemType)) {
          // Streamed items (agentMessage, reasoning) — deltas arrive separately
          break;
        }
        const id = typeof item['id'] === 'string' ? item['id'] : '';
        const presentation = toolPresentation(item);
        if (id) toolPresentations.set(id, presentation);
        emit({
          kind: 'tool_call',
          toolCallId: id,
          title: presentation.title,
          status: 'in_progress',
          kindType: presentation.kindType,
          detail: extractCodexPurpose(item) ?? presentation.detail,
          inputJson: truncateToolPayload(item),
          ...toolIdentity(item),
        });
        break;
      }

      case N.itemCompleted: {
        const item = (p['item'] ?? p) as Record<string, unknown>;
        const itemType = typeof item['type'] === 'string' ? item['type'] : '';
        if (COMPACTION_ITEM_TYPES.has(itemType)) {
          emit({ kind: 'compaction_end', detail: itemType });
          break;
        }
        if (itemType === CODEX_SUBAGENT_ACTIVITY_ITEM) {
          if (isCodexSubagentSpawn(item)) {
            emit({
              kind: 'tool_call_update',
              toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
              title: 'Spawn agent',
              status: 'completed',
              kindType: 'subagent',
              inputJson: truncateToolPayload(codexSubagentSpawnInput(item)),
              ...toolIdentity(item),
            });
            emit({ kind: 'subagent_list_update', subagents: codexSubagentSpawnRoster(item) });
          }
          break;
        }
        if (itemType === CODEX_COLLAB_ITEM) {
          const roster = codexCollabRoster(item);
          const failed = item['status'] === 'failed';
          const errors = roster.map((entry) => entry.error).filter(Boolean).join('\n');
          emit({
            kind: 'tool_call_update',
            toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
            title: codexCollabTitle(item),
            status: failed ? 'failed' : 'completed',
            kindType: codexCollabKind(item),
            inputJson: truncateToolPayload(codexCollabInput(item)),
            ...(failed && errors ? { output: truncateToolOutput(errors) } : {}),
            ...toolIdentity(item),
          });
          if (roster.length > 0) emit({ kind: 'subagent_list_update', subagents: roster });
          break;
        }
        if (itemType === PLAN_ITEM_TYPE) {
          const text = typeof item['text'] === 'string' ? item['text'] : '';
          if (!text.trim()) break;
          const itemId = typeof item['id'] === 'string' && item['id'] ? item['id'] : PLAN_ITEM_TYPE;
          if (lastAgentMessageItemId !== undefined && itemId !== lastAgentMessageItemId) emit({ kind: 'chunk', text: '\n\n' });
          lastAgentMessageItemId = itemId;
          emit({ kind: 'chunk', text });
          break;
        }
        if (itemType === IMAGE_VIEW_ITEM || itemType === IMAGE_GENERATION_ITEM) {
          const chip = imageItemChip(item, true);
          emit({
            kind: 'tool_call_update',
            toolCallId: typeof item['id'] === 'string' ? item['id'] : '',
            ...chip,
            ...toolIdentity(item),
          });
          break;
        }
        if (!TOOL_ITEM_TYPES.has(itemType)) break;
        const id = typeof item['id'] === 'string' ? item['id'] : '';
        const status = item['status'] === 'declined' ? 'declined' : item['status'] === 'failed' ? 'failed' : 'completed';
        const presentation = toolPresentation(item);
        if (id) toolPresentations.set(id, presentation);
        const rawOutput = item['aggregatedOutput'] ?? item['output'] ?? item['result'] ?? item['error'];
        const detail = rawOutput !== undefined ? cap(rawOutput) : '';
        emit({
          kind: 'tool_call_update',
          toolCallId: id,
          title: presentation.title,
          status,
          kindType: presentation.kindType,
          detail,
          // Display copy of a completed item: Codex already gave the model its result.
          output: truncateToolOutput(omitInlineImages(rawOutput)),
          ...toolIdentity(item),
        });
        break;
      }

      // ── Checklist plan ──────────────────────────────────────────────────────

      case N.turnPlanUpdated: {
        // The whole checklist each time; an empty list means it was cleared.
        const steps = Array.isArray(p['plan']) ? p['plan'].filter(isRecord) : [];
        emit({
          kind: 'plan',
          entries: steps
            .filter((s) => typeof s['step'] === 'string' && s['step'].trim())
            .map((s) => ({
              content: s['step'] as string,
              status: s['status'] === 'inProgress' ? 'in_progress' as const : s['status'] === 'completed' ? 'completed' as const : 'pending' as const,
              priority: 'medium' as const,
            })),
        });
        break;
      }

      // ── Output deltas ───────────────────────────────────────────────────────

      case N.mcpToolCallProgress: {
        const itemId = typeof p['itemId'] === 'string' ? p['itemId'] : '';
        const message = typeof p['message'] === 'string' ? p['message'] : '';
        if (!message) break;
        const detail = appendOutput(itemId, message);
        emit({
          kind: 'tool_call_update',
          toolCallId: itemId,
          title: '',
          status: 'in_progress',
          kindType: toolPresentations.get(itemId)?.kindType,
          detail,
        });
        break;
      }

      case N.commandOutputDelta:
      case N.fileChangeOutputDelta: {
        const itemId = typeof p['itemId'] === 'string' ? p['itemId'] : '';
        const delta = typeof p['delta'] === 'string' ? p['delta'] : '';
        if (!delta) break;
        const detail = appendOutput(itemId, delta);
        emit({
          kind: 'tool_call_update',
          toolCallId: itemId,
          title: '',
          status: 'in_progress',
          kindType: toolPresentations.get(itemId)?.kindType,
          detail,
        });
        break;
      }

      // ── Token / context usage ───────────────────────────────────────────────

      case N.tokenUsageUpdated: {
        const tokenUsage = isRecord(p['tokenUsage']) ? p['tokenUsage'] : p;
        const total = isRecord(tokenUsage['total'])
          ? tokenUsage['total']
          : isRecord(p['total'])
            ? p['total']
            : tokenUsage;
        const last = isRecord(tokenUsage['last'])
          ? tokenUsage['last']
          : isRecord(p['last'])
            ? p['last']
            : undefined;
        // `total` is cumulative across the thread and keeps increasing after
        // compaction. `last` is the latest active context size and is the value
        // Codex itself uses for context-window reporting. Fall back to `total`
        // only for older flat payloads that do not provide `last`.
        const active = last ?? total;
        lastTurnTokenUsage = tokenUsageSnapshot(active);
        const cumulative = last && total !== tokenUsage ? tokenUsageSnapshot(total) : undefined;
        if (cumulative) {
          turnBaseTokens ??= tokensSince(cumulative, lastTurnTokenUsage);
          threadTokens = cumulative;
        }
        const window = tokenUsage['modelContextWindow'] ?? p['modelContextWindow'];
        const modelContextWindow = typeof window === 'number' ? window : 0;
        if (modelContextWindow > 0) {
          const activeTokens = numberField(active, 'totalTokens') ?? 0;
          const percentage = contextUsagePercentage(activeTokens, modelContextWindow);
          lastContextUsagePercentage = percentage;
          emit({ kind: 'context_usage', contextUsagePercentage: percentage,
            ...(threadTokens ? { turnTokens: tokensSince(threadTokens, turnBaseTokens) } : {}) });
        }
        break;
      }

      // ── Turn lifecycle ──────────────────────────────────────────────────────

      case N.turnStarted: {
        // Reset turn timer; nothing emitted outward.
        startTurn();
        break;
      }

      case N.turnCompleted: {
        const turnDurationMs = Date.now() - turnStartMs;
        const turn = (p['turn'] ?? p) as Record<string, unknown>;
        const stopReason = typeof turn['status'] === 'string' ? turn['status'] : undefined;
        emit({
          kind: 'usage_summary',
          contextUsagePercentage: lastContextUsagePercentage,
          totalCredits: 0,
          turnDurationMs,
          source: 'native',
          ...lastTurnTokenUsage,
          ...(threadTokens ? { turnTokens: tokensSince(threadTokens, turnBaseTokens) } : {}),
        });
        if (stopReason === 'failed') {
          emit({
            kind: 'runtime_error',
            error: errorMessage(turn['error']) ?? lastRuntimeError ?? 'Codex turn failed',
          });
          emit({ kind: 'turn_end', stopReason: 'error' });
          lastRuntimeError = undefined;
          break;
        }
        emit({ kind: 'turn_end', stopReason: stopReason === 'interrupted' ? 'cancelled' : stopReason,
          ...(options.structuredOutput && stopReason !== 'interrupted' ? { structuredOutput: parseJsonAnswer(lastAgentMessageText) } : {}) });
        lastRuntimeError = undefined;
        break;
      }

      // Legacy end-of-compaction signal. Newer daemons express the whole
      // lifecycle through the `contextCompaction` item instead, which the
      // item/started + item/completed cases above already handle; this only
      // closes out a compaction whose item never completed.
      case N.compacted: {
        emit({ kind: 'compaction_end', detail: 'thread/compacted' });
        break;
      }

      // ── Error notifications ─────────────────────────────────────────────────

      case N.error: {
        // Codex reports turn/runtime failures as `{ error: TurnError, willRetry }`.
        // Keep the latest detail and let turn/completed decide whether the turn
        // actually failed; retryable notifications must not create a false MCP
        // banner or terminate a turn that later succeeds.
        lastRuntimeError = errorMessage(p['error']) ?? errorMessage(p) ?? 'Codex runtime error';
        break;
      }

      case N.mcpStartupStatus: {
        // Only surface failures; successful startups are informational.
        if (p['status'] === 'failed') {
          const serverName = typeof p['name'] === 'string' ? p['name'] : 'unknown';
          const error = typeof p['error'] === 'string' ? p['error'] : String(p['error'] ?? 'mcp startup failed');
          emit({ kind: 'mcp_server_error', serverName, error });
        }
        break;
      }

      // ── Forward-compat: ignore unrecognised methods ─────────────────────────
      default:
        break;
    }
  }

  return { feed, startTurn };
}
