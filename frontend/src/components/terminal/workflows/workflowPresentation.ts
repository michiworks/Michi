import {
  formatBudgetTokens,
  formatTokenCount,
  isWorkflowScriptRun,
  isWorkflowWorkNode,
  type WorkflowAction,
  type WorkflowApprovalDto,
  type WorkflowNodeDto,
  type WorkflowNodeStatus,
  type WorkflowRunDtoV1,
  type WorkflowRunStatus,
} from 'michi-shared';
import { formatDuration } from '../../../lib/duration';
import { firstPlainLine } from '../subagents/subagentPresentation';

/** Run status colors (completed reads as digest): the status dot. */
export const WORKFLOW_STATUS_COLOR: Record<WorkflowRunStatus, string> = {
  running: 'var(--term-run)',
  paused: 'var(--term-select)',
  completed: 'var(--term-digest)',
  failed: 'var(--term-danger)',
  cancelled: 'var(--term-muted)',
};

/** The status word beside that dot: a hue's text form where the hue is too dim for words. */
export const WORKFLOW_STATUS_TEXT_COLOR: Record<WorkflowRunStatus, string> = {
  ...WORKFLOW_STATUS_COLOR,
  paused: 'var(--term-waiting-text)',
  failed: 'var(--term-danger-text)',
};

export const WORKFLOW_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  running: 'running',
  paused: 'paused',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'stopped',
};

/** A run's status chip, on its chat card and in Background work: a filled pill. */
export const WORKFLOW_CHIP: Record<WorkflowRunStatus, { label: string; color: string; fill: string }> = {
  running: { label: 'Running', color: 'var(--term-run)', fill: 'var(--term-run-f)' },
  paused: { label: 'Paused', color: 'var(--term-waiting-text)', fill: 'var(--term-waiting-f)' },
  completed: { label: 'Done', color: 'var(--term-digest)', fill: 'var(--term-digest-f)' },
  failed: { label: 'Failed', color: 'var(--term-danger-text)', fill: 'color-mix(in srgb, var(--term-danger) 14%, transparent)' },
  cancelled: { label: 'Stopped', color: 'var(--term-muted)', fill: 'var(--term-alt)' },
};
export const WORKFLOW_NEEDS_YOU_CHIP = { label: 'Needs you', color: 'var(--term-waiting-text)', fill: 'var(--term-waiting-f)' };
/** A script run that only waits on something outside (a CR, a pipeline, a time, U5): grey, no running light, not the waiting-on-you hue. */
export const WORKFLOW_WAITING_CHIP = { label: 'Waiting', color: 'var(--term-mid)', fill: 'var(--term-alt)' };

/** A node's status mark: WorkflowRunCard's progress segments. */
export const NODE_STATUS_COLOR: Record<WorkflowNodeStatus, string> = {
  queued: 'var(--term-faint)',
  running: 'var(--term-run)',
  paused: 'var(--term-select)',
  completed: 'var(--term-digest)',
  failed: 'var(--term-danger)',
  cancelled: 'var(--term-muted)',
  skipped: 'var(--term-faint)',
};

/** A node's status word: a hue's text form where the hue is too dim for words. */
export const NODE_STATUS_TEXT_COLOR: Record<WorkflowNodeStatus, string> = {
  ...NODE_STATUS_COLOR,
  paused: 'var(--term-waiting-text)',
  failed: 'var(--term-danger-text)',
};

export const NODE_STATUS_LABEL: Record<WorkflowNodeStatus, string> = {
  queued: 'queued',
  running: 'running',
  paused: 'paused',
  completed: 'done',
  failed: 'failed',
  cancelled: 'stopped',
  skipped: 'skipped',
};

/** What asks when a script itself asks (U3, U4), in an approval's source column. */
const APPROVAL_SOURCE: Record<Exclude<NonNullable<WorkflowApprovalDto['kind']>, 'tool'>, string> = {
  question: 'the script asks',
  budget: 'budget',
  diverged: 'replay',
};

