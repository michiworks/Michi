import { AsyncLocalStorage } from 'node:async_hooks';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpClientManager, isHttpMcpConfig, type McpToolInfo, type McpServerConfig } from './mcpClientManager';
import { LOCAL_AGENT_OWNER_ID } from './agentOwner';
import { readPiMcpServers } from './piMcpConfig';
import { backgroundToolId, toolFactsReadOnly, readBackgroundToolOverrides, type BackgroundToolOverrides, type ExternalToolFacts } from './metaAgent/backgroundToolPolicy';

export interface ExternalGatewayDependencies {
  servers?: () => McpServerConfig[];
  overrides?: () => BackgroundToolOverrides;
  manager?: () => Pick<McpClientManager, 'connect' | 'callTool' | 'dispose'>;
}
export class UnavailableExternalTool extends Error {}
const validator = new AjvJsonSchemaValidator();
export function validateToolInput(schema: Record<string, unknown>, args: Record<string, unknown>): void {
  const validation = validator.getValidator(schema)(args);
  if (!validation.valid) throw new Error(`Invalid tool arguments: ${validation.errorMessage}`);
}
export function isExternalReadOnlyTool(server: string, tool: McpToolInfo, overrides: BackgroundToolOverrides, remote = false): boolean {
  return toolFactsReadOnly({ server, tool: tool.name, annotations: tool.annotations as ExternalToolFacts['annotations'], taskSupport: tool.execution?.taskSupport, remote }, overrides);
}
// The broker runs in the context of this call's fresh discovery. Concurrent
// calls cannot replace the facts used to authorize dispatch on this connection.
interface ToolCatalog {
  server: string;
  tools: Map<string, McpToolInfo>;
  overrides: BackgroundToolOverrides;
  remote: boolean;
}
const currentCatalog = new AsyncLocalStorage<ToolCatalog>();
const lastLocalCatalog = new Map<string, { tools: Map<string, McpToolInfo>; remote: boolean }>();
export function externalToolReadOnly(server: string, tool: string): boolean {
  if (process.env.MICHI_CLOUD === '1') return false;
  const current = currentCatalog.getStore();
  const catalog = current ? (current.server === server ? current : undefined) : lastLocalCatalog.get(server);
  const entry = catalog?.tools.get(tool);
  return !!entry && isExternalReadOnlyTool(server, entry, current?.overrides ?? readBackgroundToolOverrides(), catalog?.remote);
}

export function externalServerNames(deps: ExternalGatewayDependencies): string[] {
  return process.env.MICHI_CLOUD === '1' ? [] : (deps.servers ?? readPiMcpServers)().map(s => s.serverName);
}
type CallExternalTool = (tool: McpToolInfo, input: Record<string, unknown>) => Promise<CallToolResult>;

function capResult(result: CallToolResult): CallToolResult {
  if (Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024) return result;
  // A UTF-16 code unit takes at most six bytes when escaped as JSON.
  let text = '';
  for (const item of result.content) {
    if (item.type === 'text') text += item.text.slice(0, 10_000 - text.length);
    if (text.length >= 10_000) break;
  }
  return { content: [{ type: 'text', text: text + '\n[External tool result truncated]' }], isError: result.isError };
}

export async function withExternalServer<T>(
  name: string, ownerUserId: string, deps: ExternalGatewayDependencies, signal: AbortSignal | undefined,
  action: (tools: McpToolInfo[], readOnly: (tool: McpToolInfo) => boolean, call: CallExternalTool) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  if (process.env.MICHI_CLOUD === '1') throw new Error('Background external tools require a local backend');
  const config = (deps.servers ?? readPiMcpServers)().find(s => s.serverName === name);
  if (!config) throw new UnavailableExternalTool('Unknown configured external server.');
  const manager = deps.manager?.() ?? new McpClientManager({ ownerUserId });
  try {
    const { tools } = await manager.connect(config, signal);
    signal?.throwIfAborted();
    const getOverrides = deps.overrides ?? readBackgroundToolOverrides;
    const overrides = getOverrides();
    const visible = tools.filter(t => overrides.get(backgroundToolId(name, t.name)) !== 'deny');
    const byName = new Map(visible.map(t => [t.name, t]));
    if (byName.size !== visible.length) throw new Error('Ambiguous external tool catalog');
    const remote = isHttpMcpConfig(config);
    const readOnly = (tool: McpToolInfo) => externalToolReadOnly(name, tool.name);
    if (ownerUserId === LOCAL_AGENT_OWNER_ID && !deps.manager) lastLocalCatalog.set(name, { tools: byName, remote });
    const call: CallExternalTool = async (tool, input) => {
      signal?.throwIfAborted();
      const current = getOverrides();
      if (!visible.includes(tool) || current.get(backgroundToolId(name, tool.name)) === 'deny') {
        throw new Error('External tool is unavailable');
      }
      if (readOnly(tool) && !isExternalReadOnlyTool(name, tool, current, remote)) {
        throw new Error('External tool policy changed during approval');
      }
      validateToolInput(tool.inputSchema, input);
      const deadline = AbortSignal.timeout(60_000);
      const result = await manager.callTool(name, tool.name, input, signal ? AbortSignal.any([signal, deadline]) : deadline);
      return capResult(result);
    };
    return await currentCatalog.run({ server: name, tools: byName, overrides, remote }, () => action(visible, readOnly, call));
  } finally { await manager.dispose(); }
}
