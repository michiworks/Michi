import type { PermissionOption } from 'michi-shared';
import type { PendingWait } from '../../state/askUserSelectors';
import type { ChatMessage, PermissionRequest, ToolCallState } from '../../state/chatTypes';
import { compactWhitespace, inputField, toolCommand, toolPurpose } from './toolCallGrouping/toolInput';

/**
 * How a choice reads by its kind: the runtime's own names vary, so its
 * prompts read the same in every place that answers them (the permission
 * slot, the Needs you notice), on the desktop and the phone alike. Always
 * allow says how far it reaches, so no line under the choices has to.
 */
const KIND_LABEL: Record<string, string> = {
  reject_once: 'Deny',
  reject_always: 'Never allow',
  allow_once: 'Allow once',
  allow_always: 'Always allow this tool in this chat',
  allow_session: 'Trust all tools for this session',
};

/** A kind's name as Michi's own tool approval sends it (runtime/src/core/approvals.ts), where it is not the label: it reads as the label. */
const KIND_SENT_NAME: Record<string, string> = {
  allow_always: 'Always allow this tool',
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
  const plain = [label, KIND_SENT_NAME[option.kind]].some((known) => known?.toLowerCase() === name.toLowerCase());
  return name && !plain ? name : label;
}

/**
 * How a choice is drawn, on the desktop and the phone (owner 2026-12-23,
 * mocks/michi-wait, mocks/michi-phone): Allow once is the one primary button,
 * Deny the secondary beside it, and every choice that lasts (Always allow,
 * Trust, Never allow) small words after them.
 */
export type PermissionChoiceWeight = 'primary' | 'secondary' | 'lasting';

export function permissionChoiceWeight(kind: string): PermissionChoiceWeight {
  if (kind === 'allow_once') return 'primary';
  if (kind === 'reject_once') return 'secondary';
  return 'lasting';
}

/** A choice's Button variant and classes, by its weight (index.css, .t-permission-decision). */
export function permissionWeightLook(weight: PermissionChoiceWeight): { variant: 'primary' | 'secondary' | 'ghost'; className: string } {
  return {
    variant: weight === 'primary' ? 'primary' : weight === 'secondary' ? 'secondary' : 'ghost',
    className: `t-permission-decision t-permission-decision--${weight}`,
  };
}

/** A runtime's choice, by its kind. */
export function permissionDecisionLook(kind: string): { variant: 'primary' | 'secondary' | 'ghost'; className: string } {
  return permissionWeightLook(permissionChoiceWeight(kind));
}

/**
 * Michi's own approval (UserInputApproval) in the same order and weights: its
 * approving choice, its decline, then any other (send, and stop asking) as
 * the small words.
 */
export function approvalChoices(approval: { approve: string; decline: string }, others: readonly string[] = []): Array<{ label: string; weight: PermissionChoiceWeight }> {
  return [
    { label: approval.approve, weight: 'primary' },
    { label: approval.decline, weight: 'secondary' },
    ...others.map((label) => ({ label, weight: 'lasting' as const })),
  ];
}

/** Where a kind stands among a request's choices; a kind that is not here is one no place answers. */
const KIND_RANK = new Map<string, number>([['allow_once', 0], ['reject_once', 1], ['reject_always', 2], ['allow_always', 3], ['allow_session', 3]]);

/**
 * A request's choices in the one order every place that answers one shows
 * them (UX-AG-02), whatever order the runtime sent them in (Claude and Codex
 * send the allows first, ACP the declines): Allow once, Deny, then the
 * choices that last, a lasting decline before the lasting grants, each in the
 * runtime's order. A choice of another kind is left out.
 */
export function permissionChoices<T extends Pick<PermissionOption, 'kind'>>(options: readonly T[]): T[] {
  return options.map((option, index) => ({ option, index }))
    .flatMap((entry) => { const rank = KIND_RANK.get(entry.option.kind); return rank === undefined ? [] : [{ ...entry, rank }]; })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ option }) => option);
}

