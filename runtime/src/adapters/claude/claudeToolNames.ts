// Claude Code's tool names as the canonical tool names of tool profiles and
// the Agent Run permission broker. Chat grant keys are the host's
// (permissions.grantKey).

import { MICHI_MCP_TOOL_PREFIX } from './claudeMcpConfig';

export { MICHI_MCP_TOOL_PREFIX };

/** PascalCase write and execution tools. */
const WRITE_EXEC_ALIASES = new Map([
  ['Bash', 'bash'],
  ['Edit', 'edit'],
  ['Write', 'write'],
  ['MultiEdit', 'edit'],
  ['NotebookEdit', 'edit'],
]);

/**
 * Read-only tools. Unlike the write and exec tools, a chat grant for one of
 * them is stored under the SDK name (see the host's grant key).
 */
const READ_ALIASES = new Map([
  ['Read', 'read'],
  ['Glob', 'find'],
  ['Grep', 'grep'],
]);

/** The canonical name of a Claude tool: Michi's MCP prefix removed, SDK built-ins mapped onto Michi's names. */
export function canonicalClaudeToolName(toolName: string): string {
  const bare = toolName.startsWith(MICHI_MCP_TOOL_PREFIX) ? toolName.slice(MICHI_MCP_TOOL_PREFIX.length) : toolName;
  return READ_ALIASES.get(bare) ?? WRITE_EXEC_ALIASES.get(bare) ?? bare;
}

/**
 * The SDK built-in tools each Michi tool name admits in a Claude Agent Run (the allowlist's `tools`, and
 * the PreToolUse check). Kept apart from canonicalClaudeToolName: WebSearch and WebFetch keep their SDK
 * names as grant keys and approval details, and must not read as Michi's own guarded fetch_content.
 */
export const CLAUDE_SDK_TOOL_NAMES: ReadonlyMap<string, readonly string[]> = new Map([
  ['read', ['Read']],
  ['find', ['Glob']],
  ['grep', ['Grep']],
  ['bash', ['Bash']],
  ['write', ['Write']],
  ['edit', ['Edit', 'MultiEdit', 'NotebookEdit']],
  ['web_search', ['WebSearch']],
  ['fetch_content', ['WebFetch']],
]);
