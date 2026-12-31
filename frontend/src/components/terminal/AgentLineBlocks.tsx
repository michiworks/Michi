import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { LABEL_DWELL_MS, useDwell } from './useDwell';
import { TOOL_OUTPUT_MARKER_LINE } from 'michi-shared';
import { motion } from 'motion/react';
import type { SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { useDeferredToolBodies, type DeferredToolCallsStatus } from '../../state/deferredToolCalls';
import { deferredOutputNote } from './deferredOutputNote';
import { backendNow } from '../../services/backendClock';
import {
  delegationToolInfo,
  findRecoveries,
  formatDurationMs,
  formatElapsedMs,
  formatToolPayload,
  isDenied,
  isRedirected,
  isFailedStatus,
  isRunningStatus,
  isStoppedStatus,
  isTerminalStatus,
  spokenDurationMs,
  stepDetail,
  stepName,
  stepView,
  summarizeOutcome,
  summarizeWork,
  capPhrases,
  sentenceOf,
  type OutcomePhrase,
  thoughtConclusion,
  thoughtPreview,
  toolKind,
  payloadSubject,
  type PayloadSubject,
  toolDisplayTitle,
  toolDurationMs,
  toolErrorLine,
  toolExitCode,
  toolOutcomeIcon,
  toolRecord,
  toolSpanMs,
  type OutcomeIcon,
  type SubagentToolInfo,
} from './toolCallGrouping';
import { namesAnotherMachine } from './toolCallGrouping/toolMemo';
import { LineDrawerBody, LineGlyphSwap, LineSwap, useLineDrawer } from './agentBlockMotion';
import { keepDisclosureRoom, keepsDisclosureRow, trimDisclosureRoom } from './disclosureHold';
import { CopyFeedbackGlyph } from './CopyFeedbackGlyph';
import { FindHiddenContext, type FindProbe } from './findFolds';
import { SubagentSummaryLine } from './subagents/SubagentRoster';
import { useBackgroundWorkNodeId } from './backgroundWork/backgroundWorkEvents';
import { useSubagentTones } from './backgroundWork/useConversationSubagent';
import { AtWorkAgentsContext } from './subagents/atWorkAgents';
import { isAgentRunSessionId } from './agentRuns/agentRunSubagent';
import { delegationName, delegationStatus, ownGroupTools, subagentDisplayName, subagentToolStatus, subagentsForTool, type SubagentTone } from './subagents/subagentPresentation';
// A spinner appears only once a run has lasted SPINNER_DELAY_MS, then spins until the run ends.
import { DUR, SPINNER_DELAY_MS } from '../../motion/tokens';
import { useMetaChatDecorations, type MetaChatDecorations } from '../../state/metaChat/metaChatDecorations';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import {
  ChatIcon,
  CloseIcon,
  CodeIcon,
  EditIcon,
  FileIcon,
  GitCommitIcon,
  GitPushIcon,
  HandIcon,
  ListIcon,
  MergeIcon,
  SearchIcon,
  SpinnerIcon,
  StepMarkIcon,
  SubagentIcon,
  TurningChevronRightIcon,
  type IconComponent,
  type IconSize,
} from './icons';
import './AgentLineBlocks.css';

/**
 * The 'line' agent-block chrome (W2 · outcome-first, "Same Box"). Every thought,
 * call and run of calls is ONE 28px native disclosure button, live and settled:
 * a hanging icon, a lead that says what came of the run, the rest of the record
 * in muted, a failure fragment, a tabular duration and a chevron. The box never
 * changes shape; only its words do (toolCallGrouping: summarizeOutcome and the
 * phrase helpers). Opening it shows step rows (each a button that opens its
 * payload well) with the thought prose between them.
 *
 * ToolCallGroup and TermThoughtBlock render through here; grouping and
 * clustering are theirs.
 */

/** The thought preview changes at most this often. */
const THOUGHT_DWELL_MS = 600;
/** A gap between steps longer than this reads "Working…". */
const GAP_MS = 600;

/* ── Turn context: recoveries across groups, and the backend clock key ── */

export interface AgentTurnInfo {
  /** Failed call id → the later call that recovered it (findRecoveries). */
  recovered: ReadonlyMap<string, string>;
  /** Backend clock key (the assistant message id) for live timers. */
  clockKey?: string;
}

export const AgentTurnContext = createContext<AgentTurnInfo | null>(null);

/** A question or unnamed permission request waits on the run's current step. */
export const AWAITING_CURRENT_STEP = '*';

/**
 * The tool call a permission request in this pane waits on, else null.
 * AWAITING_CURRENT_STEP holds the live run for a question or unnamed permission.
 * That step reads as waiting for you, not as running: one turn signal at a
 * time (UX-AG-03).
 */
export const AwaitingApprovalContext = createContext<string | null>(null);

/**
 * The folders a pane's tool lines name their paths from: its workspace's
 * folders (TPane). A path inside one reads from that folder's name, so the
 * same file in the main checkout and in a worktree read apart.
 */
export const ToolPathRootsContext = createContext<readonly string[]>([]);

const SEP = '\u0000';

/** One stable value per turn: it changes only when a recovery appears or the turn does. */
export function useAgentTurnInfo(tools: readonly ToolCallState[], clockKey?: string): AgentTurnInfo {
  const pairs = useMemo(() => [...findRecoveries(tools)].map(([a, b]) => `${a}${SEP}${b}`).join(SEP + SEP), [tools]);
  return useMemo(() => ({
    recovered: new Map(pairs ? pairs.split(SEP + SEP).map((p) => p.split(SEP) as [string, string]) : []),
    clockKey,
  }), [pairs, clockKey]);
}

/* ── Live timing ── */

/** Re-renders at the earliest future instant (backend clock) while active. */
function useLiveTicker(active: boolean, deadlines: ReadonlyArray<number | undefined>, clockKey?: string): void {
  const [, force] = useReducer((n: number) => n + 1, 0);
  const now = backendNow(clockKey);
  const future = deadlines.filter((d): d is number => d !== undefined && d > now);
  const next = future.length ? Math.min(...future) : undefined;
  useEffect(() => {
    if (!active || next === undefined) return undefined;
    const id = window.setTimeout(force, Math.max(16, next - backendNow(clockKey) + 4));
    return () => window.clearTimeout(id);
  }, [active, next, clockKey]);
}

/**
 * Age of a live run from its durable start (backend clock), so a remount or a
 * reload resumes the same count; legacy runs without a start count from mount.
 * Ticks on whole seconds, at the spinner delay and at the end of a gap.
 */
export function useRunClock(active: boolean, startedAt: number | undefined, clockKey: string | undefined, gapSince?: number) {
  const [mountedAt] = useState(() => backendNow(clockKey));
  const start = startedAt ?? mountedAt;
  const now = backendNow(clockKey);
  const age = Math.max(0, now - start);
  useLiveTicker(active, [
    start + SPINNER_DELAY_MS,
    gapSince === undefined ? undefined : gapSince + GAP_MS,
    start + (Math.floor(age / 1000) + 1) * 1000,
  ], clockKey);
  return { age, now };
}

/** When the gap after `key`'s step began: its durable end, else when it was first seen idle. */
function useGapSince(key: string | null, endedAt: number | undefined, clockKey?: string): number | undefined {
  const [mark, setMark] = useState(() => ({ key, at: backendNow(clockKey) }));
  if (mark.key !== key) setMark({ key, at: backendNow(clockKey) });
  if (key === null) return undefined;
  return endedAt ?? (mark.key === key ? mark.at : backendNow(clockKey));
}

/* ── Glyphs (lg; decorative) ── */

export type LineGlyph = OutcomeIcon | 'spin' | 'steps' | 'thread' | 'wait' | 'dot';

/** How a step at work is marked: a spinner in the transcript, the running dot inside Background work. */
export const LiveGlyphContext = createContext<'spin' | 'dot'>('spin');

/** Thinking is the agent's own work; a delegation is a subagent's. */
const ICONS: Record<Exclude<LineGlyph, 'spin'>, IconComponent> = {
  terminal: CodeIcon,
  push: GitPushIcon,
  commit: GitCommitIcon,
  file: FileIcon,
  search: SearchIcon,
  edit: EditIcon,
  agent: SubagentIcon,
  steps: ListIcon,
  fail: CloseIcon,
  merge: MergeIcon,
  /** A conversation: the same bubble as the Conversations area (AreaRail). */
  thread: ChatIcon,
  /** A step held for your approval (UX-AG-03). */
  wait: HandIcon,
  /** Under way, where a list marks it as WorkRow does. */
  dot: LiveDot,
};

function LiveDot(props: React.ComponentProps<IconComponent>) {
  return <StepMarkIcon {...props} filled />;
}

export function Glyph({ name, size = 'lg' }: { name: LineGlyph; size?: IconSize }) {
  if (name === 'spin') {
    return <SpinnerIcon size={size} variant="line" className="agent-line-spin" data-spinner="spinning" />;
  }
  const tone = name === 'fail' ? ' is-fail' : name === 'wait' ? ' is-wait' : name === 'dot' ? ' is-run' : '';
  const Icon = ICONS[name];
  return <Icon size={size} className={`agent-line__svg${tone}`} />;
}

/** The hanging icon slot: kinds scale in and out, and a failure arriving shakes it once. */
function LineIcon({ name, size }: { name: LineGlyph; size?: IconSize }) {
  return (
    <LineGlyphSwap glyph={name} shake={name === 'fail'} className="agent-line__ico" layerClassName="agent-line__glyph">
      <Glyph name={name} size={size} />
    </LineGlyphSwap>
  );
}

/** A duration for eyes and its spelled-out form for screen readers. */
export function Duration({ text, spoken }: { text: string; spoken: string }) {
  return <><span aria-hidden>{text}</span><span className="sr-only">{spoken}</span></>;
}

export const settledDuration = (ms: number) => ({ text: formatDurationMs(ms), spoken: spokenDurationMs(ms) });
export const liveDuration = (ms: number) => ({ text: formatElapsedMs(ms), spoken: spokenDurationMs(ms, true) });

/* ── The row ── */

type RestKind = 'record' | 'error' | 'cmd' | 'thought';

export interface LineView {
  icon: LineGlyph;
  iconSize?: IconSize;
  lead: string;
  /** Lead content when it differs from `lead` (a spoken duration inside it). */
  leadNode?: React.ReactNode;
  rest?: string;
  restKind?: RestKind;
  /** `srOnly`: read to screen readers, not shown (see StepView.frag). */
  frag?: { tone: 'danger' | 'calm'; text: string; more?: string; srOnly?: boolean } | null;
  meta?: { text: string; spoken: string } | null;
  /** Settled summary: one muted sentence fitted to the line by whole phrases. */
  sentence?: { phrases: OutcomePhrase[]; dropped: number; full: string };
  /** The step waits for your approval: the waiting hue, no spinner, no clock (UX-AG-03). */
  waiting?: boolean;
}

/**
 * Fonts loading change every sentence's width while its line keeps its own:
 * each mounted FitSentence refits once they finish. `document.fonts.ready` is
 * read once here, not per sentence: reading it runs a style and layout pass,
 * which hundreds of sentences mounting (or a hidden page showing again) would
 * repeat.
 */
const fontRefits = new Set<() => void>();
let fontGeneration = 0;
let fontsWatched = false;
function watchFonts(): void {
  if (fontsWatched || typeof document === 'undefined' || !document.fonts) return;
  fontsWatched = true;
  const refitAll = () => {
    fontGeneration += 1;
    for (const refit of fontRefits) refit();
  };
  void document.fonts.ready.then(refitAll);
  document.fonts.addEventListener?.('loadingdone', refitAll);
}

let ruler: CanvasRenderingContext2D | null = null;
/**
 * Text widths in `el`'s font, from a canvas: measuring in the page writes a
 * probe and reads it back, a style and layout pass of the transcript for
 * every phrase tried in every line of an opened conversation.
 */
function textWidthIn(el: HTMLElement): (text: string) => number {
  ruler ??= document.createElement('canvas').getContext('2d');
  const pen = ruler;
  if (!pen) return () => 0;
  const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing } = getComputedStyle(el);
  pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  pen.letterSpacing = letterSpacing === 'normal' ? '0px' : letterSpacing;
  return (text) => pen.measureText(text).width;
}

