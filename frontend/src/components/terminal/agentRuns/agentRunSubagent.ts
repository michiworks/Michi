import { AgentRunCompletionMode, AgentRunEventType, AgentRunStatus, AgentRunWaitingReason, isAgentRunTerminal, isDelegatedSubagentRun, latestRunPermissionDenial, michiBareToolName, stripTurnMetadataSentinels, upgradeStoredToolCall } from 'michi-shared';
import type { AgentRunDtoV1, AgentRunEventV1, AgentRunInteractionDtoV1, JsonValue, SubagentActivity, SubagentInfo, SubagentSource } from 'michi-shared';
import { backendEntityId, serverEntityId } from '../../../config/backendIdentity';
import { agentResourceKey, type AgentResourceIdentity } from '../../../state/agentIdentity';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import type { ToolCallState } from '../../../state/chatTypes';
import { stepDetail, stepName } from '../toolCallGrouping/toolStep';
import { runDisplayName, type LocatedAgentRun } from './agentRunSelectors';

/**
 * An Agent Run as the conversation that started it sees it: a subagent. Its
 * roster entry (projectAgentRunSubagent) carries the Run's task, steps and
 * result in SubagentInfo's words, so the spawn_agent call shows as the same
 * subagent line a Claude Task does, and the Background work drawer lists it
 * among the conversation's subagents. A Run its parent did not wait for
 * (spawned to wake, notify or detach) is a background subagent: it outlives
 * the turn that started it, as a Claude `run_in_background` agent does.
 * Its session id names the Run, so the line and the drawer find the Run
 * back (agentRunIdentityOfSession) for what only a Run has: its approvals,
 * its changes and Stop.
 */

const PREFIX = 'agent-run:';
const ACTIVITY_LIMIT = 60;
const SOURCES = new Set<SubagentSource>(['claude', 'kiro', 'codex', 'crew', 'pi']);
/** The parent's turn goes on without it: Michi wakes or notifies, or nobody hears. */
const DETACHED = new Set<AgentRunCompletionMode>([AgentRunCompletionMode.Wake, AgentRunCompletionMode.Notify, AgentRunCompletionMode.Detach]);

export function agentRunSessionId(identity: AgentResourceIdentity): string {
  return `${PREFIX}${encodeURIComponent(identity.backendConnectionId)}:${identity.id}`;
}

export function isAgentRunSessionId(sessionId: string): boolean {
  return sessionId.startsWith(PREFIX);
}

export function agentRunIdentityOfSession(sessionId: string): AgentResourceIdentity | null {
  if (!isAgentRunSessionId(sessionId)) return null;
  const rest = sessionId.slice(PREFIX.length);
  const at = rest.indexOf(':');
  if (at <= 0 || at === rest.length - 1) return null;
  try {
    return { backendConnectionId: decodeURIComponent(rest.slice(0, at)), id: rest.slice(at + 1) };
  } catch {
    return null;
  }
}

/** The Run's name in its conversation: its title, else its agent's name ("Exec"). */
export function agentRunTitle(run: AgentRunDtoV1): string {
  return run.title?.trim() || runDisplayName(run);
}

