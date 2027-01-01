/** Ordinary chats resolve Ask / Trust / YOLO on the backend for each turn.
 * Native approval requests are gated by mode; Pi also checks tools before
 * execution. Always-allow grants belong to one chat and are revocable.
 *
 * On top of the mode, Michi asks by consequence (design D19, Q26; lane D,
 * 2026-11-12; narrowed 2026-11-13 and 2026-12-23), the same on every runtime
 * that brings the call here:
 * - in a turn Michi drove (a work conversation, services/turnGuard.ts) of a
 *   chat in Ask, a dangerous egress (callConsequence `danger`: a push or a
 *   change to a default branch, a deploy, a code review or its comments, a
 *   message or email) asks, whatever grants or session trust say
 *   (forcedChatDecision); everything else runs without asking. In Trust or
 *   YOLO such a turn follows the mode, so nothing there asks;
 * - in a check-in's own turn, whatever is not a read or a local change is
 *   refused (backgroundRefusal);
 * - a turn the user sent follows the chat's mode, whatever it read; in Ask,
 *   a spawn_agent call the chat's confirmed delegation policy settles runs
 *   without its own card (delegationInjection.ts coversSpawn).
 * Before all of these, a step of a workflow plan (plan v2) follows its lane
 * and the run's autonomy snapshot (workflowLaneDecision).
 */

import { getRuntimeDeps } from "./runtimeDeps";
import type { RuntimeDeps } from './runtimeDeps';
import type { RuntimeSessionOwner } from './types';
import { WORK_TOOL, isChatPermissionMode, type ChatPermissionMode } from 'michi-shared';
import { chatNodeOf } from './ownerMapping';
import { guardForApprovals, isGuarded, turnGuard, type TurnGuard } from '../services/turnGuard';
import { callConsequence, type CallAnnotations, type CallVerdict } from './callConsequence';
import { ARTIFACT_READ_TOOL_NAMES } from './artifactToolNames';
import { STEPS_TOOL } from './stepsTool';
import { BACKGROUND_TOOL_REFUSAL, noteRuntimeToolApproval, readOnlyLaneMichiRule, startsUncarriedWork, TAINTED_TOOL_ASK_REASON } from './taintedToolGate';
import { delegationInjector, isThreadSpawn } from './delegationInjection';
import { hasRunInteractionId } from './runs/addressedPermissionReply';
import { runningTurnAgentRuns, SCHEDULED_SUBAGENT_ASK_REASON } from '../services/scheduledJobs/agentRuns';
import { isSelfSchedulingTool } from 'michi-runtime/internal/core/botProfile';

/** A Bot conversation's node row; null for an ordinary chat, an Agent Run, or deps without a history store. */
function botNodeRow(owner: RuntimeSessionOwner | undefined): { bot_id: string; permission_mode?: string | null } | null {
    const nodeId = permissionNodeId(owner);
    if (!nodeId) return null;
    const row = permissionDeps()?.historyStore?.getNode(nodeId) as { bot_id?: string | null; permission_mode?: string | null } | null | undefined;
    return row?.bot_id ? { bot_id: row.bot_id, permission_mode: row.permission_mode } : null;
}

export function isBotSessionOwner(owner: RuntimeSessionOwner | undefined): boolean {
    return botNodeRow(owner) !== null;
}

/**
 * The chat node whose modes, grants and reset token apply to an owner;
 * undefined for an Agent Run owner (or none), which has no chat permissions.
 */
export function permissionNodeId(owner: RuntimeSessionOwner | undefined): string | undefined {
    return chatNodeOf(owner);
}

/**
 * The chat's permission mode for the turn now starting: the stored one. A
 * turn that holds outside content keeps it (D19: by consequence, not by
 * what it read).
 */
export function chatPermissionMode(owner: RuntimeSessionOwner | undefined, ownerUserId?: string | null): ChatPermissionMode {
    const nodeId = permissionNodeId(owner);
    if (nodeId === undefined) return 'ask';
    const bot = botNodeRow(owner);
    if (bot) return isChatPermissionMode(bot.permission_mode) ? bot.permission_mode : 'ask';
    const deps = permissionDeps();
    if (!deps?.chatPermissions) return 'ask';
    const userId = permissionOwnerUserId(owner!, ownerUserId);
    return deps.chatPermissions?.getMode(nodeId, userId) ?? 'ask';
}

