import React, { useRef, useState } from 'react';
import { isWorkflowContainerNode, isWorkflowRunTerminal, isWorkflowScriptRun, workflowProgress, type WorkflowAction, type WorkflowNodeDto, type WorkflowRunDtoV1, type WorkflowRuntime } from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { formatDurationMs } from '../toolCallGrouping';
import { capitalize } from '../toolCallGrouping/phraseText';
import { WorkflowActions } from './WorkflowRunCard';
import { useNow } from '../../../hooks/useNow';
import { formatClockTime, formatMessageTime } from '../../../lib/messageTime';
import { WorkflowApprovals } from './WorkflowApprovals';
import { CloseIcon, WorkflowIcon } from '../icons';
import { DisclosureChevron } from '../primitives';
import { StateGlyph } from '../backgroundWork/workCardParts';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useOptionalChatActions } from '../../../state/chatStore';
import {
  NODE_STATUS_LABEL,
  NODE_STATUS_TEXT_COLOR,
  RUNTIME_LABEL,
  WORKFLOW_STATUS_COLOR,
  WORKFLOW_STATUS_LABEL,
  WORKFLOW_STATUS_TEXT_COLOR,
  formatWorkflowTokens,
  nodeDurationMs,
  runNounTitle,
  watchSummary,
  workflowApprovalsHeading,
  workflowElapsedLabel,
  workflowNodeRows,
  workflowRuntimes,
  workflowStartedByLabel,
  workflowTokensLabel,
} from './workflowPresentation';
import { RuntimeDot, RuntimeNames } from './RuntimeDot';
import { WorktreeChanges } from './WorktreeChanges';
import { WorkflowSaveRow } from './WorkflowSaveRow';
import { useWorkflowScriptCommands, type WorkflowScriptRunCommands } from './workflowScriptCommands';
import { openBackgroundWork } from '../backgroundWork/backgroundWorkEvents';
import { agentRunSessionId } from '../agentRuns/agentRunSubagent';
import './WorkflowRunCard.css';

/**
 * A workflow run as a pane: the AgentRunPane header (name, status · elapsed,
 * runtime, controls, close), then WorkflowRunDetail: the definition, the
 * node tree with each node's task / now / result, the step log and the
 * final report.
 */

const MONO = 'var(--font-mono)';

/** A section's or a detail's label: a small heading (index.css .t-small-heading) in the mono face. */
const LABEL_CLASS = 't-small-heading wf-run__label';
const labelStyle: React.CSSProperties = { fontFamily: MONO, fontSize: 'var(--fs-xs)' };

function Section({ label, aside, children }: { label: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className={LABEL_CLASS} style={labelStyle}>{label}</span>
        <span aria-hidden style={{ flex: 1, borderTop: '1px solid var(--term-line)' }} />
        {aside}
      </div>
      {children}
    </section>
  );
}

function NodeGlyph({ node }: { node: WorkflowNodeDto }) {
  if (node.status === 'failed') {
    return <CloseIcon size={8} style={{ flexShrink: 0, color: 'var(--term-danger)' }} />;
  }
  if (node.status === 'queued' || node.status === 'skipped') {
    return <span aria-hidden style={{ width: 8, flexShrink: 0, color: 'var(--term-faint)', fontSize: 'var(--fs-xs)', lineHeight: 1 }}>○</span>;
  }
  // A finished node takes Background work's green ✓ (ST-19); the column keeps its width.
  return (
    <span aria-hidden style={{ width: 8, flexShrink: 0, display: 'inline-flex', alignSelf: 'center' }}>
      {node.status === 'completed'
        ? <StateGlyph state="completed" />
        : <span className={node.status === 'running' ? 'term-dot-i term-dot-i--run' : 'term-dot-i'} />}
    </span>
  );
}

const KIND_LABEL: Record<WorkflowNodeDto['kind'], string> = {
  phase: 'phase', agent: 'agent', step: 'step', parallel: 'parallel', loop: 'loop', branch: 'branch', group: 'group', watch: 'watch',
};

/** What a script step's row can do in the pane: open its own conversation (U2), check or stop a wait (U5), retry a failure (U16). */
interface NodeActions {
  openStep?: (node: WorkflowNodeDto) => void;
  commands: WorkflowScriptRunCommands;
}

