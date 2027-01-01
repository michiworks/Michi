import { parseAgentCommands, parseSessionState, type AgentCommand, type AgentSessionState } from './sessionState';
import { parseSteeringReports, type SteeringReport } from './kiroSteering';
// The Companion's metadata types come from companionMessageMetadata, never
// companion: the runtime package vendors this module with every module it
// imports, and companion's would bring product code it must not ship (W0b
// recheck A-2).
import {
  parseCompanionPostMetadata,
  type CompanionPostMetadata,
  type CompanionSendSource,
  type CompanionTurnMetadata,
} from './companionMessageMetadata';
import type { ThreadMessageSource } from './threadMessage';
import type { AgentRunWakeSource } from './agentRunWake';
import type { CrWakeSource } from './crWake';
import type { StartedFromSource } from './startedFrom';
import type { HandoffReceipt } from './handoffReceipt';
import { isFormFieldValue, parseFormField, type FormField, type FormFieldValue } from './formField';
import type { AutoContinuePlan, AutoContinueSource, TurnEndMark } from './turnEnd';
import type { SkillMessageMetadata } from './skills';
import {
  parseSubagentActivityPayload,
  parseSubagentPatches,
  type SubagentActivityPayload,
  type SubagentPatch,
} from './subagents';

export type { SubagentInfo, SubagentPatch, SubagentActivityPayload } from './subagents';

/** The blocks a reply showed (show_blocks) that a user message answered: which reply, which block, and its title or question. */
export interface BlockAnswerSource {
  messageId: string;
  blockId: string;
  title: string;
}

/** The earlier user message a Resume, Continue or Retry carries on with (DurableMessageMetadata.redoes). */
export interface RedoneMessageSource {
  messageId: string;
  /** That message's scheduled job, when it was one's: a Retry replaces the row, so its id may name nothing. */
  scheduledJobId?: string;
}

export interface DurableMessageMetadata {
  /** Model selected at admission; retained for owner-scoped model usage. */
  modelSelection?: { runtime: string; provider?: string; model: string };
  /** On the first user message sent into a rebuilt runtime context. */
  handoffReceipt?: HandoffReceipt;
  /** This user message answers a block a reply showed; the transcript draws it as one line under that reply, its text a click away. */
  blockAnswer?: BlockAnswerSource;
  /** Server-generated scheduled input; excluded from ordinary conversation increments. */
  scheduledJobId?: string;
  usageSummary?: ChatStreamPayloads['usage_summary'];
  warnings?: ChatStreamPayloads['warning'][];
  /** The runtime accepted this user message as input to an existing turn. */
  steered?: boolean;
  steeringReports?: SteeringReport[];
  quotedText?: string;
  /** Opaque JSON provenance for the quote, interpreted by the rendering client. */
  quoteSource?: unknown;
  attachments?: Array<{ name: string; absPath: string }>;
  comments?: Array<Record<string, unknown>>;
  /** This user message was relayed, with user approval, from another thread. */
  threadMessage?: ThreadMessageSource;
  /** The user ran a skill with this message (`/name args`); set by the backend from the resolved skill. */
  skill?: SkillMessageMetadata;
  /**
   * DESIGN-v2 §3.3: this assistant message was posted into the agent's
   * conversation by a check-in (chatHub.postSelfMessage), not written as a
   * reply to the user; its text is check-in material. Written by W2-G1a,
   * replayed as a fact by W1-B, rendered by W2-F1a. See CompanionPostMetadata.
   */
  companionPost?: CompanionPostMetadata;
  /**
   * DESIGN-v2 §4: this user message is a follow-up the agent sent into a
   * conversation it started, beside `threadMessage`. Written by W3-G2; the
   * Michi source does not count it as the user taking over. See CompanionSendSource.
   */
  companionSend?: CompanionSendSource;
  /**
   * DESIGN-v2 §1.3, §2.8 T4: on a user message to the agent, the lines shown
   * under it (its rules could not be read; the turn started with check-in or
   * collector material, so what leaves the machine asks: D19). Written by W2-E, rendered by
   * W2-F1a. See CompanionTurnMetadata.
   */
  companionTurn?: CompanionTurnMetadata;
  /**
   * On an assistant message: its turn ended before it finished its answer
   * (the user stopped it, or it hit a limit). Written by the turn projection
   * from the `done` frame, so the live line and a reloaded one agree.
   */
  turnEnd?: TurnEndMark;
  /**
   * On a user message: Michi sent it to continue the turn before it
   * (services/autoContinue.ts). It is not the user's own message: the count
   * of continuations in a row reads it, and so do the rules that tell the
   * user's messages from Michi's.
   */
  autoContinue?: AutoContinueSource;
  /**
   * On a failed turn's assistant message: the continuation Michi scheduled
   * for it, while one waits (services/autoContinue.ts). See AutoContinuePlan.
   */
  autoContinuePlan?: AutoContinuePlan;
  /**
   * On a user message: Michi sent it to wake the chat for its Agent Runs
   * (backend services/wakes/, agents/runs/agentRunWakeSources.ts), with the
   * prompt the agent got as its text. Michi's, not the user's.
   */
  agentRunWake?: AgentRunWakeSource;
  /**
   * On a user message: Michi sent it to wake the chat because a CR the chat
   * follows changed (backend services/crFollow/), with the prompt the agent
   * got as its text. Michi's, not the user's; drawn with its source line.
   */
  crWake?: CrWakeSource;
  /**
   * On a user message: the user sent it to carry on with or redo the turn of
   * an earlier user message of the same chat (Resume, Continue, Retry), so
   * that turn's rules carry over: a scheduled job's stays the job's
   * (backend services/scheduledJobs/agentRuns.ts).
   */
  redoes?: RedoneMessageSource;
  /**
   * On the first user message of a conversation Michi opened: a Today item
   * or the chat that spawned it, named over the message (startedFrom.ts).
   */
  startedFrom?: StartedFromSource;
}