/**
 * Approve for me is on for this chat's turn: Ask, with the runtime's trust
 * classifier; never in a guarded turn (services/turnGuard.ts: Michi drove
 * it, or it holds outside content), whose classifier would approve calls
 * before they reach Michi's consequence rules, so Kiro reopens the session
 * without the classifier preset before such a turn's prompt
 * (AcpAgentSession reconcilePolicyPresets, K-review #4).
 */
export function chatApproveForMe(owner: RuntimeSessionOwner | undefined, ownerUserId?: string | null): boolean {
    const nodeId = permissionNodeId(owner);
    if (nodeId === undefined) return false;
    if (isGuarded(turnGuard(nodeId))) return false;
    const deps = permissionDeps();
    if (!deps?.chatPermissions?.getApproveForMe) return false;
    return deps.chatPermissions.getApproveForMe(nodeId, permissionOwnerUserId(owner!, ownerUserId)) === true;
}

export function permissionOwnerUserId(owner: RuntimeSessionOwner, ownerUserId?: string | null): string | null | undefined {
    const nodeId = permissionNodeId(owner);
    if (ownerUserId || nodeId === undefined) return ownerUserId;
    const deps = permissionDeps();
    const node = deps?.chatPermissions ? deps.historyStore.getNode(nodeId) : null;
    return node?.workspace_id ? deps?.historyStore.getWorkspace(node.workspace_id)?.owner_user_id : null;
}

/**
 * The rules of the chat's running turn as approvals read them
 * (services/turnGuard.ts guardForApprovals: a turn Michi drove has none in
 * Trust or YOLO); unguarded for an Agent Run owner, which has its own broker.
 */
export function chatTurnGuard(owner: RuntimeSessionOwner | undefined): TurnGuard | null {
    const nodeId = permissionNodeId(owner);
    if (nodeId === undefined) return null;
    const guard = guardForApprovals(nodeId, turnGuard(nodeId));
    return isGuarded(guard) ? guard : null;
}

/** Embedders without the optional chat permission port keep Ask semantics. */
function permissionDeps(): RuntimeDeps | undefined {
    try { return getRuntimeDeps(); } catch { return undefined; }
}

/** Allowed in Ask when Michi checks a tool before it runs (Pi). A runtime's
 * own request for one of these asks. */
const READ_TOOLS = new Set(['read', 'ls', 'grep', 'find', 'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch',
    // Showing a workspace image or rich blocks to the user, and Pi's web reads (behind the user's web search setting).
    'show_image', 'show_blocks', 'web_search', 'fetch_content',
    'spawn_branches', 'save_artifact', 'update_artifact',
    // Pi's session-local todo list: no file, command, network or workspace effect.
    'todo']);

/**
 * A Michi tool under each runtime's name for it: its own (Pi's, and Claude's
 * once ClaudeSession strips Michi's MCP prefix), Claude's and Codex's MCP
 * name, and Kiro's `@michi/<tool>`, which also names a Kiro Crew call through
 * Michi's relay (crewRelayTools). Codex runs Michi's MCP tools without asking.
 */
function michiToolNames(names: readonly string[]): Set<string> {
    return new Set(names.flatMap((name) => [name, `mcp____michi_internal____${name}`, `@michi/${name}`]));
}

// The tool enforces its workspace/owner scope and optional requestApproval.
// Do not add a second runtime prompt, including for the known native MCP names.
// A message from a turn that holds outside content carries that to the turn
// it starts (threadMessageWakes.ts), whose own rules then hold (D19).
const THREAD_MESSAGE_TOOLS = michiToolNames(['send_to_thread']);

// Michi's question card, which the user answers or skips, and blocks shown in
// the reply, whose answer is only ever sent by the user's own click: no
// permission card in front of them, as on Pi.
const QUESTION_TOOLS = michiToolNames(['ask_user', 'show_blocks']);

// A message shown to the user after a turn their view folds (agents/showToUser.ts):
// it only draws text in Michi's own view, and such a turn often has nobody
// watching it, so no permission card stands in front of it.
const SHOW_TO_USER_TOOLS = michiToolNames(['show_to_user']);

// The steps of the reply under way (agents/stepsTool.ts): it only draws the
// list in the reply, several times a turn.
const STEPS_TOOLS = michiToolNames([STEPS_TOOL]);

