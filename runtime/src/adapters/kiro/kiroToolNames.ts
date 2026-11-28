// Kiro's permission tool names: where an ACP request names its tool, and
// Michi's canonical name for it.

/** How an agent names a tool call itself (AcpAgentFlavor.tools.name); undefined: it does not. */
export type KiroToolNameResolver = (toolCall: Record<string, any> | undefined) => string | undefined;

/** ACP titles can be prose. Only the agent's own name for the call, explicit
 * provider metadata, a tool of Michi's MCP server (hostToolRequestName) or
 * known exact built-in identifiers can become a reusable tool grant.
 * `calledAs`, the name the call's tool_call update gave it (see
 * KiroToolCallNames), is read for Michi's tools only: built-in requests keep
 * the names saved grants were made under. Every Michi tool reaches the
 * host's policy by name this way, not only a few listed as built-ins, so
 * one the host gates itself gets no second ACP prompt. */
export function acpPermissionToolName(toolCall: any, meta?: any, resolveName?: KiroToolNameResolver, calledAs?: string): string | undefined {
    return agentToolName(toolCall, resolveName) ?? providerToolName(toolCall, meta)
        ?? hostToolRequestName(toolCall, meta, calledAs) ?? builtinTitle(toolCall);
}

function agentToolName(toolCall: any, resolveName?: KiroToolNameResolver): string | undefined {
    const name = resolveName?.(toolCall);
    return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

function providerToolName(toolCall: any, meta?: any): string | undefined {
    const name = meta?.toolName ?? toolCall?._meta?.toolName;
    return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

function builtinTitle(toolCall: any): string | undefined {
    const title = toolCall?.title;
    return typeof title === 'string' && ACP_BUILTIN_TOOL_NAMES.has(title) ? title : undefined;
}

/** Kiro v3's tool identifier, set by kiro-cli rather than by the model. */
function kiroToolId(meta?: any): string | undefined {
    const toolId = meta?.kiro?.toolId;
    return typeof toolId === 'string' && toolId.trim() ? toolId.trim() : undefined;
}

const ACP_BUILTIN_TOOL_NAMES = new Set([
    'read', 'write', 'edit', 'bash', 'Bash', 'Read', 'Write', 'Edit',
    'fs_read', 'fs_write', 'execute_bash', 'use_aws',
]);

/**
 * Kiro's built-in tools under Michi's names. run_command is v3's shell tool
 * (its consent capability is "shell"); shell, read and write are v2's
 * built-ins as its tool_call updates name them. The PascalCase names include
 * the aliases RuntimeRunExecutor applied itself before adapters sent
 * canonical names, and Read, which it never mapped. The snake_case file and
 * search tools are Antigravity's (agy 1.4.12), whose run_command is its
 * shell tool too; list_directory and file_search are Kiro v3's tool ids for
 * listing a folder and finding a file by name (kiro-cli 3.5, 3.6). use_aws
 * and every other name stay as they are.
 */
const CANONICAL_NAMES = new Map([
    ['fs_read', 'read'],
    ['fs_write', 'write'],
    ['execute_bash', 'bash'],
    ['run_command', 'bash'],
    ['shell', 'bash'],
    ['read', 'read'],
    ['write', 'write'],
    ['Read', 'read'],
    ['Bash', 'bash'],
    ['Edit', 'edit'],
    ['MultiEdit', 'edit'],
    ['NotebookEdit', 'edit'],
    ['Write', 'write'],
    ['write_file', 'write'],
    ['replace_file_content', 'edit'],
    ['multi_replace_file_content', 'edit'],
    ['read_file', 'read'],
    ['view_file', 'read'],
    ['list_dir', 'ls'],
    ['find_by_name', 'find'],
    ['grep_search', 'grep'],
    ['list_directory', 'ls'],
    ['file_search', 'glob'],
]);

/**
 * The name the Agent Run permission broker receives. Chat grants keep the
 * name Kiro sent (acpPermissionToolName), so grants users already saved
 * still match.
 */
export function canonicalKiroToolName(toolName: string): string {
    return CANONICAL_NAMES.get(toolName) ?? toolName;
}

/**
 * The name the Agent Run permission broker receives: canonical, or
 * "unknown" when the request names no tool (never its prose title). The
 * sources in order: the agent's own name for the call (resolveName),
 * explicit provider metadata, Kiro v3's `_meta.kiro.toolId`, the name the
 * call's tool_call update gave it (`calledAs`, see KiroToolCallNames) when
 * that is a Kiro built-in, then a title that is exactly a built-in name.
 * Tool ids and update names come before the title because a shell request
 * is titled with its command (v3) or a description (v2), which may itself be
 * a built-in name such as `write`. Any other update name falls back to the
 * title, as before: a built-in name, else a Michi tool as a chat request
 * names it (hostToolRequestName).
 */
export function kiroBrokerToolName(toolCall: any, meta?: any, calledAs?: string, resolveName?: KiroToolNameResolver): string {
    const name = agentToolName(toolCall, resolveName) ?? providerToolName(toolCall, meta) ?? kiroToolId(meta)
        ?? kiroBuiltinName(calledAs) ?? builtinTitle(toolCall) ?? hostToolRequestName(toolCall, meta, calledAs);
    if (!name) return 'unknown';
    // Michi's own tools by their own names, as the other runtimes send them; grant keys keep `@michi/`.
    // A v3 tool id (`mcp_michi_<tool>`) names one only as hostToolRequestName reads it.
    const host = hostTool(name) ?? (name === kiroToolId(meta) ? hostTool(hostToolRequestName(toolCall, meta, calledAs)) : undefined);
    // A Run's broker can admit a one-time reply only when this is the tool registered by Michi.
    if (host === 'send_agent_input') {
        const identity = kiroMcpIdentity(meta) ?? kiroMcpIdentity(toolCall?._meta);
        return identity?.server === HOST_MCP_SERVER && identity.tool === host ? '@michi/send_agent_input' : host;
    }
    return host ?? canonicalKiroToolName(name);
}

function kiroBuiltinName(name: string | undefined): string | undefined {
    return name !== undefined && CANONICAL_NAMES.has(name) ? name : undefined;
}

/** An MCP tool's name split into its server and its name there. */
export interface AcpMcpToolName { server: string; tool: string }

/** The MCP server Michi registers with an ACP agent (kiroProtocol michiMcpServer). */
const HOST_MCP_SERVER = 'michi';

/** Kiro names a tool of MCP server `s` `@s/<tool>` (v3 tool ids: `s::<tool>`). */
function kiroMcpToolName(name: string): AcpMcpToolName | undefined {
    const match = /^@([^/\s]+)\/(.+)$/.exec(name) ?? /^([^:\s]+)::(.+)$/.exec(name);
    return match ? { server: match[1], tool: match[2] } : undefined;
}

/** An MCP tool name, not prose. */
const HOST_TOOL = /^[A-Za-z_][\w-]*$/;

/** The tool a Kiro MCP name of a Michi tool names (kiroMcpToolName: `@michi/<tool>`, `michi::<tool>`). */
function hostTool(name: string | undefined): string | undefined {
    const mcp = name === undefined ? undefined : kiroMcpToolName(name);
    return mcp?.server === HOST_MCP_SERVER && HOST_TOOL.test(mcp.tool) ? mcp.tool : undefined;
}

/** The tool of a title that is exactly `@michi/<tool>`, as kiro-cli titles a call of Michi's MCP server. */
function hostToolOfTitle(toolCall: any): string | undefined {
    const title = toolCall?.title;
    return typeof title === 'string' && title.startsWith(`@${HOST_MCP_SERVER}/`) ? hostTool(title) : undefined;
}

/** Kiro's name for a Michi tool, which chat grants and the host's policy read. */
function hostToolName(tool: string | undefined): string | undefined {
    return tool === undefined ? undefined : `@${HOST_MCP_SERVER}/${tool}`;
}

/**
 * kiro-cli's identity of the MCP tool a permission request runs: v3's
 * `_meta.kiro.mcpTool.identity`, v2's `_meta.mcpToolIdentity` (kiro-cli
 * 3.1.0). kiro-cli writes it, not the model.
 */
function kiroMcpIdentity(meta: any): AcpMcpToolName | undefined {
    const identity = meta?.kiro?.mcpTool?.identity ?? meta?.mcpToolIdentity;
    const server = identity?.serverName;
    const tool = identity?.toolName;
    return typeof server === 'string' && server && typeof tool === 'string' && tool ? { server, tool } : undefined;
}

/**
 * The tool of Michi's MCP server a permission request runs, by Kiro's name
 * for it (`@michi/<tool>`). kiro-cli 3.1.0 names an MCP call in its identity
 * (kiroMcpIdentity), which settles it: v3 titles the request
 * `@michi/<tool>` with tool id `mcp_michi_<tool>`, v2 titles it
 * `Running: @michi/<tool>`. Without that identity, kiro-cli's other name
 * for the call (v3's tool id, on the request or on its toolCall, the call's
 * tool_call update: `calledAs`) must name the same Michi tool as a title
 * that is exactly `@michi/<tool>`, or name one itself; with neither, that
 * title alone does. A request kiro-cli names any other way is no Michi
 * tool, whatever its title: v3 titles a shell request with its command,
 * which the model writes.
 */
function hostToolRequestName(toolCall: any, meta: any, calledAs: string | undefined): string | undefined {
    const identity = kiroMcpIdentity(meta);
    if (identity) return identity.server === HOST_MCP_SERVER && HOST_TOOL.test(identity.tool) ? hostToolName(identity.tool) : undefined;
    const titled = hostToolOfTitle(toolCall);
    const named = kiroToolId(meta) ?? kiroToolId(toolCall?._meta) ?? (calledAs?.trim() || undefined);
    if (named === undefined) return hostToolName(titled);
    const sameTool = titled !== undefined && (named === titled || named === `mcp_${HOST_MCP_SERVER}_${titled}`);
    return hostToolName(hostTool(named) ?? (sameTool ? titled : undefined));
}

/** A title that is an identifier rather than prose: Kiro titles some calls with the bare tool name. */
const IDENTIFIER_TITLE = /^[A-Za-z_@][\w@/.:-]*$/;

/**
 * What an ACP tool call is, for host policy (NormalizedEvent toolName,
 * mcpServer, hostTool). The name comes from the agent's own naming
 * (resolveName), provider metadata, Kiro's tool id, the name an earlier
 * update of the call gave it (calledAs, see KiroToolCallNames), then a title
 * that is an identifier. An MCP tool's name is split by `mcpName` (absent:
 * Kiro's `@<server>/<tool>`); Michi's server is `michi`. Without any of
 * these the call has no name, and only its ACP `kind` describes it.
 */
export function acpToolIdentity(update: any, opts: {
    resolveName?: KiroToolNameResolver;
    calledAs?: string;
    mcpName?: (name: string) => AcpMcpToolName | undefined;
} = {}): { toolName?: string; mcpServer?: string; hostTool?: boolean } {
    const meta = update?._meta;
    const metaName = typeof meta?.kiro?.toolName === 'string' && meta.kiro.toolName.trim() ? meta.kiro.toolName.trim() : undefined;
    const title = typeof update?.title === 'string' && IDENTIFIER_TITLE.test(update.title) ? update.title : undefined;
    const name = agentToolName(update, opts.resolveName) ?? providerToolName(update, meta) ?? kiroToolId(meta)
        ?? metaName ?? opts.calledAs ?? title;
    if (!name) return {};
    const mcp = (opts.mcpName ?? kiroMcpToolName)(name);
    return mcp ? { toolName: mcp.tool, mcpServer: mcp.server, hostTool: mcp.server === HOST_MCP_SERVER } : { toolName: name };
}

/** How many tool calls of one turn KiroToolCallNames keeps. */
const TOOL_CALL_NAMES_PER_TURN = 256;

/**
 * The names kiro-cli gave one turn's tool calls in their tool_call updates
 * (`_meta.kiro.toolName`), by toolCallId. kiro-cli 2.34.0 v2 sends that
 * update before the call's request_permission, which names the tool
 * nowhere. Only kiro-cli writes the field, as it does v3's tool id. An agent
 * that names its calls itself (resolveName) is read first. Keeps the newest
 * TOOL_CALL_NAMES_PER_TURN calls; a turn starts with none.
 */
export class KiroToolCallNames {
    private readonly names = new Map<string, string>();
    /** The call's ACP kind and arguments, which Kiro sends on its tool_call update and leaves out of the permission request. */
    private readonly calls = new Map<string, { kind?: string; rawInput?: unknown }>();

    constructor(private readonly limit = TOOL_CALL_NAMES_PER_TURN, private readonly resolveName?: KiroToolNameResolver) {}

    /** A tool_call or tool_call_update; one without a name changes no name. */
    remember(update: any): void {
        const toolCallId = update?.toolCallId;
        if (typeof toolCallId !== 'string' || !toolCallId) return;
        const known = this.calls.get(toolCallId) ?? {};
        const kind = typeof update?.kind === 'string' ? update.kind : known.kind;
        const rawInput = update?.rawInput !== undefined ? update.rawInput : known.rawInput;
        if (kind !== undefined || rawInput !== undefined) {
            this.calls.delete(toolCallId);
            this.calls.set(toolCallId, { ...(kind !== undefined ? { kind } : {}), ...(rawInput !== undefined ? { rawInput } : {}) });
            if (this.calls.size > this.limit) this.calls.delete(this.calls.keys().next().value!);
        }
        const name = agentToolName(update, this.resolveName) ?? update?._meta?.kiro?.toolName;
        if (typeof name !== 'string' || !name.trim()) return;
        this.names.delete(toolCallId);
        this.names.set(toolCallId, name.trim());
        if (this.names.size > this.limit) this.names.delete(this.names.keys().next().value!);
    }

    get(toolCallId: unknown): string | undefined {
        return typeof toolCallId === 'string' ? this.names.get(toolCallId) : undefined;
    }

    /** What the call's earlier updates said it does: its ACP kind and arguments. */
    call(toolCallId: unknown): { kind?: string; rawInput?: unknown } {
        return (typeof toolCallId === 'string' ? this.calls.get(toolCallId) : undefined) ?? {};
    }
}
