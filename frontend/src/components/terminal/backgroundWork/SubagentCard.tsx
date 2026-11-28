import React, { useId } from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { hasNonRunningActiveRun, type BackgroundSubagentItem } from '../../../state/backgroundWork';
import type { SubagentInfo } from '../../../state/chatTypes';
import { formatDurationMs } from '../toolCallGrouping';
import { SubagentDetail, subagentDetailDomId } from '../subagents/SubagentDetail';
import { RUN_STATUS_LABEL } from '../agentRuns/agentRunSelectors';
import { LoadAgentRunHistory } from '../agentRuns/useConversationAgentRuns';
import {
  SUBAGENT_TONE_LABEL,
  subagentRowTitle,
  subagentShownDurationMs,
  subagentSummary,
  subagentTone,
  type SubagentSummaryTone,
  type SubagentTone,
} from '../subagents/subagentPresentation';
import { useNow } from '../../../hooks/useNow';
import { BAND_ROW } from './WorkflowWorkCard';
import type { CardLeafState } from './workflowCardModel';
import { Band, SegmentStrip, StateGlyph, WORK_CARD, useFinishedFold, useListBand } from './workCardParts';
import './WorkflowWorkCard.css';

/**
 * A conversation's subagents in the Background work drawer, as one card in
 * the workflow card's language: bands over rows. The first band lists them,
 * running first; finished ones the drawer folds (foldedItems) wait behind a
 * second band, "Finished", closed while others run. A band has no number,
 * so its title starts at the card's edge, over the rows' glyph column.
 *
 * Each row leads with what the agent was asked to do, its type a quiet label
 * under it, and why it failed or stopped; what it does now and what it
 * returned open with its detail. The glyph column marks only what differs
 * (done, failed, stopped): a running agent carries none, and nothing here is
 * in the run colour.
 */

const MONO = 'var(--font-mono)';
const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** An ended agent's tone as a workflow leaf's state; other tones read as running (glyph) or queued (segment). */
function endedState(tone: SubagentTone): CardLeafState | undefined {
  return tone === 'completed' || tone === 'failed' || tone === 'cancelled' ? tone : undefined;
}

/** Finished work is green, like a workflow's; running work is neutral. */
function Segments({ items }: { items: readonly BackgroundSubagentItem[] }) {
  const segments = items.map(({ subagent, active, runStatus }) => ({
    key: subagent.sessionId,
    state: runStatus === 'waiting' || runStatus === 'queued' ? runStatus
      : active ? 'running' as const : endedState(subagentTone(subagent, active)) ?? 'queued',
  }));
  return <SegmentStrip segments={segments} fixed />;
}

/** The state words a glyph cannot say; working, completed and failed read from the glyph. */
const TONE_WORD: Partial<Record<SubagentTone, string>> = { background: 'in background', cancelled: 'stopped', ended: 'ended' };

/** The summaries a row keeps: why it stopped or failed, what it waits on. What it does now and what it returned stay in the detail. */
const ROW_SUMMARY: ReadonlySet<SubagentSummaryTone> = new Set(['error', 'status']);

const SUMMARY_COLOR: Partial<Record<SubagentSummaryTone, string>> = {
  status: 'var(--term-mid)',
  error: 'var(--term-danger-text)',
};

function RowSummary({ summary }: { summary: { tone: SubagentSummaryTone; text: string } }) {
  return (
    <span data-testid="subagent-summary-text" data-summary-tone={summary.tone} style={{ ...ellipsis, flex: 1, fontSize: 'var(--fs-sm)', color: SUMMARY_COLOR[summary.tone] }}>
      {summary.text}
    </span>
  );
}

/**
 * Elapsed time, ticking while the agent runs (a background agent's too:
 * since it started, not its launch turn's length). Still once it stopped.
 * The row's one clock: the detail does not repeat it.
 */
function SubagentDuration({ subagent, active }: { subagent: SubagentInfo; active: boolean }) {
  const now = useNow(1_000, active);
  const duration = subagentShownDurationMs(subagent, active, now);
  return duration === undefined ? null : <span>{formatDurationMs(duration)}</span>;
}

// Name, type, status and time share a baseline; the state glyph centres itself (GLYPH_BOX).
const rowLine: React.CSSProperties = { display: 'flex', alignItems: 'baseline', gap: BAND_ROW.gap, width: '100%', minWidth: 0 };