// Michi Memory reads, writes and deletes (agents/memoryTools.ts) under every
// runtime's name for them: Pi's, Claude's and Codex's MCP name, Kiro's; in
// ordinary chats and in the assistant's conversation (V) alike. They reach
// only the user's own memories and the thread's workspace (V has none), a
// write from a turn that read untrusted content records that as its
// sourceRisk, one from a turn that holds check-in material is made only when
// the user's own words back it, the user can undo or delete a save, and in
// such a turn memory_delete deletes nothing. None of them asks.
const MEMORY_SELF_SCOPED_TOOLS = michiToolNames(['memory_search', 'memory_save', 'memory_update', 'memory_delete']);

// Michi's reads: its bundled docs and skill library, the workflow template library, and the threads, messages, panes, pages,
// tasks, scheduled jobs and Agent Runs of the session's own user, which each
// tool scopes itself whatever the model passes. They change nothing.
// michi_list_tools is Kiro Crew's relay listing Michi's tools.
const MICHI_READ_ONLY_TOOLS = michiToolNames([
    'read_settings', 'michi_docs', 'michi_skills', 'list_workspaces', 'list_threads', 'search_messages', 'read_node', 'read_node_overview',
    'read_conversation_updates', 'list_panes', 'inspect_pane', 'read_pane_output', 'wait_pane',
    'read_home', 'list_pages', 'read_page', 'read_database', 'list_page_components', 'read_page_component', 'list_tasks',
    'list_scheduled_jobs', 'list_agents', 'check_agent', 'wait_agent', 'michi_list_tools', 'list_workflows',
]);

// What Michi records about the running turn and its thread: follow-ups and
// a scheduled batch's no-change receipt for that batch's own turns. Only
// Michi's metadata of this thread changes.
const TURN_METADATA_TOOLS = michiToolNames([
    'set_follow_ups', 'report_conversation_no_change',
]);
// A Bot's own tasks and questions (agents/botTools.ts): each acts only for
// the Bot the conversation is bound to, and what a task then does is asked
// for there. A prompt to tick off a step would be noise. A routine is asked
// about as any scheduled job made in a turn Michi drove is.
const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set([WORK_TOOL.edit]);
const BOT_WORK_TOOLS = michiToolNames(Object.values(WORK_TOOL).filter((name) => name !== WORK_TOOL.routine && name !== WORK_TOOL.edit));

/** Michi's own tools a chat runs without a prompt in every mode, guarded
 * turns included. Tools that write pages, artifacts or files, reach the web,
 * show images, open links or start branches, Agent Runs or scheduled jobs
 * are not here; nor are the Artifacts tools, which are matched as Michi's
 * own only (isMichiTool). */
const CHAT_SELF_SCOPED_TOOLS: ReadonlySet<string> = new Set([
    ...THREAD_MESSAGE_TOOLS, ...QUESTION_TOOLS, ...SHOW_TO_USER_TOOLS, ...STEPS_TOOLS, ...MEMORY_SELF_SCOPED_TOOLS, ...MICHI_READ_ONLY_TOOLS, ...TURN_METADATA_TOOLS,
    ...BOT_WORK_TOOLS,
]);

/**
 * Whether toolName is Michi's own tool of one of these names, as the
 * runtimes report it, and only then: with the Michi server's prefix
 * (`mcp____michi_internal____`, Kiro's and Crew's `@michi/`), or bare where a
 * bare name can only be Michi's: Pi's pre-execution check of its built-in
 * tools (not a native request; any other tool there is
 * `mcp__<server>__<tool>`), and an adapter that took the name from Michi's
 * server and dropped the prefix (hostTool: Claude). A bare name in any other
 * native request may be another MCP server's tool.
 */
function isMichiTool(names: ReadonlySet<string>, toolName: string, nativeRequest: boolean, hostTool: boolean): boolean {
    for (const prefix of ['mcp____michi_internal____', '@michi/']) {
        if (toolName.startsWith(prefix)) return names.has(toolName.slice(prefix.length));
    }
    return (!nativeRequest || hostTool) && names.has(toolName);
}

