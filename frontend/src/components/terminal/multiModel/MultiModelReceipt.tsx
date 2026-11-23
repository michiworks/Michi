import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  parseMultiModelProposalResult,
  parsePresetDraftResult,
  type MultiModelGraphProposalResult,
  type MultiModelProposalResult,
  type PresetDraftProposalResult,
} from 'michi-shared';
import type { ToolCallState } from '../../../state/chatTypes';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import {
  useOptionalWorkflowDomain,
  useRefetchPartialWorkflowRun,
  useWorkflowRun,
  workflowRunKey,
} from '../../../state/workflowDomain';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../lib/turnPageReceipt';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { openWorkflowRunDrawer } from '../backgroundWork/backgroundWorkEvents';
import { ForkIcon } from '../icons';
import { MultiModelRunCard, type DrawerFocus } from './MultiModelRunCard';
import { GraphPlanCard } from './graph/GraphPlanCard';
import { GraphProgressCard } from './graph/GraphProgressCard';
import { GraphTimelineDrawer } from './graph/GraphTimeline';
import { PresetSaveCard } from './graph/PresetSaveCard';
import { UnsupportedPlanCard } from './graph/UnsupportedPlanCard';
import { useGraphCommands } from './graph/useGraphCommands';

/**
 * Under a reply: the card of each multi-model or workflow plan its tool
 * calls proposed, and the save card of each workflow preset they drafted.
 * A workflow plan the agent revised in place since is one line here, as is
 * a draft drafted again; the reply that proposed the revision has the card. A proposal
 * is known by the call's output, never its input: Crew's michi_call_tool
 * input with five long prompts is past ACP's 16 KB cut and no longer
 * parses, while the result stays short and whole.
 */

const TOOL_NAMES = ['propose_multi_model_plan', 'michi_call_tool'] as const;

/**
 * The workspace feed's first snapshot normally brings the run; a run it left
 * out is fetched after the first delay, and a failed fetch is tried again
 * after each next one (backing off, then a Retry link).
 */
const MISSING_RUN_LOAD_DELAYS_MS = [1_500, 3_000, 6_000, 12_000] as const;

/** The missing run's fetch: waiting for attempt `n`, failed every attempt, or a Retry in flight. */
type MissingRunLoad = { attempt: number } | 'failed' | 'retrying';

type Proposal = MultiModelProposalResult | MultiModelGraphProposalResult;

/** The results `parse` reads among a reply's completed propose calls, in call order. */
function parseResults<T>(tools: readonly ToolCallState[], parse: (value: unknown) => T | null): T[] {
  return tools.flatMap((tool) => {
    if (tool.status !== 'completed' || !michiToolNamed(tool, TOOL_NAMES)) return [];
    const values = normalizeToolResultEnvelope(tool.output);
    for (let i = values.length - 1; i >= 0; i -= 1) {
      const result = parse(values[i]);
      if (result) return [result];
    }
    return [];
  });
}

/** Each run's last preset draft among the reply's calls, as [runId, draftRevision]. */
function latestDrafts(tools: readonly ToolCallState[]): Array<[string, number]> {
  const latest = new Map<string, number>();
  for (const draft of parseResults<PresetDraftProposalResult>(tools, parsePresetDraftResult)) {
    latest.set(draft.runId, Math.max(latest.get(draft.runId) ?? 0, draft.draftRevision));
  }
  return [...latest];
}

/**
 * The highest revision of a workflow plan's run the reply's calls proposed;
 * undefined for a multi-model plan's.
 */
function proposedRevision(proposals: readonly Proposal[], runId: string): number | undefined {
  let revision: number | undefined;
  for (const proposal of proposals) {
    if (proposal.runId === runId && 'shape' in proposal) revision = Math.max(revision ?? 0, proposal.revision);
  }
  return revision;
}