/**
 * What a `turn_start` frame says about the turn's assistant message before
 * its first chunk (DESIGN-v2 §3.3): the metadata a window needs to render it
 * live as it will render after a reload. Only the fields listed here travel;
 * the stored row's metadata stays the whole DurableMessageMetadata.
 */
export type TurnStartAssistantMetadata = Pick<DurableMessageMetadata, 'companionPost'>;

/** Validates `turn_start.assistantMetadata`: undefined unless one of its fields is well-formed. */
export function parseTurnStartAssistantMetadata(value: unknown): TurnStartAssistantMetadata | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const companionPost = parseCompanionPostMetadata((value as Record<string, unknown>).companionPost);
  return companionPost ? { companionPost } : undefined;
}

export interface SteerMessageOptions {
  displayText?: string;
  userMetadata?: DurableMessageMetadata;
  queueId?: string;
}

export interface PlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export interface ToolCallStreamPayload {
  toolCallId: string;
  title: string;
  status: string;
  kind?: string;
  detail?: string;
  /** Input snapshot (possibly payload-capped), never an append-only JSON delta.
   * May arrive on an update after the initial call; omission preserves prior input. */
  inputJson?: string;
  output?: string;
}

/** A branch spawn_branches created. Its first turn is the backend's to start, so no prompt comes with it. */
export interface SpawnBranchTopic {
  title: string;
  chatId: string;
  nodeId?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
  disabled?: boolean;
}

/** The original action, before its display preview is clipped. */
export interface ApprovalCall {
  toolName: string;
  input?: unknown;
  cwd?: string;
  kind?: string;
}

export interface UserInputOption {
  label: string;
  description?: string;
}

export interface UserInputQuestion {
  id?: string;
  question: string;
  header?: string;
  /** Empty when the question has a field. */
  options: UserInputOption[];
  multiSelect: boolean;
  /**
   * One control in place of the options: the card draws it, and the answer
   * carries its typed value. A card that does not know fields shows only its
   * free-text box for a question with no options, so it stays answerable.
   */
  field?: FormField;
  /**
   * Michi's own approval of one action, never an agent's question: the card
   * draws each option as a button that answers at once. A card that does not
   * know approvals shows the options and the question as they are.
   */
  approval?: UserInputApproval;
}

/** The glyph that leads an approval's fact. */
export const USER_INPUT_APPROVAL_ICONS = ['schedule', 'next', 'permissions', 'thread', 'notify', 'time-limit', 'visibility', 'workspace', 'removes', 'note'] as const;
export type UserInputApprovalIcon = typeof USER_INPUT_APPROVAL_ICONS[number];

/** One fact of an approval, drawn as a chip: `strong` (when given) in bold, then `text`. */
export interface UserInputApprovalFact {
  icon: UserInputApprovalIcon;
  text: string;
  strong?: string;
  /** warn: what then runs without asking; danger: what is lost. */
  tone?: 'warn' | 'danger';
}