/**
 * Which step an approval comes from, for its row in chat and in Background
 * work; a session-wide request names none, and the tooltip says why.
 */
export function workflowApprovalSource(run: Pick<WorkflowRunDtoV1, 'nodes'>, approval: WorkflowApprovalDto): { label?: string; title?: string; runtime?: string } {
  // A script's own asks (U3, U4) name what asks, not a step.
  if (approval.kind && approval.kind !== 'tool') return { label: APPROVAL_SOURCE[approval.kind] };
  if (approval.nodeId) {
    const node = run.nodes.find((item) => item.id === approval.nodeId);
    return { label: node?.title ?? approval.nodeId, ...(node?.runtime ? { runtime: node.runtime } : {}) };
  }
  if (approval.scope !== 'session') return {};
  return {
    label: 'from this chat',
    title: 'The runtime does not say which agent asked. This request shows on each running workflow of the chat; answering it once answers it everywhere.',
  };
}

/**
 * The heading over what a run waits on you for (U3, U4): tool approvals,
 * a gate's question, or a budget or replay decision; mixed kinds are "Needs you".
 */
export function workflowApprovalsHeading(approvals: readonly WorkflowApprovalDto[]): string {
  const kinds = new Set(approvals.map((approval) => approval.kind ?? 'tool'));
  if (kinds.size === 1 && kinds.has('tool')) return 'Needs your approval';
  if (kinds.size === 1 && kinds.has('question')) return 'Needs your answer';
  return 'Needs you';
}

export const ACTION_LABEL: Record<WorkflowAction, string> = {
  stop: 'Stop',
  pause: 'Pause',
  resume: 'Resume',
  retry: 'Retry',
};

export const RUNTIME_LABEL: Record<WorkflowRunDtoV1['runtime'], string> = {
  claude: 'Claude Code',
  kiro: 'Kiro CLI',
  michi: 'Michi',
};

/** What a run's members are called: Claude's agents, Kiro's steps, a Michi run's agents (its steps run as Agent Runs and branches). */
export const RUN_NOUN: Record<WorkflowRunDtoV1['runtime'], string> = {
  claude: 'agents',
  kiro: 'steps',
  michi: 'agents',
};

/** RUN_NOUN capitalized, for headings ('Agents', 'Steps', 'Branches'). */
export function runNounTitle(runtime: WorkflowRunDtoV1['runtime']): string {
  const noun = RUN_NOUN[runtime];
  return noun.charAt(0).toUpperCase() + noun.slice(1);
}

function workflowRunOpen(run: Pick<WorkflowRunDtoV1, 'endedAt' | 'status'>): boolean {
  return run.endedAt === undefined && (run.status === 'running' || run.status === 'paused');
}

export function workflowElapsedMs(run: Pick<WorkflowRunDtoV1, 'startedAt' | 'endedAt' | 'status'>, now = Date.now()): number {
  const end = run.endedAt ?? (workflowRunOpen(run) ? now : run.startedAt);
  return Math.max(0, end - run.startedAt);
}

/** Counted in whole seconds while the run is open, like every live clock. */
export function workflowElapsedLabel(run: Pick<WorkflowRunDtoV1, 'startedAt' | 'endedAt' | 'status'>, now = Date.now()): string {
  return formatDuration(workflowElapsedMs(run, now), { live: workflowRunOpen(run) });
}

export function nodeDurationMs(node: WorkflowNodeDto, now = Date.now()): number | undefined {
  if (node.usage?.durationMs !== undefined) return node.usage.durationMs;
  if (node.startedAt === undefined) return undefined;
  const end = node.endedAt ?? (node.status === 'running' ? now : undefined);
  return end !== undefined && end >= node.startedAt ? end - node.startedAt : undefined;
}