// Reading the workspace's Artifacts (agents/artifactTools.ts), Michi's own
// only (isMichiTool): list_artifacts and search_artifacts change nothing,
// reach only the thread's own workspace and owner, and read file text only
// from the workspace's .contexts/ documents, within fixed budgets. They are
// how an agent finds the artifacts the first-turn manifest no longer names
// (it lists only pinned ones), which it used to read without a card.
const ARTIFACT_READ_TOOLS: ReadonlySet<string> = new Set<string>(ARTIFACT_READ_TOOL_NAMES);

// Tools that decide themselves whether to ask the user, in every mode,
// through their own single-use card (agents/hostApproval.ts): delete_artifact
// for every deletion; update_workspace_instructions for every change;
// start_conversation outside a turn the user sent (in the user's own turn it
// starts without a card, 2026-11-12). A runtime prompt
// in front would be a second card for the same call, and Trust, YOLO or a
// grant must not stand in for the card, so the runtime lets them through and
// the tool decides. Michi's own only (isMichiTool): another server's tool of
// the same name asks as any tool does.
const OWN_APPROVAL_TOOLS: ReadonlySet<string> = new Set<string>(['delete_artifact', 'start_conversation', 'update_settings', 'update_workspace_instructions', 'update_user_instructions', 'edit_skill', 'edit_custom_agent', 'edit_bot', 'save_workflow', 'manage_threads']);

// The workflow service decides direct start or plan approval; listing ready models is read-only.
const MULTI_MODEL_TOOLS = new Set(['propose_multi_model_plan', 'list_ready_models', 'propose_workflow', 'run_workflow']
    .flatMap((name) => [name, `mcp____michi_internal____${name}`, `@michi/${name}`]));

// The policy card is the consent: proposing writes no policy (services/delegationPolicies.ts).
const DELEGATION_PROPOSAL_TOOLS = new Set(['propose_delegation_policy']
    .flatMap((name) => [name, `mcp____michi_internal____${name}`, `@michi/${name}`]));

// spawn_agent, Michi's own only (isMichiTool). In Ask, a call the chat's
// confirmed delegation policy settles runs without its own card: the user
// confirmed that policy's card. Any other spawn asks (modePolicy), except
// one with surface "thread" on Pi, which runs as spawn_branches does there.
const SPAWN_AGENT_TOOL: ReadonlySet<string> = new Set(['spawn_agent']);

const RUN_INPUT_TOOL: ReadonlySet<string> = new Set(['send_agent_input']);

function isRunInputTool(toolName: string, nativeRequest: boolean, hostTool: boolean): boolean {
    // Pi registers Michi's own tool by its bare name. Every prefixed Pi tool belongs to an MCP server.
    return nativeRequest ? isMichiTool(RUN_INPUT_TOOL, toolName, true, hostTool) : toolName === 'send_agent_input';
}

// Michi's reply metadata (mcpServer.ts): the host asks for it every turn, and it only
// records the branch's overview, title and follow-ups. Asking for it would stop every turn.
// A workflow step's submit_result only hands the step's result to its run.
const HOST_METADATA_TOOLS = new Set(['set_branch_overview', 'set_follow_ups', 'set_title', 'submit_result']
    .flatMap((name) => [name, `mcp____michi_internal____${name}`, `@michi/${name}`]));

// The agent's own tools (assistant/policy.ts COMPANION_OWN_TOOL_NAMES) under
// every runtime's name: each scopes itself and asks for its own approval
// where it needs one (companion_session_send asks for the exact text), so
// no runtime prompt is added on top, as for scoped thread messaging above.
const COMPANION_SELF_GATED_TOOLS = new Set(['companion_items', 'companion_item', 'companion_check_now',
    'companion_triage_item', 'companion_update_item', 'companion_save_notes', 'companion_goal_progress', 'companion_edit_goal', 'companion_edit_watch', 'companion_propose',
    'companion_set_name', 'companion_set_notifications', 'companion_read', 'companion_pipeline_detail',
    'companion_session_send', 'companion_headline', 'nothing_to_do']
    .flatMap((name) => [name, `mcp____michi_internal____${name}`, `@michi/${name}`]));

/** What a call carries beyond its name, for its consequence (agents/callConsequence.ts). */
export interface ChatCallDetail {
    input?: unknown;
    /** The call's ACP tool kind, when the runtime gives one. */
    kind?: string;
    annotations?: CallAnnotations;
}