export interface UserInputApproval {
  call?: ApprovalCall;
  /** The option that approves. */
  approve: string;
  /** The option that only declines: the card's quiet button. Any other option sits between the two. */
  decline: string;
  /** The approving action destroys something: its button takes the danger style. */
  danger?: boolean;
  /**
   * The action and what it acts on ("Create", "MyTime check-in"): the card's
   * title and the receipt's subject. Without them the card keeps the
   * question's own layout.
   */
  verb?: string;
  subject?: string;
  /** A time on some weekdays (0 is Sunday), drawn as a week strip. */
  week?: { days: number[]; time: string; zone?: string };
  /** Drawn as chips, but for when it runs: a `next` fact, and the `schedule` fact right before it (`strong` the schedule, `text` its zone). */
  facts?: UserInputApprovalFact[];
  /** The long text approved (a prompt, a call's arguments), shown folded. */
  body?: { text: string; code?: boolean };
  /** Why Michi asks this time. */
  note?: string;
}

export interface UserInputRequestPayload {
  requestId: number;
  /** Durable identity scoped to the owning turn; requestId remains the runtime response handle. */
  interactionId?: string;
  questions: UserInputQuestion[];
}

export interface UserInputAnswer {
  id?: string;
  question: string;
  /** What the user answered, as text (a field's value as a person reads it: `3 kg`, `Yes`). */
  answer: string;
  /** A field question's typed value (FormFieldValue). */
  value?: FormFieldValue;
}

export interface UsageCharge {
  amount: number;
  unit: 'USD' | 'credits';
  provenance: 'provider_reported' | 'sdk_estimate' | 'catalog_estimate' | 'native_metering' | 'unknown';
}

export interface RuntimeWarning {
  source: string;
  category: 'provider' | 'runtime' | 'setup' | 'configuration';
  message: string;
  code?: string;
  serverName?: string;
}

export const CHAT_STREAM_EVENTS = {
  chunk: "chunk",
  thought: "thought",
  plan: "plan",
  toolCall: "tool_call",
  toolCallUpdate: "tool_call_update",
  heartbeat: "heartbeat",
  spawnBranches: "spawn_branches",
  title: "title",
  branchOverview: "branch_overview",
  followUps: "follow_ups",
  followUpsStatus: "follow_ups_status",
  commands: "commands",
  sessionState: "session_state",
  artifactSaved: "artifact_saved",
  artifactUpdated: "artifact_updated",
  artifactDeleted: "artifact_deleted",
  permissionRequest: "permission_request",
  permissionResolved: "permission_resolved",
  userInputRequest: "user_input_request",
  userInputResolved: "user_input_resolved",
  subagentListUpdate: "subagent_list_update",
  subagentToolActivity: "subagent_tool_activity",
  contextUsage: "context_usage",
  usageSummary: "usage_summary",
  mcpServerError: "mcp_server_error",
  warning: "warning",
  done: "done",
  error: "error",
  turnStart: "turn_start",
  image: "image",
  blocks: "blocks",
  cancelPhase: "cancel_phase",
  queueUpdate: "queue_update",
  steerAccepted: "steer_accepted",
  steeringReport: "steering_report",
  compactionStart: "compaction_start",
  compactionEnd: "compaction_end",
  retryStart: "retry_start",
  retryEnd: "retry_end",
  harnessLifecycle: "harness_lifecycle",
} as const;

export type ChatStreamEventName =
  typeof CHAT_STREAM_EVENTS[keyof typeof CHAT_STREAM_EVENTS];

export interface ArtifactChangePayload {
  contextId?: string;
  name: string;
  filePath: string;
  size?: number;
  pageId?: string;
}

/** A type alias, not an interface: callers read these payloads as plain records. */
export type TokenCounts = {
  totalTokens?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
};

