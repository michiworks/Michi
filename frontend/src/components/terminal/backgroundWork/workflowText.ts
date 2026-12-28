import { plural, WORKFLOW_LIMITS, type WorkflowChangesDto, type WorkflowNodeDto } from 'michi-shared';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { runtimeName } from '../workflows/RuntimeDot';
import { nodeDurationMs } from '../workflows/workflowPresentation';
import type { CardLeafState } from './workflowCardModel';
import type { CardStage } from './workflowStages';

/** What a workflow's page says of its steps and stages, as text and figures. */

/** Where a stored result ends early, why. */
export const CUT_NOTE = {
  run: `The run keeps the first ${WORKFLOW_LIMITS.runResult.toLocaleString('en-US')} characters of its result.`,
  claudeAgent: "Claude shares a preview of each agent's result.",
  step: `The run keeps the first ${WORKFLOW_LIMITS.result.toLocaleString('en-US')} characters of each result.`,
} as const;

/** JSON text indented by its brackets, so a value cut off mid-way still reads as a tree. */
function indentJson(text: string): string {
  let out = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  const newline = () => `\n${'  '.repeat(depth)}`;
  for (const char of text) {
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '{' || char === '[') {
      depth += 1;
      out += char + newline();
    } else if (char === '}' || char === ']') {
      depth = Math.max(0, depth - 1);
      out = /[{[]\n\s*$/.test(out) ? out.replace(/\n\s*$/, '') + char : out + newline() + char;
    } else if (char === ',') {
      out += char + newline();
    } else if (char === ':') {
      out += ': ';
    } else if (!/\s/.test(char)) {
      out += char;
    }
  }
  return out;
}

/**
 * A result an agent returned as JSON (a schema's output), indented to read.
 * Claude sends a preview of each agent's result, so it is often cut short.
 * Undefined for prose.
 */
export function jsonResult(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : undefined;
  } catch {
    return /^(?:\{\s*"|\[\s*[{["])/.test(trimmed) ? indentJson(trimmed) : undefined;
  }
}

/** A script step's runtime, model and how it runs, for its detail's meta line (U1): "Codex · GPT-6.1 · Agent Run". */
export function scriptStepMeta(node: WorkflowNodeDto): string[] {
  if (!node.runtime) return [];
  const how = node.kind === 'watch' ? 'watch' : node.open ? ('thread' in node.open ? 'branch thread' : 'Agent Run') : undefined;
  return [runtimeName(node.runtime), node.model ? modelDisplayLabel(node.runtime, node.model, []) : undefined, how].filter((part): part is string => !!part);
}

/** A row's time, live while it runs; none before it starts. */
export function leafDurationMs(node: WorkflowNodeDto, state: CardLeafState, now: number): number | undefined {
  return state === 'queued' || state === 'skipped' ? undefined : nodeDurationMs(node, now);
}

/** A stage's time: its own, else from its first agent's start to its last one's end, or now. */
export function stageDurationMs(stage: CardStage, now: number): number | undefined {
  const own = stage.node ? nodeDurationMs(stage.node, now) : undefined;
  if (own !== undefined) return own;
  const starts = stage.leaves.map((leaf) => leaf.startedAt).filter((at): at is number => at !== undefined);
  if (starts.length === 0) return undefined;
  const open = stage.leaves.some((leaf) => leaf.endedAt === undefined && leaf.startedAt !== undefined);
  const end = open ? now : Math.max(...stage.leaves.map((leaf) => leaf.endedAt ?? 0));
  return Math.max(0, end - Math.min(...starts));
}


/** A workflow's changed files with those it only counts, for "14 files +226 −198". */
export function changedFiles(changes: WorkflowChangesDto): { count: number; files: Array<{ path: string; added: number; removed: number }> } {
  const more = changes.moreFiles;
  return { count: changes.files.length + (more?.count ?? 0), files: [...changes.files, ...(more ? [{ path: '', added: more.added, removed: more.removed }] : [])] };
}

/** The changes' heading: whether they are in this checkout yet. */
export function changesTitle({ status, conflicts }: WorkflowChangesDto): string {
  switch (status) {
    case 'applied': return 'Applied';
    case 'discarded': return 'Discarded';
    case 'conflict': return `Applied, except ${plural(conflicts?.length ?? 0, 'conflict')}`;
    default: return 'Changes';
  }
}
