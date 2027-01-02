/**
 * edit_custom_agent: a chat lists the Custom Agent definitions its workspace
 * can use, and creates, updates, enables, disables or deletes one once the
 * user approves the change on its single-use card. A change that would let a
 * definition's Runs write files, run shell commands or take external actions
 * without asking is made by hand only (owner 2026-12-13): the agent may set
 * those to ask or deny.
 */
import {
  AgentDefinitionStatus,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunContractError,
  parseAgentDefinitionDtoV1,
  type AgentDefinitionDtoV1,
  type AgentPermissionPolicyV1,
  type CreateAgentDefinitionRequestV1,
} from 'michi-shared';
import type { AgentDefinitionService } from '../services/agentDefinitionService';
import { AgentEnableBlockedError } from '../services/agentDefinitionService';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn, type ChatEditCaller } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { DEFAULT_PLATFORM_POLICY, definitionDecision } from './runs/effectivePermissionPolicy';
import { CONTEXT_POLICY } from './spawnAgentRequest';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';

export const EDIT_CUSTOM_AGENT_TOOL = 'edit_custom_agent';

export interface CustomAgentEditDeps {
  definitions: AgentDefinitionService;
  /** Settings › Agents › Use agents (services/customAgentsFeatureGate.ts). */
  isEnabled: () => boolean;
}

let configured: CustomAgentEditDeps | null = null;

/** server.ts hands over the backend's definition service; null in isolated tests until they configure one. */
export function configureCustomAgentEditTool(deps: CustomAgentEditDeps | null): void {
  configured = deps;
}

const ACTIONS = ['list', 'create', 'update', 'delete', 'enable', 'disable'] as const;
type Action = typeof ACTIONS[number];
const FIELDS = ['name', 'description', 'instructions', 'scope', 'runtimeProfile', 'fallbackChain', 'toolRefs', 'skillRefs',
  'mcpServerRefs', 'permissionPolicy', 'contextPolicy', 'defaultRunTtlMs'] as const;
type Field = typeof FIELDS[number];
type Fields = Partial<Pick<CreateAgentDefinitionRequestV1, Field>>;
/** The card's order: a long text comes last. */
const SHOWN: readonly Field[] = [...FIELDS.filter((field) => field !== 'instructions'), 'instructions'];

/** The categories only the user may let a definition's Runs use without asking. */
const BY_HAND: readonly AgentPolicyCategory[] = [
  AgentPolicyCategory.FilesystemWrite, AgentPolicyCategory.ShellExec, AgentPolicyCategory.ExternalAction,
];
const CATEGORY_LABEL: Record<AgentPolicyCategory, string> = {
  [AgentPolicyCategory.Read]: 'read', [AgentPolicyCategory.Search]: 'search', [AgentPolicyCategory.Browse]: 'browse',
  [AgentPolicyCategory.ArtifactWrite]: 'save artifacts', [AgentPolicyCategory.FilesystemWrite]: 'write files',
  [AgentPolicyCategory.ShellExec]: 'run shell commands', [AgentPolicyCategory.ExternalAction]: 'external actions',
  [AgentPolicyCategory.SpawnAgent]: 'start agents',
};

/** A new definition reads, searches, browses and saves artifacts; everything else is denied until the user widens it. */
const NEW_DEFINITION_POLICY: AgentPermissionPolicyV1 = { ...DEFAULT_PLATFORM_POLICY, preset: 'research', categories: {} };

/** Of the by-hand categories, those `policy` allows without asking. */
export function unaskedByHandCategories(policy: AgentPermissionPolicyV1 | null): AgentPolicyCategory[] {
  return BY_HAND.filter((category) => definitionDecision(policy, category) === AgentPolicyDecision.Allow);
}

function deps(): CustomAgentEditDeps {
  if (!configured || !configured.isEnabled()) {
    throw new CodedToolError('UNAVAILABLE', 'Custom Agents are off. They are turned on in Settings › Agents › Use agents.');
  }
  return configured;
}

function publicDefinition(definition: AgentDefinitionDtoV1) {
  const { ownerUserId: _owner, createdAt: _created, updatedAt: _updated, ...rest } = definition;
  return rest;
}

function policyText(policy: AgentPermissionPolicyV1 | null): string {
  const decisions = Object.values(AgentPolicyCategory)
    .map((category) => `${CATEGORY_LABEL[category]} ${definitionDecision(policy, category)}`).join(', ');
  const limits = policy ?? DEFAULT_PLATFORM_POLICY;
  return `${decisions}; at most ${limits.maxConcurrentRuns} at once, ${limits.maxAttempts} attempts, ${Math.round(limits.maxWallTimeMs / 60_000)} min`
    + (policy ? '' : ' (Michi’s defaults)');
}