export interface ChatStreamPayloads {
  chunk: { text: string };
  thought: { text: string };
  plan: { entries: PlanEntry[] };
  tool_call: ToolCallStreamPayload;
  tool_call_update: ToolCallStreamPayload;
  heartbeat: { idleMs: number };
  spawn_branches: { topics: SpawnBranchTopic[] };
  title: { title: string };
  branch_overview: { overview: string };
  follow_ups: { followUps: string[] };
  follow_ups_status: { status: "in_progress" | "completed" | "failed" };
  commands: { commands: AgentCommand[] };
  session_state: AgentSessionState;
  /** pageId: the Artifact's page, from a backend with unified pages (docs/features/unified-pages.md). */
  artifact_saved: ArtifactChangePayload;
  artifact_updated: ArtifactChangePayload;
  /** An agent removed this artifact's registration (delete_artifact); its file stays on disk. */
  artifact_deleted: { contextId?: string; name: string };
  permission_resolved: { requestId: number };
  permission_request: {
    requestId: number;
    interactionId?: string;
    toolCallId?: string;
    title: string;
    detail?: string;
    options: PermissionOption[];
    source?: string;
    call?: ApprovalCall;
  };
  user_input_request: UserInputRequestPayload;
  user_input_resolved: { requestId: number; interactionId?: string; answers: UserInputAnswer[]; outcome?: 'answered' | 'skipped' };
  /** A patch: entries merge onto the roster by sessionId (see subagents.ts). */
  subagent_list_update: { subagents: SubagentPatch[] };
  subagent_tool_activity: SubagentActivityPayload;
  context_usage: { contextUsagePercentage: number };
  usage_summary: TokenCounts & {
    contextUsagePercentage?: number;
    /** Legacy native credit amount; currency charges use charge. */
    totalCredits?: number;
    charge?: UsageCharge;
    turnDurationMs?: number;
    source?: string;
  };
  cancel_phase: { phase: "requested" | "acknowledged" | "settled" };
  queue_update: { steering: string[]; followUp: string[] };
  steer_accepted: {
    text: string;
    pending?: boolean;
    messageId?: string;
    createdAt?: number;
    userMetadata?: DurableMessageMetadata;
    queueId?: string;
  };
  steering_report: { reports: SteeringReport[] };
  compaction_start: { detail?: string };
  compaction_end: { detail?: string };
  retry_start: { detail?: string };
  retry_end: { detail?: string };
  harness_lifecycle: {
    level: "run" | "turn" | "item";
    phase: "start" | "delta" | "completed" | "failed" | "cancelled";
    nativeType?: string;
  };
  mcp_server_error: { serverName: string; error: string };
  warning: RuntimeWarning;
  done: {
    stopReason?: string;
    persisted?: boolean;
    completedAt?: number;
    /**
     * The node's completion facts (backend migration 0064) once this turn is
     * final: how many of its turns completed with an answer, and how many of
     * those a focused window has seen. Not the workspace's conversation
     * completion counter (turns.completion_seq). Both or neither; absent from
     * a backend without the facts.
     */
    nodeCompletionSeq?: number;
    nodeSeenCompletionSeq?: number;
  };
  /**
   * `code` is machine-readable when present, e.g. META_AGENT_GUARD_ERROR_CODE (metaAgent.ts).
   * `resetsAt` (epoch ms): when the provider said the usage limit that refused the turn resets,
   * as its runtime read it (`provider_limited`); absent when the provider gave no time.
   */
  error: { message: string; code?: string; recoverable?: boolean; completedAt?: number; resetsAt?: number };
  turn_start: {
    turnId: string;
    assistantId: string;
    nodeId: string;
    userText: string;
    selfInitiated?: boolean;
    startedAt?: number;
    /** Present when the turn carries a visible user message with metadata (e.g. a cross-thread message). */
    userMetadata?: DurableMessageMetadata;
    /**
     * DESIGN-v2 §3.3: present when the turn's assistant message carries
     * metadata a window renders by: `companionPost` on a check-in's post,
     * which chatHub.postSelfMessage (W1-B) broadcasts as turn_start
     * {selfInitiated, assistantMetadata} → chunk → done, so an open panel
     * shows it as a post at once, not only after a reload. W2-F1a carries it
     * onto the live message. The parser keeps only well-formed fields.
     */
    assistantMetadata?: TurnStartAssistantMetadata;
  };
  /** width and height are the picture's pixel size, sent when its header read (see imagePixelSize). */
  image: { path: string; caption?: string; mimeType: string; size: number; width?: number; height?: number };
  /**
   * Rich blocks an agent showed in its reply (show_blocks), each with the id
   * Michi gave it. `fallbackText` is their plain text, built by the backend
   * for readers that do not draw them.
   */
  blocks: { blocks: unknown[]; title?: string; fallbackText: string };
}

export interface ChatStreamEnvelope {
  /** Backend observation time, preserved verbatim across journal/replay. */
  observedAt?: number;
  /** Runtime chat identifier; present on every ChatHub-stamped frame. */
  chatId?: string;
  /** Stable Michi node identifier; present on every ChatHub-stamped frame. */
  nodeId?: string;
  turnId?: string;
  seq?: number;
  assistantId?: string;
  source?: string;
  confidence?: string;
  nativeMethod?: string;
}

