import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatBudgetTokens,
  stepRecordOf,
  type GraphInputReceipt,
  type GraphTokens,
  type MultiModelGraphView,
  type StepRecord,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import type { AgentResourceIdentity } from '../../../../state/agentIdentity';
import { useOptionalChatActions } from '../../../../state/chatStore';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { useNow } from '../../../../hooks/useNow';
import { formatDuration } from '../../../../lib/duration';
import type { MultiModelStepPart, MultiModelStepPartPage } from '../../../../services/api/multiModelRuns';
import { DrawerShell } from '../../../ui/DrawerShell';
import MarkdownContent from '../../../MarkdownContent';
import { resultProseVars } from '../../resultProseVars';
import { readResultValue } from '../../backgroundWork/resultValue';
import { ResultValueView } from '../../backgroundWork/ResultValueView';
import { GLYPH_BOX, StateGlyph } from '../../backgroundWork/workCardParts';
import type { CardLeafState } from '../../backgroundWork/workflowCardModel';
import { ModelGlyph } from '../MultiModelModelPicker';
import {
  accessBadge,
  errorKindLabel,
  graphViewOf,
  laneLabel,
  stepChip,
  stepElapsed,
  stepName,
  stepStatusWord,
} from './graphPresentation';
import { tabStripKeyTarget } from '../../tabKeys';
import { useStepPart, type StepPartState } from './useStepPart';
import './graph.css';

/**
 * One workflow step in a drawer of its own, opened from its run's card: what
 * holds it, then tabs for what it saw (its inputs as it received them), its
 * prompt, its output (and its branch), its tools, and its usage and
 * attempts. Each comes page by page from the backend's step route; a
 * backend without it says so.
 */

type Tab = 'saw' | 'prompt' | 'output' | 'tools' | 'usage';

const TABS: ReadonlyArray<{ id: Tab; label: string; phone: string }> = [
  { id: 'saw', label: 'What it saw', phone: 'Saw' },
  { id: 'prompt', label: 'Prompt', phone: 'Prompt' },
  { id: 'output', label: 'Output', phone: 'Output' },
  { id: 'tools', label: 'Tools', phone: 'Tools' },
  { id: 'usage', label: 'Usage & attempts', phone: 'Usage' },
];

const DRAWER_WIDTH = 520;

/** A step whose clock runs: its active or waiting time grows with now. */
const IN_FLIGHT: ReadonlySet<string> = new Set(['queued', 'running', 'waiting']);

const INPUT_STATUS: Record<GraphInputReceipt['status'], string> = { used: 'Used', late: 'Arrived late', missing: 'Missing' };

/** The mark of a tool call's or an attempt's outcome, as the Background work cards draw a step's. */
const OUTCOME_STATE: Record<string, CardLeafState> = {
  pending: 'queued', queued: 'queued', running: 'running', in_progress: 'running', waiting: 'waiting', completed: 'completed', failed: 'failed',
  cancelled: 'cancelled', stopped: 'cancelled', interrupted: 'cancelled', skipped: 'skipped',
};

/** A tool call's status in words: a step's, and the runtimes' own in_progress. */
function toolStatusWord(status: string): string {
  return status === 'in_progress' ? 'Running' : stepStatusWord(status);
}

function OutcomeGlyph({ outcome }: { outcome?: string }) {
  const state = outcome ? OUTCOME_STATE[outcome] : undefined;
  return state ? <StateGlyph state={state} /> : <span aria-hidden style={GLYPH_BOX} />;
}

/** ResultValueView's note where a page ends inside the JSON. */
const OUTPUT_CUT_NOTE = 'Show more reads the rest.';

/** "38k tokens", with what went in and came out when the runtime said. */
function tokensText(tokens: GraphTokens | undefined): string | undefined {
  if (tokens?.total === undefined) return undefined;
  const split = tokens.input !== undefined && tokens.output !== undefined ? ` (${formatBudgetTokens(tokens.input)} in, ${formatBudgetTokens(tokens.output)} out)` : '';
  return `${formatBudgetTokens(tokens.total)} tokens${split}`;
}

function PartBody<T extends MultiModelStepPartPage>({ state, loadMore, retry, children }: {
  state: StepPartState;
  loadMore: () => void;
  retry: () => void;
  children: (pages: T[]) => React.ReactNode;
}) {
  if (state.status === 'loading') return <p className="gstep-quiet">Loading…</p>;
  if (state.status === 'unsupported') return <p className="gstep-quiet" data-testid="graph-step-unsupported">The backend this run is on is too old to show step details.</p>;
  if (state.status === 'failed') {
    return <p className="gstep-quiet" role="alert">{state.message} <button type="button" className="gstep-open" onClick={retry}>Try again</button></p>;
  }
  return (
    <>
      {children(state.pages as T[])}
      {state.moreError && <p className="gstep-quiet" role="alert">{state.moreError}</p>}
      {state.nextCursor && (
        <button type="button" className="gstep-more" disabled={state.loadingMore} onClick={loadMore}>{state.loadingMore ? 'Loading…' : 'Show more'}</button>
      )}
    </>
  );
}

