import { isWorkflowWorkNode, type WorkflowNodeDto, type WorkflowRunDtoV1 } from 'michi-shared';

/**
 * What the Background work drawer's workflow card shows of a run's nodes:
 * each leaf's state, and the names and model the card states once instead
 * of on every row. Its stages and their rows are workflowStages.ts.
 */

/** A leaf's state on the card: its node status, or `waiting` while an approval names it. */
export type CardLeafState = WorkflowNodeDto['status'] | 'waiting';

/** Leaves the card counts: agents and steps. */
export function workflowCardLeaves(nodes: readonly WorkflowNodeDto[]): WorkflowNodeDto[] {
  return nodes.filter(isWorkflowWorkNode);
}

/** Node ids an open approval names. */
export function waitingNodeIds(run: Pick<WorkflowRunDtoV1, 'approvals'>): ReadonlySet<string> {
  return new Set((run.approvals ?? []).flatMap((approval) => (approval.nodeId ? [approval.nodeId] : [])));
}

export function cardLeafState(node: WorkflowNodeDto, waiting: ReadonlySet<string>): CardLeafState {
  const open = node.status === 'running' || node.status === 'paused' || node.status === 'queued';
  return open && waiting.has(node.id) ? 'waiting' : node.status;
}

/** "investigate:sdk-cli" under Investigate reads "sdk-cli": the section already says the phase. */
export function leafLabel(node: WorkflowNodeDto, section?: WorkflowNodeDto): string {
  const title = node.title.trim();
  const prefix = section?.title.trim().toLowerCase();
  if (!prefix) return title;
  for (const separator of [':', '/', ' · ', ' - ']) {
    const head = `${prefix}${separator}`;
    if (title.toLowerCase().startsWith(head) && title.length > head.length) return title.slice(head.length).trim();
  }
  return title;
}

/** "claude-runtime-ultracode-feasibility" → "Claude runtime ultracode feasibility". */
export function workflowDisplayName(name: string): string {
  const trimmed = name.trim();
  const words = /\s/.test(trimmed) ? trimmed : trimmed.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** The one model every leaf that names a model uses, so the card says it once. */
export function sharedModel(leaves: readonly WorkflowNodeDto[]): string | undefined {
  const models = new Set(leaves.flatMap((leaf) => (leaf.model ? [leaf.model] : [])));
  return models.size === 1 ? [...models][0] : undefined;
}

const TOOL_NAME = /^(?:[A-Z][A-Za-z0-9_]*|mcp__[\w-]+)$/;

/** "Bash cd /tmp && ls" → tool "Bash", argument "cd /tmp && ls"; a line not led by a tool name is all argument. */
export function splitToolLine(line: string): { tool?: string; arg: string } {
  const text = line.trim();
  const space = text.search(/\s/);
  const head = space < 0 ? text : text.slice(0, space);
  if (!TOOL_NAME.test(head)) return { arg: text };
  return { tool: head, arg: space < 0 ? '' : text.slice(space).trim() };
}