/** Michi's own tools that gate themselves or only record, ask or read: no consequence rule stands in front of them. */
function selfGated(owner: RuntimeSessionOwner, toolName: string, nativeRequest: boolean, hostTool: boolean): boolean {
    if (permissionNodeId(owner) === undefined) return false;
    return COMPANION_SELF_GATED_TOOLS.has(toolName) || CHAT_SELF_SCOPED_TOOLS.has(toolName)
        || isMichiTool(ARTIFACT_READ_TOOLS, toolName, nativeRequest, hostTool)
        || isMichiTool(OWN_APPROVAL_TOOLS, toolName, nativeRequest, hostTool)
        || MULTI_MODEL_TOOLS.has(toolName) || DELEGATION_PROPOSAL_TOOLS.has(toolName) || HOST_METADATA_TOOLS.has(toolName);
}

/** Why a forced ask asks, in the card the user sees. */
export interface ForcedAsk { decision: 'ask'; reason: string; verdict: CallVerdict }

/** A workflow step's lane rule for a call, and why (the card's line for an ask, the refusal's for a deny). */
export interface LaneDecision { decision: PermissionDecision; reason: string; verdict: CallVerdict }

const laneDecision = (decision: PermissionDecision, what: string, verdict: CallVerdict): LaneDecision => ({
    decision, verdict,
    reason: decision === 'deny' ? `A read-only workflow step does not do this (${what}).`
        : decision === 'ask' ? `Michi asks before a workflow step does this (${what}).` : '',
});

/**
 * The rule of a workflow step's lane for this call (plan v2, §6), ahead of
 * every other rule: Michi's self-gated tools, the background refusal, the
 * forced asks and a work conversation's allow. The step comes from
 * services/turnGuard.ts (a turn the run registered); its autonomy snapshot
 * stands in for the chat's mode. Null when the turn is no step, or for a
 * write lane's self-gated tools, whose own rules hold.
 * - read-only lane: readOnlyCallDecision refuses a local change and an
 *   egress; what it would ask (a network read, a credential read, what Michi
 *   cannot read) asks under Ask and runs under Trust and YOLO, as in the
 *   chat that started the run (owner 2026-12-10). Codex
 *   asks only to leave its read-only sandbox, and runs what is allowed
 *   outside it: these rules are its only gate;
 * - write lane: under Ask every call but a read asks; under Trust
 *   and YOLO nothing asks, as in the chat that started the run (owner
 *   2026-12-23).
 */
export function workflowLaneDecision(owner: RuntimeSessionOwner, toolName: string, detail: ChatCallDetail = {}, nativeRequest = false,
    hostTool = false): LaneDecision | null {
    const step = chatTurnGuard(owner)?.workflowStep;
    if (!step) return null;
    if (step.access === 'write' && selfGated(owner, toolName, nativeRequest, hostTool)) return null;
    const verdict = callConsequence({ toolName, input: detail.input, hostTool, kind: detail.kind, annotations: detail.annotations });
    return workflowStepCallDecision(step.access, step.autonomy, toolName, verdict);
}

export function workflowStepCallDecision(access: 'write' | 'read-only', autonomy: ChatPermissionMode,
    toolName: string, verdict: CallVerdict): LaneDecision {
    const what = verdict.why ?? toolName;
    if (access === 'write') {
        return laneDecision(autonomy === 'ask' && verdict.consequence !== 'read' ? 'ask' : 'allow', what, verdict);
    }
    // A read-only role refuses what it can tell writes here or leaves the machine. What it would ask follows the
    // chat that started it (owner 2026-12-10): in Trust or YOLO its chat would not ask, so neither does the step.
    const decision = readOnlyCallDecision(toolName, verdict, autonomy === 'ask' ? 'ask' : 'allow');
    return laneDecision(decision === 'ask' && autonomy !== 'ask' ? 'allow' : decision, what, verdict);
}

/**
 * The rule of work that may only read (a read-only workflow step, a
 * read-only Agent Run's broker: runtimeRunExecutor) for a call and its
 * verdict. Michi's own tools follow readOnlyLaneMichiRule, as at its MCP
 * dispatch, and run what reaches outside only when `networkRead` allows. A
 * read, and a local command that only reads (CallVerdict.readsOnly: `git
 * log`, `rg`, `cat a | head`), runs; a network read that only reads
 * (`gh pr view`, WebFetch) gets `networkRead`, and any other network read
 * (`npm install`, `wget`) asks unless `networkRead` refuses it; a
 * credential read and what Michi cannot read (`unclear`, which holds writes
 * it cannot rule out: `dd`, `crontab -e`, another agent, an unknown tool)
 * ask; any other local change (a git download into the repository
 * included) or an egress is refused.
 */
