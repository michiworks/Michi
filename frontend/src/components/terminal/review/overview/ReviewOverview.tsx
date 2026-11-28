import { useMemo, type ReactNode } from 'react';
import {
  isReviewReadStale,
  type ReviewAnchor, type ReviewDiffLine, type ReviewFinding, type ReviewRead, type ReviewReadStatusDto, type ReviewSource, type ReviewThread,
} from 'michi-shared';
import { Button } from '../../../ui/controls';
import { HoverTip } from '../../../ui/Popover';
import { LoadingNote } from '../../../ui/Loading';
import { ConfMark, ReadText, ReviewBriefRows } from './ReviewBrief';
import { baseName, countsByFile, FATE, SEVERITY_LABEL, threadsForViewer, verdictOf } from './overviewModel';
import './reviewOverview.css';

/** What a card's actions slot acts on: L4's ReviewCardActions and ReviewAskInput take it. */
export type ReviewOverviewCardTarget =
  | { kind: 'finding'; finding: ReviewFinding }
  | { kind: 'thread'; thread: ReviewThread }
  | { kind: 'description'; text: string };

export interface ReviewOverviewProps {
  read: ReviewRead | null;
  /** The read's status (useReviewRead); default ready when a read is given. */
  state?: ReviewReadStatusDto['state'];
  error?: string;
  /** The source shown: its files, threads and CR facts. */
  source?: Pick<ReviewSource, 'files' | 'threads' | 'cr'>;
  /** The reviewing person's alias, for "For you". */
  viewer?: string;
  /** Files the person marked viewed. */
  viewed?: ReadonlySet<string>;
  /** Whether a finding still counts (not dismissed, not applied); default every finding counts. */
  isFindingOpen?: (finding: ReviewFinding) => boolean;
  /** The actions slot of each card. */
  renderActions?: (target: ReviewOverviewCardTarget) => ReactNode;
  onOpenFile?: (path: string) => void;
  onOpenAnchor?: (anchor: ReviewAnchor, at: { findingId?: string; threadId?: string }) => void;
  onReread?: () => void;
}

const SIDE_NUMBER = (line: ReviewDiffLine) => (line.t === '-' ? line.o : line.n);