function NodeActionLinks({ node, actions }: { node: WorkflowNodeDto; actions?: NodeActions }) {
  if (!actions) return null;
  const { openStep, commands } = actions;
  const wait = node.kind === 'watch' && (node.status === 'running' || node.status === 'paused');
  const links = [
    node.open && openStep ? { key: 'open', label: 'thread' in node.open ? 'open branch ›' : 'open run ›', onClick: () => openStep(node) } : null,
    wait && node.status === 'paused' && commands.refreshAuthentication ? { key: 'auth', label: 'refresh Authentication', onClick: commands.refreshAuthentication } : null,
    wait && node.status === 'running' && commands.checkWait ? { key: 'check', label: 'check now', onClick: () => commands.checkWait?.(node.id) } : null,
    wait && commands.stopWait ? { key: 'stop', label: 'stop waiting', onClick: () => commands.stopWait?.(node.id) } : null,
    node.status === 'failed' && commands.retryStep ? { key: 'retry', label: 'retry', onClick: () => commands.retryStep?.(node.id) } : null,
  ].filter((link): link is { key: string; label: string; onClick: () => void } => !!link);
  if (links.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }} data-testid="workflow-node-actions">
      {links.map((link) => (
        <button key={link.key} type="button" className="t-hover-fg workflow-pane-toggle" aria-label={`${link.label.replace(' ›', '')}: ${node.title}`} onClick={link.onClick}>{link.label}</button>
      ))}
    </div>
  );
}

