/**
 * What every Michi tool does to the world (DESIGN-v2 §2.9): the one register
 * the agent's catalogs, the check-in allow-list and the taint rule (§2.8 T5)
 * read. A tool that is not classified here gets into no catalog: the
 * ratchet (backend/test/toolEffects.test.ts) fails on every registered name
 * without a class, and on a check-in catalog that holds anything but reads,
 * its three deep reads, Michi-internal writes, cards and nothing_to_do.
 *
 * - read: reads Michi's own data or the session's workspace, nothing leaves the machine;
 * - outside_read: reads a source outside Michi (the web, reviews.example.com, Outlook, pipelines);
 * - michi_write: changes Michi's own state (Pages, tasks, Today, goals, notes, turn metadata);
 * - indirect: makes another agent turn run later, with its own tools (a new conversation,
 *   a message into one, a scheduled job, a branch, an Agent Run);
 * - local_write: writes files on this machine (artifacts, Pi's write and edit);
 * - command: runs a shell command, judged by what the command does (agents/callConsequence.ts);
 * - egress: sends or opens something outside this machine (a page in the user's browser);
 * - channel: speaks to the user or ends the turn (a question, a card the user applies, the quiet end).
 *
 * Each tool also says how its call reads in a finished reply (MichiReplyRole): work, or a
 * call that only shows the user something or records something. The frontend's Work fold
 * ends at the last call that did work, from the list in shared/src/michiToolNames.ts that
 * the ratchet keeps equal to this register's.
 */

import type { MichiReplyRole } from 'michi-shared';
import { AGENT_RUN_TOOL_NAMES } from 'michi-runtime/internal/contract/tools';

export type MichiToolEffect = 'read' | 'outside_read' | 'michi_write' | 'indirect' | 'local_write' | 'command' | 'egress' | 'channel';

type Entry = [name: string, effect: MichiToolEffect, role: MichiReplyRole];

const of = (effect: MichiToolEffect, role: MichiReplyRole, names: readonly string[]): Entry[] => names.map((name) => [name, effect, role]);

const AGENT_RUN_ENTRIES: Record<typeof AGENT_RUN_TOOL_NAMES[number], [MichiToolEffect, MichiReplyRole]> = {
  external_list_tools: ['outside_read', 'work'],
  external_call_tool: ['egress', 'work'],
  list_agents: ['read', 'work'],
  spawn_agent: ['indirect', 'work'],
  check_agent: ['read', 'work'],
  wait_agent: ['read', 'work'],
  send_agent_input: ['indirect', 'work'],
  cancel_agent: ['michi_write', 'work'],
  watch_agent_runs: ['read', 'work'],
  update_agent_watch: ['michi_write', 'work'],
  propose_delegation_policy: ['channel', 'shows'],
};

