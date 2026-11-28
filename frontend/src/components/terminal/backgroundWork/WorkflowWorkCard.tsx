import React, { useId, useMemo, useRef, useState } from 'react';
import {
  isWorkflowContainerNode,
  isWorkflowRunTerminal,
  isWorkflowScriptRun,
  workflowReportKey,
  type WorkflowAction,
  type WorkflowApprovalDto,
  type WorkflowNodeDto,
  type WorkflowRunDtoV1,
  type WorkflowRuntime,
  WORKFLOW_LIMITS,
} from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { useOptionalWorkflowDomain, useRefetchPartialWorkflowRun, useWorkflowRun, useWorkflowRunDetail, type LocatedWorkflowRun } from '../../../state/workflowDomain';
import { useSeenOnScreen } from '../../../hooks/useSeenOnScreen';
import { buttonAt, useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import '../workflows/runChip.css';
import './WorkflowWorkCard.css';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { resultProseVars } from '../resultProseVars';
import { firstPlainLine } from '../subagents/subagentPresentation';
import { formatDurationMs } from '../toolCallGrouping';
import { useNow } from '../../../hooks/useNow';
import { formatClockTime, formatMessageTime } from '../../../lib/messageTime';
import {
  ACTION_LABEL, RUNTIME_LABEL, RUN_NOUN, formatWorkflowTokens, nodeDurationMs, runNounTitle, watchGiveUp, watchSummary, workflowApprovalSource,
  workflowApprovalsHeading, workflowChipOf, workflowElapsedLabel, workflowNodeActivity, workflowRuntimes, workflowStartedByLabel, workflowTokensLabel,
} from '../workflows/workflowPresentation';
import { RuntimeDot, RuntimeNames, runtimeName } from '../workflows/RuntimeDot';
import { WorktreeChanges } from '../workflows/WorktreeChanges';
import { WorkflowSaveRow } from '../workflows/WorkflowSaveRow';
import { useWorkflowScriptCommands, type WorkflowScriptRunCommands } from '../workflows/workflowScriptCommands';
import { useOptionalChatActions } from '../../../state/chatStore';
import { requestSettings } from '../rail/settingsRequests';
import {
  leafLabel,
  sharedModel,
  waitingNodeIds,
  workflowCardLeaves,
  workflowDisplayName,
  type CardLeafState,
} from './workflowCardModel';
import { cardStages, defaultStage, leafStateIn, nodeTree, stageCount, stageRows, stageSubline, stageTally, type CardRow, type CardStage, type NodeTree, type StageState, type StageTally } from './workflowStages';
import { Band, INNER_RADIUS, SEGMENT_COLOR, SegmentStrip, StateGlyph, WORK_CARD, WORK_CARD_CLASS } from './workCardParts';
import { CheckIcon, CloseIcon } from '../icons';
import { DisclosureChevron } from '../primitives';
import { readResultValue } from './resultValue';
import { ResultValueView } from './ResultValueView';
import { openBackgroundWork } from './backgroundWorkEvents';
import { agentRunSessionId } from '../agentRuns/agentRunSubagent';
import { CompareWorkCard } from '../multiModel/CompareRunCard';
import { isCompareScriptRun } from '../multiModel/compareRun';

/**
 * A workflow run in the Background work drawer, as one card in the drawer's
 * band language (Subagents, Commands): its name over its status chip and
 * controls, then its plan as one band per stage (a Claude phase, or a Kiro
 * run's top-level step, loop or parallel): the stage's number, name, a
 * segment per agent, and how far it is. One stage opens at a time, on its
 * counts and its time; a stage of several agents keeps their outputs behind
 * "Show outputs", the rest list their rows at once.
 *
 * A row is its name, what it does, then its state at the end: done, failed,
 * waiting or queued as a mark, a running row as its live time. The chip
 * stays the card's one running light. A step inside a loop sits one column
 * in. On a phone a row's value goes under its name. What it runs on, its
 * tokens, id and start sit in the open card's footer.
 */

const MONO = 'var(--font-mono)';

/**
 * The subagent card's rows (SubagentCard.tsx) keep the drawer's earlier
 * columns: the glyph, the text after a 12px gap, figures ending 30px in.
 */
export const BAND_ROW = { gap: 12, textIndent: 22, padRight: 30, detailInset: 30 } as const;
const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const STATE_WORD: Record<CardLeafState, string> = {
  queued: 'queued', running: 'running', paused: 'paused', waiting: 'waiting for approval',
  completed: 'done', failed: 'failed', cancelled: 'stopped', skipped: 'skipped',
};

/** Where a stored result ends early, why. */
const CUT_NOTE = {
  run: `The run keeps the first ${WORKFLOW_LIMITS.runResult.toLocaleString('en-US')} characters of its result.`,
  claudeAgent: "Claude shares a preview of each agent's result.",
  step: `The run keeps the first ${WORKFLOW_LIMITS.result.toLocaleString('en-US')} characters of each result.`,
} as const;

/** Text shown as written: the run's script, an agent's JSON result. */
const codePanel: React.CSSProperties = {
  margin: 0, maxHeight: 320, overflow: 'auto', border: '1px solid var(--term-line)', borderRadius: 'var(--ui-radius)', background: 'var(--term-alt)', padding: '8px 10px',
  fontFamily: MONO, fontSize: 'var(--fs-xs)', lineHeight: 1.5, color: 'var(--term-mid)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontVariantLigatures: 'none',
};

function domId(runId: string, nodeId: string): string {
  return `bw-node-${`${runId}-${nodeId}`.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/** The run's full copy, while something the bulk snapshot may trim is shown. */
export function FullRun({ identity }: { identity: AgentResourceIdentity }) {
  useWorkflowRunDetail(identity);
  return null;
}

/** A card the snapshot sent as a summary reads its run whole once on screen. */
function ReadWhole({ backendConnectionId, id, resource }: { backendConnectionId: string; id: string; resource: LocatedWorkflowRun }) {
  const identity = useMemo(() => ({ backendConnectionId, id }), [backendConnectionId, id]);
  useRefetchPartialWorkflowRun(identity, resource);
  return null;
}

function StatusChip({ run, now }: { run: WorkflowRunDtoV1; now: number }) {
  const chip = workflowChipOf(run);
  const waits = chip.kind === 'needs-you';
  return (
    <span data-testid="background-workflow-status" data-chip={chip.kind} className="run-chip" style={{ background: chip.fill, color: chip.color }}>
      {chip.kind === 'waiting' && <span aria-hidden>◷</span>}
      {run.status === 'running' && chip.kind !== 'waiting' && <span aria-hidden className={waits ? 'term-dot-i' : 'term-dot-i term-dot-i--run'} />}
      {run.status === 'completed' && <CheckIcon size="sm" />}
      {run.status === 'failed' && <CloseIcon size="sm" />}
      {chip.label}
      <span className="run-chip__time">{workflowElapsedLabel(run, now)}</span>
    </span>
  );
}

/** An answer's weight: the first is the one to give, a rejection stays quiet. */
function optionVariant(kind: string | undefined, primary: boolean): 'reject' | 'primary' | undefined {
  if (kind?.startsWith('reject')) return 'reject';
  return primary ? 'primary' : undefined;
}

function CardApproval({ run, approval, busy, onAnswer }: { run: WorkflowRunDtoV1; approval: WorkflowApprovalDto; busy: boolean; onAnswer?: (approvalId: string, optionId: string) => void }) {
  const source = workflowApprovalSource(run, approval);
  return (
    <div role="group" aria-label={`${approval.kind === 'question' ? 'Answer needed' : approval.kind && approval.kind !== 'tool' ? 'Decision needed' : 'Approval needed'}: ${approval.title}`}
      data-testid="workflow-approval" data-kind={approval.kind ?? 'tool'} style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
        <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 500, color: 'var(--term-fg)', overflowWrap: 'anywhere' }}>{approval.title}</span>
        {source.label && (
          <span title={source.title} style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>
            {source.runtime && <RuntimeDot runtimeId={source.runtime} />}{source.label}
          </span>
        )}
      </div>
      {approval.detail && (
        <pre className="term-scrollbar" style={{ margin: 0, maxHeight: 140, overflow: 'auto', padding: '5px 8px', borderRadius: 'var(--ui-radius)', background: 'color-mix(in srgb, var(--term-bg) 55%, transparent)', fontFamily: MONO, fontSize: 'var(--fs-xs)', lineHeight: 1.5, color: 'var(--term-mid)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {approval.detail}
        </pre>
      )}
      {onAnswer && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {approval.options.map((option, index) => (
            <button key={option.optionId} type="button" disabled={busy} className="workflow-card-btn" data-variant={optionVariant(option.kind, index === 0)}
              onClick={() => onAnswer(approval.id, option.optionId)}>
              {option.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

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
function jsonResult(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : undefined;
  } catch {
    return /^(?:\{\s*"|\[\s*[{["])/.test(trimmed) ? indentJson(trimmed) : undefined;
  }
}

type SummaryTone = 'mid' | 'muted' | 'danger' | 'waiting';

function leafSummary(node: WorkflowNodeDto, state: CardLeafState, now: number, script: boolean): { text: string; tone: SummaryTone } | undefined {
  // A script's wait says when it looked and looks next (U5); paused checks read in the waiting hue.
  if (script && node.kind === 'watch' && (state === 'running' || state === 'paused')) {
    const text = watchSummary(node, now);
    return text ? { text, tone: state === 'paused' ? 'waiting' : 'mid' } : undefined;
  }
  if (state === 'waiting') return { text: node.needsInput ? 'Waiting for your answer' : 'Waiting for your approval', tone: 'waiting' };
  if (state === 'running' || state === 'paused') return { text: workflowNodeActivity(node), tone: 'mid' };
  if (state === 'failed') {
    const error = firstPlainLine(node.error) ?? node.statusMessage;
    return error ? { text: error, tone: 'danger' } : undefined;
  }
  if (state === 'completed') {
    // A JSON result's first line is braces and keys: it shows in the detail only.
    const result = (jsonResult(node.result) === undefined ? firstPlainLine(node.result) : undefined) ?? node.statusMessage;
    return result ? { text: result, tone: 'mid' } : undefined;
  }
  if (state === 'cancelled') return { text: 'Stopped', tone: 'muted' };
  if (state === 'skipped') return { text: 'Skipped', tone: 'muted' };
  return undefined;
}

/** What a script step's detail can do: open its own conversation (U2), and the run's commands for it (U5, U16). */
interface StepActions {
  openStep?: (node: WorkflowNodeDto) => void;
  commands: WorkflowScriptRunCommands;
}

function StepButtons({ node, actions }: { node: WorkflowNodeDto; actions?: StepActions }) {
  if (!actions) return null;
  const { openStep, commands } = actions;
  const open = node.open && openStep ? <button type="button" className="workflow-card-btn" onClick={() => openStep(node)}>{'thread' in node.open ? 'Open branch' : 'Open run'} ›</button> : null;
  const wait = node.kind === 'watch' && (node.status === 'running' || node.status === 'paused');
  const auth = wait && node.status === 'paused' && commands.refreshAuthentication;
  const buttons = [
    open,
    auth ? <button key="auth" type="button" className="workflow-card-btn" data-variant="go" onClick={commands.refreshAuthentication}>Refresh Authentication</button> : null,
    wait && !auth && commands.checkWait ? <button key="check" type="button" className="workflow-card-btn" onClick={() => commands.checkWait?.(node.id)}>Check now</button> : null,
    wait && commands.stopWait ? <button key="stop" type="button" className="workflow-card-btn" data-variant="reject" onClick={() => commands.stopWait?.(node.id)}>Stop waiting</button> : null,
    node.status === 'failed' && commands.retryStep ? <button key="retry" type="button" className="workflow-card-btn" data-variant="go" onClick={() => commands.retryStep?.(node.id)}>Retry</button> : null,
  ].filter(Boolean);
  if (buttons.length === 0) return null;
  return (
    <dd className="wf-detail-acts" data-testid="workflow-step-actions">
      {buttons.map((button, index) => <React.Fragment key={index}>{button}</React.Fragment>)}
      {node.status === 'failed' && commands.retryStep && <span className="wf-detail-note">The rest replays from the log</span>}
    </dd>
  );
}

/** A script step's runtime, model and how it runs, for its detail's meta line (U1): "Codex · GPT-6.1 · Agent Run". */
function scriptStepMeta(node: WorkflowNodeDto): string[] {
  if (!node.runtime) return [];
  const how = node.kind === 'watch' ? 'watch' : node.open ? ('thread' in node.open ? 'branch thread' : 'Agent Run') : undefined;
  return [runtimeName(node.runtime), node.model ? modelDisplayLabel(node.runtime, node.model, []) : undefined, how].filter((part): part is string => !!part);
}

function LeafDetail({ id, node, runtime, model, now, indent = 0, actions }: { id: string; node: WorkflowNodeDto; runtime: WorkflowRuntime; model?: string; now: number; indent?: number; actions?: StepActions }) {
  const duration = nodeDurationMs(node, now);
  const json = jsonResult(node.result);
  const value = useMemo(() => readResultValue(node.result), [node.result]);
  const script = scriptStepMeta(node);
  // Only a script run's details have actions; its waits say what they wait for and how often they checked (U5).
  const scriptWait = !!actions && node.kind === 'watch';
  const watch = scriptWait ? node.watch : undefined;
  const meta = [
    ...script,
    node.agentName && node.agentName !== node.title ? node.agentName : undefined,
    !node.runtime && node.model && node.model !== model ? modelDisplayLabel(runtime, node.model, []) : undefined,
    watch ? `${watch.polls} ${watch.polls === 1 ? 'check' : 'checks'}` : undefined,
    scriptWait ? watchGiveUp(node, now) : undefined,
    node.iteration !== undefined ? `iteration ${node.iteration}` : undefined,
    node.attempt !== undefined && node.attempt > 1 ? `attempt ${node.attempt}` : undefined,
    node.toolCount ? `${node.toolCount} ${node.toolCount === 1 ? 'tool' : 'tools'}` : undefined,
    formatWorkflowTokens(node.usage?.totalTokens),
    duration !== undefined ? formatDurationMs(duration) : undefined,
  ].filter(Boolean);
  // Each label over its content, all of it starting where the row's name starts.
  let first = true;
  const row = (label: string, value: React.ReactNode, color?: string) => {
    const top = first ? 4 : 10;
    first = false;
    return (
      <>
        {label && <dt style={{ margin: `${top}px 0 3px`, fontSize: 'var(--fs-xs)', color: color ?? 'var(--term-muted)' }}>{label}</dt>}
        <dd style={{ margin: label ? 0 : `${top}px 0 0`, minWidth: 0, fontSize: 'var(--fs-sm)', lineHeight: 1.5, color: 'var(--term-mid)' }}>{value}</dd>
      </>
    );
  };
  const running = node.status === 'running' || node.status === 'paused';
  return (
    <dl id={id} data-testid="workflow-node-detail" style={{ margin: `0 16px 10px ${16 + indent * 20}px`, padding: 0 }}>
      {node.prompt && row('Task', <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{node.prompt}</span>)}
      {watch?.label && row('Waits for', watch.link
        ? <a className="wf-watch-link" href={watch.link} target="_blank" rel="noopener noreferrer">{watch.label} ↗</a>
        : watch.label)}
      {running && node.currentTool && row('Now', <code style={{ display: 'block', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-fg)', background: 'var(--term-alt)', padding: '5px 8px', borderRadius: 'var(--ui-radius)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{node.currentTool}</code>)}
      {node.statusMessage && !(running && !node.currentTool) && row('Status', node.statusMessage)}
      {node.error && row('Error', <pre style={{ margin: 0, fontFamily: MONO, fontSize: 'var(--fs-xs)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--term-danger-text)' }}>{node.error}</pre>, 'var(--term-danger-text)')}
      {node.result && row('Result', value !== undefined
        ? <ResultValueView result={value} compact cutNote={runtime === 'claude' ? CUT_NOTE.claudeAgent : CUT_NOTE.step} />
        : json !== undefined
          ? <pre className="term-scrollbar" style={codePanel}>{json}</pre>
          : <MarkdownContent text={node.result} size="sm" style={{ ...resultProseVars, fontSize: 'var(--fs-md)', lineHeight: 1.55 }} />)}
      {meta.length > 0 && row('', <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{meta.join(' · ')}</span>)}
      <StepButtons node={node} actions={actions} />
    </dl>
  );
}

const ONE_NOUN: Record<WorkflowRuntime, string> = { claude: 'agent', kiro: 'step', michi: 'agent' };

const STAGE_WORD: Record<StageState, string> = { done: 'done', failed: 'failed', running: 'running', waiting: 'waiting for you', watch: 'waiting on an event', queued: 'queued', stopped: 'stopped' };

/** A stage's number on its band, in its state's colour: filled once done or failed, outlined while it runs or waits, quiet before. */
function StageNumber({ n, state }: { n: number; state: StageState }) {
  return <span aria-hidden className="wf-stage-n" data-state={state}>{n}</span>;
}

/** One segment per state, as wide as its share: a stage of more agents than the band has segments for. */
function ShareBar({ states }: { states: readonly CardLeafState[] }) {
  const order: CardLeafState[] = ['completed', 'failed', 'waiting', 'paused', 'running', 'queued', 'skipped', 'cancelled'];
  const counts = order.map((state) => [state, states.filter((value) => value === state).length] as const).filter(([, count]) => count > 0);
  return (
    <div aria-hidden className="wf-share">
      {counts.map(([state, count]) => <span key={state} style={{ flexGrow: count, background: SEGMENT_COLOR[state] }} />)}
    </div>
  );
}

/** The band draws a segment per agent up to this many, then their shares. */
const SEGMENTS_MAX = 48;

function StageSegments({ tally }: { tally: StageTally }) {
  // A stage still to come has no agents yet: its band is its number and name.
  if (tally.total === 0) return <span />;
  if (tally.total > SEGMENTS_MAX) return <ShareBar states={tally.states} />;
  return <SegmentStrip segments={tally.states.map((state, index) => ({ key: String(index), state }))} fixed />;
}

/** What the band says after its segments: a running stage's done/total or a loop's round, a finished one's size. */
function stageBandCount(run: WorkflowRunDtoV1, tree: NodeTree, stage: CardStage, waiting: ReadonlySet<string>, tally: StageTally): { text: string; failed: number } {
  const { text, failed } = stageCount(run, tree, stage, waiting);
  if (text) return { text, failed };
  const ended = stage.state === 'done' || stage.state === 'failed' || stage.state === 'stopped';
  return { text: ended && tally.total > 1 ? String(tally.total) : '', failed };
}

/** The open stage's counts, a dot in each state's segment colour; their total only when the band above does not say it. */
function StageCounts({ tally, total }: { tally: StageTally; total: boolean }) {
  const parts: Array<[CardLeafState, number, string]> = [
    ['waiting', tally.waiting, 'waiting for you'], ['failed', tally.failed, 'failed'], ['completed', tally.done, 'done'],
    ['running', tally.running, 'running'], ['queued', tally.queued, 'queued'],
  ];
  return (
    <p className="wf-counts" data-testid="workflow-stage-counts">
      {parts.filter(([, count]) => count > 0).map(([state, count, word]) => (
        <span key={state} className="wf-count" data-state={state}>
          <span aria-hidden className="wf-count-dot" style={{ background: SEGMENT_COLOR[state] }} />
          <span className="wf-count-n">{count}</span> {word}
        </span>
      ))}
      {total && <span className="wf-count-total"><span className="sr-only">In all </span>{tally.total}</span>}
    </p>
  );
}

/** A stage's time: its own, else from its first agent's start to its last one's end, or now. */
function stageDurationMs(stage: CardStage, now: number): number | undefined {
  const own = stage.node ? nodeDurationMs(stage.node, now) : undefined;
  if (own !== undefined) return own;
  const starts = stage.leaves.map((leaf) => leaf.startedAt).filter((at): at is number => at !== undefined);
  if (starts.length === 0) return undefined;
  const open = stage.leaves.some((leaf) => leaf.endedAt === undefined && leaf.startedAt !== undefined);
  const end = open ? now : Math.max(...stage.leaves.map((leaf) => leaf.endedAt ?? 0));
  return Math.max(0, end - Math.min(...starts));
}

interface RowsProps {
  run: WorkflowRunDtoV1;
  stage: CardStage;
  rows: readonly CardRow[];
  openNodes: ReadonlySet<string>;
  onToggleNode: (nodeId: string) => void;
  onToggleGroup: (key: string) => void;
  model?: string;
  now: number;
  stacked: boolean;
  /** A script run's: its waits read as waits (U5) and its steps open and retry. Absent for Claude and Kiro runs. */
  actions?: StepActions;
}

/** A row's end: its time or count, then its state mark; a running row ends with its time, in the mark's place. */
function RowEnd({ state, tail }: { state: CardLeafState; tail?: string }) {
  return (
    <>
      <span className="wf-row-tail">{tail}</span>
      {state !== 'running' && <span className="wf-row-mark"><StateGlyph state={state} /></span>}
    </>
  );
}

function StageRows({ run, stage, rows, openNodes, onToggleNode, onToggleGroup, model, now, stacked, actions }: RowsProps) {
  const phaseTitle = stage.node?.kind === 'phase' ? stage.node.title.trim().toLowerCase() : undefined;
  const labelOf = (node: WorkflowNodeDto) => leafLabel(node, stage.node?.kind === 'phase' ? stage.node : undefined);
  // A phase's one agent named as the phase: the stage already says who it is.
  const only = rows.length === 1 && rows[0].kind === 'leaf' && phaseTitle !== undefined && labelOf(rows[0].node).toLowerCase() === phaseTitle;
  return (
    <ul className="wf-rows">
      {rows.map((row) => {
        const indent = { '--indent': row.indent } as React.CSSProperties;
        if (row.kind === 'fold' || row.kind === 'more') {
          const label = row.kind === 'fold' ? `${row.count} done` : `${row.count} more`;
          return (
            <li key={row.key}>
              <button type="button" className="t-hover-bg-alt background-work-row wf-row wf-row-group" data-stacked={stacked || undefined} style={indent}
                data-testid={row.kind === 'fold' ? 'workflow-done-fold' : 'workflow-more-rows'} aria-expanded={row.kind === 'fold' ? row.open : undefined} onClick={() => onToggleGroup(row.key)}>
                <span className="wf-row-name">{label}{row.kind === 'fold' && <DisclosureChevron open={row.open} style={{ marginLeft: 6 }} />}</span>
                {row.kind === 'fold' && <span className="wf-row-mark"><StateGlyph state="completed" /></span>}
              </button>
            </li>
          );
        }
        if (row.kind === 'loop') {
          const label = [row.node.title, STATE_WORD[row.state], row.tail].filter(Boolean).join(', ') + (row.text ? `: ${row.text}` : '');
          const name = <span className="wf-row-name">{row.node.title}<DisclosureChevron open={row.open} style={{ marginLeft: 6 }} /></span>;
          const value = row.text ? <span className="wf-row-value" data-tone={row.state === 'failed' ? 'danger' : 'mid'}>{row.text}</span> : null;
          return (
            <li key={row.key} data-testid="workflow-loop" data-node-id={row.node.id} data-node-status={row.state}>
              <button type="button" className="t-hover-bg-alt background-work-row wf-row" data-state={row.state} data-stacked={stacked || undefined} style={indent}
                aria-expanded={row.open} aria-label={label} onClick={() => onToggleGroup(row.key)}>
                {stacked
                  ? <><span className="wf-row-line">{name}<RowEnd state={row.state} tail={row.tail} /></span>{value}</>
                  : <>{name}{value ?? <span />}<RowEnd state={row.state} tail={row.tail} /></>}
              </button>
            </li>
          );
        }
        const { node, state } = row;
        const label = labelOf(node);
        const summary = leafSummary(node, state, now, !!actions);
        const id = domId(run.id, node.id);
        const open = openNodes.has(node.id);
        // Every row's figure is its time, live while it runs; tokens are in the detail.
        const duration = state === 'queued' || state === 'skipped' ? undefined : nodeDurationMs(node, now);
        const tail = only ? undefined : duration !== undefined ? formatDurationMs(duration) : undefined;
        const value = summary ? <span className="wf-row-value" data-tone={summary.tone}>{summary.text}</span> : null;
        // A script step names its runtime with a dot (U1); a wait is marked as one.
        const name = (
          <span className="wf-row-name">
            {only ? '' : (
              <>
                {actions && node.kind === 'watch' ? <span aria-hidden className="wf-row-glyph">◷</span> : node.runtime && <RuntimeDot runtimeId={node.runtime} />}
                {label}
              </>
            )}
          </span>
        );
        return (
          <li key={row.key} data-testid="workflow-node" data-node-id={node.id} data-node-status={state}>
            <button type="button" className="t-hover-bg-alt background-work-row wf-row" data-state={state} data-stacked={stacked || undefined} data-only={only || undefined} style={indent}
              aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}, ${STATE_WORD[state]}${summary ? `: ${summary.text}` : ''}`} onClick={() => onToggleNode(node.id)}>
              {stacked && !only
                ? <><span className="wf-row-line">{name}<RowEnd state={state} tail={tail} /></span>{value}</>
                : <>{name}{value ?? <span />}<RowEnd state={state} tail={tail} /></>}
            </button>
            {open && <LeafDetail id={id} node={node} runtime={run.runtime} model={model} now={now} indent={row.indent} actions={actions} />}
          </li>
        );
      })}
    </ul>
  );
}