function fieldText(field: Field, definition: Pick<AgentDefinitionDtoV1, Field>): string {
  switch (field) {
    case 'name': case 'description': case 'instructions': return quotedChangeText(definition[field]);
    case 'scope': return definition.scope === 'global' ? 'every workspace' : 'this workspace';
    case 'permissionPolicy': return policyText(definition.permissionPolicy);
    case 'defaultRunTtlMs': return definition.defaultRunTtlMs === null ? 'default' : `${Math.round(definition.defaultRunTtlMs / 60_000)} min`;
    case 'toolRefs': case 'skillRefs': case 'mcpServerRefs': return definition[field].length ? definition[field].join(', ') : 'none';
    default: return JSON.stringify(definition[field]);
  }
}

const FIELD_LABEL: Record<Field, string> = {
  name: 'Name', description: 'Description', instructions: 'Instructions', scope: 'Used in', runtimeProfile: 'Runtime',
  fallbackChain: 'Fallbacks', toolRefs: 'Tools', skillRefs: 'Skills', mcpServerRefs: 'MCP servers',
  permissionPolicy: 'Permissions', contextPolicy: 'Context', defaultRunTtlMs: 'Runs kept for',
};

function readArgs(raw: unknown): { action: Action; agentId?: string; fields?: Fields } {
  const args = raw as { action?: unknown; agentId?: unknown; fields?: unknown } | null;
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).some((key) => !['action', 'agentId', 'fields'].includes(key))
    || !ACTIONS.includes(args.action as Action)) {
    throw new CodedToolError('INVALID_ARGUMENT', `Pass an action: ${ACTIONS.join(', ')}.`);
  }
  const action = args.action as Action;
  const needsId = action !== 'list' && action !== 'create';
  const takesFields = action === 'create' || action === 'update';
  if (needsId ? typeof args.agentId !== 'string' || !args.agentId.trim() : args.agentId !== undefined) {
    throw new CodedToolError('INVALID_ARGUMENT', needsId ? 'Pass the agentId from list.' : 'Only update, delete, enable and disable take an agentId.');
  }
  if (!takesFields && args.fields !== undefined) throw new CodedToolError('INVALID_ARGUMENT', 'Only create and update take fields.');
  if (takesFields) {
    const fields = args.fields as Record<string, unknown> | undefined;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) {
      throw new CodedToolError('INVALID_ARGUMENT', `Pass fields: ${FIELDS.join(', ')}.`);
    }
    const unknown = Object.keys(fields).filter((key) => !FIELDS.includes(key as Field));
    if (unknown.length) throw new CodedToolError('INVALID_ARGUMENT', `Unknown fields: ${unknown.join(', ')}. Fields: ${FIELDS.join(', ')}.`);
  }
  return { action, ...(needsId ? { agentId: (args.agentId as string).trim() } : {}), ...(takesFields ? { fields: args.fields as Fields } : {}) };
}

/** The definition the change would save, parsed as the service will parse it. */
function candidateOf(ownerUserId: string, workspaceId: string, current: AgentDefinitionDtoV1 | null, fields: Fields): AgentDefinitionDtoV1 {
  const base: Omit<AgentDefinitionDtoV1, 'runtimeProfile'> & { runtimeProfile?: unknown } = current ?? {
    version: 1, id: '__candidate__', ownerUserId, scope: 'workspace', workspaceId, name: '', description: '', instructions: '',
    fallbackChain: [], toolRefs: [], skillRefs: [], mcpServerRefs: [], permissionPolicy: NEW_DEFINITION_POLICY,
    contextPolicy: CONTEXT_POLICY, defaultRunTtlMs: null, status: AgentDefinitionStatus.Draft, revision: 1, createdAt: 0, updatedAt: 0,
  };
  const merged = { ...base, ...fields };
  // Scope chooses this workspace or every workspace; no other workspace is reachable from here.
  if (fields.scope !== undefined || !current) merged.workspaceId = merged.scope === 'global' ? null : workspaceId;
  return parseAgentDefinitionDtoV1(merged);
}