export type ChatStreamEvent = {
  [K in ChatStreamEventName]: { event: K; data: ChatStreamPayloads[K] & ChatStreamEnvelope };
}[ChatStreamEventName];

type ParserMap = {
  [K in ChatStreamEventName]: (data: Record<string, unknown>) => ChatStreamPayloads[K];
};

const CHAT_STREAM_EVENT_NAMES = new Set<string>(Object.values(CHAT_STREAM_EVENTS));

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * An image's width and height, kept only as a pair of positive integers, so a
 * transcript image reserves its own box before it loads; `{}` otherwise.
 */
export function imagePixelSize(value: { width?: unknown; height?: unknown }): { width: number; height: number } | Record<string, never> {
  const { width, height } = value;
  return typeof width === "number" && typeof height === "number"
    && Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
    ? { width, height }
    : {};
}

const APPROVAL_ICONS = new Set<string>(USER_INPUT_APPROVAL_ICONS);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseApprovalCall(raw: unknown): ApprovalCall | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.toolName !== 'string' || !value.toolName) return undefined;
  return { toolName: value.toolName, ...(value.input !== undefined ? { input: value.input } : {}),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(typeof value.kind === 'string' ? { kind: value.kind } : {}) };
}

/**
 * A question's approval, when it names two of the question's own options;
 * otherwise none, and the question reads as any other. Parts that do not
 * parse are dropped one by one.
 */
function parseUserInputApproval(raw: unknown, optionLabels: readonly string[]): UserInputApproval | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const approve = optionalString(value.approve);
  const decline = optionalString(value.decline);
  if (!approve || !decline || approve === decline || !optionLabels.includes(approve) || !optionLabels.includes(decline)) return undefined;
  const verb = nonEmptyString(value.verb);
  const subject = nonEmptyString(value.subject);
  const week = objectOrEmpty(value.week);
  const days = Array.isArray(week.days) ? [...new Set(week.days.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b) : [];
  const time = nonEmptyString(week.time);
  const zone = nonEmptyString(week.zone);
  const facts = (Array.isArray(value.facts) ? value.facts : []).flatMap((entry): UserInputApprovalFact[] => {
    const fact = objectOrEmpty(entry);
    const text = nonEmptyString(fact.text);
    if (!text || typeof fact.icon !== "string" || !APPROVAL_ICONS.has(fact.icon)) return [];
    const strong = nonEmptyString(fact.strong);
    const tone = fact.tone === "warn" || fact.tone === "danger" ? fact.tone : undefined;
    return [{ icon: fact.icon as UserInputApprovalIcon, text, ...(strong ? { strong } : {}), ...(tone ? { tone } : {}) }];
  });
  const body = objectOrEmpty(value.body);
  const bodyText = nonEmptyString(body.text);
  const note = nonEmptyString(value.note);
  const call = parseApprovalCall(value.call);
  return {
    approve,
    decline,
    ...(call ? { call } : {}),
    ...(value.danger === true ? { danger: true } : {}),
    ...(verb && subject ? { verb, subject } : {}),
    ...(days.length && time ? { week: { days, time, ...(zone ? { zone } : {}) } } : {}),
    ...(facts.length ? { facts } : {}),
    ...(bodyText ? { body: { text: bodyText, ...(body.code === true ? { code: true } : {}) } } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * The tokens a usage_summary reports for the reply: its total, else input
 * plus output (a runtime may send only those). Meta agent usage counts the
 * same in SQL (services/metaAgent/todayUsage.ts tokensSince).
 */
export function usageSummaryTotalTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const { totalTokens, inputTokens, outputTokens } = usage as Record<string, unknown>;
  const total = optionalFiniteNumber(totalTokens);
  if (total !== undefined) return total;
  const input = optionalFiniteNumber(inputTokens);
  const output = optionalFiniteNumber(outputTokens);
  return input !== undefined && output !== undefined ? input + output : undefined;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** done's node completion facts: both counts, the seen one held to the completed one, or neither. */
function nodeCompletionFacts(data: Record<string, unknown>): { nodeCompletionSeq?: number; nodeSeenCompletionSeq?: number } {
  const completed = data.nodeCompletionSeq;
  const seen = data.nodeSeenCompletionSeq;
  if (!isCount(completed) || !isCount(seen)) return {};
  return { nodeCompletionSeq: completed, nodeSeenCompletionSeq: Math.min(seen, completed) };
}

function parseUsageCharge(value: unknown): UsageCharge | undefined {
  const raw = objectOrEmpty(value);
  const amount = optionalFiniteNumber(raw.amount);
  if (amount === undefined || amount < 0 || (raw.unit !== 'USD' && raw.unit !== 'credits')) return undefined;
  const provenance = raw.provenance === 'provider_reported' || raw.provenance === 'sdk_estimate'
    || raw.provenance === 'catalog_estimate' || raw.provenance === 'native_metering' ? raw.provenance : 'unknown';
  return { amount, unit: raw.unit, provenance };
}

export function parsePlanEntries(value: unknown): PlanEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const raw = objectOrEmpty(entry);
    const priority = raw.priority === "high" || raw.priority === "low"
      ? raw.priority
      : "medium";
    const status = raw.status === "in_progress" || raw.status === "completed"
      ? raw.status
      : "pending";
    return {
      content: String(raw.content ?? ""),
      priority,
      status,
    };
  });
}

