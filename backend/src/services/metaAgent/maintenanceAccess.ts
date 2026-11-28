/** Shared unattended access boundary: Michi state is writable; an external MCP
 * tool is usable only when backgroundToolPolicy finds it read-only. Nobody is
 * there to approve anything else, so nothing else is offered. Native shell/exec and delegation to unconstrained workers are
 * deliberately not an alternative call path. */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { withExternalServer, externalServerNames, validateToolInput, UnavailableExternalTool, type ExternalGatewayDependencies } from '../externalToolGateway';
import { assertMaintenanceAuthority } from '../pages/maintenanceRepository';
import type { MaintenanceExecutionContext } from '../pages/maintenanceWriter';
import { PAGE_TOOL_NAMES } from '../../agents/pageToolNames';

export { isExternalReadOnlyTool } from '../externalToolGateway';

export const MAINTENANCE_ACCESS_TOOL_NAMES = ['maintenance_list_tools', 'maintenance_call_tool'] as const;

// These operations change only Michi-owned state, or read it. Launching or
// messaging workers is external execution, even when initiated by a Michi tool.
// delete_artifact is not here: unattended maintenance has nobody to approve it.
const INTERNAL_TOOLS = new Set<string>([
  ...PAGE_TOOL_NAMES, 'michi_docs', 'list_workspaces', 'list_threads', 'search_messages',
  'read_node', 'read_node_overview', 'read_conversation_updates', 'report_conversation_no_change',
  'list_panes', 'inspect_pane', 'read_pane_output', 'wait_pane',
  'save_artifact', 'update_artifact', 'list_artifacts', 'search_artifacts', 'layout_rules',
  'list_agents', 'check_agent', 'wait_agent', 'cancel_agent',
]);

export function isMaintenanceInternalTool(name: string): boolean { return INTERNAL_TOOLS.has(name); }
export interface MaintenanceAccessEntry {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult>;
}
export interface MaintenanceAccessDependencies extends ExternalGatewayDependencies {
  internalTools(context: MaintenanceExecutionContext): MaintenanceAccessEntry[];
  assertAuthority?: (context: MaintenanceExecutionContext) => void;
}
const result = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const failure = (error: unknown): CallToolResult => ({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true });
const textSchema = { type: 'string', minLength: 1, maxLength: 200 };
const schema = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

export function createMaintenanceAccessTools(
  getContext: () => MaintenanceExecutionContext | null,
  deps: MaintenanceAccessDependencies,
) {
  const check = (expected?: MaintenanceExecutionContext): MaintenanceExecutionContext => {
    const context = getContext();
    if (!context || (expected && (context.runId !== expected.runId || context.planId !== expected.planId
      || context.execution.turnId !== expected.execution.turnId || context.ownerUserId !== expected.ownerUserId))) {
      throw new Error('This maintenance turn no longer owns the tool call');
    }
    if (deps.assertAuthority) deps.assertAuthority(context);
    else assertMaintenanceAuthority(context);
    return context;
  };
  const internal = (context: MaintenanceExecutionContext) => deps.internalTools(context).filter(t => isMaintenanceInternalTool(t.name));
  const execute = (fn: (args: Record<string, unknown>, context: MaintenanceExecutionContext, signal?: AbortSignal) => Promise<CallToolResult>) =>
    async (args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> => {
      try {
        signal?.throwIfAborted();
        return await fn(args, check(), signal);
      } catch (error) { signal?.throwIfAborted(); return error instanceof UnavailableExternalTool ? result({ status: 'unavailable', message: error.message }) : failure(error); }
    };
  return [
    {
      name: MAINTENANCE_ACCESS_TOOL_NAMES[0],
      description: 'List writable Michi tools and configured external server names; with server, that server\'s read-only tools. Follow nextOffset for more.',
      parameters: schema({ server: textSchema, offset: { type: 'integer', minimum: 0 } }, []),
      execute: execute(async (args, context, signal) => {
        const offset = args.offset ?? 0;
        if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error('offset must be a non-negative integer');
        let entries: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
        let servers: string[] | undefined;
        if (typeof args.server === 'string') {
          entries = await withExternalServer(args.server, context.ownerUserId, deps, signal, async (tools, isReadOnly) => {
            check(context);
            return tools.filter(isReadOnly);
          });
        } else {
          entries = internal(context);
          servers = externalServerNames(deps);
        }
        const page = entries.slice(offset as number, (offset as number) + 10)
          .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
        const end = (offset as number) + page.length;
        return result({ scope: args.server ? 'external' : 'michi', server: args.server, servers, tools: page, nextOffset: end < entries.length ? end : null });
      }),
    },
    {
      name: MAINTENANCE_ACCESS_TOOL_NAMES[1],
      description: 'Call a tool maintenance_list_tools listed. Omit server for Michi tools; name it for an external read-only tool.',
      parameters: schema({ server: textSchema, tool: textSchema, arguments: { type: 'object', additionalProperties: true } }, ['tool', 'arguments']),
      execute: execute(async (args, context, signal) => {
        if (typeof args.tool !== 'string' || !args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments)) throw new Error('tool and arguments are required');
        const input = args.arguments as Record<string, unknown>;
        if (typeof args.server === 'string') return withExternalServer(args.server, context.ownerUserId, deps, signal, async (tools, isReadOnly, call) => {
          check(context);
          const readOnly = tools.filter(isReadOnly);
          const tool = readOnly.find(t => t.name === args.tool);
          if (!tool) return result({ status: 'unavailable', message: 'Not a read-only tool of this server; it was not run.', alternatives: readOnly.map(t => t.name) });
          // Fresh discovery per call prevents a previous list from authorizing a changed catalog.
          check(context);
          return call(tool, input);
        });
        const tool = internal(context).find(t => t.name === args.tool);
        if (!tool) return result({ status: 'unavailable', message: 'Tool is not an available Michi-state operation. Try a listed tool.', alternatives: internal(context).map(t => t.name) });
        check(context);
        validateToolInput(tool.inputSchema, input);
        return tool.execute(input, signal);
      }),
    },
  ];
}