function record(value: JsonValue | undefined): Record<string, JsonValue> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function text(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** A denied operation is independent of how the Run itself ends. */
export function agentRunPermissionDenial(run: AgentRunDtoV1, events?: readonly AgentRunEventV1[], interactions?: readonly AgentRunInteractionDtoV1[]) {
  if (!isDelegatedSubagentRun(run)) return undefined;
  if (run.resultBundle?.permissionDenial) return run.resultBundle.permissionDenial;
  const payload = record(events?.findLast((event) => event.type === AgentRunEventType.PermissionDenied)?.payload);
  if (payload?.version === 1 && typeof payload.tool === 'string' && typeof payload.reason === 'string') {
    return { tool: payload.tool, reason: payload.reason };
  }
  const denied = interactions && latestRunPermissionDenial(interactions);
  if (!denied) return undefined;
  const request = record(denied.request);
  const response = record(denied.response);
  const by = record(response?.answeredBy)?.kind;
  return {
    tool: text(record(request?.approval)?.toolName) ?? text(request?.toolName) ?? text(request?.title) ?? 'Permission request',
    reason: text(response?.reason) ?? (by === 'parent_agent' ? 'Denied by the parent agent' : by === 'backend' ? 'Denied by Michi' : 'Permission denied'),
  };
}

/** The Run's tool calls as the chat's own tool calls, each update merged into its call. */
function runToolCalls(events: readonly AgentRunEventV1[]): ToolCallState[] {
  const byId = new Map<string, ToolCallState>();
  for (const event of events) {
    if (event.type !== AgentRunEventType.ToolCall && event.type !== AgentRunEventType.ToolCallUpdate) continue;
    const payload = record(event.payload);
    const id = payload && text(payload.toolCallId);
    if (!payload || !id) continue;
    const prior = byId.get(id);
    const status = text(payload.status) ?? prior?.status ?? 'in_progress';
    const next: ToolCallState = {
      ...prior,
      id,
      title: text(payload.title) ?? prior?.title ?? 'Tool',
      status,
      ...(text(payload.kindType) ? { kind: text(payload.kindType) } : {}),
      ...(text(payload.detail) ? { detail: text(payload.detail) } : {}),
      ...(text(payload.inputJson) ? { inputJson: text(payload.inputJson) } : {}),
      ...(text(payload.output) ? { output: text(payload.output) } : {}),
      startedAt: prior?.startedAt ?? event.createdAt,
    };
    if (!['in_progress', 'pending', 'running'].includes(status) && next.endedAt === undefined) next.endedAt = event.createdAt;
    if (prior) byId.delete(id);
    // A Run stored before the runtime layer normalized kinds keeps its runtime's own.
    byId.set(id, upgradeStoredToolCall(next));
  }
  return [...byId.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}

/**
 * What a Run did and wrote, in order: consecutive pieces of its text joined,
 * each call where it began. A Run from before its runtime had the worker
 * prompt wrote a chat's metadata lines; they are left out, as in a chat.
 */
export type RunTimelineItem =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: ToolCallState };

const timelines = new WeakMap<readonly AgentRunEventV1[], readonly RunTimelineItem[]>();

export function agentRunTimeline(events: readonly AgentRunEventV1[]): readonly RunTimelineItem[] {
  const cached = timelines.get(events);
  if (cached) return cached;
  const tools = new Map(runToolCalls(events).map((tool) => [tool.id, tool]));
  const items: RunTimelineItem[] = [];
  for (const event of events) {
    const payload = record(event.payload);
    if (event.type === AgentRunEventType.Assistant) {
      if (typeof payload?.text !== 'string' || !payload.text) continue;
      const last = items[items.length - 1];
      if (last?.kind === 'text') last.text += payload.text;
      else items.push({ kind: 'text', key: `text-${event.seq}`, text: payload.text });
    } else if (event.type === AgentRunEventType.ToolCall || event.type === AgentRunEventType.ToolCallUpdate) {
      const id = payload && text(payload.toolCallId);
      const tool = id ? tools.get(id) : undefined;
      if (!id || !tool) continue;
      tools.delete(id);
      items.push({ kind: 'tool', key: id, tool });
    }
  }
  for (const item of items) if (item.kind === 'text') item.text = stripTurnMetadataSentinels(item.text);
  const shown = items.filter((item) => item.kind === 'tool' || item.text.trim());
  timelines.set(events, shown);
  return shown;
}

/** A step as the drawer lists it: its verb as the label ("Search"), the rest and where it ran as the argument. */
function activityOf(tool: ToolCallState, roots: readonly string[]): SubagentActivity {
  const name = stepName(tool).text;
  const [verb, ...rest] = name.split(/\s+/);
  const detail = [rest.join(' '), stepDetail(tool, roots)].filter(Boolean).join(' ');
  return {
    id: tool.id,
    kind: 'tool',
    title: name,
    toolKind: verb,
    ...(detail ? { detail } : {}),
    status: tool.status,
    ...(tool.output ? { output: tool.output.slice(0, 2_000) } : {}),
    ...(tool.startedAt !== undefined ? { startedAt: tool.startedAt } : {}),
    ...(tool.endedAt !== undefined ? { endedAt: tool.endedAt } : {}),
  };
}

function totalTokens(events: readonly AgentRunEventV1[]): number | undefined {
  let total = 0;
  let seen = false;
  for (const event of events) {
    if (event.type !== AgentRunEventType.Usage) continue;
    const tokens = record(event.payload)?.totalTokens;
    if (typeof tokens === 'number' && Number.isFinite(tokens)) { total += tokens; seen = true; }
  }
  return seen ? total : undefined;
}

const WAITING: Record<AgentRunWaitingReason, string> = {
  [AgentRunWaitingReason.Permission]: 'Needs your approval',
  [AgentRunWaitingReason.UserInput]: 'Has a question for you',
  [AgentRunWaitingReason.Context]: 'Asks for context',
  [AgentRunWaitingReason.ParentInput]: 'Waiting on the parent agent',
};


export function projectAgentRunSubagent(resource: LocatedAgentRun, events: readonly AgentRunEventV1[] = []): SubagentInfo {
  const run = resource.value;
  const terminal = isAgentRunTerminal(run.status);
  const title = agentRunTitle(run);
  const history = run.eventsClearedAt === undefined ? events : [];
  const tools = runToolCalls(history);
  // Its paths read from the folder it ran in: a worktree's apart from the checkout's.
  const cwd = run.executionEnvironment?.cwd;
  const roots = cwd ? [cwd] : [];
  const activity = tools.map((tool) => activityOf(tool, roots));
  const shown = activity.slice(-ACTIVITY_LIMIT);
  const current = terminal ? undefined : [...tools].reverse().find((tool) => ['in_progress', 'pending', 'running'].includes(tool.status));
  const handoff = run.resultBundle?.handoff;
  const result = [handoff?.conclusion, handoff?.artifactsOrChanges].map((part) => part?.trim()).filter(Boolean).join('\n\n');
  const failed = run.status === AgentRunStatus.Failed;
  const runtimeId = run.effectiveDefinition.runtimeProfile.runtimeId;
  const tokens = totalTokens(history);
  const statusMessage = run.waitingReason === AgentRunWaitingReason.Permission && isDelegatedSubagentRun(run)
    ? undefined : run.waitingReason && WAITING[run.waitingReason];
  return {
    sessionId: agentRunSessionId({ backendConnectionId: resource.backendConnectionId, id: run.id }),
    sessionName: title,
    agentName: runDisplayName(run),
    // What the drawer's row leads with: the title, else the task's first line (the agent's name is its label).
    initialQuery: run.title?.trim() || run.task.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 200) || title,
    ...(run.title ? { description: run.title } : {}),
    prompt: run.task,
    status: terminal ? 'terminated' : 'working',
    ...(run.status === AgentRunStatus.Completed ? { outcome: 'completed' as const } : {}),
    ...(failed ? { outcome: 'failed' as const } : {}),
    ...(run.status === AgentRunStatus.Cancelled ? { outcome: 'cancelled' as const } : {}),
    ...(failed ? { error: run.stopReason?.message || handoff?.unresolvedIssues.trim() || handoff?.conclusion.trim() || 'The Run failed.' } : {}),
    ...(!failed && result ? { result } : {}),
    ...(statusMessage ? { statusMessage } : {}),
    group: '',
    dependsOn: [],
    ...(run.parentToolCallId ? { parentToolCallId: run.parentToolCallId } : {}),
    ...(run.effectiveDefinition.runtimeProfile.modelId ? { model: run.effectiveDefinition.runtimeProfile.modelId } : {}),
    ...(run.eventsClearedAt !== undefined ? { eventsClearedAt: run.eventsClearedAt } : {}),
    startedAt: run.startedAt ?? run.createdAt,
    ...(run.completedAt !== null ? { endedAt: run.completedAt } : {}),
    usage: { toolUses: tools.length, ...(tokens !== undefined ? { totalTokens: tokens } : {}) },
    ...(current ? { currentTool: [stepName(current).text, stepDetail(current, roots)].filter(Boolean).join(' ') } : {}),
    ...(shown.length ? { activity: shown } : {}),
    ...(activity.length > shown.length ? { activityDropped: activity.length - shown.length } : {}),
    ...(SOURCES.has(runtimeId as SubagentSource) ? { source: runtimeId as SubagentSource } : {}),
    ...(DETACHED.has(run.completionMode) ? { background: true } : {}),
  };
}

