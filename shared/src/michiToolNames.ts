/**
 * Which tool a tool call's title names, and whether it is one of Michi's own.
 * Runtimes spell a Michi tool differently: `mcp____michi_internal____x`
 * (Claude), `@michi/x` and "Running: @michi/x" (Kiro), `mcp__michi-tools__x`,
 * `michi_internal____x` (Codex) or the bare name (Pi, and Codex's host calls).
 */

/** The name Claude's and Codex's configs register Michi's MCP server under (a frozen external name). */
export const MICHI_MCP_SERVER = '__michi_internal__';

/** The MCP server names Michi's own tools arrive under. */
export const MICHI_MCP_SERVER_NAMES: ReadonlySet<string> = new Set([MICHI_MCP_SERVER, 'michi', 'michi-tools', 'michi_internal']);

/** Michi's turn-metadata tools: plumbing whose effects show, never the calls. */
export const TURN_METADATA_TOOL_NAMES: ReadonlySet<string> = new Set([
  'set_branch_overview', 'set_follow_ups',
]);

/** Metadata tools Michi no longer has; only old history holds their calls. */
export const LEGACY_METADATA_TOOL_NAMES: ReadonlySet<string> = new Set(['set_title', 'validate_follow_ups', 'validate_turn_metadata']);

/** Kiro reports a call as "Running: @michi/x" and keeps that label once it settles. */
const STATE_LABEL = /^(?:Running|Completed|Failed|Interrupted): /i;
/** `server____x`, `server__x`, `server::x`, `server.x`, `server:x` or `server/x`. */
const SEPARATED = /^([^\s]+?)(?:_{2,}|::|[/.:])([A-Za-z][\w-]*)$/;

function isMichiMcpServer(server: string): boolean {
  const name = server.toLowerCase();
  return MICHI_MCP_SERVER_NAMES.has(name) || MICHI_MCP_SERVER_NAMES.has(name.replace(/^_+|_+$/g, ''));
}

/** The server a title names, if any, and the tool name. */
export function parseToolTitle(title: string): { server?: string; name: string } {
  const t = title.trim().replace(STATE_LABEL, '');
  if (t.startsWith('mcp__')) {
    const rest = t.slice('mcp__'.length);
    for (const server of MICHI_MCP_SERVER_NAMES) {
      if (rest.startsWith(`${server}__`) && rest.length > server.length + 2) return { server, name: rest.slice(server.length + 2) };
    }
    const cut = rest.indexOf('__');
    return cut > 0 && cut + 2 < rest.length ? { server: rest.slice(0, cut), name: rest.slice(cut + 2) } : { name: t };
  }
  const kiro = /^@([^/\s]+)\/(.+)$/.exec(t);
  if (kiro) return { server: kiro[1], name: kiro[2] };
  const separated = SEPARATED.exec(t);
  return separated ? { server: separated[1], name: separated[2] } : { name: t };
}

/** The tool's name when the title names no server or one of Michi's; undefined for any other server's tool. */
export function michiBareToolName(title: string): string | undefined {
  const { server, name } = parseToolTitle(title);
  return server === undefined || isMichiMcpServer(server) ? name : undefined;
}

/** Whether the title names a Michi turn-metadata call, current or legacy. */
export function isTurnMetadataToolTitle(title: string): boolean {
  const name = michiBareToolName(title)?.toLowerCase();
  return name !== undefined && (TURN_METADATA_TOOL_NAMES.has(name) || LEGACY_METADATA_TOOL_NAMES.has(name));
}

/**
 * How a call to one of Michi's tools reads in a finished reply: work the
 * reply did, or a call that only shows the user something (a card, an image,
 * a question, a message, the turn's end) or records something (memory, turn
 * metadata). The Work fold ends at the last call that did work
 * (frontend workFold.ts), so an answer written before a shows or records call
 * stays outside it. The tool register (backend/src/assistant/toolEffects.ts)
 * gives every tool its role; its ratchet keeps this list equal to it.
 */
export type MichiReplyRole = 'work' | 'shows' | 'records';

/** Michi's tools whose calls do no work in a reply, with their role. */
export const MICHI_NOT_WORK_TOOL_ROLES: Readonly<Record<string, Exclude<MichiReplyRole, 'work'>>> = Object.freeze({
  show_image: 'shows', show_blocks: 'shows', steps: 'shows', ask_user: 'shows', show_to_user: 'shows',
  propose_multi_model_plan: 'shows', propose_workflow: 'shows', run_workflow: 'shows', propose_delegation_policy: 'shows',
  companion_propose: 'shows', companion_headline: 'shows', nothing_to_do: 'shows', submit_agent_result: 'shows', submit_result: 'shows',
  task_ask: 'shows',
  task_steps: 'records', task_step: 'records', task_change: 'records', task_wait: 'records', task_finish: 'records', suggest_task: 'records',
  memory_save: 'records', memory_update: 'records', memory_delete: 'records',
  set_follow_ups: 'records', set_branch_overview: 'records', set_title: 'records', validate_follow_ups: 'records',
  validate_turn_metadata: 'records', report_conversation_no_change: 'records',
});

/** Whether the title names one of Michi's tools whose call does no work in a reply. */
export function isMichiNotWorkToolTitle(title: string): boolean {
  const name = michiBareToolName(title)?.toLowerCase();
  return name !== undefined && Object.prototype.hasOwnProperty.call(MICHI_NOT_WORK_TOOL_ROLES, name);
}