export function ReviewMiniDiff({ lines, anchor }: { lines: readonly ReviewDiffLine[]; anchor?: ReviewAnchor }) {
  if (!lines.length) return null;
  return (
    <div className="rvo-mini" role="table" aria-label="Diff excerpt">
      {lines.map((line, index) => {
        const here = anchor && SIDE_NUMBER(line) === anchor.startLine && (anchor.side === 'old' ? line.t !== '+' : line.t !== '-');
        return (
          <div key={index} className="rvo-mini-line" role="row" data-t={line.t === '+' ? 'add' : line.t === '-' ? 'del' : 'ctx'} data-anchor={here ? 'true' : undefined}>
            <span className="rvo-mini-n" role="cell">{SIDE_NUMBER(line) ?? ''}</span>
            <span className="rvo-mini-t" role="cell" aria-hidden="true">{line.t === ' ' ? '' : line.t}</span>
            <span className="rvo-mini-s" role="cell">{line.s || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}

function GotoButton({ anchor, onOpen }: { anchor: ReviewAnchor; onOpen?: () => void }) {
  const label = `${baseName(anchor.path)}:${anchor.startLine}`;
  if (!onOpen) return <span className="rvo-goto rvo-mono">{label}</span>;
  return (
    <HoverTip label={`Open ${anchor.path}`}>
      <button type="button" className="t-text-btn rvo-goto rvo-mono" onClick={onOpen}>{label} →</button>
    </HoverTip>
  );
}

export function FindingBadges({ finding }: { finding: ReviewFinding }) {
  return (
    <>
      <span className="rvo-sev" data-sev={finding.severity}>{SEVERITY_LABEL[finding.severity]}</span>
      <ConfMark confidence={finding.confidence} />
    </>
  );
}

function FindingCard({ finding, actions, onOpen }: { finding: ReviewFinding; actions?: ReactNode; onOpen?: () => void }) {
  return (
    <article className="rvo-card" data-finding={finding.id} aria-label={finding.title}>
      <header className="rvo-card-h">
        <b className="rvo-who">Michi</b>
        <FindingBadges finding={finding} />
        <span className="rvo-sp" />
        <GotoButton anchor={finding.anchor} onOpen={onOpen} />
      </header>
      <div className="rvo-card-b">
        <div className="rvo-title"><ReadText text={finding.title} /></div>
        {finding.detail && <div className="rvo-detail"><ReadText text={finding.detail} /></div>}
        {finding.evidence && <div className="rvo-evid rvo-mono">{finding.evidence}</div>}
      </div>
      {finding.excerpt && finding.excerpt.length > 0 && <div className="rvo-card-diff"><ReviewMiniDiff lines={finding.excerpt} anchor={finding.anchor} /></div>}
      {actions && <div className="rvo-actions rvo-card-act">{actions}</div>}
    </article>
  );
}

function ThreadCard({ thread, actions, onOpen }: { thread: ReviewThread; actions?: ReactNode; onOpen?: () => void }) {
  const first = thread.comments[0]!;
  const last = thread.comments[thread.comments.length - 1]!;
  return (
    <article className="rvo-card" data-thread={thread.id} aria-label={`${first.author}: thread`}>
      <header className="rvo-card-h">
        <b className="rvo-who">{first.author}</b>
        {thread.anchor?.revision !== undefined && <span className="rvo-muted">r{thread.anchor.revision}</span>}
        <span className="rvo-sp" />
        {thread.anchor && <GotoButton anchor={thread.anchor} onOpen={onOpen} />}
      </header>
      <div className="rvo-card-b">
        <div className="rvo-comment">{first.body}</div>
        {last !== first && last.author !== first.author && (
          <div className="rvo-reply"><b>{last.author}</b> {last.body}</div>
        )}
      </div>
      {actions && <div className="rvo-actions rvo-card-act">{actions}</div>}
    </article>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="rvo-sec" aria-label={title}>
      <h3 className="rvo-sec-h">{title}{count !== undefined && <span className="rvo-muted">{count}</span>}</h3>
      {children}
    </section>
  );
}

function ReadingOrder({ read, source, viewed, threads, onOpenFile }: {
  read: ReviewRead; source?: ReviewOverviewProps['source']; viewed?: ReadonlySet<string>; threads: readonly ReviewThread[]; onOpenFile?: (path: string) => void;
}) {
  const counts = countsByFile(read.findings, threads);
  const files = new Map((source?.files ?? []).map((file) => [file.path, file]));
  const row = (entry: ReviewRead['brief']['readingOrder'][number]) => {
    const file = files.get(entry.path);
    const count = counts.get(entry.path);
    const isViewed = viewed?.has(entry.path) === true;
    const body = (
      <>
        {file && <span className="rvo-st" data-st={file.status}>{file.status}</span>}
        <span className="rvo-mono rvo-fname">{baseName(entry.path)}</span>
        {entry.note && <span className="rvo-muted rvo-ell"><ReadText text={entry.note} /></span>}
        <span className="rvo-sp" />
        {count?.you ? <span className="rvo-cnt" data-who="you" title="Waiting on you">{count.you}</span> : null}
        {count?.ai ? <span className="rvo-cnt" data-who="michi" title="Michi found">{count.ai}</span> : null}
        {file && !file.binary && !file.countsUnknown && <span className="rvo-mono rvo-stat"><span className="rvo-plus">+{file.additions}</span> <span className="rvo-minus">−{file.deletions}</span></span>}
        <span className="rvo-viewed" aria-label={isViewed ? 'Viewed' : undefined}>{isViewed ? '✓' : ''}</span>
      </>
    );
    return (
      <li key={entry.path} data-viewed={isViewed ? 'true' : undefined}>
        {onOpenFile
          ? <button type="button" className="rvo-orow" title={entry.path} onClick={() => onOpenFile(entry.path)}>{body}</button>
          : <div className="rvo-orow" title={entry.path}>{body}</div>}
      </li>
    );
  };
  const main = read.brief.readingOrder.filter((entry) => !entry.other);
  const other = read.brief.readingOrder.filter((entry) => entry.other);
  return (
    <>
      {main.length > 0 && <ol className="rvo-order">{main.map(row)}</ol>}
      {other.length > 0 && (
        <div className="rvo-other">
          <h4 className="rvo-sub-h">Other changes<span className="rvo-muted">{other.length}</span></h4>
          <ol className="rvo-order" data-layer="other">{other.map(row)}</ol>
        </div>
      )}
    </>
  );
}

function PriorChips({ read, threads, onOpenAnchor }: { read: ReviewRead; threads: readonly ReviewThread[]; onOpenAnchor?: ReviewOverviewProps['onOpenAnchor'] }) {
  const prior = read.priorFeedback ?? [];
  if (!prior.length) return null;
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  return (
    <div className="rvo-prior" role="list" aria-label="Last round">
      <span className="rvo-muted">{read.revision !== undefined ? `Before r${read.revision}` : 'Last round'}</span>
      {prior.map((entry) => {
        const fate = FATE[entry.fate];
        const tip = entry.evidence ? `${fate.tip}: ${entry.evidence}` : fate.tip;
        const anchor = byId.get(entry.threadId)?.anchor;
        const chip = (
          <span className="rvo-chip-in"><span aria-hidden="true">{fate.glyph}</span> {entry.label}</span>
        );
        return (
          <span key={entry.threadId} role="listitem" className="rvo-chip-wrap">
            {anchor && onOpenAnchor ? (
              <HoverTip label={tip}>
                <button type="button" className="rvo-chip" data-fate={entry.fate} aria-label={`${entry.label}: ${tip}`}
                  onClick={() => onOpenAnchor(anchor, { threadId: entry.threadId })}>{chip}</button>
              </HoverTip>
            ) : (
              <span className="rvo-chip" data-fate={entry.fate} title={tip} aria-label={`${entry.label}: ${tip}`}>{chip}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}

function VerdictChip({ findings, isOpen }: { findings: readonly ReviewFinding[]; isOpen?: (finding: ReviewFinding) => boolean }) {
  const verdict = verdictOf(findings, isOpen);
  return <span className="rvo-vchip" data-verdict={verdict.verdict} title={verdict.why} aria-label={`${verdict.label}: ${verdict.why}`}>{verdict.label}</span>;
}

/**
 * Michi's read of a change, as the Review pane's Overview: the verdict, the last round's feedback, the
 * brief, the cards waiting on the person and Michi's findings, the reading order, and what was checked.
 */
export function ReviewOverview(props: ReviewOverviewProps) {
  const { read, source, viewer, viewed, isFindingOpen, renderActions, onOpenFile, onOpenAnchor, onReread, error } = props;
  const state = props.state ?? (read ? 'ready' : 'none');
  const threads = source?.threads ?? [];
  const forYou = useMemo(() => threadsForViewer(source, viewer), [source, viewer]);
  const reading = state === 'reading';

  if (!read) {
    if (reading) return <div className="rvo"><LoadingNote label="Michi is reading this change…" /></div>;
    return (
      <div className="rvo rvo-empty">
        {state === 'failed' && <p className="rvo-error" role="alert">{error ?? 'Michi couldn’t read this change'}</p>}
        {onReread && <Button size="sm" onClick={onReread}>{state === 'failed' ? 'Retry' : 'Read this change'}</Button>}
      </div>
    );
  }

  const latest = source?.cr?.latest;
  const stale = isReviewReadStale(read, { latestRevision: latest });
  const findings = isFindingOpen ? read.findings.filter(isFindingOpen) : read.findings;
  const heading = read.revision !== undefined ? `Michi read r${read.revision}` : 'Michi read these changes';
  const scope = read.mode === 'interdiff' && read.fromRevision !== undefined ? `r${read.fromRevision}→r${read.revision}` : null;
  const openAnchor = (anchor: ReviewAnchor, at: { findingId?: string; threadId?: string }) => (onOpenAnchor ? () => onOpenAnchor(anchor, at) : undefined);

  return (
    <div className="rvo" aria-busy={reading || undefined}>
      <div className="rvo-head">
        <b>{heading}</b>
        {scope && <span className="rvo-muted rvo-mono" title="Only what changed between these revisions">{scope}</span>}
        <VerdictChip findings={read.findings} isOpen={isFindingOpen} />
        {stale && latest !== undefined && <span className="rvo-stale" title={`Written before r${latest}`}>Stale</span>}
        <span className="rvo-sp" />
        {onReread && <Button size="sm" variant="ghost" busy={reading} busyLabel="Reading…" onClick={onReread}>Re-read</Button>}
      </div>
      {state === 'failed' && <p className="rvo-error" role="alert">{error ?? 'Michi couldn’t read this change'}</p>}
      <PriorChips read={read} threads={threads} onOpenAnchor={onOpenAnchor} />

      <section className="rvo-brief" aria-label="This change">
        <h3 className="rvo-sec-h">This change{read.brief.effortMinutes ? <span className="rvo-muted">~{read.brief.effortMinutes} min</span> : null}</h3>
        <ReviewBriefRows
          brief={read.brief}
          description={read.brief.descriptionGap ? renderActions?.({ kind: 'description', text: read.brief.descriptionGap }) : undefined}
          onFinding={onOpenAnchor ? (id) => { const f = read.findings.find((x) => x.id === id); if (f) onOpenAnchor(f.anchor, { findingId: id }); } : undefined}
        />
      </section>

      {forYou.length > 0 && (
        <Section title="For you" count={forYou.length}>
          {forYou.map((thread) => (
            <ThreadCard key={thread.id} thread={thread} actions={renderActions?.({ kind: 'thread', thread })}
              onOpen={thread.anchor ? openAnchor(thread.anchor, { threadId: thread.id }) : undefined} />
          ))}
        </Section>
      )}

      {findings.length > 0 && (
        <Section title="Michi found" count={findings.length}>
          {findings.map((finding) => (
            <FindingCard key={finding.id} finding={finding} actions={renderActions?.({ kind: 'finding', finding })}
              onOpen={openAnchor(finding.anchor, { findingId: finding.id })} />
          ))}
        </Section>
      )}

      {read.questions && read.questions.length > 0 && (
        <Section title="Questions" count={read.questions.length}>
          <ul className="rvo-questions">
            {read.questions.map((question, index) => (
              <li key={index}><ReadText text={question.text} />{question.path && <span className="rvo-src">{baseName(question.path)}{question.line ? `:${question.line}` : ''}</span>}</li>
            ))}
          </ul>
        </Section>
      )}

      {read.brief.readingOrder.length > 0 && (
        <Section title="Reading order" count={read.brief.readingOrder.length}>
          <ReadingOrder read={read} source={source} viewed={viewed} threads={forYou} onOpenFile={onOpenFile} />
        </Section>
      )}

      {(read.brief.checked.length > 0 || read.brief.notChecked.length > 0) && (
        <Section title="Checked / not checked">
          <ul className="rvo-cklist">
            {read.brief.checked.map((item, index) => <li key={`y${index}`} data-ck="yes"><span aria-label="Checked">✓</span> <ReadText text={item} /></li>)}
            {read.brief.notChecked.map((item, index) => <li key={`n${index}`} data-ck="no"><span aria-label="Not checked">–</span> <ReadText text={item} /></li>)}
          </ul>
        </Section>
      )}
    </div>
  );
}