const SubagentWorkRow = React.memo(function SubagentWorkRow({ subagent, active, runStatus, restricted, needsHistory, rowKey, expanded, onToggle }: {
  subagent: SubagentInfo;
  active: boolean;
  runStatus?: BackgroundSubagentItem['runStatus'];
  restricted: boolean;
  needsHistory?: boolean;
  rowKey: string;
  expanded: boolean;
  onToggle: (key: string) => void;
}) {
  // A `working` entry the conversation no longer counts reads as ended.
  const tone = subagentTone(subagent, active);
  const { title, kind } = subagentRowTitle(subagent);
  const said = runStatus === 'waiting' && subagent.statusMessage
    ? { tone: 'status' as const, text: subagent.statusMessage }
    : subagentSummary(subagent, { running: tone === 'running', title });
  const summary = said && ROW_SUMMARY.has(said.tone) ? said : undefined;
  const stacked = usePhoneLayout();
  const ended = tone === 'completed' || tone === 'ended' || tone === 'cancelled';
  // Only what differs from running gets a glyph: done, failed, stopped.
  const glyph = <StateGlyph state={runStatus === 'waiting' || runStatus === 'queued' ? runStatus : endedState(tone) ?? 'running'} />;
  const nameText = (
    <span style={{ ...ellipsis, ...(stacked ? { flex: 1 } : { width: '38%', flexShrink: 0 }), fontSize: 'var(--fs-md)', fontWeight: 500, color: tone === 'failed' ? 'var(--term-danger-text)' : ended ? 'var(--term-mid)' : 'var(--term-fg)' }}>
      {title}
    </span>
  );
  const what = (kind || summary) ? (
    <>
      {/* The type stays whole beside the summary; on a phone's line it may give way. */}
      {kind && <span style={{ ...ellipsis, flexShrink: 0, ...(stacked ? { maxWidth: '60%' } : null), fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{kind}</span>}
      {kind && summary && <span aria-hidden style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }}>·</span>}
      {summary && <RowSummary summary={summary} />}
    </>
  ) : null;
  const word = runStatus ? RUN_STATUS_LABEL[runStatus] : TONE_WORD[tone];
  const statusWords = [word, restricted && 'Restricted'].filter(Boolean).join(' · ');
  const state = statusWords ? <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>{statusWords}</span> : null;
  const time = (
    <span style={{ flexShrink: 0, width: '8ch', whiteSpace: 'nowrap', textAlign: 'right', fontFamily: MONO, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }}>
      <SubagentDuration subagent={subagent} active={active} />
    </span>
  );
  return (
    <div data-testid="background-subagent-row" data-background-work-key={rowKey} data-subagent-id={subagent.sessionId} data-active={active ? 'true' : undefined} data-stacked={stacked ? 'true' : undefined}>
      {needsHistory && <LoadAgentRunHistory sessionId={subagent.sessionId} />}
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? subagentDetailDomId(subagent) : undefined}
        aria-label={`${title}, ${runStatus ? statusWords : SUBAGENT_TONE_LABEL[tone]}${summary ? `: ${summary.text}` : ''}`}
        onClick={() => onToggle(rowKey)}
        className="t-hover-bg-alt background-work-row"
        style={{
          display: 'flex', flexDirection: stacked ? 'column' : 'row', alignItems: stacked ? 'stretch' : 'baseline', gap: stacked ? 3 : BAND_ROW.gap,
          width: '100%', minWidth: 0, boxSizing: 'border-box', margin: 0,
          padding: stacked ? `8px ${BAND_ROW.padRight}px 8px 8px` : `6px ${BAND_ROW.padRight}px 6px 8px`,
          fontFamily: 'var(--ui-font)',
        }}
      >
        {stacked ? (
          <>
            <span data-row-line="" style={rowLine}>{glyph}{nameText}{state}{time}</span>
            {what && <span data-row-line="" style={{ ...rowLine, gap: 6, paddingLeft: BAND_ROW.textIndent, boxSizing: 'border-box' }}>{what}</span>}
          </>
        ) : (
          <>{glyph}{nameText}<span style={{ display: 'flex', alignItems: 'baseline', gap: 6, flex: 1, minWidth: 0 }}>{what}</span>{state}{time}</>
        )}
      </button>
      {expanded && <SubagentDetail subagent={subagent} active={active} style={{ margin: `0 ${BAND_ROW.detailInset}px 12px` }} />}
    </div>
  );
});

