import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  isWorkflowContainerNode,
  isWorkflowRunTerminal,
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
import { ACTION_LABEL, RUNTIME_LABEL, RUN_NOUN, WORKFLOW_CHIP, WORKFLOW_NEEDS_YOU_CHIP, formatWorkflowTokens, nodeDurationMs, runNounTitle, workflowApprovalSource, workflowElapsedLabel, workflowNodeActivity } from '../workflows/workflowPresentation';
import {
  leafLabel,
  sharedModel,
  splitToolLine,
  waitingNodeIds,
  workflowCardLeaves,
  workflowDisplayName,
  type CardLeafState,
} from './workflowCardModel';
import { cardStages, defaultStage, leafStateIn, nodeTree, stageCount, stageRows, stageSubline, type CardRow, type CardStage, type NodeTree, type StageState } from './workflowStages';
import { INNER_RADIUS, SEGMENT_COLOR, StateGlyph, WORK_CARD, WORK_CARD_CLASS } from './workCardParts';
import { CheckIcon, CloseIcon } from '../icons';
import { DisclosureChevron } from '../primitives';
import { readResultValue } from './resultValue';
import { ResultValueView } from './ResultValueView';

/**
 * A workflow run in the Background work drawer, as one card: its name and
 * status chip, then what it runs on and what you can do, then one row of
 * stages (a Claude phase, or a Kiro run's top-level step, loop or
 * parallel), each a mark and its name. Open, the card shows the selected
 * stage's rows; closed, it is those two lines and the stages.
 *
 * Every text starts on one edge: the title's. A row is its name, what it
 * does, then its state at the end, in one column under the chip: done,
 * failed, waiting or queued as a mark, a running row as its live time. The
 * chip stays the card's one running light. A step inside a loop sits one
 * column in. On a phone a row's value goes under its name.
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
  const waits = (run.approvals?.length ?? 0) > 0;
  const chip = waits ? WORKFLOW_NEEDS_YOU_CHIP : WORKFLOW_CHIP[run.status];
  return (
    <span data-testid="background-workflow-status" className="run-chip" style={{ background: chip.fill, color: chip.color }}>
      {run.status === 'running' && <span aria-hidden className={waits ? 'term-dot-i' : 'term-dot-i term-dot-i--run'} />}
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
    <div role="group" aria-label={`Approval needed: ${approval.title}`} data-testid="workflow-approval" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
        <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 500, color: 'var(--term-fg)', overflowWrap: 'anywhere' }}>{approval.title}</span>
        {source.label && (
          <span title={source.title} style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>{source.label}</span>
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

/** A tool name as a small label, its argument in quiet mono. */
export function ToolLine({ line, stacked = false }: { line: string; stacked?: boolean }) {
  const { tool, arg } = splitToolLine(line);
  return (
    <span style={{ display: 'flex', alignItems: stacked ? 'flex-start' : 'center', flexDirection: stacked ? 'column' : 'row', gap: stacked ? 3 : 6, minWidth: 0, flex: 1 }}>
      {tool && <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', lineHeight: '16px', padding: '0 5px', borderRadius: 'var(--ui-radius-sm)', background: 'var(--term-alt)', color: 'var(--term-mid)' }}>{tool}</span>}
      {tool && arg && ' '}
      {arg && <span style={{ ...ellipsis, maxWidth: '100%', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{arg}</span>}
    </span>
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

function leafSummary(node: WorkflowNodeDto, state: CardLeafState): { text: string; tone: SummaryTone } | undefined {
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

function LeafDetail({ id, node, runtime, model, now, indent = 0 }: { id: string; node: WorkflowNodeDto; runtime: WorkflowRuntime; model?: string; now: number; indent?: number }) {
  const duration = nodeDurationMs(node, now);
  const json = jsonResult(node.result);
  const value = useMemo(() => readResultValue(node.result), [node.result]);
  const meta = [
    node.agentName && node.agentName !== node.title ? node.agentName : undefined,
    node.model && node.model !== model ? modelDisplayLabel(runtime, node.model, []) : undefined,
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
      {running && node.currentTool && row('Now', <code style={{ display: 'block', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-fg)', background: 'var(--term-alt)', padding: '5px 8px', borderRadius: 'var(--ui-radius)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{node.currentTool}</code>)}
      {node.statusMessage && !(running && !node.currentTool) && row('Status', node.statusMessage)}
      {node.error && row('Error', <pre style={{ margin: 0, fontFamily: MONO, fontSize: 'var(--fs-xs)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--term-danger-text)' }}>{node.error}</pre>, 'var(--term-danger-text)')}
      {node.result && row('Result', value !== undefined
        ? <ResultValueView result={value} compact cutNote={runtime === 'claude' ? CUT_NOTE.claudeAgent : CUT_NOTE.step} />
        : json !== undefined
          ? <pre className="term-scrollbar" style={codePanel}>{json}</pre>
          : <MarkdownContent text={node.result} size="sm" style={{ ...resultProseVars, fontSize: 'var(--fs-md)', lineHeight: 1.55 }} />)}
      {meta.length > 0 && row('', <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{meta.join(' · ')}</span>)}
    </dl>
  );
}

/** A stage's mark in the stage row: done, failed, at work, waiting on you, to come, stopped. */
function StageMark({ state }: { state: StageState }) {
  return (
    <svg aria-hidden className="wf-stage-mark" data-state={state} viewBox="0 0 16 16" width="14" height="14">
      <circle cx="8" cy="8" r="6.4" />
      {state === 'done' && <path d="M5.3 8.3l1.8 1.8 3.7-4" />}
      {state === 'failed' && <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />}
      {(state === 'running' || state === 'waiting') && <circle className="wf-stage-mark-core" cx="8" cy="8" r="2.5" />}
      {state === 'stopped' && <rect className="wf-stage-mark-core" x="6" y="6" width="4" height="4" />}
    </svg>
  );
}

const ONE_NOUN: Record<WorkflowRuntime, string> = { claude: 'agent', kiro: 'step', michi: 'branch' };

const STAGE_WORD: Record<StageState, string> = { done: 'done', failed: 'failed', running: 'running', waiting: 'waiting for you', queued: 'queued', stopped: 'stopped' };

/**
 * The stages, one mark and name each. On a desk every stage is named; when
 * the row would wrap, finished stages give up their names first, oldest
 * first. On a phone only the current stage is named.
 */
function StageRow({ run, tree, stages, current, expanded, waiting, stacked, controls, onSelect }: {
  run: WorkflowRunDtoV1;
  tree: NodeTree;
  stages: readonly CardStage[];
  current: CardStage | undefined;
  expanded: boolean;
  waiting: ReadonlySet<string>;
  stacked: boolean;
  controls: string;
  onSelect: (stage: CardStage) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const shape = `${width}|${stages.map((stage) => `${stage.key}:${stage.state}`).join(',')}|${current?.key ?? ''}`;
  const [fit, setFit] = useState({ shape, hidden: 0 });
  const hidden = fit.shape === shape ? fit.hidden : 0;
  const quiet = stages.filter((stage) => stage.state === 'done' && stage !== current).map((stage) => stage.key);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const items = ref.current?.querySelectorAll<HTMLElement>('.wf-stage');
    if (stacked || !items || items.length < 2) return;
    const wraps = items[items.length - 1].offsetTop > items[0].offsetTop + 2;
    if (wraps && hidden < quiet.length) setFit({ shape, hidden: hidden + 1 });
  }, [stacked, hidden, quiet.length, shape]);
  const unnamed = new Set(quiet.slice(0, hidden));
  return (
    <div ref={ref} className="wf-stages" role="group" aria-label="Stages" data-testid="workflow-stages">
      {stages.map((stage, index) => {
        const { text, failed } = stageCount(run, tree, stage, waiting);
        const isCurrent = stage === current;
        const named = stacked ? isCurrent : !unnamed.has(stage.key);
        const label = [stage.title, STAGE_WORD[stage.state], text, failed > 0 ? `${failed} failed` : undefined].filter(Boolean).join(', ');
        return (
          <React.Fragment key={stage.key}>
            {index > 0 && <span aria-hidden className="wf-stage-link" />}
            <button type="button" className="wf-stage" data-testid="workflow-stage" data-stage-state={stage.state} data-current={isCurrent || undefined}
              aria-pressed={isCurrent && expanded} aria-controls={isCurrent && expanded ? controls : undefined} aria-label={label} title={stage.title} onClick={() => onSelect(stage)}>
              <StageMark state={stage.state} />
              <span className="wf-stage-name" data-hidden={named ? undefined : ''}>{stage.title}</span>
              {text && named && <span className="wf-stage-count">{text}</span>}
              {failed > 0 && <span className="wf-stage-failed">· {failed} failed</span>}
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** One segment per state, as wide as its share: how far a stage of many agents is. */
function ShareBar({ states }: { states: readonly CardLeafState[] }) {
  const order: CardLeafState[] = ['completed', 'failed', 'waiting', 'paused', 'running', 'queued', 'skipped', 'cancelled'];
  const counts = order.map((state) => [state, states.filter((value) => value === state).length] as const).filter(([, count]) => count > 0);
  return (
    <div aria-hidden className="wf-share">
      {counts.map(([state, count]) => <span key={state} style={{ flexGrow: count, background: SEGMENT_COLOR[state] }} />)}
    </div>
  );
}

/** A stage of this many agents or more draws its share bar. */
const SHARE_FROM = 5;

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

function StageRows({ run, stage, rows, openNodes, onToggleNode, onToggleGroup, model, now, stacked }: RowsProps) {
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
        const summary = leafSummary(node, state);
        const id = domId(run.id, node.id);
        const open = openNodes.has(node.id);
        // Every row's figure is its time, live while it runs; tokens are in the detail.
        const duration = state === 'queued' || state === 'skipped' ? undefined : nodeDurationMs(node, now);
        const tail = only ? undefined : duration !== undefined ? formatDurationMs(duration) : undefined;
        const value = summary ? <span className="wf-row-value" data-tone={summary.tone}>{summary.text}</span> : null;
        const name = <span className="wf-row-name">{only ? '' : label}</span>;
        return (
          <li key={row.key} data-testid="workflow-node" data-node-id={node.id} data-node-status={state}>
            <button type="button" className="t-hover-bg-alt background-work-row wf-row" data-state={state} data-stacked={stacked || undefined} data-only={only || undefined} style={indent}
              aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`${label}, ${STATE_WORD[state]}${summary ? `: ${summary.text}` : ''}`} onClick={() => onToggleNode(node.id)}>
              {stacked && !only
                ? <><span className="wf-row-line">{name}<RowEnd state={state} tail={tail} /></span>{value}</>
                : <>{name}{value ?? <span />}<RowEnd state={state} tail={tail} /></>}
            </button>
            {open && <LeafDetail id={id} node={node} runtime={run.runtime} model={model} now={now} indent={row.indent} />}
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
  if (!resource || !run) return null;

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
  const meta = [
    RUNTIME_LABEL[run.runtime],
    model ? modelDisplayLabel(run.runtime, model, []) : undefined,
    formatWorkflowTokens(run.usage?.totalTokens),
    run.usage?.toolUses ? `${run.usage.toolUses} tools` : undefined,
    credits !== undefined ? `${Number(credits.toFixed(2))} credits` : undefined,
  ].filter(Boolean).join(' · ');
  const toggleSet = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const onToggleNode = (nodeId: string) => setOpenNodes((value) => toggleSet(value, nodeId));
  const onToggleGroup = (key: string) => setOpenGroups((value) => toggleSet(value, key));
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
    if (stage) setPicked(stage.key);
    if (!expanded) onToggle(rowKey);
    setOpenNodes((value) => new Set(value).add(node.id));
    requestAnimationFrame(() => document.getElementById(domId(run.id, node.id))?.closest('li')?.scrollIntoView?.({ block: 'nearest' }));
  };
  // The failure line stands in for a failed row out of sight: a closed card, or another stage shown.
  const failureHidden = failed.length > 0 && (!expanded || !current || stageOf(failed[0]) !== current);
  const rows = expanded && current ? stageRows(tree, current, { waiting, open: openGroups }) : [];
  const labelOf = (node: WorkflowNodeDto) => leafLabel(node, current?.node?.kind === 'phase' ? current.node : undefined);
  const subline = current ? stageSubline(tree, current) : undefined;
  const shareStates = current && current.node?.kind !== 'loop' && (!current.node || isWorkflowContainerNode(current.node)) && current.leaves.length >= SHARE_FROM ? current.leaves.map((leaf) => leafStateIn(tree, leaf, waiting)) : undefined;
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
      aria-label={`Workflow ${run.name}, ${approvals.length > 0 ? 'needs approval' : WORKFLOW_CHIP[run.status].label.toLowerCase()}`}
      tabIndex={-1}
      className={WORK_CARD_CLASS}
      style={WORK_CARD}
    >
      {expanded || panel !== null
        ? <FullRun identity={identity} />
        : seen && run.partial && <ReadWhole backendConnectionId={resource.backendConnectionId} id={run.id} resource={resource} />}
      <div className="wf-head">
        <div className="wf-head-top">
          <h3 data-testid="background-workflow-title" title={run.name} className="wf-title">{displayName}</h3>
          <StatusChip run={run} now={now} />
        </div>
        {run.description && run.description !== run.name && <p className="wf-description">{run.description}</p>}
        <div ref={actionsRef} className="wf-head-meta">
          <span className="wf-meta" title={meta}>{meta}</span>
          {onAction && run.actions.map((action, index) => (
            <button key={action} type="button" disabled={!!pending} aria-busy={pending === action || undefined} className="workflow-card-btn"
              onClick={() => { focusAfter(() => buttonAt(actionsRef.current, index) ?? cardRef.current); onAction(action); }} aria-label={`${ACTION_LABEL[action]} workflow ${run.name}`}>
              {pending === action ? `${ACTION_LABEL[action]}…` : ACTION_LABEL[action]}
            </button>
          ))}
        </div>
        {run.statusDetail && run.status !== 'running' && (
          <p className="wf-status-detail" data-tone={run.status === 'failed' ? 'danger' : run.status === 'paused' ? 'waiting' : undefined}>{run.statusDetail}</p>
        )}
        {error && <p role="alert" className="wf-status-detail" data-tone="danger">{error}</p>}
        {approvals.length > 0 && (
          <div data-testid="workflow-approvals" style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: INNER_RADIUS, border: '1px solid color-mix(in srgb, var(--term-select) 45%, transparent)', background: 'color-mix(in srgb, var(--term-select-f) 70%, transparent)' }}>
            <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--term-waiting-text)' }}>Needs your approval</div>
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
      </div>

      {stages.length > 0 ? (
        <StageRow run={run} tree={tree} stages={stages} current={current} expanded={expanded} waiting={waiting} stacked={stacked} controls={bodyId} onSelect={selectStage} />
      ) : (
        <p className="wf-empty">{isWorkflowRunTerminal(run.status) ? 'The runtime reported no steps for this workflow.' : 'Waiting for the first step…'}</p>
      )}
      {expanded && current && (
        <div id={bodyId} data-testid="background-workflow-agents" className="wf-body" data-stacked={stacked || undefined} style={{ '--wf-name': nameColumn(rows, labelOf) } as React.CSSProperties}>
          {subline && <p className="wf-sub">{subline.text}{subline.note && <span className="wf-sub-note"> · {subline.note}</span>}</p>}
          {shareStates && <ShareBar states={shareStates} />}
          <StageRows run={run} stage={current} rows={rows} openNodes={openNodes} onToggleNode={onToggleNode} onToggleGroup={onToggleGroup} model={model} now={now} stacked={stacked} />
        </div>
      )}
      {expanded && (
        <div className="wf-foot">
          <span>{run.nativeId}</span>
          <span aria-hidden className="wf-foot-sep">·</span>
          <span>started {formatMessageTime(run.startedAt, new Date(now))}</span>
          <span className="wf-foot-links">
            {run.definition && footerLink('script', run.runtime === 'claude' ? 'Script' : 'Inputs')}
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
            <li key={`${entry.at}-${index}`} style={{ listStyle: 'none', display: 'flex', gap: 8, fontSize: 'var(--fs-sm)', lineHeight: 1.45, minWidth: 0 }}>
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
