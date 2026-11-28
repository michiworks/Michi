import type { PermissionOption } from 'michi-shared';
import type { ChatMessage, PermissionRequest, ToolCallState } from '../../state/chatTypes';
import { inputField, toolCommand, toolPurpose } from './toolCallGrouping/toolInput';

/**
 * How a choice reads by its kind: the runtime's own names vary, so its
 * prompts read the same in every place that answers them (the permission
 * slot, the Needs you notice).
 */
const KIND_LABEL: Record<string, string> = {
  reject_once: 'Deny',
  reject_always: 'Never allow',
  allow_once: 'Allow once',
  allow_always: 'Always allow this tool',
  allow_session: 'Trust all tools for this session',
};

/**
 * The button's words. Michi's own prompts (source michi_policy: Pi's tool
 * approvals and the single-use questions it asks, like a follow-up's "Don't
 * send / Send / Send, and stop asking for this conversation") name each
 * answer, so their name shows; a name that is only the kind's label in
 * other case keeps the label. A runtime's prompts read by kind.
 */
export function permissionOptionLabel(permission: { source?: string }, option: PermissionOption): string {
  const label = KIND_LABEL[option.kind] ?? option.name;
  if (permission.source !== 'michi_policy') return label;
  const name = typeof option.name === 'string' ? option.name.trim() : '';
  return name && name.toLowerCase() !== label.toLowerCase() ? name : label;
}

/**
 * A request's choices in the order every place that answers it shows them:
 * the refusals, then the allows, each in the runtime's order (Claude and
 * Codex send allow first).
 */
export function permissionChoices(options: readonly PermissionOption[]): { reject: PermissionOption[]; allow: PermissionOption[] } {
  return {
    reject: options.filter((o) => o.kind === 'reject_once' || o.kind === 'reject_always'),
    allow: options.filter((o) => o.kind === 'allow_once' || o.kind === 'allow_always' || o.kind === 'allow_session'),
  };
}

/** The tool call a permission request is for: newest messages first, where a running turn's calls are. */
export function permissionTool(messages: readonly ChatMessage[], toolCallId: string | undefined): ToolCallState | undefined {
  if (!toolCallId) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const hit = messages[i].toolCalls?.find((call) => call.id === toolCallId);
    if (hit) return hit;
  }
  return undefined;
}

/** What a permission card says: the action first, then the exact command and folder (owner, 2026-11-24, Q03). */
export interface PermissionCopy {
  headline: string;
  detail?: string;
}

/** A home-directory prefix shown as ~, the way a terminal prompt shows it. */
export function tildePath(path: string): string {
  return path.replace(/^(?:\/Users|\/home|\/local\/home)\/[^/]+(?=\/|$)/, '~');
}

/**
 * The card's words. The agent's purpose (or a shell tool's own description)
 * leads; the runtime's title is then the command, shown with the folder it
 * runs in, so the action can be read at a glance and the command checked
 * before it runs. Without a purpose the title leads as before.
 */
export function permissionCopy(permission: Pick<PermissionRequest, 'title' | 'detail'>, tool: ToolCallState | undefined, cwd: string | undefined): PermissionCopy {
  const purpose = tool ? toolPurpose(tool) ?? inputField(tool, ['description'])?.trim() : undefined;
  const headline = purpose || permission.title;
  const command = (tool && toolCommand(tool)) || (purpose ? permission.title : undefined);
  const lines: string[] = [];
  if (command && command !== headline) {
    lines.push(`$ ${command}`);
    if (cwd) lines.push(`  in ${tildePath(cwd)}`);
  }
  const extra = permission.detail?.trim();
  if (extra && extra !== command && !lines.some((line) => line.includes(extra))) lines.push(extra);
  return { headline, detail: lines.length ? lines.join('\n') : undefined };
}
