import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { isWorkflowRunTerminal, plural, type WorkflowNodeDto, type WorkflowRunDtoV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { useWorkflowRunDetail, type LocatedWorkflowRun } from '../../../state/workflowDomain';
import { modelDisplayLabel } from '../../../lib/modelLabel';
import { formatClockTime, formatMessageTime } from '../../../lib/messageTime';
import { ActionMenu, type ActionMenuEntry } from '../../ui/ActionMenu';
import { Button } from '../../ui/controls';
import { SkeletonList } from '../../ui/Loading';
import { agentRunSessionId } from '../agentRuns/agentRunSubagent';
import { ChangeCounts } from '../agentRuns/AgentRunControls';
import { MoreIcon } from '../icons';
import { WORKFLOWS_TITLE } from '../rail/settingsPages';
import { requestSettings } from '../rail/settingsRequests';
import { ACTION_LABEL, RUNTIME_LABEL, workflowRuntimes, workflowStartedByLabel, workflowTokensLabel } from '../workflows/workflowPresentation';
import { runtimeName } from '../workflows/RuntimeDot';
import { WorkflowSaveRow } from '../workflows/WorkflowSaveRow';
import { WorktreeChanges } from '../workflows/WorktreeChanges';
import { AskBar, workflowAsks } from './AskParts';
import { InsideBody, InsideHead, StatusLine } from './InsideBody';
import { HeaderActions, useInside } from './insideContext';
import { MultiModelInside, type BranchFocus } from './MultiModelInside';
import { NestedWorkRows } from './NestedWorkRows';
import { stageAt, useRunStages } from './StageTicks';
import { useWorkflowControls } from './useWorkflowControls';
import { WorkClock, WorkTime } from './workClock';
import { sharedModel, workflowCardLeaves, workflowDisplayName, leafLabel } from './workflowCardModel';
import { WorkflowResult } from './WorkflowResult';
import { changedFiles, changesTitle } from './workflowText';
import { WorkflowStages, newStageMemory, type StageMemory } from './WorkflowStageList';
import { leafStateIn } from './workflowStages';
import { StepActions, WorkflowStepPage } from './WorkflowStep';
import { isMultiModelRun, workflowState } from './workItems';

/** What a workflow's page keeps while the drawer is on one of its agents. */
export interface WorkflowMemory { stages: StageMemory; scrollTop: number }
export function newWorkflowMemory(): WorkflowMemory { return { stages: newStageMemory(), scrollTop: 0 }; }

/** The run a runKey names (workflowRunKey). */
function runIdentityOf(runKey: string): AgentResourceIdentity {
  const [backendConnectionId, id] = JSON.parse(runKey) as [string, string];
  return { backendConnectionId, id };
}

/** A workflow, read whole while it is shown; `children` draws it. */
function WholeRun({ runKey, testId, children }: { runKey: string; testId: string; children: (located: LocatedWorkflowRun) => React.ReactNode }) {
  const identity = useMemo(() => runIdentityOf(runKey), [runKey]);
  const { resource, missing } = useWorkflowRunDetail(identity);
  if (resource) return <>{children(resource)}</>;
  return <InsideBody testId={testId}>{missing ? <p className="bgw-empty">This workflow is no longer here</p> : <SkeletonList rows={3} label="Loading…" slowAfterMs={false} />}</InsideBody>;
}

/** A workflow or multi-model run, as a page. */
export function WorkflowInside({ nodeId, runKey, memory, focus }: { nodeId: string; runKey: string; memory: WorkflowMemory; focus?: BranchFocus }) {
  return (
    <WholeRun runKey={runKey} testId="background-work-workflow">
      {(located) => (isMultiModelRun(located.value)
        ? <MultiModelInside located={located} runKey={runKey} focus={focus} />
        : <WorkflowPage nodeId={nodeId} located={located} runKey={runKey} memory={memory} />)}
    </WholeRun>
  );
}

function WorkflowPage({ nodeId, located, runKey, memory }: { nodeId: string; located: LocatedWorkflowRun; runKey: string; memory: WorkflowMemory }) {
  const { enter, close } = useInside();
  const { run, script, pending, error, act, answer } = useWorkflowControls(located, runKey);
  const progress = useRunStages(run);
  const live = !isWorkflowRunTerminal(run.status);
  const state = workflowState(run, live);
  const { stages } = progress;
  const [panel, setPanel] = useState<Panel | null>(null);
  const name = workflowDisplayName(run.name);
  const openAgent = (node: WorkflowNodeDto) => {
    if (node.open && 'run' in node.open) {
      const sessionId = agentRunSessionId({ backendConnectionId: located.backendConnectionId, id: node.open.run });
      enter({ at: 'item', ref: { nodeId, focus: { kind: 'subagent', sessionId } }, step: { runKey, stepId: node.id } }, name);
    } else enter({ at: 'step', nodeId, runKey, stepId: node.id }, name);
  };
  const paused = run.status === 'paused' && state !== 'waiting';
  const word = paused ? 'Paused' : state === 'running' && stages.length > 1 ? `Stage ${stageAt(stages)} of ${stages.length}` : undefined;
  const detail = run.statusDetail && run.status !== 'running' ? run.statusDetail : undefined;
  return (
    <WorkClock ticking={live}>
      <HeaderActions>
        {act && run.actions.map((action) => (
          <Button key={action} variant="ghost" className="bgw-stop" busy={pending === action} busyLabel={`${ACTION_LABEL[action]}…`} aria-disabled={!!pending || undefined}
            onClick={() => { if (!pending) act(action); }}>{action === 'retry' ? 'Try again' : ACTION_LABEL[action]}</Button>
        ))}
        <MoreMenu run={run} onPanel={setPanel} />
      </HeaderActions>
      {error && <div role="alert" className="bgw-notice bgw-error">{error}</div>}
      <InsideBody testId="background-work-workflow" memory={memory} bar={<AskBar asks={workflowAsks(run, pending === 'answer', answer)} />}>
        <InsideHead kind="workflow" seed={run.id} state={state} title={name}
          status={<StatusLine state={state} word={word} time={<WorkTime active={live} startedAt={run.startedAt} durationMs={run.endedAt === undefined ? undefined : Math.max(0, run.endedAt - run.startedAt)} />} />} />
        {detail && <p className="bgw-note bgw-note--head" data-tone={run.status === 'failed' ? 'failed' : undefined}>{detail}</p>}
        {run.overrides?.map((line) => <p key={line} className="bgw-note bgw-note--head" data-testid="workflow-override">{line}</p>)}
        <WorkflowStages run={run} {...progress} commands={script} memory={memory.stages} onOpenAgent={openAgent} />
        <NestedWorkRows title="Started" runId={run.id} workflow={run} nodeId={nodeId} workspaceId={run.workspaceId} backendConnectionId={located.backendConnectionId} depth={0}
          onOpenRun={(node, sessionId) => enter({ at: 'item', ref: { nodeId: node, focus: { kind: 'subagent', sessionId } } }, name)} onClose={close} />
        <WorkflowResult run={run} />
        {run.changes && !live && (
          <section className="bgw-changes" aria-label="Changes">
            <h3 className="bgw-section__title">{changesTitle(run.changes)} <span>{plural(changedFiles(run.changes).count, 'file')} <ChangeCounts value={changedFiles(run.changes)} /></span></h3>
            <WorktreeChanges inChat changes={run.changes} commands={script} pending={pending === 'apply' || pending === 'discard' ? pending : undefined}
              stepName={(id) => run.nodes.find((node) => node.id === id)?.title} />
          </section>
        )}
        {run.save && !live && (run.save.saved || script.save) && <WorkflowSaveRow save={run.save} pending={pending === 'save'} onSave={script.save} />}
        {panel && <RunPanel run={run} panel={panel} />}
        <RunMeta run={run} />
      </InsideBody>
    </WorkClock>
  );
}

/** What the page says of itself in small: who started it, what ran it, its tokens. */
function RunMeta({ run }: { run: WorkflowRunDtoV1 }) {
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run).map(runtimeName) : [RUNTIME_LABEL[run.runtime]];
  const model = sharedModel(workflowCardLeaves(run.nodes));
  const credits = run.usage?.credits;
  const said = [
    workflowStartedByLabel(run), runtimes.join(', '), model && run.runtime !== 'michi' ? modelDisplayLabel(run.runtime, model, []) : undefined,
    workflowTokensLabel(run), credits !== undefined ? `${Number(credits.toFixed(2))} credits` : undefined, formatMessageTime(run.startedAt, new Date()),
  ].filter(Boolean);
  return <p className="bgw-meta" data-testid="background-work-meta">{said.join(' · ')}</p>;
}