/** A run that could not be fetched: one line, not an empty space under the reply. */
function MultiModelLoadError({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <article className="mm-card is-compact" data-testid="multi-model-card-error" aria-label="Multi-model plan, couldn't load">
      <span className="eb"><span className="ic"><ForkIcon /></span>Multi-model plan</span>
      <span className="msg">Couldn&apos;t load it</span>
      <button type="button" className="linkbtn" disabled={retrying} onClick={onRetry}>{retrying ? 'Loading…' : 'Retry'}</button>
    </article>
  );
}

/** A workflow plan the agent revised in place after this reply proposed it. */
function RevisedPlanLine({ title, revision }: { title: string; revision: number }) {
  return (
    <article className="workflow-run-card mm-card is-compact" data-testid="multi-model-card-revised" aria-label={`Workflow plan ${title}, revised below`}>
      <span className="eb"><span className="ic"><ForkIcon /></span>Workflow plan</span>
      <h3 className="title">{title}</h3>
      <span className="gone">Plan revised below (version {revision})</span>
    </article>
  );
}

/**
 * One card, subscribed to its own run: a multi-model plan's, or a workflow
 * plan's before Start and from Start on. `revision` is the workflow plan's
 * revision this reply proposed.
 */
const ConnectedMultiModelRunCard = React.memo(function ConnectedMultiModelRunCard({ identity, revision, readOnly }: {
  identity: AgentResourceIdentity;
  revision?: number;
  readOnly?: boolean;
}) {
  const domain = useOptionalWorkflowDomain();
  const runKey = workflowRunKey(identity);
  const { resource, pending, error } = useWorkflowRun(runKey);
  useRefetchPartialWorkflowRun(identity, resource);
  const present = !!resource;
  const [load, setLoad] = useState<MissingRunLoad>({ attempt: 0 });
  // The workflow plan's timeline drawer: unmounted until first opened, then kept so it can slide out.
  const [timeline, setTimeline] = useState<boolean | null>(null);
  const attempt = typeof load === 'object' ? load.attempt : null;
  useEffect(() => {
    if (present || !domain || attempt === null) return;
    let active = true;
    const timer = setTimeout(() => {
      domain.load(identity).catch(() => {
        if (!active) return;
        setLoad(attempt + 1 < MISSING_RUN_LOAD_DELAYS_MS.length ? { attempt: attempt + 1 } : 'failed');
      });
    }, MISSING_RUN_LOAD_DELAYS_MS[attempt]);
    return () => { active = false; clearTimeout(timer); };
  }, [present, domain, identity, attempt]);
  const retryLoad = useCallback(() => {
    if (!domain) return;
    setLoad('retrying');
    domain.load(identity).then(() => setLoad({ attempt: 0 }), () => setLoad('failed'));
  }, [domain, identity]);
  // Start refused a stale revision (revision_mismatch): the card shows the revised plan.
  const refresh = useCallback(() => { domain?.load(identity).catch(() => {}); }, [domain, identity]);
  // The run's owner is its caller chat; read it from the run, as workflow cards do.
  const ownerNodeId = resource?.value.nodeId;
  const onOpenDrawer = useMemo(() => (ownerNodeId
    ? (focus?: DrawerFocus) => openWorkflowRunDrawer(ownerNodeId, runKey, focus)
    : undefined), [ownerNodeId, runKey]);
  if (!resource) {
    return load === 'failed' || load === 'retrying' ? <MultiModelLoadError retrying={load === 'retrying'} onRetry={retryLoad} /> : null;
  }
  const graph = resource.value.multiModelGraph;
  if (!graph) {
    return <MultiModelRunCard run={resource.value} identity={identity} pending={pending} error={error} readOnly={readOnly} onOpenDrawer={onOpenDrawer} />;
  }
  if ('unsupported' in graph) return <UnsupportedPlanCard title={graph.title} />;
  if (revision !== undefined && revision < graph.planRevision) return <RevisedPlanLine title={graph.title} revision={graph.planRevision} />;
  if (graph.startedAt === undefined) {
    return <GraphPlanCard run={resource.value} identity={identity} pending={pending} error={error} readOnly={readOnly} onRefresh={refresh} />;
  }
  return (
    <>
      <GraphProgressCard run={resource.value} identity={identity} pending={pending} error={error} readOnly={readOnly} onOpenTimeline={() => setTimeline(true)} />
      {timeline !== null && <GraphTimelineDrawer run={resource.value} open={timeline} onClose={() => setTimeline(false)} />}
    </>
  );
});