/**
 * A run's settled sentence, fitted to its line: phrases that don't fit are
 * dropped whole (lowest rank first, see capPhrases) and counted into "+N",
 * never cut mid-word. Measured once per width change, never per token. The
 * accessible name is every phrase.
 *
 * A fit is kept with the words, width and fonts it was made for, and skipped
 * while all three hold: the effect runs again whenever the transcript
 * reappears (a pane remounting, the Conversations page showing again).
 */
function FitSentence({ phrases, dropped, full }: { phrases: readonly OutcomePhrase[]; dropped: number; full: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [shown, setShown] = useState(() => ({ text: sentenceOf(phrases), extra: dropped }));
  const fittedRef = useRef<{ key: string; width: number; fonts: number } | null>(null);
  // The summary is rebuilt each render; refit only when its words change.
  const phrasesRef = useRef(phrases);
  phrasesRef.current = phrases;
  const key = phrases.map((p) => `${p.rank}:${p.join ?? ''}:${p.text}`).join('\u0000');
  useLayoutEffect(() => {
    const phrases = phrasesRef.current;
    const el = ref.current;
    const host = el?.closest('.agent-line__lead') as HTMLElement | null;
    if (!el || !host) return undefined;
    const fitKey = `${dropped}\u0001${key}`;
    const fit = () => {
      const avail = host.clientWidth;
      const fitted = fittedRef.current;
      if (fitted && fitted.key === fitKey && fitted.width === avail && fitted.fonts === fontGeneration) return;
      fittedRef.current = { key: fitKey, width: avail, fonts: fontGeneration };
      let kept = [...phrases];
      let extra = dropped;
      let text = sentenceOf(kept);
      // jsdom and hidden panes report 0: leave the capped sentence as is.
      if (avail > 0) {
        const measure = textWidthIn(el);
        const width = (t: string, n: number) => measure(n > 0 ? `${t}\u00A0+${n}` : t);
        while (kept.length > 1 && width(text, extra) > avail) {
          kept = capPhrases(kept, kept.length - 1).kept;
          extra += 1;
          text = sentenceOf(kept);
        }
        const short = kept.length === 1 ? kept[0].short : undefined;
        if (short && width(text, extra) > avail) text = short;
      }
      setShown((prev) => (prev.text === text && prev.extra === extra ? prev : { text, extra }));
    };
    fit();
    watchFonts();
    fontRefits.add(fit);
    if (typeof ResizeObserver === 'undefined') return () => { fontRefits.delete(fit); };
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => {
      fontRefits.delete(fit);
      ro.disconnect();
    };
  }, [key, dropped]);
  return (
    <span ref={ref} className="agent-line__sentence" title={full}>
      {/* If even one phrase is too wide it ellipsizes; "+N" never does. */}
      <span aria-hidden className="agent-line__fit">{shown.text}</span>
      {shown.extra > 0 && <span aria-hidden className="agent-line__plus">{`\u00A0+${shown.extra}`}</span>}
      <span className="sr-only">{full}</span>
    </span>
  );
}

/**
 * One 28px line: a native button when it toggles something (aria-expanded,
 * aria-controls), a plain row when there is nothing to open. A step row's
 * command or error describes it rather than naming it.
 */
export function LineRow({ view, live, step, expanded, controls, onToggle, groupHeader }: {
  view: LineView;
  live: boolean;
  step?: boolean;
  expanded?: boolean;
  controls?: string;
  onToggle?: () => void;
  groupHeader?: boolean;
}) {
  const restId = useId();
  const restKind = view.restKind ?? 'record';
  const verbatim = restKind === 'cmd' || restKind === 'error';
  const content = (
    <>
      <LineIcon name={view.icon} size={view.iconSize} />
      <span className="agent-line__txt">
        <LineSwap k={view.lead} className={`agent-line__lead${view.sentence ? ' is-sentence' : ''}`} layerClassName="agent-line__layer">
          {view.sentence ? <FitSentence {...view.sentence} /> : view.leadNode ?? view.lead}
        </LineSwap>
        {/* Keyed by the lead too: when the lead changes width the rest dips
            (out in place, back at its new place) instead of sliding. */}
        <LineSwap
          rest
          lead={view.lead}
          k={view.rest ? `${restKind}|${view.lead}|${view.rest}` : null}
          id={restId}
          ariaHidden={step}
          className={`agent-line__rest is-${restKind}${view.rest ? '' : ' is-empty'}`}
          layerClassName={`agent-line__layer${verbatim ? ' agent-verbatim' : ''}`}
          translate={verbatim ? 'no' : undefined}
          findSkip={restKind === 'thought'}
        >
          {view.rest}
        </LineSwap>
      </span>
      {view.frag?.srOnly ? (
        <span className="agent-line__frag"><span className="sr-only">{view.frag.text}</span></span>
      ) : view.frag ? (
        <LineSwap k={`${view.frag.tone}|${view.frag.text}`} className={`agent-line__frag is-${view.frag.tone}`} layerClassName="agent-line__frag-i">
          <CloseIcon className="agent-line__x" />
          <span>{view.frag.text}{view.frag.more && <span className="agent-line__more">{view.frag.more}</span>}</span>
        </LineSwap>
      ) : <span className="agent-line__frag" />}
      {/* Ticks never animate: whole seconds, tabular. */}
      <span className="agent-line__meta">{view.meta && <Duration text={view.meta.text} spoken={view.meta.spoken} />}</span>
      {onToggle ? <TurningChevronRightIcon size="sm" className="agent-line__chev" groupClassName="agent-line__chev-g" /> : <span />}
    </>
  );
  const className = `agent-line${step ? ' agent-line--step' : ''}`;
  if (!onToggle) {
    return <div className={className} data-live={live ? '' : undefined} data-waiting={view.waiting ? '' : undefined}>{content}</div>;
  }
  return (
    <button
      type="button"
      className={className}
      data-live={live ? '' : undefined}
      data-waiting={view.waiting ? '' : undefined}
      data-toolgroup-header={groupHeader ? '' : undefined}
      aria-expanded={!!expanded}
      aria-controls={controls}
      aria-describedby={step && view.rest ? restId : undefined}
      onClick={onToggle}
    >
      {content}
    </button>
  );
}

/* ── Payload well ── */

function CopyButton({ text, label }: { text: string; label: string }) {
  const { result, status, copy } = useCopyFeedback();
  return (
    <>
      <button type="button" className="agent-line-icon-btn" aria-label={label} onClick={() => { void copy(text); }}>
        <CopyFeedbackGlyph copied={result === 'copied'} />
      </button>
      {/* An honest result, said once. */}
      <span className="sr-only" role="status">{status}</span>
    </>
  );
}

/** Scrollable output is a focusable, named region; short output adds no tab stop. */
function useScrollable(ref: React.RefObject<HTMLElement | null>, content: unknown): boolean {
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setScrollable(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, content]);
  return scrollable;
}