type Panel = 'script' | 'log';

/** The rest of what the page can show, behind ⋯; nothing where there is nothing. */
function MoreMenu({ run, onPanel }: { run: WorkflowRunDtoV1; onPanel: (panel: Panel) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const items: ActionMenuEntry[] = [
    ...(run.definition ? [{ id: 'script', label: run.runtime === 'claude' || run.scriptPlan ? 'Script' : 'Inputs', onSelect: () => onPanel('script') }] : []),
    ...(run.log.length > 0 ? [{ id: 'log', label: `Log, ${run.log.length}`, onSelect: () => onPanel('log') }] : []),
    ...(run.startedBy?.recipe ? [{ id: 'settings', label: 'Workflow settings', onSelect: () => requestSettings('skills', WORKFLOWS_TITLE) }] : []),
  ];
  if (items.length === 0) return null;
  return (
    <>
      <button ref={anchor} type="button" className="bgw-more" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}><MoreIcon size="lg" /></button>
      <AnimatePresence>{open && anchor.current && <ActionMenu key="more" anchor={anchor.current} label="More" items={items} onClose={() => setOpen(false)} />}</AnimatePresence>
    </>
  );
}

/** The script as written, or what the run logged; it comes into view when picked. */
function RunPanel({ run, panel }: { run: WorkflowRunDtoV1; panel: Panel }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest' }); }, [panel]);
  const title = panel === 'log' ? 'Log' : run.runtime === 'claude' || run.scriptPlan ? 'Script' : 'Inputs';
  return (
    <section ref={box} className="bgw-panel" aria-label={title}>
      <h3 className="bgw-section__title">{title}</h3>
      {panel === 'script' ? <pre data-testid="workflow-definition" className="bgw-output term-scrollbar">{run.definition}</pre> : (
        <ol className="bgw-log" aria-label="Workflow messages">
          {run.log.map((entry, index) => (
            <li key={`${entry.at}-${index}`} data-severity={entry.severity}><span className="bgw-log__at">{formatClockTime(entry.at)}</span><span>{entry.text}</span></li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** A step of a workflow that is not a Run of its own, as a page. */
export function WorkflowStepInside({ runKey, stepId }: { runKey: string; stepId: string }) {
  return (
    <WholeRun runKey={runKey} testId="background-work-step">
      {(located) => <StepPage located={located} runKey={runKey} stepId={stepId} />}
    </WholeRun>
  );
}

function StepPage({ located, runKey, stepId }: { located: LocatedWorkflowRun; runKey: string; stepId: string }) {
  const { run, script, pending, answer } = useWorkflowControls(located, runKey);
  const { tree, waiting, stages } = useRunStages(run);
  const node = run.nodes.find((candidate) => candidate.id === stepId);
  if (!node) return <InsideBody testId="background-work-step"><p className="bgw-empty">This step is no longer here</p></InsideBody>;
  const stage = stages.find((candidate) => candidate.leaves.includes(node))?.node;
  const asks = workflowAsks({ ...run, approvals: run.approvals?.filter((approval) => approval.nodeId === stepId) }, pending === 'answer', answer);
  return (
    <WorkClock ticking={!isWorkflowRunTerminal(run.status)}>
      <WorkflowStepPage run={run} node={node} state={leafStateIn(tree, node, waiting)} title={leafLabel(node, stage?.kind === 'phase' ? stage : undefined)} commands={script} bar={<AskBar asks={asks} />} />
    </WorkClock>
  );
}

/** Inside a workflow's agent that is a Run: running that step again. */
export function RunStepActions({ runKey, stepId }: { runKey: string; stepId: string }) {
  const { resource } = useWorkflowRunDetail(useMemo(() => runIdentityOf(runKey), [runKey]));
  return resource ? <StepActionsOf located={resource} runKey={runKey} stepId={stepId} /> : null;
}

function StepActionsOf({ located, runKey, stepId }: { located: LocatedWorkflowRun; runKey: string; stepId: string }) {
  const { run, script } = useWorkflowControls(located, runKey);
  const node = run.nodes.find((candidate) => candidate.id === stepId);
  return node ? <StepActions node={node} commands={script} /> : null;
}