export function readOnlyCallDecision(toolName: string, verdict: CallVerdict, networkRead: PermissionDecision): PermissionDecision {
    const michi = readOnlyLaneMichiRule(toolName, networkRead === 'allow');
    if (michi) return michi === 'run' ? 'allow' : 'deny';
    if (verdict.writesHere) return 'deny';
    switch (verdict.consequence) {
        case 'read': return 'allow';
        case 'local': return verdict.readsOnly ? 'allow' : 'deny';
        case 'network_read': return verdict.readsOnly || networkRead === 'deny' ? networkRead : 'ask';
        case 'credential_read': case 'unclear': return 'ask';
        default: return 'deny';
    }
}

/**
 * A Pi chat in Plan mode: what the read-only rule says of a call. 'deny' is
 * refused with the plan-mode reason; 'allow' and 'ask' go on to the chat's
 * own approval policy, so planning adds no asks of its own. The Michi-tool
 * rule (readOnlyLaneMichiRule) applies as well: save_artifact, spawn_agent
 * and Pages writes are refused, while ask_user, set_title and todo still run.
 */
export function planModeCallDecision(toolName: string, input: unknown): PermissionDecision {
    return readOnlyCallDecision(toolName, callConsequence({ toolName, input }), 'allow');
}

const WHY_DRIVEN = 'Michi is doing this work for you';
const WHY_SOURCED = 'this work started from content someone else wrote';

/**
 * A decision no mode, always-allow grant or session trust overrides (D19,
 * Q26; narrowed 2026-11-13 and 2026-12-23): in a turn Michi drove
 * (services/turnGuard.ts) of a chat in Ask, a dangerous egress (callConsequence `danger`) asks, and on Pi a tool that
 * starts work which would not count as Michi's (startsUncarriedWork). Null otherwise: the
 * work conversation runs it, or the mode decides. Michi's self-gated tools
 * are never forced (their own rules hold), unless a workflow step's lane
 * asks first (workflowLaneDecision).
 */
export function forcedChatDecision(owner: RuntimeSessionOwner, toolName: string, detail: ChatCallDetail = {}, nativeRequest = false,
    hostTool = false): ForcedAsk | null {
    if (isRunInputTool(toolName, nativeRequest, hostTool) && hasRunInteractionId(detail.input)) return null;
    // A workflow step's ask is single-use too: no grant or trust for the session may answer its lane's next call.
    // Its deny is never forced: an adapter that reads the forced ask first would show a card for it.
    const lane = workflowLaneDecision(owner, toolName, detail, nativeRequest, hostTool);
    if (lane?.decision === 'deny') return null;
    if (isBotSessionOwner(owner)) {
        const verdict = callConsequence({ toolName, input: detail.input, hostTool, kind: detail.kind, annotations: detail.annotations });
        if (verdict.consequence === 'egress') return {
            decision: 'ask', reason: `Bot outbound actions require your approval (${verdict.why ?? toolName}).`, verdict,
        };
    }
    if (lane) return lane.decision === 'ask' ? { decision: 'ask', reason: lane.reason, verdict: lane.verdict } : null;
    const scheduled = scheduledSubagentAsk(owner, toolName, detail, nativeRequest, hostTool);
    if (scheduled) return scheduled;
    if (selfGated(owner, toolName, nativeRequest, hostTool)) return null;
    const guard = chatTurnGuard(owner);
    // A check-in's own turn has nobody to ask: backgroundRefusal refuses instead.
    if (!guard || guard.background) return null;
    const verdict = callConsequence({ toolName, input: detail.input, hostTool, kind: detail.kind, annotations: detail.annotations });
    // Pi runs Michi's tools in process, without the MCP dispatch's gate (taintedToolGate.ts), so its rule asks here.
    if (!nativeRequest && startsUncarriedWork(toolName)) {
        return { decision: 'ask', reason: TAINTED_TOOL_ASK_REASON, verdict };
    }
    if (verdict.consequence !== 'egress' || !verdict.danger) return null;
    const because = guard.outsideSourced ? WHY_SOURCED : WHY_DRIVEN;
    return { decision: 'ask', reason: `Leaves this machine (${verdict.why ?? toolName}), and ${because}.`, verdict };
}