/** `script`: a script run's row, whose wait says what it waits for and when it checks (U5); Claude's and Kiro's rows read as before. */
function NodeRow({ node, runtime, depth, now, script, actions }: { node: WorkflowNodeDto; runtime: WorkflowRuntime; depth: number; now: number; script: boolean; actions?: NodeActions }) {
  const container = isWorkflowContainerNode(node);
  const hasDetail = !!(node.prompt || node.result || node.error);
  const [open, setOpen] = useState(node.status === 'failed' && !!node.error);
  const duration = nodeDurationMs(node, now);
  const meta = [
    node.agentName && node.agentName !== node.title ? node.agentName : undefined,
    node.model ? modelDisplayLabel(node.runtime ?? runtime, node.model, []) : undefined,
    node.iteration !== undefined ? `iteration ${node.iteration}` : undefined,
    node.attempt !== undefined && node.attempt > 1 ? `attempt ${node.attempt}` : undefined,
    node.toolCount ? `${node.toolCount} ${node.toolCount === 1 ? 'tool' : 'tools'}` : undefined,
    formatWorkflowTokens(node.usage?.totalTokens),
  ].filter(Boolean);
  const detailId = `workflow-node-${node.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return (
    <li data-testid="workflow-node" data-node-id={node.id} data-node-status={node.status} style={{ listStyle: 'none', paddingLeft: depth * 16, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, minWidth: 0 }}>
        <NodeGlyph node={node} />
        {node.runtime && <RuntimeDot runtimeId={node.runtime} />}
        <span className={container ? 'wf-run__group-title' : undefined} style={{
          fontSize: container ? 'var(--fs-xs)' : 'var(--fs-sm)',
          fontWeight: container ? 500 : 600,
          color: node.status === 'failed' ? 'var(--term-danger-text)' : container ? 'var(--term-muted)' : 'var(--term-fg)',
          minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {node.title}
        </span>
        {!container && <span style={{ fontFamily: MONO, fontSize: 'var(--fs-2xs)', color: 'var(--term-faint)', flexShrink: 0 }}>{KIND_LABEL[node.kind]}</span>}
        {meta.length > 0 && (
          <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {meta.join(' · ')}
          </span>
        )}
        <span style={{ marginLeft: 'auto', paddingLeft: 8, display: 'inline-flex', alignItems: 'baseline', gap: 6, flexShrink: 0, fontSize: 'var(--fs-xs)' }}>
          <span style={{ color: NODE_STATUS_TEXT_COLOR[node.status] }}>{NODE_STATUS_LABEL[node.status]}</span>
          {duration !== undefined && node.status !== 'running' && <span style={{ fontFamily: MONO, color: 'var(--term-muted)' }}>{formatDurationMs(duration)}</span>}
        </span>
      </div>
      <div style={{ paddingLeft: 15, display: 'flex', flexDirection: 'column', gap: 2, marginTop: 1 }}>
        {node.status === 'running' && (node.currentTool || node.statusMessage) && (
          <div style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span style={{ color: 'var(--term-muted)' }}>now ❯ </span>
            <span style={{ color: 'var(--term-run)' }}>{node.currentTool ?? node.statusMessage}</span>
          </div>
        )}
        {script && node.kind === 'watch' && (node.status === 'running' || node.status === 'paused') ? (
          <div style={{ fontSize: 'var(--fs-xs)', color: node.status === 'paused' ? 'var(--term-waiting-text)' : 'var(--term-muted)' }}>
            {node.watch?.label && (node.watch.link
              ? <a className="wf-watch-link" href={node.watch.link} target="_blank" rel="noopener noreferrer">{node.watch.label} ↗</a>
              : node.watch.label)}
            {node.watch?.label && ' · '}{watchSummary(node, now)}
          </div>
        ) : node.status !== 'running' && node.statusMessage && !node.result && (
          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{node.statusMessage}</div>
        )}
        {hasDetail && (
          <div>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? detailId : undefined}
              aria-label={`${open ? 'Hide' : 'Show'} ${node.title} details`}
              onClick={() => setOpen((value) => !value)}
              className="t-hover-fg workflow-pane-toggle"
              data-error={node.error ? '' : undefined}
              style={{ display: 'inline-flex', gap: 6 }}
            >
              <DisclosureChevron open={open} style={{ fontSize: 'var(--fs-2xs)', color: 'var(--term-faint)' }} />
              {[node.prompt ? 'task' : undefined, node.error ? 'error' : node.result ? 'result' : undefined].filter(Boolean).join(' · ')}
            </button>
          </div>
        )}
        <NodeActionLinks node={node} actions={actions} />
        {open && hasDetail && (
          <div id={detailId} data-testid="workflow-node-detail" style={{ border: '1px solid var(--term-line)', background: 'var(--term-alt)', padding: '6px 10px 8px', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
            {node.prompt && (
              <div>
                <div className={LABEL_CLASS} style={{ ...labelStyle, fontSize: 'var(--fs-2xs)', marginBottom: 2 }}>Task</div>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-mid)', lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{node.prompt}</div>
              </div>
            )}
            {node.error && (
              <div>
                <div className={LABEL_CLASS} style={{ ...labelStyle, fontSize: 'var(--fs-2xs)', marginBottom: 2, color: 'var(--term-danger-text)' }}>Error</div>
                <pre style={{ margin: 0, fontFamily: MONO, fontSize: 'var(--fs-xs)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--term-danger-text)' }}>{node.error}</pre>
              </div>
            )}
            {node.result && (
              <div>
                <div className={LABEL_CLASS} style={{ ...labelStyle, fontSize: 'var(--fs-2xs)', marginBottom: 2 }}>Result</div>
                <MarkdownContent text={node.result} size="sm" style={{ fontSize: 'var(--fs-md)', lineHeight: 1.55 }} />
              </div>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Everything about a run below its title: description, status, approvals,
 * the definition, the node tree, the step log, the report and the footer.
 * The workflow pane puts it under its header; the Background work drawer
 * expands it in place, with the run's controls on top (`controls`).
 */
export function WorkflowRunDetail({ run, identity, now, pending, error, onAction, onAnswer, onOpenParent, controls = false, className, style }: {
  run: WorkflowRunDtoV1;
  /** The run's identity: a script run's step panes and commands need its backend. */
  identity?: AgentResourceIdentity;
  /** Clock for elapsed times (useNow). */
  now: number;
  pending?: WorkflowPendingKind;
  error?: string;
  onAction?: (action: WorkflowAction) => void;
  onAnswer?: (approvalId: string, optionId: string) => void;
  onOpenParent?: () => void;
  /** Show status · elapsed, runtime and the Pause/Resume/Stop controls first. */
  controls?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const live = !isWorkflowRunTerminal(run.status);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const chat = useOptionalChatActions();
  const script = isWorkflowScriptRun(run);
  const commands = useWorkflowScriptCommands(script && identity ? identity : null);
  const rows = workflowNodeRows(run.nodes);
  const progress = workflowProgress(run);
  const color = WORKFLOW_STATUS_TEXT_COLOR[run.status];
  const mark = WORKFLOW_STATUS_COLOR[run.status];
  const tokens = run.runtime === 'michi' ? workflowTokensLabel(run) : formatWorkflowTokens(run.usage?.totalTokens);
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run) : [];
  const runtimeLabel = runtimes.length > 0 ? <RuntimeNames runtimes={runtimes} /> : RUNTIME_LABEL[run.runtime];
  const startedBy = workflowStartedByLabel(run);
  const nodeActions: NodeActions | undefined = script ? {
    commands,
    openStep: chat && identity ? (node) => {
      if (!node.open) return;
      if ('thread' in node.open) {
        if (run.nodeId) chat.openPanesSideBySide(run.nodeId, [node.open.thread], { focusNodeId: node.open.thread });
        return;
      }
      // A step's Run opens as the subagent of the chat that started the workflow.
      if (run.nodeId) openBackgroundWork({ nodeId: run.nodeId, focus: { kind: 'subagent', sessionId: agentRunSessionId({ backendConnectionId: identity.backendConnectionId, id: node.open.run }) } });
    } : undefined,
  } : undefined;
  return (
    <div data-testid="workflow-run-detail" className={className} style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0, ...style }}>
      {controls && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span className="t-small-heading wf-run__status" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: MONO, fontSize: 'var(--fs-xs)', color, flexShrink: 0 }}>
            <span aria-hidden style={{ width: 5, height: 5, borderRadius: 'var(--ui-radius-pill)', background: mark }} />
            {capitalize(WORKFLOW_STATUS_LABEL[run.status])} · {workflowElapsedLabel(run, now)}
          </span>
          <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>{runtimeLabel}</span>
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 12, fontSize: 'var(--fs-sm)' }}>
            <WorkflowActions run={run} pending={pending} onAction={onAction} />
          </span>
        </div>
      )}
      {run.description && <div style={{ fontSize: 'var(--fs-md)', color: 'var(--term-mid)', lineHeight: 1.5 }}>{run.description}</div>}
      {run.overrides?.map((line) => <div key={line} className="wf-notice" data-testid="workflow-override" style={{ fontSize: 'var(--fs-sm)' }}>{line}</div>)}
      {startedBy && <div data-testid="workflow-started-by" style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>{startedBy}</div>}
      {(run.statusDetail && run.status !== 'running') || error ? (
        <div role={error ? 'alert' : undefined} style={{ fontSize: 'var(--fs-sm)', color: error || run.status === 'failed' ? 'var(--term-danger-text)' : run.status === 'paused' ? 'var(--term-waiting-text)' : 'var(--term-muted)' }}>
          {error ?? run.statusDetail}
        </div>
      ) : null}

      {run.approvals?.length ? (
        <Section label={script ? workflowApprovalsHeading(run.approvals) : 'Needs approval'}>
          <WorkflowApprovals run={run} busy={pending === 'answer'} onAnswer={onAnswer} />
        </Section>
      ) : null}

      {run.changes && !live && (
        <Section label="Changes">
          <WorktreeChanges changes={run.changes} commands={commands} pending={pending === 'apply' ? 'apply' : pending === 'discard' ? 'discard' : undefined}
            stepName={(nodeId) => run.nodes.find((node) => node.id === nodeId)?.title} />
        </Section>
      )}
      {run.save && !live && (run.save.saved || commands.save) && <WorkflowSaveRow save={run.save} pending={pending === 'save'} onSave={commands.save} />}

      {run.definition && (
        <Section label={run.runtime === 'claude' || script ? 'Script' : 'Inputs'} aside={(
          <button type="button" aria-expanded={definitionOpen} onClick={() => setDefinitionOpen((value) => !value)} className="t-hover-fg workflow-pane-toggle">
            {definitionOpen ? 'hide' : 'show'}
          </button>
        )}>
          {definitionOpen && (
            <pre data-testid="workflow-definition" className="term-scrollbar" style={{ margin: 0, maxHeight: 320, overflow: 'auto', border: '1px solid var(--term-line)', background: 'var(--term-alt)', padding: '8px 10px', fontFamily: MONO, fontSize: 'var(--fs-xs)', lineHeight: 1.5, color: 'var(--term-mid)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontVariantLigatures: 'none' }}>
              {run.definition}
            </pre>
          )}
        </Section>
      )}

      <Section label={runNounTitle(run.runtime)} aside={progress.total > 0 ? (
        <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: progress.running > 0 ? 'var(--term-run)' : 'var(--term-muted)' }}>
          {progress.done}/{progress.total}{progress.running > 0 ? ` · ${progress.running} running` : ''}{progress.failed > 0 ? ` · ${progress.failed} failed` : ''}
        </span>
      ) : undefined}>
        {rows.length === 0 ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>{live ? 'Waiting for the first step…' : 'The runtime reported no steps for this workflow.'}</div>
        ) : (
          <ol aria-label="Workflow steps" style={{ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
            {rows.map(({ node, depth }) => <NodeRow key={node.id} node={node} runtime={run.runtime} depth={depth} now={now} script={script} actions={nodeActions} />)}
          </ol>
        )}
      </Section>

      {run.log.length > 0 && (
        <Section label="Messages" aside={<span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{run.log.length}</span>}>
          <ol aria-label="Workflow messages" style={{ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {run.log.map((entry, index) => (
              <li key={`${entry.at}-${index}`} style={{ listStyle: 'none', display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--fs-sm)', lineHeight: 1.45, minWidth: 0 }}>
                <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)', flexShrink: 0 }}>
                  {formatClockTime(entry.at)}
                </span>
                {entry.nodeId && <span style={{ fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', flexShrink: 0 }}>{entry.nodeId}</span>}
                <span style={{ color: entry.severity === 'error' ? 'var(--term-danger-text)' : entry.severity === 'warning' ? 'var(--term-waiting-text)' : 'var(--term-mid)', overflowWrap: 'anywhere' }}>{entry.text}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {run.result && (
        <Section label="Result">
          <div data-testid="workflow-result" style={{ border: '1px solid var(--term-line)', background: 'var(--term-surface)', padding: '8px 10px' }}>
            <MarkdownContent text={run.result} size="sm" style={{ fontSize: 'var(--fs-lg)', lineHeight: 1.55 }} />
          </div>
        </Section>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)', borderTop: '1px solid var(--term-line)', paddingTop: 8 }}>
        <span>{runtimeLabel}</span>
        <span aria-hidden>·</span>
        <span>{run.nativeId}</span>
        {tokens && (<><span aria-hidden>·</span><span>{tokens}</span></>)}
        {run.usage?.toolUses ? (<><span aria-hidden>·</span><span>{run.usage.toolUses} tools</span></>) : null}
        <span aria-hidden>·</span>
        <span>started {formatMessageTime(run.startedAt, new Date(now))}</span>
        {onOpenParent && run.nodeId && (
          <button type="button" onClick={onOpenParent} style={{ marginLeft: 'auto', border: 0, padding: 0, background: 'transparent', color: 'var(--term-accent-text)', font: 'inherit', cursor: 'pointer' }}>
            ↰ Open chat
          </button>
        )}
      </div>
    </div>
  );
}

export function WorkflowRunPane({ contentRef, run, identity, pending, error, onClose, onAction, onAnswer, onOpenParent }: {
  contentRef?: React.RefObject<HTMLElement | null>;
  run: WorkflowRunDtoV1;
  identity?: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  onClose: () => void;
  onAction?: (action: WorkflowAction) => void;
  onAnswer?: (approvalId: string, optionId: string) => void;
  onOpenParent?: () => void;
}) {
  const live = !isWorkflowRunTerminal(run.status);
  const now = useNow(1_000, live);
  const color = WORKFLOW_STATUS_TEXT_COLOR[run.status];
  const mark = WORKFLOW_STATUS_COLOR[run.status];
  const closeRef = useRef<HTMLButtonElement>(null);
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run) : [];
  return (
    <section ref={contentRef} data-testid="workflow-run-pane" style={{ display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', background: 'var(--term-bg)', color: 'var(--term-fg)', fontFamily: 'var(--ui-font)' }}>
      <header style={{ height: 36, display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--term-line)', padding: '0 12px', background: 'var(--term-surface)', flexShrink: 0, minWidth: 0 }}>
        <WorkflowIcon size="sm" style={{ color: 'var(--term-mauve)', flexShrink: 0 }} />
        <span style={{ color: 'var(--term-fg)', fontSize: 'var(--fs-lg)', fontWeight: 700, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{run.name}</span>
        <span className="t-small-heading wf-run__status" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: MONO, fontSize: 'var(--fs-xs)', color, flexShrink: 0 }}>
          <span aria-hidden style={{ width: 5, height: 5, borderRadius: 'var(--ui-radius-pill)', background: mark }} />
          {capitalize(WORKFLOW_STATUS_LABEL[run.status])} · {workflowElapsedLabel(run, now)}
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ fontFamily: MONO, fontSize: 'var(--fs-sm)', color: 'var(--term-muted)', flexShrink: 0 }}>{runtimes.length > 0 ? <RuntimeNames runtimes={runtimes} /> : RUNTIME_LABEL[run.runtime]}</span>
        <span style={{ display: 'inline-flex', gap: 12, fontSize: 'var(--fs-md)' }}>
          <WorkflowActions run={run} pending={pending} onAction={onAction} focusFallback={() => closeRef.current} />
        </span>
        <button ref={closeRef} type="button" aria-label="Close workflow pane" onClick={onClose}
          style={{ border: 0, background: 'transparent', color: 'var(--term-muted)', cursor: 'pointer', display: 'inline-flex' }}><CloseIcon /></button>
      </header>

      <WorkflowRunDetail
        run={run}
        identity={identity}
        now={now}
        pending={pending}
        error={error}
        onAction={onAction}
        onAnswer={onAnswer}
        onOpenParent={onOpenParent}
        className="term-scrollbar"
        style={{ overflowY: 'auto', padding: '14px 16px 18px', flex: 1 }}
      />
    </section>
  );
}