/** One choice as the permission slot draws it. */
interface PermissionSlotChoice {
  option: PermissionOption;
  label: string;
  look: { variant: 'primary' | 'secondary' | 'ghost'; className: string };
}

/**
 * The permission slot's buttons. A tool approval's come in permissionChoices'
 * order, words and weights. A script's own ask (`ownAnswers`: a gate's
 * question, a spent budget, a replay that went another way) keeps the
 * script's order and words: the first is the primary, a rejection stays quiet.
 */
export function permissionSlotChoices(permission: { source?: string; options: readonly PermissionOption[]; ownAnswers?: boolean }): PermissionSlotChoice[] {
  if (!permission.ownAnswers) {
    return permissionChoices(permission.options).map((option) => ({ option, label: permissionOptionLabel(permission, option), look: permissionDecisionLook(option.kind) }));
  }
  return permission.options.map((option, index) => ({
    option,
    label: option.name,
    look: {
      variant: option.kind.startsWith('reject') ? 'ghost' : index === 0 ? 'primary' : 'secondary',
      className: 't-permission-decision t-permission-decision--answer',
    },
  }));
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
  // The runtime's detail labels the call's lines (`Description: …`, `Command: …`, permissionRequestEvent): one the card shows already is left out.
  const shown = (line: string) => {
    const bare = line.trim().replace(/^(?:Description|Command): /, '');
    return bare === headline || (!!command && lines.length > 0 && bare === command);
  };
  const extra = permission.detail?.split('\n').filter((line) => !shown(line)).join('\n').trim();
  if (extra && extra !== command && !lines.some((line) => line.includes(extra))) lines.push(extra);
  return { headline, detail: lines.length ? lines.join('\n') : undefined };
}

/** One labelled line of a request's detail (permissionRequestEvent). */
function detailLine(detail: string | undefined, label: 'Description' | 'Command' | 'File'): string | undefined {
  const start = `${label}: `;
  return compactWhitespace(detail?.split('\n').find((line) => line.startsWith(start))?.slice(start.length));
}

/**
 * A request's words when no tool call can be read beside it (a workflow's
 * step): the purpose its detail names leads, in place of a title like
 * "Approve bash?", with the command under it word for word, after the same $.
 */
export function labelledPermissionCopy({ title, detail }: { title: string; detail?: string }): PermissionCopy {
  // Only while the detail still says what runs once the title has given way.
  const says = detailLine(detail, 'Command') ?? detailLine(detail, 'File');
  const purpose = says ? detailLine(detail, 'Description') : undefined;
  const copy = permissionCopy({ title: purpose ?? title, detail }, undefined, undefined);
  return { ...copy, detail: copy.detail?.replace(/^Command: /m, '$ ') };
}

/**
 * What a wait asks for, in one line, for a row with room for no more (Recent,
 * owner 2026-12-23): the question's first line, or what the approval is for.
 * Every runtime titles an approval "Approve <tool>?", which names no action,
 * so the agent's purpose leads, then the command or the file, and the title
 * only when the request carries none of them.
 */
export function waitLine(wait: Pick<PendingWait, 'kind' | 'text' | 'detail'>, tool: ToolCallState | undefined): string {
  if (wait.kind === 'question') return compactWhitespace(wait.text.trim().split('\n')[0]) ?? '';
  const { headline } = permissionCopy({ title: wait.text, detail: wait.detail }, tool, undefined);
  if (headline !== wait.text) return headline;
  const purpose = detailLine(wait.detail, 'Description');
  if (purpose) return purpose;
  const command = detailLine(wait.detail, 'Command') ?? compactWhitespace(tool && toolCommand(tool));
  if (command) return `Run ${command}`;
  const file = detailLine(wait.detail, 'File');
  return file ? `Change ${file.split(/[\\/]/).pop()}` : headline;
}