/** Michi's tools that start subagents: Agent Runs and branch chats. */
const SUBAGENT_START_TOOLS: ReadonlySet<string> = new Set(['spawn_agent', 'spawn_branches']);

/**
 * The runtime's own subagent tools as their permission requests name them
 * (Claude's Agent/Task; nativeSubagentPolicy.ts refuses them where the
 * scheduled-job rule refuses).
 */
const NATIVE_SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);

/**
 * A start of a subagent from a scheduled job's turn the user's setting asks
 * for (services/scheduledJobs/agentRuns.ts "ask": a Resume, Continue or
 * Retry the user sent): no mode, grant, policy cover or YOLO answers it, so
 * each start asks. Null for every other call, and for a start the rule
 * refuses, which the tool itself refuses (runToolBridge.ts, spawnChild.ts,
 * nativeSubagentPolicy.ts).
 */
function scheduledSubagentAsk(owner: RuntimeSessionOwner, toolName: string, detail: ChatCallDetail, nativeRequest: boolean,
    hostTool: boolean): ForcedAsk | null {
    const subagent = isMichiTool(SUBAGENT_START_TOOLS, toolName, nativeRequest, hostTool) || (!hostTool && NATIVE_SUBAGENT_TOOLS.has(toolName));
    const nodeId = subagent ? permissionNodeId(owner) : undefined;
    if (nodeId === undefined || runningTurnAgentRuns(nodeId)?.decision !== 'ask') return null;
    const verdict = callConsequence({ toolName, input: detail.input, hostTool, kind: detail.kind, annotations: detail.annotations });
    return { decision: 'ask', reason: SCHEDULED_SUBAGENT_ASK_REASON, verdict };
}

/**
 * Why a call from a check-in's own turn (services/turnGuard.ts background:
 * check-ins and the work heartbeat, however the scheduler started them) is
 * refused, or null: nobody is there to answer, so anything but a read or a
 * local, Michi-internal change is refused rather than asked. Its closed
 * toolset holds no such tool; this is the backstop. Michi's self-gated tools
 * (the agent's own, whose deep reads a check-in keeps) hold their own rules.
 */
export function backgroundRefusal(owner: RuntimeSessionOwner, toolName: string, detail: ChatCallDetail = {}, nativeRequest = false,
    hostTool = false): string | null {
    const lane = workflowLaneDecision(owner, toolName, detail, nativeRequest, hostTool);
    if (lane) return lane.decision === 'deny' ? lane.reason : null;
    if (selfGated(owner, toolName, nativeRequest, hostTool)) return null;
    if (!chatTurnGuard(owner)?.background) return null;
    if (isRunInputTool(toolName, nativeRequest, hostTool)) return BACKGROUND_TOOL_REFUSAL;
    const verdict = callConsequence({ toolName, input: detail.input, hostTool, kind: detail.kind, annotations: detail.annotations });
    if (verdict.consequence === 'read' || verdict.consequence === 'local') return null;
    return `A check-in runs with nobody to ask, so Michi refuses this (${verdict.why ?? toolName}).`;
}

/** Ordinary chat approvals ignore legacy workspace-wide grants. Apart from
 * Michi's own self-scoped tools, its Artifact reads, tools that ask the user
 * themselves, the agent's own tools, multi-model plans and Michi's reply
 * metadata, native requests ask in Ask mode; Pi also gates unknown/MCP tools
 * before execution. In a Michi-driven turn (D19, Q26), forcedChatDecision
 * asks first, and what it lets through runs without asking (a work
 * conversation). A workflow step's lane decides before all of them
 * (workflowLaneDecision). In Ask, a spawn_agent call the chat's confirmed
 * delegation policy settles runs unasked. `hostTool`: PermissionDecisionRequest.hostTool. */