const COPY_LABEL: Record<PayloadSubject['kind'], string> = {
  command: 'Copy command', script: 'Copy script', pattern: 'Copy pattern', path: 'Copy path', detail: 'Copy',
};

/** Where a deferred call's output is while it is read (useDeferredToolBodies). */
function DeferredOutputNote({ status, hasOutput, onRetry }: {
  status: DeferredToolCallsStatus | undefined; hasOutput: boolean; onRetry?: () => void;
}) {
  const note = deferredOutputNote(status, hasOutput);
  if (!note) return null;
  return (
    <div className="agent-line-payload__wait" role="status">
      {note}
      {status === 'failed' && onRetry && <>{' '}<button type="button" className="agent-line-link" onClick={onRetry}>Retry</button></>}
    </div>
  );
}

function renderToolOutput(raw: string) {
  const parts = raw.split(TOOL_OUTPUT_MARKER_LINE);
  if (parts.length === 1) return formatToolPayload(raw);
  // Only a marker for output that is gone for good takes the accent; the transport's omitted marker reads as before.
  return parts.map((part, index) => index % 2 === 0 ? part
    : <span key={index} className="agent-line-payload__marker" data-cleared={part.includes('cleared') || undefined}>{part}</span>);
}

/**
 * `$ command` with a copy button, the output in mid on the deep well (a region
 * when it scrolls), and a footer: "× exit 1 · 1m 12s · rerun passed". No caps
 * INPUT/OUTPUT labels; failure is marked in the footer, not by tinting the
 * output. The raw JSON input stays one toggle away.
 */
