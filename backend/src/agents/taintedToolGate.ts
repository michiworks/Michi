/**
 * Michi's own tools hold the consequence rule themselves (D19, Q26; w3-fix
 * D23; narrowed 2026-11-13, and to chats in Ask 2026-12-23): a call of a Michi tool that makes other work run
 * where Michi's work would not travel with it (`indirect` but for
 * MARK_CARRYING, assistant/toolEffects.ts), from a turn Michi drove
 * (services/turnGuard.ts), runs only with the user's approval for that call,
 * whatever runtime brought it. One that leaves the machine (`egress`:
 * open_url) is not a dangerous kind there and runs in ordinary chats. Bot
 * nodes ask for every classified egress. A check-in's own turn refuses both.
 *
 * The runtime gate asks for such a call on Pi (in process, with no MCP
 * dispatch: permissionPolicy.forcedChatDecision asks by the same rule,
 * startsUncarriedWork) and on Claude (Michi's PreToolUse hook, D4), and
 * on Kiro when kiro-cli sends session/request_permission. It does not on
 * Codex (MCP calls never reach Michi's approval) or on Kiro when the user's
 * agent pre-allows `@michi` tools. So the MCP dispatch (services/mcpServer.ts
 * michiToolCatalog) checks every call: one Michi's runtime gate approved
 * (the permission port's `approved` note, recorded here per chat and running
 * turn) runs; any other asks through the slot's ask_user channel, or is
 * refused when there is none. Tools that ask the user for every effect
 * themselves (SELF_ASKING) are left to their own question.
 *
 * Before that, a read-only workflow step (plan v2, services/turnGuard.ts
 * workflowStep) is refused every Michi tool that writes, starts other work
 * or leaves the machine, send_to_thread included (workflowLaneRefusal), by
 * the rule permissionPolicy.workflowLaneDecision applies where the runtime
 * gate sees the call (readOnlyLaneMichiRule); so is a read-only Agent Run
 * (readOnlyRunRefusal).
 */

import { WORK_TOOL, type FormFieldValue, type UserInputApproval } from 'michi-shared';
import { isRunExternalTool } from 'michi-runtime/internal/contract/tools';
import type { RuntimeSessionOwner } from './types';
import { readOnlyRunOwner } from './ownerMapping';
import { hasRunInteractionId } from './runs/addressedPermissionReply';
import { activeTurnTrust } from '../services/turnTrust';
import { guardForApprovals, isGuarded, turnGuard } from '../services/turnGuard';
import { michiBareToolName, michiToolEffect, type MichiToolEffect } from '../assistant/toolEffects';
import { log } from '../services/logger';
import { approvalMark } from './singleUseApproval';
import { runningTurnAgentRuns, SCHEDULED_SUBAGENT_ASK_REASON } from '../services/scheduledJobs/agentRuns';
import { callConsequence } from './callConsequence';
import { getNode } from '../services/dbRepository';
import { isBotNode } from '../services/bots/nodeRows';

/**
 * Michi tools that ask the user themselves where they must: a start outside a
 * turn the user sent (in the user's own turn it starts without a card,
 * services/metaAgent/startConversation.ts), every scheduled-job change but a
 * pause (a create in a turn that read outside content too, whatever the
 * user's setting, Q6: agents/scheduledJobTools.ts), and a follow-up
 * (companion_session_send).
 */
const SELF_ASKING: ReadonlySet<string> = new Set([
  'start_conversation', 'create_scheduled_job', 'update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job',
  'companion_session_send',
]);

/**
 * Michi tools whose work carries the turn's outside content with it, so the
 * turn they start holds it and its own rules apply (D19): a thread message
 * (threadMessageWakes.ts) and a conversation the agent starts
 * (startConversation.ts). They run as any local change does.
 */
const MARK_CARRYING: ReadonlySet<string> = new Set(['send_to_thread', 'start_conversation']);

/** Why such a call asks, in the question the user sees. */
export const TAINTED_TOOL_ASK_REASON = 'This starts other work that would not count as Michi\'s, and Michi is doing this work for you, so Michi asks before this runs.';

const RUN_LABEL = 'Run it';
const DECLINE_LABEL = "Don't run it";
const PREVIEW_CHARS = 600;
/** Chats whose running turn holds approvals the runtime gate gave; the oldest is dropped past this. */
const MAX_NODES = 256;

/** Per chat: the running turn, and how many calls of each gated tool the runtime gate approved in it and the dispatch has not run yet. */
const runtimeApprovals = new Map<string, { turnId: string; counts: Map<string, number> }>();