/** One of a conversation's Runs: its roster entry, the message whose turn started it, and the Run. */
export interface ConversationAgentRun {
  subagent: SubagentInfo;
  messageId: string | null;
  /** A script workflow's step: its workflow's card shows it (U11); the drawer lists it only when opened on. */
  workflowStep: boolean;
  /** It waits on the person's approval or answer (agentRunNeedsYou). */
  needsYou: boolean;
  permissionDenial?: NonNullable<AgentRunDtoV1['resultBundle']>['permissionDenial'];
  needsHistory: boolean;
  run: LocatedAgentRun;
}

const projected = new WeakMap<LocatedAgentRun, {
  events?: readonly AgentRunEventV1[];
  interactions?: readonly AgentRunInteractionDtoV1[];
  entry: ConversationAgentRun;
}>();

/**
 * The Runs a conversation started, oldest first, each projected once per
 * change to the Run or its events (a stream chunk elsewhere keeps them).
 * A Run another Run started is its parent's work, so it is not listed.
 */
export function selectConversationAgentRuns(
  runs: Readonly<Record<string, LocatedAgentRun>> | undefined,
  eventsByRun: Readonly<Record<string, AgentRunEventV1[]>> | undefined,
  nodeId: string,
  backendConnectionId: string,
  interactionsByRun?: Readonly<Record<string, AgentRunInteractionDtoV1[]>>,
): ConversationAgentRun[] {
  if (!runs) return [];
  const serverNodeId = serverEntityId(nodeId, backendConnectionId);
  const rendererNodeId = backendEntityId(backendConnectionId, serverNodeId);
  const out: ConversationAgentRun[] = [];
  for (const [key, resource] of Object.entries(runs)) {
    const run = resource.value;
    if (resource.backendConnectionId !== backendConnectionId || run.parentRunId) continue;
    // The remote API scopes parentNodeId for the renderer. Also accept the backend's original id.
    if (run.parentNodeId !== rendererNodeId && run.parentNodeId !== serverNodeId) continue;
    const events = eventsByRun?.[key];
    const interactions = interactionsByRun?.[key];
    const cached = projected.get(resource);
    if (cached && cached.events === events && cached.interactions === interactions) { out.push(cached.entry); continue; }
    const permissionDenial = agentRunPermissionDenial(run, events, interactions);
    const entry = {
      subagent: projectAgentRunSubagent(resource, events), messageId: run.parentMessageId,
      workflowStep: !!run.workflowRunId, needsYou: agentRunNeedsYou(run), permissionDenial, run: resource,
      // The workspace list contains neither events nor historical interactions.
      needsHistory: run.eventsClearedAt === undefined && isDelegatedSubagentRun(run) && !run.resultBundle?.permissionDenial
        && ((!interactions && !permissionDenial) || (events?.at(-1)?.seq ?? -1) < run.latestEventSeq),
    };
    projected.set(resource, { events, interactions, entry });
    out.push(entry);
  }
  return out.sort((a, b) => a.run.value.createdAt - b.run.value.createdAt);
}