function LinePayload({ tool, recovered }: { tool: ToolCallState; recovered: boolean }) {
  const running = isRunningStatus(tool.status);
  const failed = isFailedStatus(tool.status);
  // A display page left this call's body on the server: opening it reads it
  // (a payload find mounted hidden is not open).
  const bodies = useDeferredToolBodies();
  const deferred = !!tool.deferred;
  const loadBodies = bodies?.load;
  const hiddenForFind = useContext(FindHiddenContext);
  useEffect(() => { if (deferred && !hiddenForFind) loadBodies?.(); }, [deferred, hiddenForFind, loadBodies]);
  const kind = toolKind(tool);
  const subject = payloadSubject(tool);
  const outRef = useRef<HTMLPreElement>(null);
  const scrollable = useScrollable(outRef, tool.output);
  const [rawOpen, setRawOpen] = useState(false);
  const rawId = useId();
  const code = toolExitCode(tool);
  const denied = isDenied(tool);
  // Sent to spawn_agent by the delegation policy: said as plainly as a declined call.
  const redirected = !denied && isRedirected(tool);
  const status = running
    ? null
    : denied ? 'Denied'
      : redirected ? 'Redirected'
        : isStoppedStatus(tool.status) ? 'Stopped'
          : code !== undefined ? `exit ${code}` : failed ? 'Failed' : kind === 'edit' || kind === 'write' ? 'Applied' : 'Done';
  const durMs = toolDurationMs(tool);
  const name = stepName(tool).text;
  return (
    <div className="agent-line-payload" role="group" aria-label={`Details: ${name}`}>
      <div className="agent-line-payload__cmd">
        {subject?.kind === 'command' ? (
          <><span className="agent-line-payload__prompt" aria-hidden>$</span><code className="agent-verbatim" translate="no">{subject.text}</code></>
        ) : subject?.kind === 'script' ? (
          <><span className="sr-only">Script </span><code className="agent-verbatim" translate="no">{subject.text}</code></>
        ) : subject?.kind === 'pattern' ? (
          <><span className="sr-only">Pattern </span><code className="agent-verbatim" translate="no">“{subject.text}”{subject.within ? `  in ${subject.within}` : ''}</code></>
        ) : subject?.kind === 'path' ? (
          <><span className="sr-only">{kind === 'glob' ? 'Path ' : 'File '}</span><code className="agent-verbatim" translate="no">{subject.text}</code></>
        ) : (
          <code className="agent-verbatim" translate="no">{subject?.text ?? toolDisplayTitle(tool)}</code>
        )}
        {subject && <CopyButton text={subject.text} label={COPY_LABEL[subject.kind]} />}
      </div>
      {running ? (
        <div className="agent-line-payload__wait">Output appears when the call finishes…</div>
      ) : deferred ? (
        <DeferredOutputNote status={bodies?.status} hasOutput={!!tool.hasOutput} onRetry={bodies?.load} />
      ) : tool.output ? (
        <pre
          ref={outRef}
          className="agent-line-payload__out agent-verbatim"
          translate="no"
          tabIndex={scrollable ? 0 : undefined}
          role={scrollable ? 'region' : undefined}
          aria-label={scrollable ? 'Output' : undefined}
        >
          {renderToolOutput(tool.output)}
        </pre>
      ) : null}
      {tool.inputJson && (
        <pre id={rawId} hidden={!rawOpen} className="agent-line-payload__out agent-line-payload__raw agent-verbatim" translate="no" aria-label="Raw input">
          {rawOpen ? formatToolPayload(tool.inputJson) : null}
        </pre>
      )}
      <div className="agent-line-payload__foot">
        {status && (failed && !denied && !redirected
          ? <span className="agent-line-payload__bad"><CloseIcon />{status}</span>
          : <span>{status}</span>)}
        {durMs != null && <><span aria-hidden>·</span><span><Duration {...settledDuration(durMs)} /></span></>}
        {failed && recovered && <><span aria-hidden>·</span><span>rerun passed</span></>}
        {tool.inputJson && (
          <button type="button" className="agent-line-link" aria-expanded={rawOpen} aria-controls={rawId} onClick={() => setRawOpen((o) => !o)}>
            Raw input
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Step rows ── */

function stepIcon(tool: ToolCallState, age: number, loud: boolean, liveGlyph: 'spin' | 'dot'): LineGlyph {
  if (isRunningStatus(tool.status)) return liveGlyph === 'spin' && age < SPINNER_DELAY_MS ? toolOutcomeIcon(tool) : liveGlyph;
  return loud ? 'fail' : toolOutcomeIcon(tool);
}

/**
 * A call inside an opened run: its name (the agent's words, else Michi's in the
 * base form), what it touched in mono (or the error that replaced it), how it
 * ended ("exit 1", "denied"), its time. A button that opens its payload.
 * Memoised: a streaming update re-renders one row. The step list keeps its
 * height when a payload opens: the drawer scrolls it until the payload shows.
 */
const LineStep = React.memo(function LineStep({ tool, recovered, clockKey }: { tool: ToolCallState; recovered: boolean; clockKey?: string }) {
  const awaiting = useContext(AwaitingApprovalContext);
  const running = isRunningStatus(tool.status);
  const waiting = running && awaiting === tool.id;
  const liveGlyph = useContext(LiveGlyphContext);
  const pathRoots = useContext(ToolPathRootsContext);
  const step = stepView(tool, recovered, pathRoots);
  const hasPayload = !!(tool.inputJson || tool.output || tool.hasOutput);
  const drawer = useLineDrawer(`step ${tool.id}`);
  const bodyId = useId();
  const { age } = useRunClock(running && !waiting, tool.startedAt, clockKey);
  const durMs = toolDurationMs(tool);
  // A window that words its own tools (the Companion's toolLine) names the step; its line replaces the generic detail.
  const label = useMetaChatDecorations()?.toolLine?.(tool) ?? null;
  const findProbe: FindProbe = (query) => query.tool(tool);
  const view: LineView = {
    icon: waiting ? 'wait' : stepIcon(tool, age, step.loud, liveGlyph),
    lead: label ?? step.lead,
    rest: label && step.restKind !== 'error' ? undefined : step.rest,
    restKind: step.restKind,
    frag: step.frag,
    // Under a second a step's time is noise beside the ones that took long; a step held for you has no clock.
    meta: waiting ? null : running ? (age >= 1000 ? liveDuration(age) : null) : durMs != null && durMs >= 1000 ? settledDuration(durMs) : null,
    waiting,
  };
  return (
    <div className="agent-line-run agent-line-run--step">
      <LineRow
        view={view}
        live={running}
        step
        expanded={drawer.open}
        controls={hasPayload ? bodyId : undefined}
        onToggle={hasPayload ? drawer.toggle : undefined}
      />
      {hasPayload && (
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" find={findProbe}>
          <LinePayload tool={tool} recovered={recovered} />
        </LineDrawerBody>
      )}
    </div>
  );
});

/**
 * A delegation keeps today's behaviour in the line look: a button that opens
 * the Background work drawer (aria-haspopup=dialog), the status words, and
 * once it stopped its result or error. Two agents or more, from one call (a
 * crew) or from calls side by side, stack into one line (AgentStack).
 *
 * An agent its turn did not wait for (SubagentInfo.background: an Agent Run
 * spawned to wake, notify or detach, Claude's `run_in_background`) settles at
 * launch: the line says it started and stays so, never a running step of a
 * turn that has moved on (UX-AG-03, owner 2026-12-09). Its state is the
 * conversation's card's (AtWorkCard) and the drawer's to show. While that
 * card stands, the agents in it have no line here (AtWorkAgentsContext).
 */
/** SubagentSummaryLine resets margins and width inline; the line's hang is put back here. */
const SUB_LINE_STYLE: React.CSSProperties = {
  width: 'calc(100% + var(--agent-line-hang) + 8px)',
  marginLeft: 'calc(-1 * var(--agent-line-hang) - 4px)',
  padding: 4,
  borderRadius: 'var(--ui-radius)',
};

/** One agent's line: what SubagentSummaryLine shows for it. */
interface AgentLineProps {
  key: string;
  subagent?: SubagentInfo;
  name: string;
  /** Tool-status vocabulary. */
  status: string | undefined;
  turnedAway?: string;
  fallback?: string;
}

/** A delegation call's agent lines: one per agent it spawned, or the call's own when the roster has none or one. */
function delegationLines(tool: ToolCallState, info: SubagentToolInfo, linked: readonly SubagentInfo[]): AgentLineProps[] {
  if (linked.length > 1) return linked.map(rosterLine);
  return [{
    key: linked[0]?.sessionId ?? tool.id,
    subagent: linked[0],
    name: delegationName(info, linked) ?? 'SubAgent',
    status: delegationStatus(tool, linked),
    turnedAway: isRedirected(tool) ? 'redirected' : undefined,
    fallback: info.description ?? info.prompt,
  }];
}

function rosterLine(entry: SubagentInfo): AgentLineProps {
  return { key: entry.sessionId, subagent: entry, name: subagentDisplayName(entry), status: subagentToolStatus(entry) };
}

/** Its turn did not wait for it: the line records the launch. */
function isLaunched(line: AgentLineProps): boolean {
  return line.subagent?.background === true;
}

type AtWorkIds = ReadonlySet<string>;

/** The lines of the agents the conversation's card does not show. */
function linesOutsideCard(lines: AgentLineProps[], atWork: AtWorkIds): AgentLineProps[] {
  return atWork.size === 0 ? lines : lines.filter((line) => !line.subagent || !atWork.has(line.subagent.sessionId));
}

/** The conversation's card shows every agent this call started: the call has no line. */
export function isInCard(tool: ToolCallState, subagents: readonly SubagentInfo[] | undefined, atWork: AtWorkIds): boolean {
  if (atWork.size === 0) return false;
  const linked = subagentsForTool(tool, subagents);
  return linked.length > 0 && linked.every((entry) => atWork.has(entry.sessionId));
}

function AgentLine({ line }: { line: AgentLineProps }) {
  return (
    <div data-testid="subagent-card" className="agent-line-run agent-line-sub">
      <SubagentSummaryLine
        subagent={line.subagent}
        name={line.name}
        status={line.status}
        turnedAway={line.turnedAway}
        fallback={line.fallback}
        launched={isLaunched(line)}
        glyph={<span className="agent-line__ico"><Glyph name="agent" /></span>}
        className="agent-line agent-line--sub"
        style={SUB_LINE_STYLE}
      />
    </div>
  );
}

/** Agents side by side stack from this many. */
const STACK_FROM = 2;
/** An opened stack lists this many before "N more"; one more than this shows whole. */
const STACK_SHOWN = 5;

/** One agent alone keeps its line; from STACK_FROM on, one stack. */
function AgentLines({ lines }: { lines: readonly AgentLineProps[] }) {
  if (lines.length >= STACK_FROM) return <AgentStack lines={lines} />;
  return <>{lines.map((line) => <AgentLine key={line.key} line={line} />)}</>;
}

type StackTone = 'running' | 'failed' | 'done' | 'started';

/** The line's tone as the stack counts it: started when launched, else the agent's own (useSubagentTones), else its status word's. */
function stackTone(line: AgentLineProps, tone: SubagentTone | undefined): StackTone {
  if (isLaunched(line)) return 'started';
  if (tone) return tone === 'running' || tone === 'background' ? 'running' : tone === 'failed' ? 'failed' : 'done';
  if (line.turnedAway) return 'done';
  return isRunningStatus(line.status) ? 'running' : isFailedStatus(line.status) ? 'failed' : 'done';
}

const STACK_ORDER: Record<StackTone, number> = { failed: 0, running: 1, done: 2, started: 3 };

/**
 * Agents started side by side, as one line: "Running 6 agents… 4 done", then
 * "6 agents finished × 2 failed 2m 26s", Claude Code's "N agents
 * finished". Opening it lists them, failed first, then running, then done,
 * five at most before "N more". Failures show under the line until it is
 * opened or closed once; running and done agents never open it. A request an
 * agent waits on stays in the pane's permission banner (UX-AG-03). Agents
 * the turn did not wait for count as started: "Started 4 agents", which no
 * later state changes.
 */
function AgentStack({ lines }: { lines: readonly AgentLineProps[] }) {
  const nodeId = useBackgroundWorkNodeId();
  const entries = useMemo(() => lines.flatMap((line) => (line.subagent ? [line.subagent] : [])), [lines]);
  const tones = useSubagentTones(nodeId, entries);
  const sorted = useMemo(() => {
    let at = 0;
    const toned = lines.map((line, index) => ({ line, index, tone: stackTone(line, line.subagent ? tones[at++] : undefined) }));
    return toned.sort((a, b) => STACK_ORDER[a.tone] - STACK_ORDER[b.tone] || a.index - b.index);
  }, [lines, tones]);
  const running = sorted.filter((item) => item.tone === 'running').length;
  const failed = sorted.filter((item) => item.tone === 'failed');
  const started = sorted.filter((item) => item.tone === 'started').length;
  const done = lines.length - running - failed.length - started;
  const drawer = useLineDrawer(`agents ${lines[0]?.key}`);
  const bodyId = useId();
  // Opened or closed once, the line stops showing failures on its own.
  const [touched, setTouched] = useState(false);
  const [all, setAll] = useState(false);
  const toggle = () => { setTouched(true); drawer.toggle(); };

  // From the first start to the last end once all have ended. No clock while any runs, as its lines show none.
  const spanned = running === 0 && started === 0 && entries.length === lines.length && entries.every((entry) => entry.startedAt != null && entry.endedAt != null);
  const meta = spanned
    ? settledDuration(Math.max(...entries.map((entry) => entry.endedAt!)) - Math.min(...entries.map((entry) => entry.startedAt!)))
    : null;
  const NB = '\u00A0';
  const view: LineView = {
    icon: running > 0 ? 'spin' : failed.length === lines.length ? 'fail' : 'agent',
    lead: started === lines.length ? `Started ${lines.length} agents` : running > 0 || started > 0 ? `${lines.length} agents` : `${lines.length} agents finished`,
    rest: (running > 0 || started > 0) && started < lines.length
      ? [
        ...(running > 0 ? [`${running}${NB}running`] : []),
        ...(done > 0 ? [`${done}${NB}done`] : []),
        ...(started > 0 ? [`${started}${NB}started`] : []),
      ].join(' · ')
      : undefined,
    restKind: 'record',
    frag: failed.length ? { tone: 'danger', text: `${failed.length}${NB}failed` } : null,
    meta,
  };
  const exposed = !touched && !drawer.open && failed.length > 0;
  const cap = all || sorted.length <= STACK_SHOWN + 1 ? sorted.length : STACK_SHOWN;
  const more = (count: number, onClick: () => void) => (
    <button type="button" className="agent-line agent-line--step agent-line-stack__more" onClick={onClick}>
      <span className="agent-line__ico" />
      <span className="agent-line__txt"><span className="agent-line__lead">{`${count}${NB}more`}</span></span>
      <span /><span /><span />
    </button>
  );
  return (
    <div className="agent-line-run agent-line-run--stack" data-testid="agent-stack" data-live={running > 0 ? '' : undefined}>
      <LineRow view={view} live={running > 0} expanded={drawer.open} controls={bodyId} onToggle={toggle} />
      {exposed && (
        <div className="agent-line-stepbox agent-line-stack__lines" data-testid="agent-stack-failed">
          {failed.slice(0, STACK_SHOWN).map((item) => <AgentLine key={item.line.key} line={item.line} />)}
          {more(lines.length - Math.min(failed.length, STACK_SHOWN), toggle)}
        </div>
      )}
      <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="agent-line-stepbox agent-line-stack__lines">
        {sorted.slice(0, cap).map((item) => <AgentLine key={item.line.key} line={item.line} />)}
        {cap < sorted.length && more(sorted.length - cap, () => setAll(true))}
      </LineDrawerBody>
    </div>
  );
}

/**
 * A reply's Agent Runs whose spawn_agent call the transcript does not show
 * by its id (a runtime that names the call differently, or none): the
 * subagent lines their call would have shown, under the reply's body, above
 * its actions, never below them.
 */
export function MessageAgentRuns({ subagents, toolCalls }: { subagents?: readonly SubagentInfo[]; toolCalls: readonly ToolCallState[] }) {
  const unplaced = useMemo(() => {
    const ids = new Set(toolCalls.map((tool) => tool.id));
    return (subagents ?? []).filter((entry) => isAgentRunSessionId(entry.sessionId) && !(entry.parentToolCallId && ids.has(entry.parentToolCallId)));
  }, [subagents, toolCalls]);
  const atWork = useContext(AtWorkAgentsContext);
  const lines = useMemo(() => linesOutsideCard(unplaced.map(rosterLine), atWork), [unplaced, atWork]);
  if (lines.length === 0) return null;
  return (
    <div className="agent-line-group" data-testid="message-agent-runs">
      <AgentLines lines={lines} />
    </div>
  );
}

/* ── Runs ── */

export type LineRunItem =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: ToolCallState };

interface LineRunProps {
  items: readonly LineRunItem[];
  /** The run is the live edge of its turn: running, thinking, or between steps. */
  live: boolean;
  /** A live thought block's phase; tool groups leave it unset. */
  phase?: 'thinking' | 'working' | 'done';
  /** Durable start (backend clock) of the live run. */
  startedAt?: number;
  /** Settled duration shown at the right (a thought-only run puts it in its lead). */
  durationMs?: number;
  subagents?: readonly SubagentInfo[];
  /** Renders a thought chunk (Markdown / Codex steps), from TermThoughtBlock. */
  renderProse?: (text: string, streaming: boolean, key: string) => React.ReactNode;
  /** `headings`: the thought is short headings (Codex's reasoning summaries), each
   *  run of them one row between the steps, not prose. */
  thoughtStyle?: 'headings';
  /** A thought block that started streaming on screen fades in. */
  enter?: boolean;
  kind: 'group' | 'thought';
}

/**
 * One run as one line. Live, the lead is the current step in the present
 * progressive (each kept ≥ 400ms; "Working…" after a 600ms gap; "Thinking…"
 * with the sentence being written) and the rest is the record so far.
 * Settled, the lead is the run's sentence (summarizeOutcome) or "Thought for 3.1s"
 * with the thought's conclusion. One call opens its payload directly.
 */
export function LineRun({
  items: allItems, live, phase, startedAt, durationMs, subagents, renderProse, thoughtStyle, enter = false, kind,
}: LineRunProps) {
  const turn = useContext(AgentTurnContext);
  const awaiting = useContext(AwaitingApprovalContext);
  const pathRoots = useContext(ToolPathRootsContext);
  const clockKey = turn?.clockKey;
  const atWork = useContext(AtWorkAgentsContext);
  const items = useMemo(
    () => (atWork.size === 0 ? allItems : allItems.filter((item) => item.kind !== 'tool' || !isInCard(item.tool, subagents, atWork))),
    [allItems, subagents, atWork],
  );
  const tools = useMemo(() => items.flatMap((i) => (i.kind === 'tool' ? [i.tool] : [])), [items]);
  const recovered = useMemo(() => turn?.recovered ?? findRecoveries(tools), [turn, tools]);
  const textItems = items.filter((i): i is Extract<LineRunItem, { kind: 'text' }> => i.kind === 'text');
  const thoughtText = textItems.map((i) => i.text).join('\n\n');
  const thoughtOnly = tools.length === 0;
  // A settled run's sentence: the same until its calls or their recoveries change.
  const settledOutcome = useMemo(
    () => (live || thoughtOnly || tools.some(namesAnotherMachine) ? null : summarizeOutcome(tools, recovered)),
    [live, thoughtOnly, tools, recovered],
  );
  const single = tools.length === 1 && textItems.length === 0 && !delegationToolInfo(tools[0], subagents);
  const drawer = useLineDrawer(tools[0] && `run ${tools[0].id}`);
  const bodyId = useId();
  // Its text items are thoughts, which find does not search: only its calls may hold a hit.
  const findProbe: FindProbe = (query) => tools.some(query.tool);
  // Opened, its steps' bodies come before a step is opened.
  const bodies = useDeferredToolBodies();
  const anyDeferred = tools.some((t) => t.deferred);
  const loadBodies = bodies?.load;
  useEffect(() => { if (drawer.open && anyDeferred) loadBodies?.(); }, [drawer.open, anyDeferred, loadBodies]);

  const running = tools.filter((t) => isRunningStatus(t.status));
  const current = running[running.length - 1];
  // A question can hold the run after its tool call has already completed.
  const held = awaiting === AWAITING_CURRENT_STEP || running.some((t) => t.id === awaiting);
  const last = items[items.length - 1];
  const lastTool = tools[tools.length - 1];
  const thinkingNow = live && phase === 'thinking' && (!lastTool || last?.kind === 'text');
  const gapKey = live && !current && !thinkingNow && lastTool ? lastTool.id : null;
  const gapSince = useGapSince(gapKey, lastTool?.endedAt, clockKey);
  const runStart = startedAt ?? tools.reduce<number | undefined>((min, t) => (t.startedAt == null ? min : min == null ? t.startedAt : Math.min(min, t.startedAt)), undefined);
  const { age, now } = useRunClock(live && !held, runStart, clockKey, gapSince);
  const rawPreview = thinkingNow && last?.kind === 'text' ? thoughtPreview(last.text) : undefined;
  const preview = useDwell(rawPreview, rawPreview ?? '', THOUGHT_DWELL_MS, live);
  // A window that words its own tools (the Companion's toolLine and workLine) names the run's steps and work.
  const decorations = useMetaChatDecorations();
  const toolLine = decorations?.toolLine;
  const workLine = decorations?.workLine;

  let view: LineView;
  if (live) {
    const loud = tools.filter((t) => isFailedStatus(t.status) && !recovered.has(t.id) && !isDenied(t) && !isRedirected(t));
    const step = current ?? (gapSince !== undefined && now - gapSince < GAP_MS ? lastTool : undefined);
    const spin: LineGlyph = age < SPINNER_DELAY_MS ? (step ? toolOutcomeIcon(step) : 'steps') : 'spin';
    let icon: LineGlyph = spin;
    let lead = step ? toolLine?.(step) ?? `${stepName(step).text}…` : thinkingNow ? 'Thinking…' : 'Working…';
    let rest: string | undefined;
    let restKind: RestKind | undefined;
    if (step && isFailedStatus(step.status) && loud.includes(step)) {
      icon = 'fail';
      lead = toolLine?.(step) ?? stepName(step).text;
      rest = toolErrorLine(step);
      restKind = 'error';
    } else if (held) {
      icon = 'wait';
      lead = 'Waiting for you';
    } else if (drawer.open && !thoughtOnly && !single) {
      // Opened mid-run: the running step row owns the only spinner.
      icon = 'steps';
      lead = 'Working…';
    }
    if (!restKind) {
      const prior = tools.filter((t) => t !== step && isTerminalStatus(t.status));
      const ownRecord = prior.length ? workLine?.(prior) ?? null : null;
      if (ownRecord) { rest = ownRecord.charAt(0).toLowerCase() + ownRecord.slice(1); restKind = 'record'; }
      else if (prior.length) { rest = toolRecord(prior); restKind = 'record'; }
      else if (thinkingNow && preview) { rest = preview; restKind = 'thought'; }
      else if (single && step && stepDetail(step, pathRoots)) { rest = stepDetail(step, pathRoots); restKind = 'cmd'; }
    }
    const quiet = loud.filter((t) => !(restKind === 'error' && t === step));
    view = {
      icon, lead, rest, restKind,
      frag: quiet.length ? { tone: 'danger', text: `${quiet.length}\u00A0failed` } : null,
      meta: !held && age >= 1000 ? liveDuration(age) : null,
      waiting: !!held && icon === 'wait',
    };
  } else if (thoughtOnly) {
    const dur = durationMs != null ? settledDuration(durationMs) : null;
    view = {
      icon: 'steps',
      lead: dur ? `Thought for ${dur.text}` : 'Thoughts',
      leadNode: dur ? <>Thought for <Duration {...dur} /></> : undefined,
      // Open, the body ends on that sentence: the header does not repeat it.
      rest: drawer.open ? undefined : thoughtConclusion(thoughtText),
      restKind: 'thought',
    };
  } else {
    const outcome = settledOutcome ?? summarizeOutcome(tools, recovered);
    // The window's own line (MetaChatDecorations.workLine) in place of the generic lead.
    const own = workLine?.(tools) ?? null;
    const spanMs = durationMs ?? (single ? toolDurationMs(tools[0]) : toolSpanMs(tools));
    view = {
      icon: outcome.icon,
      lead: own ?? outcome.lead,
      rest: outcome.rest,
      restKind: outcome.restKind,
      sentence: own ? undefined : outcome.sentence,
      frag: runFrag(outcome, single),
      meta: spanMs != null ? settledDuration(spanMs) : null,
    };
  }
  const { meta, ...words } = view;
  // Each live lead stays ≥ 400ms; a user opening the run changes it at once.
  const shown = useDwell(words, words.lead, LABEL_DWELL_MS, live && !drawer.open);

  // All it did was start agents the card shows.
  if (!live && items.length === 0 && allItems.length > 0) return null;

  const lastTextKey = textItems[textItems.length - 1]?.key;
  const streamingText = (key: string) => live && phase === 'thinking' && key === lastTextKey;

  let body: React.ReactNode;
  if (thoughtOnly) {
    body = thoughtText && <ThoughtBody text={thoughtText} streaming={live && phase === 'thinking'} renderProse={renderProse} />;
  } else if (single) {
    body = <LinePayload tool={tools[0]} recovered={recovered.has(tools[0].id)} />;
  } else {
    body = <StepList items={items} live={live} recovered={recovered} subagents={subagents} clockKey={clockKey} renderProse={renderProse} thoughtStyle={thoughtStyle} streamingText={streamingText} />;
  }

  const row = (
    <LineRow
      view={{ ...shown, meta }}
      live={live}
      expanded={drawer.open}
      controls={bodyId}
      onToggle={drawer.toggle}
      groupHeader={kind === 'group'}
    />
  );
  const content = (
    <>
      {row}
      <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" find={findProbe}>{body}</LineDrawerBody>
    </>
  );
  const rootProps = {
    className: `agent-line-run agent-line-run--${kind}`,
    'data-live': live ? '' : undefined,
    'data-agent-block': kind === 'thought' ? '' : undefined,
  };
  return enter ? (
    <motion.div {...rootProps} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.enter, ease: 'linear' }}>{content}</motion.div>
  ) : (
    <div {...rootProps}>{content}</div>
  );
}

/** A thought-only block's body: its prose in mid, following the newest text while it streams. */
function ThoughtBody({ text, streaming, renderProse }: {
  text: string;
  streaming: boolean;
  renderProse?: LineRunProps['renderProse'];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stickyRef = useRef(true);
  const scrollable = useScrollable(ref, text);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && streaming && stickyRef.current) el.scrollTop = el.scrollHeight;
  }, [text, streaming]);
  return (
    <div
      ref={ref}
      className="agent-line-thought agent-line-thought--body"
      data-find-skip
      tabIndex={scrollable ? 0 : undefined}
      role={scrollable ? 'region' : undefined}
      aria-label={scrollable ? 'Thought' : undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        stickyRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
    >
      {renderProse ? renderProse(text, streaming, 'thought') : <p>{text}</p>}
    </div>
  );
}