/** The bare name of a Michi tool this gate covers, under any runtime's name for it; null for anything else. */
function gatedName(toolName: string): string | null {
  const bare = typeof toolName === 'string' ? michiBareToolName(toolName) : null;
  if (!bare || SELF_ASKING.has(bare)) return null;
  const effect = michiToolEffect(bare);
  return bare === WORK_TOOL.edit || effect === 'egress' || (effect === 'indirect' && !MARK_CARRYING.has(bare)) ? bare : null;
}

/**
 * Whether a call of this tool starts other work that would not carry the
 * turn's mark, so a turn Michi drove asks for it: here at the MCP dispatch,
 * and in permissionPolicy.forcedChatDecision for Pi, which runs Michi's
 * tools in process.
 */
export function startsUncarriedWork(toolName: string): boolean {
  const bare = gatedName(toolName);
  return bare !== null && michiToolEffect(bare) === 'indirect';
}

/** Whether the dispatch checks calls of this tool (the gate below applies to it). */
export function taintGatedMichiTool(toolName: string): boolean {
  return gatedName(toolName) !== null;
}

function runningTurnId(nodeId: string): string | null {
  try {
    return activeTurnTrust(nodeId)?.turnId ?? null;
  } catch {
    return null;
  }
}

/**
 * The permission port's note (agents/chatApprovalState.ts): the user
 * approved one call of `toolName` in this chat's running turn through
 * Michi's approval prompt. Kept for that turn only; never throws.
 */