/** The save card of a preset draft this reply proposed, subscribed to the run whose state keeps the draft. */
const ConnectedPresetSaveCard = React.memo(function ConnectedPresetSaveCard({ identity, draftRevision, readOnly }: {
  identity: AgentResourceIdentity;
  draftRevision: number;
  readOnly?: boolean;
}) {
  const domain = useOptionalWorkflowDomain();
  const { resource, pending, error } = useWorkflowRun(workflowRunKey(identity));
  useRefetchPartialWorkflowRun(identity, resource);
  const commands = useGraphCommands(identity);
  const present = !!resource;
  // The feed's first snapshot may leave out a run that ended long ago.
  useEffect(() => { if (!present) domain?.load(identity).catch(() => {}); }, [present, domain, identity]);
  const graph = resource?.value.multiModelGraph;
  const draft = graph && !('unsupported' in graph) ? graph.presetDraft : undefined;
  if (!draft) return null;
  // The answer wins: only a draft the user never answered folds as replaced.
  const answer = draft.answered?.find((entry) => entry.revision === draftRevision);
  return (
    <PresetSaveCard
      draft={answer ? { ...draft, name: answer.name, title: answer.title } : draft}
      overwrites={draft.overwrites}
      savedRevision={answer?.presetRevision}
      state={answer?.status ?? (draft.revision > draftRevision ? 'replaced' : draft.status)}
      pending={pending === 'save' ? 'confirm' : pending === 'discard' ? 'discard' : undefined}
      error={error}
      readOnly={readOnly || !commands}
      onConfirm={() => commands?.savePreset(draftRevision)}
      onDiscard={() => commands?.discardPreset(draftRevision)}
    />
  );
});

export function MultiModelReceipt({ tools, backendConnectionId, readOnly }: {
  tools: readonly ToolCallState[];
  backendConnectionId?: string;
  readOnly?: boolean;
}) {
  // Every tool event replaces `tools`; the identities change only with the run
  // ids, so each card's memo holds and its missing-run timer keeps running.
  const proposals = useMemo(() => parseResults<Proposal>(tools, parseMultiModelProposalResult), [tools]);
  const runIds = useMemo(() => [...new Set(proposals.map((proposal) => proposal.runId))].join('\u0000'), [proposals]);
  const runs = useMemo(() => {
    const conn = backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
    return runIds ? runIds.split('\u0000').map((id): AgentResourceIdentity => ({ backendConnectionId: conn, id })) : [];
  }, [runIds, backendConnectionId]);
  // As for runs, the identities change only with the drafts.
  const draftList = useMemo(() => JSON.stringify(latestDrafts(tools)), [tools]);
  const drafts = useMemo(() => {
    const conn = backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
    return (JSON.parse(draftList) as Array<[string, number]>)
      .map(([id, draftRevision]) => ({ identity: { backendConnectionId: conn, id } as AgentResourceIdentity, draftRevision }));
  }, [draftList, backendConnectionId]);
  if (runs.length === 0 && drafts.length === 0) return null;
  return (
    <>
      {runs.map((identity) => (
        <ConnectedMultiModelRunCard key={identity.id} identity={identity} revision={proposedRevision(proposals, identity.id)} readOnly={readOnly} />
      ))}
      {drafts.map(({ identity, draftRevision }) => (
        <ConnectedPresetSaveCard key={`draft:${identity.id}`} identity={identity} draftRevision={draftRevision} readOnly={readOnly} />
      ))}
    </>
  );
}