function counts(items: readonly BackgroundSubagentItem[]): { running: number; failed: number } {
  return {
    running: items.filter((item) => item.active).length,
    failed: items.filter((item) => subagentTone(item.subagent, item.active) === 'failed').length,
  };
}

/**
 * The Finished band folds as the drawer's workflows do (useFinishedFold);
 * the list band starts closed when none has run since the drawer opened
 * (useListBand). Closing either band collapses the row it hides.
 */
export function SubagentCard({ items, keyOf, folded, foldKey, listKey, openedKey, closedByDefault, openFolds, onSetFold, expandedKey, onToggle, renderChildren }: {
  items: readonly BackgroundSubagentItem[];
  keyOf: (item: BackgroundSubagentItem) => string;
  /** Item keys behind the Finished band (foldedItems). */
  folded: ReadonlySet<string>;
  /** The Finished band's key in `openFolds`: there while it is open. */
  foldKey: string;
  /** The list band's keys in `openFolds`: there while the user has it closed, or opened. */
  listKey: string;
  openedKey: string;
  /** Nothing in it has run since the drawer opened: the list band starts closed. */
  closedByDefault: boolean;
  openFolds: ReadonlySet<string>;
  onSetFold: (key: string, open: boolean) => void;
  expandedKey: string | null;
  onToggle: (key: string) => void;
  /** What nests under an item's row: the Runs an Agent Run started (RunChildren). */
  renderChildren?: (item: BackgroundSubagentItem) => React.ReactNode;
}) {
  const stacked = usePhoneLayout();
  const listId = useId();
  const finishedId = useId();
  const { inline, tucked, folds, open: finishedOpen, toggle: toggleFinished } = useFinishedFold({
    items, keyOf, folded, foldKey, foldOpen: openFolds.has(foldKey), onSetFold, expandedKey, onToggle,
  });
  const { open: listOpen, toggle: toggleList } = useListBand({
    closedKey: listKey, openedKey, closedByDefault, rowKeys: inline.map(({ key }) => key), openFolds, onSetFold, expandedKey, onToggle,
  });
  const rows = (entries: typeof inline) => entries.map(({ item, key }) => (
    <React.Fragment key={key}>
      <SubagentWorkRow subagent={item.subagent} active={item.active} runStatus={item.runStatus}
        restricted={!!item.permissionDenial} needsHistory={item.needsHistory} rowKey={key} expanded={expandedKey === key} onToggle={onToggle} />
      {renderChildren?.(item)}
    </React.Fragment>
  ));
  const shown = inline.map(({ item }) => item);
  const listed = counts(shown);
  const countWord = hasNonRunningActiveRun(shown) ? 'active' : 'running';
  const finished = tucked.map(({ item }) => item);
  const finishedFailed = counts(finished).failed;
  return (
    <article data-testid="background-subagent-card" className="background-subagent-card" style={WORK_CARD}>
      {inline.length > 0 && (
        <section>
          <Band
            title="Subagents"
            segments={<Segments items={shown} />}
            count={{ text: listed.running > 0 ? `${listed.running} ${countWord}` : `${shown.length}`, failed: listed.failed }}
            label={`Subagents, ${listed.running > 0 ? `${listed.running} ${countWord}` : `${shown.length}`}${listed.failed > 0 ? `, ${listed.failed} failed` : ''}`}
            open={listOpen}
            controls={listId}
            onClick={toggleList}
            testId="background-subagent-band"
            stacked={stacked}
            done={listed.running === 0}
          />
          {listOpen && <div id={listId} style={{ padding: '4px 8px 6px' }}>{rows(inline)}</div>}
        </section>
      )}
      {folds && (
        <section style={inline.length > 0 ? { borderTop: '1px solid var(--term-line)' } : undefined}>
          <Band
            title="Finished"
            segments={<Segments items={finished} />}
            count={{ text: `${finished.length}`, failed: finishedFailed }}
            label={`${finished.length} finished subagents${finishedFailed > 0 ? `, ${finishedFailed} failed` : ''}`}
            open={finishedOpen}
            controls={finishedId}
            onClick={toggleFinished}
            testId="background-work-fold"
            stacked={stacked}
            done
          />
          {finishedOpen && <div id={finishedId} style={{ padding: '4px 8px 6px' }}>{rows(tucked)}</div>}
        </section>
      )}
    </article>
  );
}