/**
 * The edges of a capped step list that hide more ("up", "down", "up down",
 * or "" when it all shows), re-read on scroll, resize and new items. A live
 * run follows its newest step until the reader scrolls away from the end.
 * The bottom edge is read from the list itself: a closed payload slides out
 * as an absolute ghost that still adds to scrollHeight, and no resize
 * follows when it leaves. `newest` changes as the list grows at its end.
 *
 * Where rows stay, a click that opens or shuts one is the
 * reader reading there: the list follows again once its end shows, and as it
 * gets shorter it keeps the room below that row until the reader scrolls back
 * up, so the browser does not clamp the row to another place.
 */
function useStepScroll(ref: React.RefObject<HTMLDivElement | null>, live: boolean, newest: number | string) {
  const [more, setMore] = useState('');
  const followRef = useRef(live);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const list = el.firstElementChild;
    const end = list instanceof HTMLElement ? list.offsetHeight : el.scrollHeight;
    const up = el.scrollTop > 1;
    const down = el.scrollTop + el.clientHeight < end - 1;
    if (!down && keepsDisclosureRow(el)) followRef.current = true;
    const next = up && down ? 'up down' : up ? 'up' : down ? 'down' : '';
    setMore((prev) => (prev === next ? prev : next));
  }, [ref]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && live && followRef.current) el.scrollTop = el.scrollHeight;
    measure();
  }, [ref, live, newest, measure]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [ref, measure]);
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const list = el.firstElementChild;
    if (list instanceof HTMLElement && list.style.minHeight) trimDisclosureRoom(el, list);
    followRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    measure();
  }, [ref, measure]);
  const onClickCapture = useCallback((e: React.MouseEvent) => {
    const el = ref.current;
    const list = el?.firstElementChild;
    const toggle = e.target instanceof Element ? e.target.closest('[aria-expanded]') : null;
    if (!el || !(list instanceof HTMLElement) || !toggle || !keepsDisclosureRow(toggle)) return;
    followRef.current = false;
    if (toggle.getAttribute('aria-expanded') === 'true') keepDisclosureRoom(el, list);
  }, [ref]);
  return { more, onScroll, onClickCapture };
}