function parseToolCall(value: Record<string, unknown>): ToolCallStreamPayload {
  const kind = optionalString(value.kind);
  const detail = optionalString(value.detail);
  const inputJson = optionalString(value.inputJson);
  const output = optionalString(value.output);
  return {
    toolCallId: stringOrEmpty(value.toolCallId),
    title: stringOrEmpty(value.title),
    status: stringOrEmpty(value.status),
    ...(kind ? { kind } : {}),
    ...(detail ? { detail } : {}),
    ...(inputJson ? { inputJson } : {}),
    ...(output ? { output } : {}),
  };
}

function parseSpawnTopics(value: unknown): SpawnBranchTopic[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((topic) => {
      const raw = objectOrEmpty(topic);
      return {
        title: stringOrEmpty(raw.title),
        chatId: stringOrEmpty(raw.chatId),
        nodeId: optionalString(raw.nodeId),
      };
    })
    .filter((topic) => topic.title || topic.chatId);
}

function parseStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function parseCommands(value: unknown): AgentCommand[] {
  if (!Array.isArray(value)) return [];
  // An input object without a type still means the command takes free text.
  return parseAgentCommands(value.map((command) => {
    const raw = objectOrEmpty(command);
    const input = raw.input && typeof raw.input === "object" ? objectOrEmpty(raw.input) : undefined;
    return input && typeof input.type !== "string" ? { ...raw, input: { ...input, type: "unstructured" } } : raw;
  }));
}

function parseArtifactChange(data: Record<string, unknown>): ArtifactChangePayload {
  const pageId = optionalString(data.pageId);
  return {
    contextId: optionalString(data.contextId),
    name: stringOrEmpty(data.name),
    filePath: stringOrEmpty(data.filePath),
    size: optionalFiniteNumber(data.size),
    ...(pageId ? { pageId } : {}),
  };
}