/** The rows' name column: the longest name with its indent, within bounds. */
function nameColumn(rows: readonly CardRow[], labelOf: (node: WorkflowNodeDto) => string): string {
  const longest = Math.max(4, ...rows.map((row) => (row.kind === 'leaf' ? labelOf(row.node).length : row.kind === 'loop' ? row.node.title.length + 2 : 0) + row.indent * 3));
  return `min(${Math.min(longest, 26) + 1}ch, 38%)`;
}


export const WorkflowWorkCard = React.memo(function WorkflowWorkCard({ runKey, rowKey, expanded, onToggle }: {
  runKey: string;
  rowKey: string;
  /** The card is open on a stage (the drawer's one expanded item). */
  expanded: boolean;
  onToggle: (key: string) => void;
}) {
  const { resource, pending, error } = useWorkflowRun(runKey);
  const domain = useOptionalWorkflowDomain();
  const chat = useOptionalChatActions();
  const stacked = usePhoneLayout();
  const bodyId = useId();
  const run = resource?.value;
  const live = !!run && !isWorkflowRunTerminal(run.status);
  const now = useNow(1_000, live);
  // A failure longer than its row's one line opens on its error.
  const [openNodes, setOpenNodes] = useState<ReadonlySet<string>>(() => new Set((run?.nodes ?? []).filter((node) => node.status === 'failed' && node.error && firstPlainLine(node.error) !== node.error.trim()).map((node) => node.id)));
  /** Loops, folds and "N more" lists opened. */
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  /** The stage the user picked; until then the card follows the run. */
  const [picked, setPicked] = useState<string | null>(null);
  /** Stages whose agents' outputs are shown; closed until asked for. */
  const [openOutputs, setOpenOutputs] = useState<ReadonlySet<string>>(() => new Set());
  const [panel, setPanel] = useState<'script' | 'log' | null>(null);
  const [fullResult, setFullResult] = useState(false);
  const [resultAsJson, setResultAsJson] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  // Pause swaps for Resume, Stop may leave no control: focus goes to what took its place, else the card.
  const focusAfter = useFocusAfterAction(!!pending);
  const seen = useSeenOnScreen(cardRef, run?.partial === true);
  const result = run?.result;
  const resultValue = useMemo(() => readResultValue(result), [result]);
  const resultJson = useMemo(() => jsonResult(result), [result]);
  // A result with a report shows the report alone; the work behind it is under JSON.
  const report = useMemo(() => {
    const value = resultValue?.value;
    const key = workflowReportKey(value);
    return key === undefined ? undefined : String((value as Record<string, unknown>)[key]);
  }, [resultValue]);
  const nodes = run?.nodes;
  const tree = useMemo(() => nodeTree(nodes ?? []), [nodes]);
  const leaves = useMemo(() => workflowCardLeaves(nodes ?? []), [nodes]);
  const scriptIdentity = useMemo(() => (resource && run?.scriptPlan ? { backendConnectionId: resource.backendConnectionId, id: run.id } : null), [resource, run]);
  const scriptCommands = useWorkflowScriptCommands(scriptIdentity);
  if (!resource || !run) return null;
  // A Compare on the workflow engine is drawn as a Compare (the compare skin), never as a generic workflow.
  if (isCompareScriptRun(run)) return <CompareWorkCard runKey={runKey} rowKey={rowKey} />;

  const identity = { backendConnectionId: resource.backendConnectionId, id: run.id };
  const onAction = domain ? (action: WorkflowAction) => { void domain.act(identity, action); } : undefined;
  const onAnswer = domain ? (approvalId: string, optionId: string) => { void domain.answer(identity, approvalId, optionId); } : undefined;
  const waiting = waitingNodeIds(run);
  const stages = cardStages(run, tree, waiting, runNounTitle(run.runtime));
  const current = stages.find((stage) => stage.key === picked) ?? defaultStage(stages);
  const model = sharedModel(leaves);
  const failed = live ? leaves.filter((leaf) => leafStateIn(tree, leaf, waiting) === 'failed') : [];
  const approvals = run.approvals ?? [];
  const displayName = workflowDisplayName(run.name);
  const credits = run.usage?.credits;
  // A script run names the runtimes its steps use (U1) and its tokens against the ceiling (U9).
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run) : [];
  const meta = [
    runtimes.length > 0 ? undefined : RUNTIME_LABEL[run.runtime],
    model && runtimes.length === 0 ? modelDisplayLabel(run.runtime, model, []) : undefined,
    workflowTokensLabel(run),
    run.usage?.toolUses ? `${run.usage.toolUses} tools` : undefined,
    credits !== undefined ? `${Number(credits.toFixed(2))} credits` : undefined,
  ].filter((part): part is string => !!part);
  const startedBy = workflowStartedByLabel(run);
  const stepActions: StepActions | undefined = isWorkflowScriptRun(run) ? {
    commands: scriptCommands,
    openStep: chat ? (node) => {
      if (!node.open) return;
      if ('thread' in node.open) {
        if (run.nodeId) chat.openPanesSideBySide(run.nodeId, [node.open.thread], { focusNodeId: node.open.thread });
        return;
      }
      // A step's Run opens as the subagent of the chat that started the workflow.
      if (run.nodeId) openBackgroundWork({ nodeId: run.nodeId, focus: { kind: 'subagent', sessionId: agentRunSessionId({ backendConnectionId: resource.backendConnectionId, id: node.open.run }) } });
    } : undefined,
  } : undefined;
  const changesPending = pending === 'apply' ? 'apply' as const : pending === 'discard' ? 'discard' as const : undefined;
  const toggleSet = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const onToggleNode = (nodeId: string) => setOpenNodes((value) => toggleSet(value, nodeId));
  const onToggleGroup = (key: string) => setOpenGroups((value) => toggleSet(value, key));
  const onToggleOutputs = (key: string) => setOpenOutputs((value) => toggleSet(value, key));
  /** A closed card opens on the stage clicked; on an open one the current stage closes it, another is picked. */
  const selectStage = (stage: CardStage) => {
    if (!expanded) {
      setPicked(stage.key);
      onToggle(rowKey);
      return;
    }
    if (stage === current) {
      setPicked(null);
      onToggle(rowKey);
      return;
    }
    setPicked(stage.key);
  };
  const stageOf = (node: WorkflowNodeDto) => stages.find((stage) => stage.leaves.includes(node));
  /** The failure line's View: the card open on the stage the step failed in, its detail open. */
  const showFailure = (node: WorkflowNodeDto) => {
    const stage = stageOf(node);
    if (stage) {
      setPicked(stage.key);
      setOpenOutputs((value) => new Set(value).add(stage.key));
    }
    if (!expanded) onToggle(rowKey);
    setOpenNodes((value) => new Set(value).add(node.id));
    requestAnimationFrame(() => document.getElementById(domId(run.id, node.id))?.closest('li')?.scrollIntoView?.({ block: 'nearest' }));
  };
  const tallies = new Map(stages.map((stage) => [stage.key, stageTally(run, tree, stage, waiting)]));
  const currentTally = current ? tallies.get(current.key) : undefined;
  // A stage of several agents keeps their outputs closed; a loop, a step or a wait lists its rows, which are where it stands.
  const foldsOutputs = !!current && !!currentTally && currentTally.total > 1 && !current.waits && current.node?.kind !== 'loop' && (!current.node || isWorkflowContainerNode(current.node));
  const outputsShown = !!current && (!foldsOutputs || openOutputs.has(current.key));
  // The failure line stands in for a failed row out of sight: a closed card, another stage shown, or its outputs closed.
  const failureHidden = failed.length > 0 && (!expanded || !current || stageOf(failed[0]) !== current || !outputsShown);
  const rows = expanded && current && outputsShown ? stageRows(tree, current, { waiting, open: openGroups }) : [];
  const labelOf = (node: WorkflowNodeDto) => leafLabel(node, current?.node?.kind === 'phase' ? current.node : undefined);
  const subline = current ? stageSubline(tree, current) : undefined;
  const stageTime = current ? stageDurationMs(current, now) : undefined;
  const longResult = ((report !== undefined && !resultAsJson ? report : run.result)?.length ?? 0) > 700;
  const footerLink = (target: 'script' | 'log', label: string) => (
    <button type="button" aria-expanded={panel === target} onClick={() => setPanel((value) => (value === target ? null : target))} className="t-hover-fg workflow-card-link wf-foot-link">
      {label}
    </button>
  );

  return (
    <article
      ref={cardRef}
      data-testid="background-workflow-row"
      data-background-work-key={rowKey}
      data-run-key={runKey}
      data-active={live ? 'true' : undefined}
      aria-label={`Workflow ${run.name}, ${approvals.length > 0 ? 'needs approval' : workflowChipOf(run).label.toLowerCase()}`}
      tabIndex={-1}
      className={WORK_CARD_CLASS}
      style={WORK_CARD}
    >
      {expanded || panel !== null
        ? <FullRun identity={identity} />
        : seen && run.partial && <ReadWhole backendConnectionId={resource.backendConnectionId} id={run.id} resource={resource} />}
      <div className="wf-head">
        <div className="wf-head-top">
          <div className="wf-head-text">
            <h3 data-testid="background-workflow-title" title={run.name} className="wf-title">{displayName}</h3>
            <div className="wf-head-status"><StatusChip run={run} now={now} /></div>
          </div>
          <div ref={actionsRef} className="wf-head-acts">
            {onAction && run.actions.map((action, index) => (
              <button key={action} type="button" disabled={!!pending} aria-busy={pending === action || undefined} className="workflow-card-btn"
                onClick={() => { focusAfter(() => buttonAt(actionsRef.current, index) ?? cardRef.current); onAction(action); }} aria-label={`${ACTION_LABEL[action]} workflow ${run.name}`}>
                {pending === action ? `${ACTION_LABEL[action]}…` : ACTION_LABEL[action]}
              </button>
            ))}
          </div>
        </div>
        {/* The plan in words, two lines at most, open or closed: opening a stage moves no band. */}
        {run.description && run.description !== run.name && <p className="wf-description" data-quiet={expanded ? undefined : ''} title={run.description}>{run.description}</p>}
        {run.overrides?.map((line) => <p key={line} className="wf-status-detail wf-notice" data-testid="workflow-override">{line}</p>)}
        {startedBy && (
          <p className="wf-status-detail" data-testid="workflow-started-by">
            {startedBy} · <button type="button" className="t-hover-fg workflow-card-link wf-foot-link" onClick={() => requestSettings('workflows')}>Settings › Workflows</button>
          </p>
        )}
        {run.statusDetail && run.status !== 'running' && (
          <p className="wf-status-detail" data-tone={run.status === 'failed' ? 'danger' : run.status === 'paused' ? 'waiting' : undefined}>{run.statusDetail}</p>
        )}
        {error && <p role="alert" className="wf-status-detail" data-tone="danger">{error}</p>}
        {approvals.length > 0 && (
          <div data-testid="workflow-approvals" style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: INNER_RADIUS, border: '1px solid color-mix(in srgb, var(--term-select) 45%, transparent)', background: 'color-mix(in srgb, var(--term-select-f) 70%, transparent)' }}>
            <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--term-waiting-text)' }}>{workflowApprovalsHeading(approvals)}</div>
            {approvals.map((approval) => <CardApproval key={approval.id} run={run} approval={approval} busy={pending === 'answer'} onAnswer={onAnswer} />)}
          </div>
        )}
        {failureHidden && (
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: INNER_RADIUS, background: 'color-mix(in srgb, var(--term-danger) 11%, transparent)', fontSize: 'var(--fs-sm)', minWidth: 0 }}>
            <span style={{ flexShrink: 0, fontWeight: 600, color: 'var(--term-danger-text)' }}>× {failed.length} {failed.length === 1 ? ONE_NOUN[run.runtime] : RUN_NOUN[run.runtime]} failed</span>
            <span style={{ ...ellipsis, color: 'var(--term-mid)' }}>{leafLabel(failed[0], stageOf(failed[0])?.node)}{firstPlainLine(failed[0].error) ? ` · ${firstPlainLine(failed[0].error)}` : ''}</span>
            <button type="button" onClick={() => showFailure(failed[0])} className="t-hover-fg workflow-card-link" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 'var(--fs-sm)', textDecoration: 'underline', textUnderlineOffset: 2 }}>View</button>
          </div>
        )}
        {run.result && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: INNER_RADIUS, border: '1px solid color-mix(in srgb, var(--term-digest) 30%, var(--term-line))', background: 'var(--term-surface)' }}>
            <div data-testid="workflow-result" style={longResult && !fullResult ? { maxHeight: 220, overflow: 'hidden', maskImage: 'linear-gradient(to bottom, #000 75%, transparent)', WebkitMaskImage: 'linear-gradient(to bottom, #000 75%, transparent)' } : undefined}>
              {resultValue && !resultAsJson
                ? report !== undefined
                  ? <MarkdownContent text={report} size="sm" style={{ ...resultProseVars, fontSize: 'var(--fs-lg)', lineHeight: 1.55 }} />
                  : <ResultValueView result={resultValue} cutNote={CUT_NOTE.run} preview={run.partial} />
                : resultJson !== undefined
                  // The card's clamp and "Show full result" bound it, not a scroll box.
                  ? <pre className="term-scrollbar" style={{ ...codePanel, maxHeight: 'none' }}>{resultJson}</pre>
                  : <MarkdownContent text={run.result} size="sm" style={{ ...resultProseVars, fontSize: 'var(--fs-lg)', lineHeight: 1.55 }} />}
            </div>
            {(longResult || resultValue) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 6 }}>
                {longResult && (
                  <button type="button" onClick={() => setFullResult((value) => !value)} className="t-hover-fg workflow-card-link" style={{ fontSize: 'var(--fs-sm)' }}>
                    {fullResult ? 'Show less' : 'Show full result'}
                  </button>
                )}
                {resultValue && (
                  <button type="button" aria-pressed={resultAsJson} onClick={() => setResultAsJson((value) => !value)} className="t-hover-fg workflow-card-link"
                    style={{ marginLeft: 'auto', padding: '1px 6px', borderRadius: 'var(--ui-radius)', fontFamily: MONO, fontSize: 'var(--fs-xs)' }}>
                    JSON
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {run.changes && !live && (
          <div style={{ marginTop: 12 }}>
            <WorktreeChanges changes={run.changes} commands={scriptCommands} pending={changesPending}
              stepName={(nodeId) => run.nodes.find((node) => node.id === nodeId)?.title} />
          </div>
        )}
        {run.save && !live && (run.save.saved || scriptCommands.save) && (
          <div style={{ marginTop: 12 }}>
            <WorkflowSaveRow save={run.save} pending={pending === 'save'} onSave={scriptCommands.save} />
          </div>
        )}
      </div>

      {stages.length > 0 ? (
        <div className="wf-stages" role="group" aria-label="Stages" data-testid="workflow-stages">
          {stages.map((stage, index) => {
            const tally = tallies.get(stage.key)!;
            const count = stageBandCount(run, tree, stage, waiting, tally);
            const n = stage.n ?? index + 1;
            // A stage not begun has nothing to open: no agents, round, time or rows yet.
            const empty = tally.total === 0 && !stageSubline(tree, stage) && stageDurationMs(stage, now) === undefined
              && stageRows(tree, stage, { waiting, open: openGroups }).length === 0;
            const open = expanded && stage === current && !empty;
            // A finished stage's band shows its size alone; read out, it says what of.
            const sized = count.text && !stageCount(run, tree, stage, waiting).text ? `${count.text} ${RUN_NOUN[run.runtime]}` : count.text;
            const label = [stage.title, STAGE_WORD[stage.state], sized, count.failed > 0 ? `${count.failed} failed` : undefined].filter(Boolean).join(', ');
            return (
              <section key={stage.key} className="wf-stage-section">
                <Band
                  title={stage.title}
                  mark={<StageNumber n={n} state={stage.state} />}
                  segments={<StageSegments tally={tally} />}
                  count={count}
                  label={stage.n !== undefined ? `${stage.n}. ${label}` : label}
                  open={open}
                  controls={bodyId}
                  onClick={empty ? undefined : () => selectStage(stage)}
                  testId="workflow-stage"
                  stacked={stacked}
                  done={stage.state !== 'running' && stage.state !== 'waiting' && stage.state !== 'watch'}
                  attrs={{ 'data-stage-name': stage.title, 'data-stage-state': stage.state, 'data-current': stage === current ? '' : undefined }}
                />
                {open && (
                  <div id={bodyId} data-testid="background-workflow-agents" className="wf-body" data-stacked={stacked || undefined} style={{ '--wf-name': nameColumn(rows, labelOf) } as React.CSSProperties}>
                    {subline && <p className="wf-sub">{subline.text}{subline.note && <span className="wf-sub-note"> · {subline.note}</span>}</p>}
                    {foldsOutputs && currentTally && <StageCounts tally={currentTally} total={!count.text} />}
                    {(foldsOutputs || stageTime !== undefined) && (
                      <div className="wf-stage-foot">
                        {foldsOutputs && (
                          <button type="button" className="t-hover-fg wf-outputs-toggle" data-testid="workflow-outputs-toggle" aria-expanded={outputsShown}
                            onClick={() => onToggleOutputs(stage.key)}>
                            {outputsShown ? 'Hide outputs' : 'Show outputs'}<DisclosureChevron open={outputsShown} style={{ marginLeft: 6 }} />
                          </button>
                        )}
                        {stageTime !== undefined && <span className="wf-stage-time">{formatDurationMs(stageTime)}</span>}
                      </div>
                    )}
                    {outputsShown && <StageRows run={run} stage={stage} rows={rows} openNodes={openNodes} onToggleNode={onToggleNode} onToggleGroup={onToggleGroup} model={model} now={now} stacked={stacked} actions={stepActions} />}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <p className="wf-empty">{isWorkflowRunTerminal(run.status) ? 'The runtime reported no steps for this workflow.' : 'Waiting for the first step…'}</p>
      )}
      {expanded && (
        <div className="wf-foot">
          {(runtimes.length > 0 || meta.length > 0) && (
            // Wraps between items, never inside one, so a narrow card loses no figure.
            <span className="wf-meta" data-testid="workflow-meta">
              {runtimes.length > 0 && <><RuntimeNames runtimes={runtimes} />{meta.length > 0 && ' · '}</>}
              {meta.map((part, index) => (
                <React.Fragment key={index}>
                  {index > 0 && ' '}
                  <span className="wf-meta-part">{index < meta.length - 1 ? `${part} ·` : part}</span>
                </React.Fragment>
              ))}
            </span>
          )}
          <span>{run.nativeId}</span>
          <span aria-hidden className="wf-foot-sep">·</span>
          <span>started {formatMessageTime(run.startedAt, new Date(now))}</span>
          <span className="wf-foot-links">
            {run.definition && footerLink('script', run.runtime === 'claude' || run.scriptPlan ? 'Script' : 'Inputs')}
            {run.log.length > 0 && footerLink('log', `Log ${run.log.length}`)}
          </span>
        </div>
      )}
      {expanded && panel === 'script' && run.definition && (
        <pre data-testid="workflow-definition" className="term-scrollbar" style={{ ...codePanel, margin: '0 16px 14px' }}>
          {run.definition}
        </pre>
      )}
      {expanded && panel === 'log' && run.log.length > 0 && (
        <ol aria-label="Workflow messages" style={{ margin: '0 16px 14px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {run.log.map((entry, index) => (
            <li key={`${entry.at}-${index}`} style={{ listStyle: 'none', display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--fs-sm)', lineHeight: 1.45, minWidth: 0 }}>
              <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>
                {formatClockTime(entry.at)}
              </span>
              {entry.nodeId && <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>{entry.nodeId}</span>}
              <span style={{ color: entry.severity === 'error' ? 'var(--term-danger-text)' : entry.severity === 'warning' ? 'var(--term-waiting-text)' : 'var(--term-mid)', overflowWrap: 'anywhere' }}>{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
});