type StepEntry =
  | { kind: 'item'; item: StepRowItem }
  | { kind: 'agents'; key: string; lines: AgentLineProps[] };

/** A run's steps, delegations side by side joined into one entry of their agents' lines. */
function stepEntries(items: readonly StepRowItem[], subagents: readonly SubagentInfo[] | undefined, atWork: AtWorkIds): StepEntry[] {
  const out: StepEntry[] = [];
  for (const item of items) {
    const info = item.kind === 'tool' ? delegationToolInfo(item.tool, subagents) : null;
    if (item.kind === 'tool' && info) {
      const lines = linesOutsideCard(delegationLines(item.tool, info, subagentsForTool(item.tool, subagents)), atWork);
      if (lines.length === 0) continue;
      const last = out[out.length - 1];
      if (last?.kind === 'agents') last.lines.push(...lines);
      else out.push({ kind: 'agents', key: item.key, lines });
      continue;
    }
    // A part boundary alone ("\n" before a call) does not part them.
    if (item.kind === 'text' && !item.text.trim() && out[out.length - 1]?.kind === 'agents') continue;
    out.push({ kind: 'item', item });
  }
  return out;
}

/** A row of an opened run; `node` is one its caller draws. */
export type StepRowItem = LineRunItem | { kind: 'node'; key: string; node: React.ReactNode };