export async function customAgentEditTool(caller: ChatEditCaller, raw: unknown, approve: HostApprover): Promise<McpTextResult> {
  try {
    const asked = requireChatEdit(caller);
    const { ownerUserId, nodeId } = asked;
    const workspaceId = caller.workspaceId!;
    const { definitions } = deps();
    const { action, agentId, fields } = readArgs(raw);
    const visible = (definition: AgentDefinitionDtoV1 | null) =>
      definition && (definition.workspaceId === null || definition.workspaceId === workspaceId) ? definition : null;
    if (action === 'list') return jsonResult({ definitions: definitions.list(ownerUserId, workspaceId).map(publicDefinition) });

    const current = agentId ? visible(definitions.get(ownerUserId, agentId)) : null;
    if (agentId && !current) return codedErrorResult('NOT_FOUND', 'No Custom Agent with this id is used in this workspace.');
    const candidate = fields ? candidateOf(ownerUserId, workspaceId, current, fields) : null;
    const changed = candidate
      ? FIELDS.filter((field) => !current || JSON.stringify(candidate[field]) !== JSON.stringify(current[field])) : [];
    if (action === 'update' && !changed.length) return jsonResult({ status: 'unchanged' });
    if ((action === 'enable' && current!.status === AgentDefinitionStatus.Enabled)
      || (action === 'disable' && current!.status !== AgentDefinitionStatus.Enabled)) return jsonResult({ status: 'unchanged' });
    if (candidate) {
      const before = new Set(current ? unaskedByHandCategories(current.permissionPolicy) : []);
      const raised = unaskedByHandCategories(candidate.permissionPolicy).filter((category) => !before.has(category));
      if (raised.length) {
        return codedErrorResult('REFUSED', `Only the user can let a Custom Agent ${raised.map((category) => CATEGORY_LABEL[category]).join(', ')} without asking. `
          + 'Set these to ask or deny in permissionPolicy.categories (a policy left out or with preset build allows them).');
      }
    }
    // Enabling, or editing an enabled definition, needs a ready runtime and capabilities: say so before the card.
    const target = candidate ?? current!;
    if (action === 'enable' || (action === 'update' && current!.status === AgentDefinitionStatus.Enabled)) {
      await definitions.validateEnable(ownerUserId, target);
    }

    const shown = candidate ?? current!;
    const verb = action[0]!.toUpperCase() + action.slice(1);
    const lines = [...chatEditNote(nodeId)];
    if (action === 'update') {
      // A global definition changes for every workspace's chats.
      if (current!.scope === 'global' && !changed.includes('scope')) lines.push(`${FIELD_LABEL.scope}: ${fieldText('scope', current!)}`);
      for (const field of SHOWN.filter((shownField) => changed.includes(shownField))) lines.push(`${FIELD_LABEL[field]}: ${fieldText(field, current!)} → ${fieldText(field, candidate!)}`);
    } else {
      for (const field of SHOWN) {
        if (action !== 'create' && field === 'instructions') continue;
        lines.push(`${FIELD_LABEL[field]}: ${fieldText(field, shown)}`);
      }
    }
    const approval = await approve({
      toolName: EDIT_CUSTOM_AGENT_TOOL, title: `${verb} agent “${shown.name}”?`, lines,
      approveLabel: action === 'update' ? 'Save' : verb,
      presentation: { verb, subject: shown.name, ...(action === 'delete' ? { danger: true } : {}) },
    });
    if (!approval.approved) return declinedChatEdit(approval);
    requireSameChatEditTurn(caller, asked);
    const service = deps().definitions;
    const now = agentId ? visible(service.get(ownerUserId, agentId)) : null;
    if (JSON.stringify(now) !== JSON.stringify(current)) return chatEditConflict();
    const { version: _version, id: _id, ownerUserId: _owner, status: _status, revision: _revision, createdAt: _c, updatedAt: _u, ...request } = candidate ?? current!;
    switch (action) {
      case 'create': {
        const created = await service.create(ownerUserId, { version: 1, ...request });
        return jsonResult({ status: 'created', agentId: created.id, definitionStatus: created.status });
      }
      case 'update': {
        const patch = Object.fromEntries(changed.map((field) => [field, request[field]]));
        if (changed.includes('scope')) Object.assign(patch, { workspaceId: request.workspaceId });
        try {
          await service.update(ownerUserId, agentId!, { version: 1, expectedRevision: current!.revision, ...patch });
        } catch (error) {
          // Saved between the check above and the write: the revision moved on.
          if (service.get(ownerUserId, agentId!)?.revision !== current!.revision) return chatEditConflict();
          throw error;
        }
        return jsonResult({ status: 'updated', agentId });
      }
      case 'delete': service.delete(ownerUserId, agentId!); return jsonResult({ status: 'deleted', agentId });
      case 'enable': await service.enable(ownerUserId, agentId!); return jsonResult({ status: 'enabled', agentId });
      case 'disable': service.disable(ownerUserId, agentId!); return jsonResult({ status: 'disabled', agentId });
    }
  } catch (error) {
    if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
    if (error instanceof AgentEnableBlockedError) return codedErrorResult('BLOCKED', `This agent cannot be enabled yet: ${error.message}`);
    if (error instanceof AgentRunContractError) return codedErrorResult('INVALID_ARGUMENT', error.message);
    return codedErrorResult('UNAVAILABLE', 'Could not change the Custom Agent. List the definitions before trying again.');
  }
}