export function noteRuntimeToolApproval(nodeId: string, toolName: string): void {
  try {
    const bare = gatedName(toolName);
    if (!bare || typeof nodeId !== 'string' || !nodeId) return;
    const turnId = runningTurnId(nodeId);
    if (!turnId) return;
    let entry = runtimeApprovals.get(nodeId);
    if (!entry || entry.turnId !== turnId) entry = { turnId, counts: new Map() };
    runtimeApprovals.delete(nodeId);
    runtimeApprovals.set(nodeId, entry);
    entry.counts.set(bare, (entry.counts.get(bare) ?? 0) + 1);
    while (runtimeApprovals.size > MAX_NODES) runtimeApprovals.delete(runtimeApprovals.keys().next().value!);
  } catch (err) {
    log.warn('chat', 'runtime tool approval not noted; the tool asks again', { nodeId, toolName, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Takes one approval the runtime gate gave this chat's running turn for `bare`; false when there is none. */
function takeRuntimeToolApproval(nodeId: string, bare: string): boolean {
  const entry = runtimeApprovals.get(nodeId);
  if (!entry) return false;
  if (entry.turnId !== runningTurnId(nodeId)) {
    runtimeApprovals.delete(nodeId);
    return false;
  }
  const count = entry.counts.get(bare) ?? 0;
  if (count <= 0) return false;
  if (count === 1) entry.counts.delete(bare);
  else entry.counts.set(bare, count - 1);
  return true;
}

/** What a read-only workflow step may not run: Michi's writes, other work it would start, its cards and what leaves the machine. */
const LANE_REFUSED_EFFECTS: ReadonlySet<MichiToolEffect> = new Set(['michi_write', 'local_write', 'indirect', 'channel', 'egress']);
/** Its question card, title and follow-ups, which touch only its own branch, an Agent Run's Result Bundle, and a workflow step's result. */
const LANE_OWN_TOOLS: ReadonlySet<string> = new Set(['ask_user', 'set_title', 'set_follow_ups', 'submit_agent_result', 'submit_result']);

/**
 * A read-only Agent Run's artifact tools, which its ArtifactWrite policy
 * decides instead (runtimeRunExecutor): they write Michi's artifact files
 * (.contexts), not the task's files.
 */
export const RUN_ARTIFACT_TOOLS: ReadonlySet<string> = new Set(['save_artifact', 'update_artifact']);

/** Why a read-only workflow step's call does not run. */
export const READ_ONLY_STEP_REFUSAL = 'This workflow step is read-only, so Michi does not run this.';
/** Why a read-only Agent Run's call does not run. */
export const READ_ONLY_RUN_REFUSAL = 'This Agent Run is read-only, so Michi does not run this.';

/**
 * The rule of work that may only read (a read-only workflow step, a
 * read-only Agent Run) for a Michi tool, under any runtime's name for it,
 * the same at Michi's policy and at its MCP dispatch: `run` its own tools
 * (LANE_OWN_TOOLS), and what reaches outside (outside_read: web_search,
 * fetch_content) when `outsideReads`; `refuse` what writes, starts other
 * work, speaks for the step or leaves the machine, and what reaches outside
 * otherwise (a step in Ask, which Codex would run unasked); null for
 * Michi's reads and every other tool, judged by what the call does.
 */
export function readOnlyLaneMichiRule(toolName: string, outsideReads: boolean): 'run' | 'refuse' | null {
  const bare = typeof toolName === 'string' ? michiBareToolName(toolName) : null;
  const effect = bare ? michiToolEffect(bare) : null;
  if (!bare || !effect) return null;
  if (LANE_OWN_TOOLS.has(bare)) return 'run';
  if (effect === 'outside_read') return outsideReads ? 'run' : 'refuse';
  return LANE_REFUSED_EFFECTS.has(effect) ? 'refuse' : null;
}

/** Whether some work that may only read may not run this Michi tool (without outside reads, which refuses the most). */
export function laneRefusedMichiTool(toolName: string): boolean {
  return readOnlyLaneMichiRule(toolName, false) === 'refuse';
}

/**
 * Why this Michi tool call does not run, or null: the chat's running turn is
 * a read-only workflow step whose rule refuses the tool
 * (readOnlyLaneMichiRule), whatever gate the runtime has: Codex's MCP calls,
 * and Kiro tools the user's agent pre-allows, reach no other.
 */
export function workflowLaneRefusal(nodeId: string | null | undefined, toolName: string): string | null {
  if (!laneRefusedMichiTool(toolName) || typeof nodeId !== 'string' || !nodeId) return null;
  const step = turnGuard(nodeId).workflowStep;
  return step?.access === 'read-only' && readOnlyLaneMichiRule(toolName, step.autonomy !== 'ask') === 'refuse' ? READ_ONLY_STEP_REFUSAL : null;
}

/**
 * Why this Michi tool call of an Agent Run does not run, or null: the Run is
 * read-only (runtimeRunExecutor marks its owner) and the rule above refuses
 * the tool; it may read outside (web_search, fetch_content) and keep its
 * artifacts (RUN_ARTIFACT_TOOLS). Codex's MCP calls reach no other gate.
 * Its external tools (external_list_tools, external_call_tool) are left to
 * the Run broker their handler asks (invokeRunExternalTool), which judges
 * the named tool: a read-only one runs, any other is refused.
 */
export function readOnlyRunRefusal(owner: RuntimeSessionOwner | null | undefined, toolName: string): string | null {
  const bare = michiBareToolName(toolName) ?? '';
  if (!readOnlyRunOwner(owner) || RUN_ARTIFACT_TOOLS.has(bare) || isRunExternalTool(bare)) return null;
  return readOnlyLaneMichiRule(toolName, true) === 'refuse' ? READ_ONLY_RUN_REFUSAL : null;
}

/** Michi's tools that start subagents (Agent Runs, branch chats). */
const SUBAGENT_START_TOOLS: ReadonlySet<string> = new Set(['spawn_agent', 'spawn_branches']);

export type TaintedToolGate = { kind: 'run' } | { kind: 'ask'; reason: string } | { kind: 'refuse'; reason: string };

/** Why a check-in's own turn never runs such a call: nobody is there to approve it. */
export const BACKGROUND_TOOL_REFUSAL = 'A check-in runs with nobody to ask, so Michi does not run this.';

const RUN: TaintedToolGate = Object.freeze({ kind: 'run' });

/**
 * Whether a Michi tool call from this chat may run as it is, or must ask the
 * user first: it asks when the tool is gated (taintGatedMichiTool), the
 * chat's running turn is guarded (guardForApprovals: a turn Michi drove is
 * not in Trust or YOLO), and Michi's runtime gate did
 * not already approve this call (one approval answers one call). A guard
 * that cannot be read counts as one (turnGuard fails closed).
 */
export function taintedMichiToolGate(nodeId: string | null | undefined, toolName: string, input?: unknown, botNode?: boolean): TaintedToolGate {
  const bot = botNode ?? !!(nodeId && isBotNode(nodeId));
  if (bot && nodeId && michiBareToolName(toolName) === WORK_TOOL.edit) {
    const mode = getNode(nodeId)?.permission_mode;
    if (mode === 'trust' || mode === 'yolo' || takeRuntimeToolApproval(nodeId, WORK_TOOL.edit)) return RUN;
    // Codex MCP calls and pre-approved Kiro tools otherwise never reach a file-write prompt.
    return { kind: 'ask', reason: 'This changes the file of a page comment.' };
  }
  if (bot && callConsequence({ toolName, input, hostTool: true }).consequence === 'egress') {
    // This must precede mode, session grants, and the ordinary guarded-turn
    // exception for egress. The host dispatch also runs on Codex, where no
    // runtime gate asked first; where one did, that one approval answers.
    const egress = gatedName(toolName);
    if (egress && nodeId && takeRuntimeToolApproval(nodeId, egress)) return RUN;
    return { kind: 'ask', reason: 'Bot outbound actions require your approval.' };
  }
  const bare = gatedName(toolName);
  if (!bare || typeof nodeId !== 'string' || !nodeId) return RUN;
  // A scheduled job's turn that asks before each subagent (services/scheduledJobs/agentRuns.ts):
  // asked here too, for runtimes whose Michi calls reach no other gate (Codex).
  if (SUBAGENT_START_TOOLS.has(bare) && runningTurnAgentRuns(nodeId)?.decision === 'ask') {
    return takeRuntimeToolApproval(nodeId, bare) ? RUN : { kind: 'ask', reason: SCHEDULED_SUBAGENT_ASK_REASON };
  }
  const guard = guardForApprovals(nodeId, turnGuard(nodeId));
  if (!isGuarded(guard)) return RUN;
  if (guard.background) return { kind: 'refuse', reason: BACKGROUND_TOOL_REFUSAL };
  if (bare === 'send_agent_input' && hasRunInteractionId(input)) return { kind: 'refuse', reason: 'A Run tool permission cannot be answered by another agent.' };
  // A workflow step asks by its lane's autonomy (permissionPolicy.workflowStepCallDecision): only in Ask.
  if (!startsUncarriedWork(bare) || (guard.workflowStep && guard.workflowStep.autonomy !== 'ask')) return RUN;
  if (takeRuntimeToolApproval(nodeId, bare)) return RUN;
  return { kind: 'ask', reason: TAINTED_TOOL_ASK_REASON };
}

type AskUser = (questions: Array<{
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect: boolean;
  approval?: UserInputApproval;
}>) => Promise<Record<string, FormFieldValue> | null>;

type ToolTextResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

function preview(args: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(args ?? {}, null, 1) ?? '{}';
  } catch {
    text = String(args);
  }
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

/**
 * Asks the user, through the slot's ask_user channel, whether this one call
 * may run; null when it may (the exact "Run it" answer), otherwise the
 * tool's answer to the agent: declined (with what the user typed), or
 * refused when there is no channel to ask through.
 */
export async function askBeforeTaintedTool(askUser: AskUser | undefined, toolName: string, args: unknown, reason: string,
  cwd?: string): Promise<ToolTextResult | null> {
  if (!askUser) {
    return {
      content: [{ type: 'text', text: `NEEDS_USER_APPROVAL: in this conversation ${toolName} runs only with the user's approval, `
        + `and Michi cannot ask for it from here; it did not run. Do not retry. Ask the user in chat: say what you wanted it to do and why, and let them decide.` }],
      isError: true,
    };
  }
  const question = `Run ${toolName}?\n${reason}\n\n${preview(args)}`;
  const answers = await askUser([{
    question,
    header: 'Run tool',
    options: [
      { label: RUN_LABEL, description: 'Run this one call.' },
      { label: DECLINE_LABEL, description: 'Nothing runs; the agent is told you declined.' },
    ],
    multiSelect: false,
    approval: approvalMark(RUN_LABEL, DECLINE_LABEL, { verb: 'Run', subject: toolName, body: { text: preview(args), code: true }, note: reason,
      call: { toolName, input: args, ...(cwd ? { cwd } : {}) } }),
  }]);
  // A choice question: the answer is text.
  const given = answers ? answers[question] ?? Object.values(answers)[0] : null;
  const answer = answers ? (typeof given === 'string' ? given.trim() : '') : null;
  if (answer === RUN_LABEL) return null;
  const note = answer && answer !== DECLINE_LABEL ? answer.slice(0, 500) : null;
  return {
    content: [{ type: 'text', text: JSON.stringify({
      status: 'declined',
      tool: toolName,
      ...(note ? { userNote: note } : {}),
      next: answer === null
        ? 'The user did not answer; nothing ran. Do not retry unless the user asks.'
        : 'The user declined; nothing ran. Do not retry unless the user asks.',
    }) }],
  };
}

/**
 * Forgets every approval the runtime gate noted.
 * @testonly
 */
export function __resetRuntimeToolApprovals(): void {
  runtimeApprovals.clear();
}