interface StepRowsProps {
  items: readonly StepRowItem[];
  recovered: ReadonlyMap<string, string>;
  subagents?: readonly SubagentInfo[];
  clockKey?: string;
  renderProse?: LineRunProps['renderProse'];
  thoughtStyle?: LineRunProps['thoughtStyle'];
  streamingText?: (key: string) => boolean;
}

/** A run's steps as rows, each call opening its payload in place. Rows that arrive while it is open fade in. */
export function StepRows({ items, recovered, subagents, clockKey, renderProse, thoughtStyle, streamingText }: StepRowsProps) {
  const [atMount] = useState(() => new Set(items.map((i) => i.key)));
  const atWork = useContext(AtWorkAgentsContext);
  return (
    <ul className="agent-line-steps" role="list">
      {stepEntries(items, subagents, atWork).map((entry) => {
        if (entry.kind === 'agents') {
          const cls = atMount.has(entry.key) ? undefined : 'is-new';
          return <li key={entry.key} className={cls}><AgentLines lines={entry.lines} /></li>;
        }
        const { item } = entry;
        const cls = atMount.has(item.key) ? undefined : 'is-new';
        if (item.kind === 'node') return <li key={item.key} className={cls}>{item.node}</li>;
        if (item.kind === 'text') {
          // A part boundary alone ("\n" before a call) says nothing.
          if (!item.text.trim()) return null;
          // No glyph: between step rows, only calls carry an icon. The prose
          // starts at the rows' icon edge.
          const thoughtCls = ['agent-line-steps__thought', thoughtStyle && `agent-line-steps__thought--${thoughtStyle}`, cls].filter(Boolean).join(' ');
          return (
            <li key={item.key} className={thoughtCls}>
              <div className="agent-line-thought" data-find-skip>
                {renderProse ? renderProse(item.text, !!streamingText?.(item.key), item.key) : <p>{item.text}</p>}
              </div>
            </li>
          );
        }
        return (
          <li key={item.key} className={cls}>
            <LineStep tool={item.tool} recovered={recovered.has(item.tool.id)} clockKey={clockKey} />
          </li>
        );
      })}
    </ul>
  );
}