const parsers = {
  chunk: (data) => ({ text: stringOrEmpty(data.text) }),
  thought: (data) => ({ text: stringOrEmpty(data.text) }),
  plan: (data) => ({ entries: parsePlanEntries(data.entries) }),
  tool_call: (data) => parseToolCall(data),
  tool_call_update: (data) => parseToolCall(data),
  heartbeat: (data) => ({ idleMs: optionalFiniteNumber(data.idleMs) ?? 0 }),
  spawn_branches: (data) => ({ topics: parseSpawnTopics(data.topics) }),
  title: (data) => ({ title: stringOrEmpty(data.title) }),
  branch_overview: (data) => ({ overview: stringOrEmpty(data.overview) }),
  follow_ups: (data) => ({ followUps: parseStringList(data.followUps) }),
  follow_ups_status: (data) => {
    const raw = typeof data.status === "string" ? data.status : "";
    const status: "in_progress" | "completed" | "failed" =
      raw === "completed" || raw === "failed" ? raw : "in_progress";
    return { status };
  },
  session_state: parseSessionState,
  commands: (data) => ({ commands: parseCommands(data.commands) }),
  artifact_saved: parseArtifactChange,
  artifact_updated: parseArtifactChange,
  artifact_deleted: (data) => ({
    contextId: optionalString(data.contextId),
    name: stringOrEmpty(data.name),
  }),
  permission_resolved: (data) => ({ requestId: optionalFiniteNumber(data.requestId) ?? 0 }),
  permission_request: (data) => {
    const call = parseApprovalCall(data.call);
    const options = Array.isArray(data.options)
      ? (data.options as Array<Record<string, unknown>>).map((option) => ({
          optionId: stringOrEmpty(option.optionId),
          name: stringOrEmpty(option.name),
          kind: stringOrEmpty(option.kind),
          ...(option.disabled === true ? { disabled: true } : {}),
        }))
      : [];
    return {
      requestId: optionalFiniteNumber(data.requestId) ?? 0,
      ...(typeof data.interactionId === 'string' ? { interactionId: data.interactionId } : {}),
      toolCallId: optionalString(data.toolCallId),
      title: stringOrEmpty(data.title),
      detail: optionalString(data.detail),
      options,
      source: optionalString(data.source),
      ...(call ? { call } : {}),
    };
  },
  user_input_request: (data) => {
    const questions = Array.isArray(data.questions)
      ? (data.questions as Array<Record<string, unknown>>).map((q) => {
          const options = Array.isArray(q.options)
            ? (q.options as Array<Record<string, unknown>>).map((o) => ({
                label: stringOrEmpty(o.label),
                description: optionalString(o.description),
              }))
            : [];
          // A field that does not parse is dropped: the question is then answered as text.
          const field = q.field === undefined ? undefined : parseFormField(q.field);
          const multiSelect = q.multiSelect === true;
          // An approval answers with one of its options: never on a field or multi-select question.
          const approval = field || multiSelect ? undefined : parseUserInputApproval(q.approval, options.map((option) => option.label));
          return {
            ...(typeof q.id === 'string' ? { id: q.id } : {}),
            question: stringOrEmpty(q.question),
            header: optionalString(q.header),
            options,
            multiSelect,
            ...(field && typeof field === 'object' ? { field } : {}),
            ...(approval ? { approval } : {}),
          };
        })
      : [];
    return {
      requestId: optionalFiniteNumber(data.requestId) ?? 0,
      interactionId: optionalString(data.interactionId),
      questions,
    };
  },
  user_input_resolved: (data) => {
    const answers = Array.isArray(data.answers)
      ? (data.answers as Array<Record<string, unknown>>).map((a) => ({
          ...(typeof a.id === 'string' ? { id: a.id } : {}),
          question: stringOrEmpty(a.question),
          answer: stringOrEmpty(a.answer),
          ...(a.value !== undefined && isFormFieldValue(a.value) ? { value: a.value } : {}),
        }))
      : [];
    return {
      requestId: optionalFiniteNumber(data.requestId) ?? 0,
      interactionId: optionalString(data.interactionId),
      ...(data.outcome === 'answered' || data.outcome === 'skipped' ? { outcome: data.outcome } : {}),
      answers,
    };
  },
  subagent_list_update: (data) => ({ subagents: parseSubagentPatches(data.subagents) }),
  subagent_tool_activity: (data) => parseSubagentActivityPayload(data),
  context_usage: (data) => ({
    contextUsagePercentage: optionalFiniteNumber(data.contextUsagePercentage) ?? 0,
  }),
  usage_summary: (data) => ({
    contextUsagePercentage: optionalFiniteNumber(data.contextUsagePercentage),
    totalCredits: optionalFiniteNumber(data.totalCredits),
    charge: parseUsageCharge(data.charge),
    turnDurationMs: optionalFiniteNumber(data.turnDurationMs),
    source: optionalString(data.source),
    totalTokens: optionalFiniteNumber(data.totalTokens),
    inputTokens: optionalFiniteNumber(data.inputTokens),
    cachedInputTokens: optionalFiniteNumber(data.cachedInputTokens),
    outputTokens: optionalFiniteNumber(data.outputTokens),
    reasoningOutputTokens: optionalFiniteNumber(data.reasoningOutputTokens),
  }),
  warning: (data) => ({
    source: stringOrEmpty(data.source),
    category: data.category === 'provider' || data.category === 'setup' || data.category === 'configuration' ? data.category : 'runtime',
    message: stringOrEmpty(data.message),
    code: optionalString(data.code),
    serverName: optionalString(data.serverName),
  }),
  mcp_server_error: (data) => ({
    serverName: stringOrEmpty(data.serverName),
    error: stringOrEmpty(data.error),
  }),
  done: (data) => ({
    stopReason: optionalString(data.stopReason),
    ...(typeof data.persisted === 'boolean' ? { persisted: data.persisted } : {}),
    completedAt: optionalFiniteNumber(data.completedAt),
    ...nodeCompletionFacts(data),
  }),
  error: (data) => ({
    message: stringOrEmpty(data.message),
    code: optionalString(data.code),
    ...(typeof data.recoverable === 'boolean' ? { recoverable: data.recoverable } : {}),
    completedAt: optionalFiniteNumber(data.completedAt),
    ...(optionalFiniteNumber(data.resetsAt) !== undefined ? { resetsAt: optionalFiniteNumber(data.resetsAt) } : {}),
  }),
  turn_start: (data) => {
    const assistantMetadata = parseTurnStartAssistantMetadata(data.assistantMetadata);
    return {
      turnId: stringOrEmpty(data.turnId),
      assistantId: stringOrEmpty(data.assistantId),
      nodeId: stringOrEmpty(data.nodeId),
      userText: stringOrEmpty(data.userText),
      ...(data.selfInitiated ? { selfInitiated: true } : {}),
      startedAt: optionalFiniteNumber(data.startedAt),
      ...(data.userMetadata && typeof data.userMetadata === 'object' && !Array.isArray(data.userMetadata)
        ? { userMetadata: data.userMetadata as DurableMessageMetadata } : {}),
      ...(assistantMetadata ? { assistantMetadata } : {}),
    };
  },
  image: (d) => ({
    path: stringOrEmpty(d.path),
    caption: optionalString(d.caption),
    mimeType: stringOrEmpty(d.mimeType),
    size: optionalFiniteNumber(d.size) ?? 0,
    ...imagePixelSize(d),
  }),
  blocks: (d) => ({
    blocks: Array.isArray(d.blocks) ? d.blocks.filter((block) => !!block && typeof block === "object" && !Array.isArray(block)) : [],
    title: optionalString(d.title),
    fallbackText: stringOrEmpty(d.fallbackText),
  }),
  cancel_phase: (data) => {
    const raw = typeof data.phase === "string" ? data.phase : "";
    const phase: "requested" | "acknowledged" | "settled" =
      raw === "acknowledged" || raw === "settled" ? raw : "requested";
    return { phase };
  },
  queue_update: (data) => ({
    steering: parseStringList(data.steering),
    followUp: parseStringList(data.followUp),
  }),
  steer_accepted: (data) => ({
    text: stringOrEmpty(data.text),
    ...(data.pending === true ? { pending: true } : {}),
    messageId: optionalString(data.messageId),
    createdAt: optionalFiniteNumber(data.createdAt),
    queueId: optionalString(data.queueId),
    userMetadata: data.userMetadata && typeof data.userMetadata === 'object' && !Array.isArray(data.userMetadata)
      ? data.userMetadata as DurableMessageMetadata : undefined,
  }),
  steering_report: (data) => ({ reports: parseSteeringReports(data.reports) }),
  compaction_start: (data) => ({ detail: optionalString(data.detail) }),
  compaction_end: (data) => ({ detail: optionalString(data.detail) }),
  retry_start: (data) => ({ detail: optionalString(data.detail) }),
  retry_end: (data) => ({ detail: optionalString(data.detail) }),
  harness_lifecycle: (data) => {
    const level = data.level === "run" || data.level === "item" ? data.level : "turn";
    const phase =
      data.phase === "delta" || data.phase === "completed" || data.phase === "failed" || data.phase === "cancelled"
        ? data.phase
        : "start";
    return { level, phase, nativeType: optionalString(data.nativeType) };
  },
} satisfies ParserMap;