/** Each message's Runs' roster entries, for the transcript to merge into that message's roster. */
export function agentRunRosterByMessage(entries: readonly ConversationAgentRun[]): Map<string, SubagentInfo[]> {
  const byMessage = new Map<string, SubagentInfo[]>();
  for (const entry of entries) {
    if (!entry.messageId || entry.workflowStep) continue;
    const list = byMessage.get(entry.messageId);
    if (list) list.push(entry.subagent);
    else byMessage.set(entry.messageId, [entry.subagent]);
  }
  return byMessage;
}

/**
 * spawn_agent's result opens with the Run it started: {"version":1,"run":{"id":"run-…",
 * as JSON or inside a result envelope's text, its quotes escaped. Read from the
 * head, which the tool output's retention cut keeps.
 */
const SPAWNED_RUN_ID = /\\*"run\\*"\s*:\s*\{\s*\\*"id\\*"\s*:\s*\\*"([^"\\]+)/;

function spawnedRunId(tool: ToolCallState): string | undefined {
  if (!tool.output || michiBareToolName(tool.title) !== 'spawn_agent') return undefined;
  return SPAWNED_RUN_ID.exec(tool.output)?.[1];
}

/**
 * A message's Runs, each on the spawn_agent call that started it. A runtime
 * whose MCP client sends no call id (Codex) leaves the Run unlinked; the
 * call's result names the Run, and that links them, so the Run shows on its
 * call like one whose call id came with it (Claude). Unchanged entries keep
 * their identity, and an unchanged list is returned as-is.
 */
export function linkRunsToSpawnCalls(runs: readonly SubagentInfo[], toolCalls: readonly ToolCallState[]): readonly SubagentInfo[] {
  if (runs.every((entry) => entry.parentToolCallId)) return runs;
  const callByRun = new Map<string, string>();
  for (const tool of toolCalls) {
    const runId = spawnedRunId(tool);
    if (runId) callByRun.set(runId, tool.id);
  }
  if (callByRun.size === 0) return runs;
  let changed = false;
  const linked = runs.map((entry) => {
    const runId = entry.parentToolCallId ? undefined : agentRunIdentityOfSession(entry.sessionId)?.id;
    const toolCallId = runId ? callByRun.get(runId) : undefined;
    if (!toolCallId) return entry;
    changed = true;
    return { ...entry, parentToolCallId: toolCallId };
  });
  return changed ? linked : runs;
}

/**
 * The chat a Run belongs to, in this window's ids: its parent chat, or for
 * a Run another Run started, its parent's, up the chain. Null when no Run
 * on the way names one.
 */
export function agentRunConversationId(identity: AgentResourceIdentity, runs: Readonly<Record<string, LocatedAgentRun>>): string | null {
  const seen = new Set<string>();
  let current: AgentResourceIdentity | null = identity;
  while (current) {
    const key = agentResourceKey(current);
    if (seen.has(key)) return null;
    seen.add(key);
    const run: AgentRunDtoV1 | undefined = runs[key]?.value;
    if (!run) return null;
    if (run.parentNodeId) return backendEntityId(current.backendConnectionId, run.parentNodeId);
    current = run.parentRunId ? { backendConnectionId: current.backendConnectionId, id: run.parentRunId } : null;
  }
  return null;
}