/** A run's steps in a box a few rows high, which scrolls. `newest`: see useStepScroll; default, how many items it has. */
export function StepList({ live, newest, ...rows }: StepRowsProps & { live: boolean; newest?: number | string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { more, onScroll, onClickCapture } = useStepScroll(scrollRef, live, newest ?? rows.items.length);
  // Scrollable, the list is a named region a keyboard can scroll; short, it adds no tab stop.
  const region = more !== '';
  return (
    <div className="agent-line-stepbox">
      <div
        ref={scrollRef}
        className="agent-line-steps-scroll"
        data-more={more || undefined}
        tabIndex={region ? 0 : undefined}
        role={region ? 'region' : undefined}
        aria-label={region ? 'Steps' : undefined}
        onScroll={onScroll}
        onClickCapture={onClickCapture}
      >
        <StepRows {...rows} />
      </div>
    </div>
  );
}

/**
 * ToolCallGroup's rendering. A group of only delegations shows their
 * lines; anything else is one run line (one call opens its payload directly).
 * `live`: the group is the newest content of a streaming turn, so a gap
 * between its calls stays live ("Working…") instead of settling.
 */
export function LineToolGroup({ tools, subagents, live = false }: {
  tools: ToolCallState[];
  subagents?: readonly SubagentInfo[];
  live?: boolean;
}) {
  const items = useMemo<LineRunItem[]>(() => tools.map((tool) => ({ kind: 'tool', key: tool.id, tool })), [tools]);
  const atWork = useContext(AtWorkAgentsContext);
  const delegations = tools.map((t) => delegationToolInfo(t, subagents));
  if (delegations.every(Boolean)) {
    const lines = linesOutsideCard(tools.flatMap((t, i) => delegationLines(t, delegations[i]!, subagentsForTool(t, subagents))), atWork);
    if (lines.length === 0) return null;
    return (
      <div className="agent-line-group">
        <AgentLines lines={lines} />
      </div>
    );
  }
  const active = tools.some((t) => isRunningStatus(t.status) && !isInCard(t, subagents, atWork)) || live;
  return (
    <div className="agent-line-group">
      <LineRun items={items} live={active} subagents={subagents} kind="group" />
    </div>
  );
}

/**
 * How a settled run ended, beside its sentence. A run that ended on a failure
 * after other work keeps its work's icon and names or counts what failed
 * ("typecheck failed", "2 failed"), in danger. One
 * whose only work failed leads with the failed step and shows its exit code,
 * counting failures only when there are more; a bare "failed" beside the red
 * error line that already says so is left to screen readers. One that went on after a failure keeps its sentence and
 * counts what stayed failed, calmly: the work moved past it, and danger is kept
 * for a run that ended failing. Declined and redirected calls are no failure: said calmly.
 */
function runFrag(outcome: ReturnType<typeof summarizeOutcome>, single: boolean): LineView['frag'] {
  const NB = '\u00A0';
  if (outcome.endedFailed) return { tone: 'danger', text: outcome.endedFailed };
  if (outcome.restKind === 'error') {
    const code = outcome.leadTool ? toolExitCode(outcome.leadTool) : undefined;
    const count = outcome.failed > 1 ? `${outcome.failed}${NB}failed` : 'failed';
    if (code !== undefined) return { tone: 'danger', text: `exit${NB}${code}${outcome.failed > 1 ? ` · ${count}` : ''}` };
    return { tone: 'danger', text: count, ...(outcome.rest && outcome.failed <= 1 ? { srOnly: true } : {}) };
  }
  if (outcome.unrecovered > 0) return { tone: 'calm', text: `${outcome.unrecovered}${NB}failed` };
  if (outcome.failed > 0) return { tone: 'calm', text: single ? 'failed' : `${outcome.failed}${NB}failed`, more: ', rerun passed' };
  return turnedAwayFrag(outcome, true);
}

/**
 * The calls that did not run and did not fail, counted calmly: "2 denied",
 * "1 denied · 1 redirected". `named`: the line's lead may name the one call
 * turned away, and then the word alone says how it ended ("denied").
 */
function turnedAwayFrag(outcome: ReturnType<typeof summarizeOutcome>, named: boolean): LineView['frag'] {
  const NB = '\u00A0';
  if (named && outcome.denied + outcome.redirected === 1 && (outcome.endedDenied || outcome.endedRedirected)) {
    return { tone: 'calm', text: outcome.denied ? 'denied' : 'redirected' };
  }
  const counts = [
    outcome.denied > 0 ? `${outcome.denied}${NB}denied` : '',
    outcome.redirected > 0 ? `${outcome.redirected}${NB}redirected` : '',
  ].filter(Boolean);
  return counts.length ? { tone: 'calm', text: counts.join(' · ') } : null;
}

/** What a turn's work did, beside "Worked for …": "edited 2 files, ran 5 commands · 1 note", failures apart. */
export function workRecord({ tools, notes, subagents, recovered = findRecoveries(tools), workLine }: {
  tools: readonly ToolCallState[];
  notes: number;
  subagents?: readonly SubagentInfo[];
  recovered?: ReadonlyMap<string, string>;
  /** A window that words its own tools (the Companion's workLine) says what the turn did. */
  workLine?: MetaChatDecorations['workLine'];
}): Pick<LineView, 'rest' | 'restKind' | 'frag'> {
  // Counted by each call's own status: a delegation counts as its launch chip ended.
  const shown = ownGroupTools(tools, subagents);
  const outcome = summarizeOutcome(shown, recovered);
  const work = workLine?.(shown) ?? summarizeWork(shown).text;
  const rest = [
    work && work.charAt(0).toLowerCase() + work.slice(1),
    notes > 0 ? `${notes}\u00A0${notes === 1 ? 'note' : 'notes'}` : '',
  ].filter(Boolean).join(' · ');
  return {
    rest: rest || undefined,
    restKind: 'record',
    frag: outcome.unrecovered > 0
      ? { tone: 'calm', text: `${outcome.unrecovered}\u00A0failed` }
      : outcome.failed > 0 ? { tone: 'calm', text: `${outcome.failed}\u00A0failed`, more: ', rerun passed' }
        : turnedAwayFrag(outcome, false),
  };
}

/**
 * A finished turn's work, folded into one line above its final answer (see
 * workFold.splitFinishedTurn): "Worked for 1m 5s" with what it did and the
 * prose it folded, failures apart. Opening it shows the work as it rendered
 * while the turn ran, hung under the row's icon and a step quieter.
 */
export function LineWorkFold({ tools: allTools, notes, durationMs, subagents, find, foldKey, startOpen, children }: {
  /** See useLineDrawer. */
  foldKey?: string;
  startOpen?: () => boolean;
  tools: readonly ToolCallState[];
  notes: number;
  durationMs?: number;
  subagents?: readonly SubagentInfo[];
  /** Whether the folded work may show find's query (findFolds). */
  find?: FindProbe;
  children: React.ReactNode;
}) {
  const turn = useContext(AgentTurnContext);
  const workLine = useMetaChatDecorations()?.workLine;
  const atWork = useContext(AtWorkAgentsContext);
  const tools = useMemo(
    () => (atWork.size === 0 ? allTools : allTools.filter((tool) => !isInCard(tool, subagents, atWork))),
    [allTools, subagents, atWork],
  );
  const drawer = useLineDrawer(foldKey, startOpen);
  const bodyId = useId();
  const bodies = useDeferredToolBodies();
  const anyDeferred = tools.some((t) => t.deferred);
  const loadBodies = bodies?.load;
  useEffect(() => { if (drawer.open && anyDeferred) loadBodies?.(); }, [drawer.open, anyDeferred, loadBodies]);
  const view = useMemo<LineView>(() => {
    const dur = durationMs != null ? settledDuration(durationMs) : null;
    return {
      icon: 'steps',
      lead: dur ? `Worked for ${dur.text}` : 'Worked',
      leadNode: dur ? <>Worked for <Duration {...dur} /></> : undefined,
      ...workRecord({ tools, notes, subagents, recovered: turn?.recovered, workLine }),
    };
  }, [turn, tools, subagents, notes, durationMs, workLine]);
  // All its calls started agents the card shows: a fold would open on nothing.
  if (tools.length === 0 && allTools.length > 0 && notes === 0) return <>{children}</>;
  return (
    <div className="agent-line-workfold">
      <div className="agent-line-run agent-line-run--workfold">
        <LineRow view={view} live={false} expanded={drawer.open} controls={bodyId} onToggle={drawer.toggle} />
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="agent-line-workfold__work" find={find}>
          {children}
        </LineDrawerBody>
      </div>
    </div>
  );
}

/**
 * Turns another thread started, folded into one line (see
 * collabFold.planCollabFolds): "Talked with Settings · 2 messages". Opening it
 * shows those turns as they rendered, hung under the row's icon like a work
 * fold. Live, the line spins and says whom it is replying to.
 */
export function LineCollabFold({ lead, rest, at, live, find, unreadFrom, beforeFollowUps, inert, children }: {
  lead: string;
  rest?: string;
  /** Clock time of the fold's last turn, e.g. "09:18". */
  at?: string;
  live: boolean;
  /** Whether the folded turns may show find's query (findFolds). */
  find?: FindProbe;
  /** The first unread message, when it is one of the folded turns: a pane opening on it lands on this row. */
  unreadFrom?: string;
  /** The follow-ups come right after it: it sits closer to their heading. */
  beforeFollowUps?: boolean;
  /** Shown while a rerun's resend waits, as its turns are: nothing in it takes focus. */
  inert?: boolean;
  children: React.ReactNode;
}) {
  const drawer = useLineDrawer();
  const bodyId = useId();
  const view: LineView = {
    icon: live ? 'spin' : 'thread',
    // The size of the footer's glyphs above and below it, not of a run's.
    iconSize: 'md',
    lead,
    rest: rest || undefined,
    restKind: 'record',
    meta: at ? { text: at, spoken: at } : null,
  };
  return (
    <div className="agent-line-workfold agent-line-collabfold" data-live={live ? '' : undefined} data-unread-from={unreadFrom}
      data-followups={beforeFollowUps ? 'fold' : undefined} inert={inert || undefined} aria-hidden={inert || undefined}>
      <div className="agent-line-run agent-line-run--workfold">
        <LineRow view={view} live={live} expanded={drawer.open} controls={bodyId} onToggle={drawer.toggle} />
        <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="agent-line-workfold__work" find={find}>
          {children}
        </LineDrawerBody>
      </div>
    </div>
  );
}