function isChatStreamEventName(event: string): event is ChatStreamEventName {
  return CHAT_STREAM_EVENT_NAMES.has(event);
}

export function parseChatStreamEvent(event: string, rawData: string): ChatStreamEvent | null {
  if (!isChatStreamEventName(event)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return null;
  }

  const raw = objectOrEmpty(parsed);
  const data = parsers[event](raw) as ChatStreamPayloads[typeof event] & ChatStreamEnvelope;
  if (typeof raw.observedAt === "number" && Number.isFinite(raw.observedAt)) data.observedAt = raw.observedAt;
  if (typeof raw.chatId === "string") data.chatId = raw.chatId;
  if (typeof raw.nodeId === "string") data.nodeId = raw.nodeId;
  if (typeof raw.turnId === "string") data.turnId = raw.turnId;
  if (typeof raw.seq === "number" && Number.isFinite(raw.seq)) data.seq = raw.seq;
  if (typeof raw.assistantId === "string") data.assistantId = raw.assistantId;
  if (typeof raw.source === "string") data.source = raw.source;
  if (typeof raw.confidence === "string") data.confidence = raw.confidence;
  if (typeof raw.nativeMethod === "string") data.nativeMethod = raw.nativeMethod;
  return { event, data } as ChatStreamEvent;
}

export function encodeChatStreamEvent(streamEvent: ChatStreamEvent): string {
  return `event: ${streamEvent.event}\ndata: ${JSON.stringify(streamEvent.data)}\n\n`;
}