/** Nodes in tree order with their depth (parents precede children). */
export function workflowNodeRows(nodes: readonly WorkflowNodeDto[]): Array<{ node: WorkflowNodeDto; depth: number }> {
  const byParent = new Map<string | undefined, WorkflowNodeDto[]>();
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    const parent = node.parentId && ids.has(node.parentId) ? node.parentId : undefined;
    const list = byParent.get(parent) ?? [];
    list.push(node);
    byParent.set(parent, list);
  }
  const rows: Array<{ node: WorkflowNodeDto; depth: number }> = [];
  const seen = new Set<string>();
  const walk = (parent: string | undefined, depth: number) => {
    for (const node of byParent.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      rows.push({ node, depth });
      walk(node.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return rows;
}

/** Reported activity first; an assigned task is labeled as a task, never as live progress. */
export function workflowNodeActivity(node: WorkflowNodeDto): string {
  const purpose = firstPlainLine(node.statusMessage);
  const task = firstPlainLine(node.prompt);
  return purpose ?? (task ? `Task: ${task}` : node.status === 'paused' ? 'Paused' : 'Working…');
}

/** A wait a script run holds open (U5): a watch node still running, or paused while checks are. */
export function openWatches(run: Pick<WorkflowRunDtoV1, 'nodes'>): WorkflowNodeDto[] {
  return run.nodes.filter((node) => node.kind === 'watch' && (node.status === 'running' || node.status === 'paused'));
}

/**
 * A script run waits only on something outside (U5): running, nothing asks
 * the user, no step is at work, and a wait is open. Its chip says Waiting.
 * A Claude or Kiro run that watches reads as running, as it always has.
 */
export function workflowWaitsOnEvents(run: WorkflowRunDtoV1): boolean {
  if (!isWorkflowScriptRun(run) || run.status !== 'running' || (run.approvals?.length ?? 0) > 0) return false;
  if (run.nodes.some((node) => isWorkflowWorkNode(node) && (node.status === 'running' || node.status === 'paused'))) return false;
  return openWatches(run).some((node) => node.status === 'running');
}

/** The run's chip: what needs you, then a wait on the outside, then its status. */
export function workflowChipOf(run: WorkflowRunDtoV1): { kind: 'needs-you' | 'waiting' | WorkflowRunStatus; label: string; color: string; fill: string } {
  if ((run.approvals?.length ?? 0) > 0) return { kind: 'needs-you', ...WORKFLOW_NEEDS_YOU_CHIP };
  if (workflowWaitsOnEvents(run)) return { kind: 'waiting', ...WORKFLOW_WAITING_CHIP };
  return { kind: run.status, ...WORKFLOW_CHIP[run.status] };
}

/** A span to come or gone by, to the minute: "3m", "22h 48m"; under a minute reads "1m". */
export function coarseSpan(ms: number): string {
  return formatDuration(Math.max(60_000, Math.ceil(ms / 60_000) * 60_000), { live: true });
}

/** A span gone by, to the whole minute below it: "2m", "1h 12m". */
function agoSpan(ms: number): string {
  return formatDuration(Math.floor(ms / 60_000) * 60_000, { live: true });
}

/**
 * A wait's line (U5): what it waits for is the row's name, so this says when
 * it last looked and when it looks next; paused checks say why (the node's
 * status line, "Authentication expired · …") and keep the time left.
 */
export function watchSummary(node: WorkflowNodeDto, now: number): string | undefined {
  const watch = node.watch;
  if (node.status === 'paused') {
    if (node.statusMessage) return node.statusMessage;
    return watch?.giveUpAt !== undefined ? `Checks paused · ${coarseSpan(watch.giveUpAt - now)} left kept` : 'Checks paused';
  }
  if (!watch) return undefined;
  const parts = [
    watch.lastOutcome === 'new-activity' ? 'New activity' : watch.lastOutcome === 'terminal-state' ? 'Reached the end state' : undefined,
    watch.polls > 0 ? (now - watch.lastPollAt < 60_000 ? 'checked just now' : `checked ${agoSpan(now - watch.lastPollAt)} ago`) : 'not checked yet',
    watch.nextCheckAt !== undefined && node.status === 'running' ? `next in ${coarseSpan(watch.nextCheckAt - now)}` : undefined,
  ].filter((part): part is string => !!part);
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** When a wait gives up, for its detail: "gives up in 22h 48m". */
export function watchGiveUp(node: WorkflowNodeDto, now: number): string | undefined {
  const at = node.watch?.giveUpAt;
  if (at === undefined) return undefined;
  return node.status === 'paused' ? `gives up ${coarseSpan(at - now)} after checks resume` : `gives up in ${coarseSpan(at - now)}`;
}

/** The one running step and its activity, or the run's latest progress line; a script's wait says what it waits for (U5). */
export function workflowNow(run: WorkflowRunDtoV1, now = Date.now()): { step?: string; detail: string; runtime?: string; wait?: true } | undefined {
  if (run.status !== 'running' && run.status !== 'paused') return undefined;
  const watches = isWorkflowScriptRun(run) ? openWatches(run) : [];
  if (run.status === 'paused') {
    if (!run.statusDetail) return undefined;
    return watches.some((node) => node.status === 'paused') ? { step: 'Paused', detail: run.statusDetail, wait: true } : { detail: run.statusDetail };
  }
  if (workflowWaitsOnEvents(run)) {
    const [watch] = watches;
    const next = watch.watch?.nextCheckAt;
    const label = watch.watch?.label ?? watch.title;
    return { step: 'Waiting', detail: next !== undefined ? `${label} · next check in ${coarseSpan(next - now)}` : label, wait: true };
  }
  const active = run.nodes.filter((node) => node.status === 'running' && isWorkflowWorkNode(node));
  if (active.length === 1) {
    const [node] = active;
    return { step: node.title, detail: workflowNodeActivity(node), ...(node.runtime ? { runtime: node.runtime } : {}) };
  }
  if (active.length > 1) return { detail: `${active.length} agents: ${active.map((node) => node.title).join(', ')}` };
  const latest = run.log.at(-1)?.text ?? run.statusDetail;
  return latest ? { detail: latest } : undefined;
}

export function formatWorkflowTokens(tokens: number | undefined): string | undefined {
  if (tokens === undefined || tokens <= 0) return undefined;
  return `${formatTokenCount(tokens)} tokens`;
}

/** The run's tokens, against its hard ceiling when it has one (U9): "1.12M / 3M tokens". */
export function workflowTokensLabel(run: Pick<WorkflowRunDtoV1, 'usage' | 'limits'>): string | undefined {
  const used = run.usage?.totalTokens ?? 0;
  const limit = run.limits?.tokens;
  if (limit === undefined) return formatWorkflowTokens(used);
  return `${formatBudgetTokens(used)} / ${formatTokenCount(limit)} tokens`;
}

/** Who started a recipe's run (U10): "Started from /review-loop", "Opus 5.5 started your /compare-abc"; nothing for a plan card's Start. */
export function workflowStartedByLabel(run: Pick<WorkflowRunDtoV1, 'startedBy'>): string | undefined {
  const by = run.startedBy;
  if (!by?.recipe) return undefined;
  return by.by === 'agent' ? `${by.model ?? 'An agent'} started your /${by.recipe}` : `Started from /${by.recipe}`;
}

/** The runtimes a run's steps use, first use first (U1): the run's list, else its nodes'. */
export function workflowRuntimes(run: Pick<WorkflowRunDtoV1, 'runtimes' | 'nodes'>): string[] {
  if (run.runtimes?.length) return run.runtimes;
  return [...new Set(run.nodes.flatMap((node) => (node.runtime ? [node.runtime] : [])))];
}