export function resolveChatPolicy(owner: RuntimeSessionOwner, ownerUserId: string | null, toolName: string, nativeRequest = false,
    mode = chatPermissionMode(owner, ownerUserId), hostTool = false, detail: ChatCallDetail = {}): PermissionDecision {
    const nodeId = permissionNodeId(owner);
    if (isRunInputTool(toolName, nativeRequest, hostTool) && hasRunInteractionId(detail.input)) return 'deny';
    const lane = workflowLaneDecision(owner, toolName, detail, nativeRequest, hostTool);
    if (lane?.decision === 'deny') return 'deny';
    if (isBotSessionOwner(owner)) {
        if (isSelfSchedulingTool(toolName)) return 'deny';
        if (forcedChatDecision(owner, toolName, detail, nativeRequest, hostTool)) return 'ask';
    }
    if (lane) return lane.decision;
    if (selfGated(owner, toolName, nativeRequest, hostTool)) return 'allow';
    if (backgroundRefusal(owner, toolName, detail, nativeRequest, hostTool)) return 'deny';
    if (forcedChatDecision(owner, toolName, detail, nativeRequest, hostTool)) return 'ask';
    if (isBotSessionOwner(owner) && isMichiTool(FILE_EDIT_TOOLS, toolName, nativeRequest, hostTool)) {
        return modePolicy(owner, ownerUserId, toolName, nativeRequest, mode, nodeId, hostTool, detail.input);
    }
    if (chatTurnGuard(owner)?.michiDriven) return 'allow';
    return modePolicy(owner, ownerUserId, toolName, nativeRequest, mode, nodeId, hostTool, detail.input);
}

function modePolicy(owner: RuntimeSessionOwner, ownerUserId: string | null, toolName: string, nativeRequest: boolean,
    mode: ChatPermissionMode, nodeId: string | undefined, hostTool: boolean, input: unknown): PermissionDecision {
    if (mode !== 'ask') return 'allow';
    if (nodeId !== undefined && permissionDeps()?.chatPermissions?.hasGrant(nodeId, michiGrantKey(toolName), permissionOwnerUserId(owner, ownerUserId))) return 'allow';
    if (nodeId !== undefined && isMichiTool(SPAWN_AGENT_TOOL, toolName, nativeRequest, hostTool)
        && delegationInjector.coversSpawn(permissionOwnerUserId(owner, ownerUserId), nodeId, input)) return 'allow';
    // spawn_agent with surface "thread" opens spawn_branches' branch chats, so Pi runs it as it runs spawn_branches.
    return !nativeRequest && (READ_TOOLS.has(toolName) || (toolName === 'spawn_agent' && isThreadSpawn(input))) ? 'allow' : 'ask';
}

/**
 * The permission port's note that the user approved this one call through
 * Michi's prompt (ApprovalCoordinator.accept): Michi's own tool, when the
 * call reaches its MCP dispatch from a guarded turn, does not ask a second
 * time (agents/taintedToolGate.ts, w3-fix D23).
 */
export function noteChatToolApproval(owner: RuntimeSessionOwner, toolName: string): void {
    const nodeId = permissionNodeId(owner);
    if (nodeId !== undefined) noteRuntimeToolApproval(nodeId, toolName);
}

export function grantChatPermission(owner: RuntimeSessionOwner, toolName: string, ownerUserId?: string | null): void {
    const nodeId = permissionNodeId(owner);
    if (nodeId !== undefined) permissionDeps()?.chatPermissions?.grant(nodeId, michiGrantKey(toolName), permissionOwnerUserId(owner, ownerUserId));
}

// Moved to the Codex adapter; re-exported for existing importers.
export { codexChatTurnPolicy } from 'michi-runtime/internal/adapters/codex/codexTurnPolicy';

export type PermissionDecision = "allow" | "ask" | "deny";

/**
 * PascalCase write and exec tool names (Claude reports them) and the
 * canonical tool whose grant key they share. Read-only names (Read, Glob,
 * Grep) are not here: their grants were always stored under the name itself.
 */
const GRANT_KEY_ALIASES = new Map([
    ['Bash', 'bash'],
    ['Edit', 'edit'],
    ['Write', 'write'],
    ['MultiEdit', 'edit'],
    ['NotebookEdit', 'edit'],
]);

/**
 * The key a chat always-allow grant is stored under, whichever runtime asks:
 * the name itself, or for the aliases above the canonical tool's, so one
 * grant answers both. Adapters read it through the permission port's
 * grantKey. Saved grants are looked up by this key: never change it.
 */
export function michiGrantKey(toolName: string): string {
    return GRANT_KEY_ALIASES.get(toolName) ?? toolName;
}