/** Every Michi tool by its bare name: builtin, assistant, the agent's own, maintenance and Agent Run tools. */
const ENTRIES: readonly Entry[] = [
  // Conversations, panes, docs and the skill library; Kiro Crew's relay listing of Michi's tools.
  ...of('read', 'work', [
    'read_settings', 'michi_docs', 'michi_skills', 'list_workspaces', 'list_threads', 'search_messages', 'read_node', 'read_node_overview',
    'list_panes', 'inspect_pane', 'read_pane_output', 'wait_pane', 'read_conversation_updates', 'michi_list_tools',
  ]),
  // Showing the user a workspace image, rich blocks or the reply's steps.
  ...of('read', 'shows', ['show_image', 'show_blocks', 'steps']),
  // Pages, databases, tasks, Home and components; preview_page hands out a read-only loopback link.
  ...of('read', 'work', [
    'list_pages', 'read_page', 'preview_page', 'read_database', 'read_home', 'list_page_components', 'read_page_component', 'list_tasks',
  ]),
  ...of('michi_write', 'work', [
    'update_settings', 'update_workspace_instructions', 'update_user_instructions', 'edit_skill', 'edit_custom_agent', 'edit_bot', 'save_workflow', 'manage_threads', 'edit_page', 'create_page', 'create_database', 'configure_database', 'edit_database', 'edit_home',
    'save_page_component', 'configure_database_view', 'open_task_database', 'layout_rules',
    // A Bot's tasks (agents/botTools.ts). What a turn read goes with what it starts or says (work/wakes.ts).
    'open_task', 'say_to_task', 'ask_bot', 'stop_task', 'change_routine',
  ]),
  // Where a task stands: the page shows it, the reply does not.
  ...of('michi_write', 'records', ['task_steps', 'task_step', 'task_change', 'task_wait', 'task_finish', 'suggest_task']),
  // Scheduled jobs: each runs a prompt later on the user's runtime.
  ...of('read', 'work', ['list_scheduled_jobs']),
  ...of('indirect', 'work', ['create_scheduled_job', 'update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job', 'create_routine']),
  // New and continued conversations, branches.
  ...of('indirect', 'work', ['start_conversation', 'send_to_thread', 'spawn_branches', 'companion_session_send']),
  // Multi-model plans: the ready models are a read; a plan runs only from its card, which the user applies.
  ...of('read', 'work', ['list_ready_models']),
  ...of('channel', 'shows', ['propose_multi_model_plan', 'propose_workflow', 'run_workflow']),
  // Script workflows (Settings › Experimental › Workflows): the template library is a read.
  ...of('read', 'work', ['list_workflows']),
  // The agent's own tools (services/companion/tools.ts).
  ...of('read', 'work', ['companion_items', 'companion_item', 'companion_read']),
  ...of('outside_read', 'work', ['companion_check_now']),
  ...of('michi_write', 'work', [
    'companion_triage_item', 'companion_update_item', 'companion_save_notes', 'companion_goal_progress', 'companion_edit_goal', 'companion_edit_watch',
    'companion_set_name', 'companion_set_notifications',
  ]),
  ...of('channel', 'shows', ['companion_propose', 'companion_headline', 'nothing_to_do', 'ask_user', 'submit_agent_result', 'submit_result']),
  // A Bot's question; it does not wait (agents/botTools.ts).
  ...of('channel', 'shows', ['task_ask']),
  // A message to the user from a turn their view folds (agents/showToUser.ts).
  ...of('channel', 'shows', ['show_to_user']),
  // Michi Memory: the user's own memories.
  ...of('read', 'work', ['memory_search']),
  ...of('michi_write', 'records', ['memory_save', 'memory_update', 'memory_delete']),
  // Turn metadata.
  ...of('michi_write', 'records', [
    'set_follow_ups', 'set_branch_overview', 'set_title', 'validate_follow_ups', 'validate_turn_metadata',
    'report_conversation_no_change',
  ]),
  // Michi's web tools.
  ...of('outside_read', 'work', ['web_search', 'fetch_content']),
  // Artifacts are files; open_url opens a page in the user's browser. Removing an artifact keeps its file.
  ...of('read', 'work', ['list_artifacts', 'search_artifacts']),
  ...of('michi_write', 'work', ['delete_artifact']),
  ...of('local_write', 'work', ['save_artifact', 'update_artifact', 'edit_place']),
  ...of('egress', 'work', ['open_url']),
  // Pi's native tools.
  ...of('read', 'work', ['read', 'ls', 'grep', 'find']),
  ...of('local_write', 'work', ['write', 'edit']),
  ...of('command', 'work', ['bash']),
  // Background Pages maintenance.
  ...of('read', 'work', [
    'maintenance_read_source', 'maintenance_list_resources', 'maintenance_read_page', 'maintenance_read_database',
    'maintenance_list_tasks', 'maintenance_read_workspace_home', 'maintenance_list_tools', 'maintenance_preview_page',
  ]),
  ...of('michi_write', 'work', ['maintenance_route_source', 'maintenance_write_page', 'maintenance_write_database', 'maintenance_no_change', 'maintenance_move_blocks']),
  ...of('indirect', 'work', ['maintenance_call_tool']),
  // Agent Runs.
  ...Object.entries(AGENT_RUN_ENTRIES).map(([name, [effect, role]]): Entry => [name, effect, role]),
];

/** What each Michi tool does to the world. */
export const MICHI_TOOL_EFFECTS: Readonly<Record<string, MichiToolEffect>> = Object.freeze(Object.fromEntries(ENTRIES.map(([name, effect]) => [name, effect])));

/**
 * How each Michi tool's call reads in a finished reply. The frontend reads shared's MICHI_NOT_WORK_TOOL_ROLES; a test holds the two equal.
 * @testonly
 */
export const MICHI_TOOL_REPLY_ROLES: Readonly<Record<string, MichiReplyRole>> = Object.freeze(Object.fromEntries(ENTRIES.map(([name, , role]) => [name, role])));

/** A tool's class, or null for a name this register does not know (it reaches no catalog). */
export function michiToolEffect(name: string): MichiToolEffect | null {
  return Object.prototype.hasOwnProperty.call(MICHI_TOOL_EFFECTS, name) ? MICHI_TOOL_EFFECTS[name] : null;
}

/**
 * A Michi tool by its runtime name: Pi's bare one, Claude's and Codex's
 * `mcp____michi_internal____`, Kiro's `@michi/`; null for anything not in the
 * register, prefixed or not.
 */
export function michiBareToolName(runtimeName: string): string | null {
  const prefix = ['mcp____michi_internal____', '@michi/', 'mcp_michi_'].find((candidate) => runtimeName.startsWith(candidate));
  const bare = prefix ? runtimeName.slice(prefix.length) : runtimeName;
  return bare && michiToolEffect(bare) ? bare : null;
}