function usePart(identity: AgentResourceIdentity, record: StepRecord, part: MultiModelStepPart, refreshKey: string) {
  return useStepPart(identity, record.stepId, part, `${record.attempt}:${refreshKey}`);
}

type PageOf<P extends MultiModelStepPartPage['part']> = Extract<MultiModelStepPartPage, { part: P }>;

/**
 * What a step read of an input, in a box of its own cut at twelve lines: a
 * longer one fades out at the cut, and Show more shows the rest in place.
 */
function InputExcerpt({ text }: { text: string }) {
  const body = useRef<HTMLPreElement>(null);
  const id = useId();
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || open) return;
    // Measured at the cut. Inside a closed <details> it has no height; the observer measures again once it opens.
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <>
      <div className="gstep-excerpt">
        <pre ref={body} id={id} className="gstep-text agent-verbatim" data-long={long || undefined} data-open={open || undefined}>{text}</pre>
      </div>
      {long && (
        <button type="button" className="gstep-open" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

function Inputs({ view, record, identity }: { view: MultiModelGraphView; record: StepRecord; identity: AgentResourceIdentity }) {
  const { state, loadMore, retry } = usePart(identity, record, 'inputs', `${record.status}:${record.inputsReceived.length}`);
  return (
    <PartBody<PageOf<'inputs'>> state={state} loadMore={loadMore} retry={retry}>
      {(pages) => {
        const entries = pages.flatMap((page) => page.entries);
        // Once every page is read, a declared input with no entry has not arrived.
        const unseen = pages.at(-1)?.nextCursor ? [] : record.inputs.filter((stepId) => !entries.some((entry) => entry.stepId === stepId));
        return (
          <>
            <ul className="gstep-rows" data-testid="graph-step-inputs">
              {entries.map((entry) => (
                <li key={entry.stepId} data-step={entry.stepId}>
                  <span className="k">{stepName(view, entry.stepId)}</span>
                  <span className={entry.status === 'missing' ? 'bad' : 'm'}>{INPUT_STATUS[entry.status]}</span>
                  {entry.status !== 'missing' && <span className="m">{entry.chars.toLocaleString('en-US')} characters{entry.truncated && ', cut to fit'}</span>}
                  {entry.reason && <span className="note">{entry.reason}</span>}
                  {entry.excerpt && (
                    <details className="note">
                      <summary>What it read</summary>
                      <InputExcerpt text={entry.excerpt} />
                    </details>
                  )}
                </li>
              ))}
              {unseen.map((stepId) => (
                <li key={stepId} data-step={stepId}>
                  <span className="k">{stepName(view, stepId)}</span>
                  <span className="m">Not received yet</span>
                </li>
              ))}
            </ul>
            {record.minInputs < record.inputs.length && (
              <p className="gstep-quiet">Goes ahead with {record.minInputs} of {record.inputs.length}.</p>
            )}
          </>
        );
      }}
    </PartBody>
  );
}

function Saw({ view, record, identity }: { view: MultiModelGraphView; record: StepRecord; identity: AgentResourceIdentity }) {
  if (record.inputs.length === 0) return <p className="gstep-quiet">This step reads no other step&apos;s answer.</p>;
  return <Inputs view={view} record={record} identity={identity} />;
}

function Prompt({ identity, record }: { identity: AgentResourceIdentity; record: StepRecord }) {
  const { state, loadMore, retry } = usePart(identity, record, 'prompt', record.turnId ?? '');
  return (
    <PartBody<PageOf<'prompt'>> state={state} loadMore={loadMore} retry={retry}>
      {(pages) => (
        <>
          {pages[0]?.source === 'plan' && <p className="gstep-quiet" style={{ marginBottom: 8 }}>As planned: the step has not been sent yet.</p>}
          <pre className="gstep-text agent-verbatim" data-testid="graph-step-text">{pages.map((page) => page.text).join('')}</pre>
        </>
      )}
    </PartBody>
  );
}

function OutputText({ text, cut }: { text: string; cut: boolean }) {
  const value = useMemo(() => readResultValue(text), [text]);
  if (!text) return <p className="gstep-quiet">No answer yet.</p>;
  if (value) return <ResultValueView result={value} compact cutNote={cut ? OUTPUT_CUT_NOTE : ''} />;
  return <div data-testid="graph-step-text"><MarkdownContent text={text} size="sm" style={{ ...resultProseVars, fontSize: 'var(--fs-md)', lineHeight: 1.55 }} /></div>;
}

function Output({ identity, record, onOpenBranch }: { identity: AgentResourceIdentity; record: StepRecord; onOpenBranch?: () => void }) {
  const { state, loadMore, retry } = usePart(identity, record, 'output', record.status);
  return (
    <>
      {onOpenBranch && (
        <p className="gstep-quiet" style={{ marginBottom: 10 }}>
          The whole turn is in its branch. <button type="button" className="gstep-open" onClick={onOpenBranch}>Open branch</button>
        </p>
      )}
      <PartBody<PageOf<'output'>> state={state} loadMore={loadMore} retry={retry}>
        {(pages) => (
          <>
            {pages[0]?.partial && <p className="gstep-quiet" data-testid="graph-step-partial" style={{ marginBottom: 8 }}>Partial: the step is still writing.</p>}
            <OutputText text={pages.map((page) => page.text).join('')} cut={!!pages.at(-1)?.nextCursor} />
          </>
        )}
      </PartBody>
    </>
  );
}

function Tools({ identity, record }: { identity: AgentResourceIdentity; record: StepRecord }) {
  const { state, loadMore, retry } = usePart(identity, record, 'log', `${record.status}:${record.toolCount ?? 0}`);
  return (
    <PartBody<PageOf<'log'>> state={state} loadMore={loadMore} retry={retry}>
      {(pages) => {
        const tools = pages.flatMap((page) => page.entries);
        if (tools.length === 0) return <p className="gstep-quiet">No tool calls.</p>;
        return (
          <ul className="gstep-rows" data-testid="graph-step-tools">
            {tools.map((tool) => (
              <li key={tool.id}>
                <OutcomeGlyph outcome={tool.awaitingApproval ? 'waiting' : tool.status} />
                <span className="k agent-verbatim">{tool.title}</span>
                {tool.awaitingApproval
                  ? <span className="need">Waiting for your approval</span>
                  : tool.status && <span className={tool.status === 'failed' ? 'bad' : 'm'}>{toolStatusWord(tool.status)}</span>}
                {tool.durationMs !== undefined && <span className="m">{formatDuration(tool.durationMs)}</span>}
              </li>
            ))}
          </ul>
        );
      }}
    </PartBody>
  );
}

function Usage({ identity, record }: { identity: AgentResourceIdentity; record: StepRecord }) {
  const { state, loadMore, retry } = usePart(identity, record, 'attempts', record.status);
  const live = { live: IN_FLIGHT.has(record.status) };
  const rows: Array<[string, string | undefined]> = [
    ['Tokens', record.tokens?.total === undefined ? undefined : formatBudgetTokens(record.tokens.total)],
    ['Credits', record.tokens?.credits?.toString()],
    ['Active', formatDuration(record.activeMs, live)],
    ['Waited on you', record.waitingMs > 0 ? formatDuration(record.waitingMs, live) : undefined],
  ];
  return (
    <>
      <dl data-testid="graph-step-usage">
        {rows.flatMap(([label, value]) => (value === undefined ? [] : [<dt key={`${label}-t`}>{label}</dt>, <dd key={`${label}-d`}>{value}</dd>]))}
      </dl>
      <PartBody<PageOf<'attempts'>> state={state} loadMore={loadMore} retry={retry}>
        {(pages) => {
          const attempts = pages.flatMap((page) => page.entries);
          return attempts.length > 0 && (
            <ul className="gstep-rows" data-testid="graph-step-attempts">
              {attempts.map((entry) => {
                // The attempt in flight is the step's own: it waits on you when the step does.
                const outcome = entry.outcome ?? record.status;
                return (
                  <li key={entry.turnId}>
                    <OutcomeGlyph outcome={outcome} />
                    <span className="k">Attempt {entry.attempt}</span>
                    <span className={entry.errorKind ? 'bad' : 'm'}>{entry.errorKind ? errorKindLabel(entry.errorKind) : stepStatusWord(outcome)}</span>
                    {entry.startedAt !== undefined && entry.endedAt !== undefined && <span className="m">{formatDuration(entry.endedAt - entry.startedAt)}</span>}
                    {tokensText(entry.tokens) && <span className="m">{tokensText(entry.tokens)}</span>}
                    {entry.error && <span className="note">{entry.error}</span>}
                  </li>
                );
              })}
            </ul>
          );
        }}
      </PartBody>
    </>
  );
}

function StepDetail({ view, record, now, identity, onOpenBranch }: {
  view: MultiModelGraphView;
  record: StepRecord;
  now: number;
  identity: AgentResourceIdentity;
  onOpenBranch?: () => void;
}) {
  const phone = usePhoneLayout();
  const ids = useId();
  const [tab, setTab] = useState<Tab>('saw');
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  // One Tab stop, the shown tab: ← and → select the one beside it, Home and End the ends,
  // and the focus goes with it (ST-20).
  const onTabKeyDown = (event: React.KeyboardEvent, from: Tab) => {
    const next = tabStripKeyTarget(event, TABS.findIndex((entry) => entry.id === from), TABS.length);
    if (next === null) return;
    event.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  };
  const lane = view.lanes.find((candidate) => candidate.key === record.lane);
  const badge = accessBadge(record.access);
  const chip = stepChip(record);
  const elapsed = stepElapsed(record, now);
  const name = stepName(view, record.stepId);
  return (
    <div className="gstep-body">
      <div className="gstep-head" data-testid="graph-step-head" data-stacked={phone || undefined}>
        <span className="who">
          {lane && <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />}
          <b>{record.laneLabel}</b> · {laneLabel(record)}
        </span>
        <span className={`gbadge ${badge.tone}`} title={badge.title}>{badge.text}</span>
        <span>{chip.word}{elapsed && ` · ${elapsed}`}</span>
      </div>
      {record.blockedBy && <p className="gstep-held" data-testid="graph-step-held">{record.blockedBy.root ?? `${name} ${record.blockedBy.text}`}</p>}
      {(record.errorKind || record.error) && (
        <p className="gstep-err">{[record.errorKind && errorKindLabel(record.errorKind), record.error].filter(Boolean).join(': ')}</p>
      )}
      <div className="gstep-tabs" role="tablist" aria-label="Step details" data-phone={phone || undefined}>
        {TABS.map((entry) => (
          <button
            key={entry.id}
            ref={(el) => { tabRefs.current[entry.id] = el; }}
            type="button"
            role="tab"
            id={`${ids}-${entry.id}`}
            className="t-underline-tab gstep-tab"
            aria-selected={tab === entry.id}
            aria-controls={`${ids}-panel`}
            tabIndex={tab === entry.id ? 0 : -1}
            onClick={() => setTab(entry.id)}
            onKeyDown={(event) => onTabKeyDown(event, entry.id)}
          >
            {phone ? entry.phone : entry.label}
          </button>
        ))}
      </div>
      <div className="gstep-panel term-scrollbar" role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${tab}`}>
        {tab === 'saw' && <Saw view={view} record={record} identity={identity} />}
        {tab === 'prompt' && <Prompt identity={identity} record={record} />}
        {tab === 'output' && <Output identity={identity} record={record} onOpenBranch={onOpenBranch} />}
        {tab === 'tools' && <Tools identity={identity} record={record} />}
        {tab === 'usage' && <Usage identity={identity} record={record} />}
      </div>
    </div>
  );
}

/** One step of the run's plan view; nothing without the view. */
export function StepDrawer({ run, identity, stepId, open, onClose, onOpenedPane }: {
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  stepId: string;
  open: boolean;
  onClose: () => void;
  /** Open branch opened the step's pane: a modal drawer under this one closes too. */
  onOpenedPane?: () => void;
}) {
  const chat = useOptionalChatActions();
  const view = graphViewOf(run);
  // stepRecordOf counts a running or waiting step's open stretch up to now: the clock ticks while the drawer shows one.
  const now = useNow(1_000, open && IN_FLIGHT.has(view?.steps.find((step) => step.id === stepId)?.status ?? 'pending'));
  if (!view) return null;
  const record = stepRecordOf(run, stepId, now);
  const child = record?.childNodeId;
  const onOpenBranch = chat && child ? () => {
    onClose();
    chat.openPanesSideBySide(view.callerNodeId, [child], { focusNodeId: child });
    onOpenedPane?.();
  } : undefined;
  // In <body>: a pane ancestor's focus dim (`filter`) would hold a fixed drawer inside the pane.
  return createPortal(
    <DrawerShell open={open} onClose={onClose} title={stepName(view, stepId)} width={DRAWER_WIDTH} aria-label={`Step ${stepName(view, stepId)}`}>
      {record
        ? <StepDetail key={stepId} view={view} record={record} now={now} identity={identity} onOpenBranch={onOpenBranch} />
        : <p className="gstep-quiet" style={{ padding: 16 }}>This step is no longer in the plan.</p>}
    </DrawerShell>,
    document.body,
  );
}
