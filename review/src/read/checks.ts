/**
 * What code decides about a read, after the models answered:
 *
 *   - a finding's quoted line must be on a visible line of that file's diff at
 *     the revision read, or the finding is dropped; its anchor snaps to the
 *     matching line nearest the line the finder named;
 *   - the verifier settles each finding: refuted (with code it quotes) drops
 *     it, confirmed with a traced input makes it verified, anything else is
 *     likely; severity never ends higher than the verifier settled, and a
 *     likely finding never blocks;
 *   - a point an earlier thread makes on the same line is not raised again;
 *   - at most MAX_FINDINGS stay, worst first;
 *   - the brief cites only sources that exist; a "why" or an impact without
 *     one is likely, never verified; files no part of the read mentions go to
 *     the reading order's "Other changes" layer.
 */

import { createHash } from 'node:crypto';
import type {
  ReviewAnchor, ReviewBrief, ReviewConfidence, ReviewFileDiff, ReviewFinding, ReviewQuestion, ReviewSeverity, ReviewSource,
} from 'michi-shared';
import type { FinderAnswer, FinderFinding, VerifierVerdict } from './answers';
import { findQuote, lineOn, normalizeCode, quoteInDiffs, quoteLines } from './diffText';
import type { ContextSources } from './prompts';

export const MAX_FINDINGS = 5;
const CONTEXT = 3;
/** Stored line lengths: a minified line must not swell a read past what its row holds. */
const STORED_LINE_CHARS = 400;
const ANCHOR_LINE_CHARS = 2_000;
const MAX_READING_ORDER = 300;
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const EXCERPT_BEFORE = 3;
const EXCERPT_AFTER = 3;

const RANK: Record<ReviewSeverity, number> = { block: 3, should: 2, suggest: 1, nit: 0 };
export const lowerSeverity = (a: ReviewSeverity, b: ReviewSeverity): ReviewSeverity => (RANK[a] <= RANK[b] ? a : b);

/** A finding that passed the anchor check, before the verifier settles it. */
export interface AnchoredFinding {
  /** Its index in the finder's answer. */
  index: number;
  raw: FinderFinding;
  anchor: ReviewAnchor;
  excerpt: ReviewFileDiff['lines'];
}

function revisionOf(source: ReviewSource, side: 'old' | 'new'): number | undefined {
  if (source.ref.kind !== 'cr') return undefined;
  if (side === 'new') return source.ref.pair.to;
  return typeof source.ref.pair.from === 'number' ? source.ref.pair.from : undefined;
}

/** The anchor of the diff line at `index` on `side`: its text, three lines of context either side, the blob. */
function anchorAt(diff: ReviewFileDiff, index: number, side: 'old' | 'new', source: ReviewSource): ReviewAnchor {
  const visible = diff.lines.map((line, at) => ({ line, at })).filter(({ line }) => lineOn(line, side) !== undefined);
  const position = visible.findIndex(({ at }) => at === index);
  const line = diff.lines[index]!;
  const number = lineOn(line, side)!;
  const file = source.files.find((entry) => entry.path === diff.path);
  const fileHash = side === 'new' ? file?.newBlobId : file?.oldBlobId;
  const revision = revisionOf(source, side);
  return {
    path: diff.path,
    side,
    startLine: number,
    endLine: number,
    ...(revision !== undefined ? { revision } : {}),
    lineText: clip(line.s, ANCHOR_LINE_CHARS),
    contextBefore: visible.slice(Math.max(0, position - CONTEXT), position).map(({ line: l }) => clip(l.s, STORED_LINE_CHARS)),
    contextAfter: visible.slice(position + 1, position + 1 + CONTEXT).map(({ line: l }) => clip(l.s, STORED_LINE_CHARS)),
    ...(fileHash ? { fileHash } : {}),
  };
}

/**
 * The finder's findings whose quote is on a visible line of their file at the revision read, each anchored
 * to the matching line nearest the one it named (its own side first). The rest are dropped.
 */
export function anchorFindings(findings: readonly FinderFinding[], diffs: readonly ReviewFileDiff[], source: ReviewSource): { kept: AnchoredFinding[]; dropped: number } {
  const byPath = new Map(diffs.map((diff) => [diff.path, diff]));
  const kept: AnchoredFinding[] = [];
  let dropped = 0;
  findings.forEach((raw, index) => {
    const diff = byPath.get(raw.path);
    if (!diff) { dropped++; return; }
    let side = raw.side;
    let matches = findQuote(diff, side, raw.quote);
    if (!matches.length) {
      side = side === 'new' ? 'old' : 'new';
      matches = findQuote(diff, side, raw.quote);
    }
    if (!matches.length) { dropped++; return; }
    const first = quoteLines(raw.quote)[0];
    const exact = matches.filter((at) => normalizeCode(diff.lines[at]!.s) === first);
    const pool = exact.length ? exact : matches;
    const nearest = pool.reduce((best, at) => (Math.abs(lineOn(diff.lines[at]!, side)! - raw.line) < Math.abs(lineOn(diff.lines[best]!, side)! - raw.line) ? at : best));
    kept.push({
      index,
      raw,
      anchor: anchorAt(diff, nearest, side, source),
      excerpt: diff.lines.slice(Math.max(0, nearest - EXCERPT_BEFORE), nearest + EXCERPT_AFTER + 1).map((l) => ({ ...l, s: clip(l.s, STORED_LINE_CHARS) })),
    });
  });
  // One finding per line: the worst one stays.
  const unique = new Map<string, AnchoredFinding>();
  for (const finding of kept) {
    const key = `${finding.anchor.path}\0${finding.anchor.side}\0${finding.anchor.startLine}`;
    const held = unique.get(key);
    if (!held || RANK[finding.raw.severity] > RANK[held.raw.severity]) unique.set(key, finding);
  }
  return { kept: [...unique.values()], dropped: dropped + kept.length - unique.size };
}

function findingId(anchor: ReviewAnchor, title: string): string {
  return `f-${createHash('sha1').update(`${anchor.path}\0${anchor.side}\0${anchor.startLine}\0${title}`).digest('hex').slice(0, 10)}`;
}

/**
 * The verifier's say on each anchored finding. Refuted with a quote of code in the diffs: dropped. A
 * refutation without such a quote cannot drop it, so it stays likely. Confirmed with an input and a result
 * the verifier traced: verified. Severity is the lower of the finder's and the verifier's; a finding the
 * verifier did not answer for, or only found likely, is at most `should`.
 */
export function settleFindings(anchored: readonly AnchoredFinding[], verdicts: ReadonlyMap<number, VerifierVerdict>, diffs: readonly ReviewFileDiff[]): { findings: ReviewFinding[]; refuted: number; byIndex: Map<number, string> } {
  const findings: ReviewFinding[] = [];
  const byIndex = new Map<number, string>();
  let refuted = 0;
  anchored.forEach((entry, claim) => {
    const verdict = verdicts.get(claim);
    if (verdict?.status === 'refuted' && verdict.quote.trim() && quoteInDiffs(diffs, verdict.quote)) { refuted++; return; }
    const traced = verdict?.status === 'confirmed' && !!verdict.input && !!verdict.result;
    const confidence: ReviewConfidence = traced ? 'verified' : 'likely';
    let severity = verdict ? lowerSeverity(entry.raw.severity, verdict.severity) : entry.raw.severity;
    if (confidence === 'likely') severity = lowerSeverity(severity, 'should');
    const evidence = traced ? `${verdict!.input} → ${verdict!.result}`
      : entry.raw.input && entry.raw.result ? `${entry.raw.input} → ${entry.raw.result}` : '';
    const raw = entry.raw;
    const finding: ReviewFinding = {
      id: findingId(entry.anchor, raw.title),
      path: entry.anchor.path,
      anchor: entry.anchor,
      severity,
      confidence,
      title: raw.title,
      detail: raw.detail,
      ...(evidence ? { evidence } : {}),
      ...(raw.suggestionDel.length || raw.suggestionAdd.length ? { suggestion: { del: raw.suggestionDel, add: raw.suggestionAdd } } : {}),
      ...(raw.draftComment ? { draftComment: raw.draftComment } : {}),
      excerpt: entry.excerpt,
    };
    byIndex.set(entry.index, finding.id);
    findings.push(finding);
  });
  return { findings, refuted, byIndex };
}

/** Findings a thread on the same line of the same file already raises (open or settled) are not raised again. */
export function withoutRaised(findings: readonly ReviewFinding[], threads: ReviewSource['threads']): ReviewFinding[] {
  const raised = threads.flatMap((thread) => (thread.anchor ? [{ path: thread.anchor.path, text: normalizeCode(thread.anchor.lineText), line: thread.anchor.startLine }] : []));
  return findings.filter((finding) => !raised.some((entry) => entry.path === finding.path
    && entry.text === normalizeCode(finding.anchor.lineText) && Math.abs(entry.line - finding.anchor.startLine) <= CONTEXT));
}

/** The worst MAX_FINDINGS: severity first, verified before likely, then file order. */
export function capFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return [...findings].sort((a, b) => RANK[b.severity] - RANK[a.severity]
    || (a.confidence === b.confidence ? 0 : a.confidence === 'verified' ? -1 : 1)
    || a.path.localeCompare(b.path) || a.anchor.startLine - b.anchor.startLine).slice(0, MAX_FINDINGS);
}

/** A source the brief may cite: an id from the Sources list, or a path (with an optional `:line`) in the change. */
function knownSource(value: string, sources: ContextSources, paths: ReadonlySet<string>): string | null {
  const text = value.trim();
  if (!text) return null;
  if (sources.ids.has(text)) return text;
  const path = text.replace(/:\d+(?:-\d+)?$/, '');
  if (paths.has(path)) return text;
  // A file named by its last segment, as a person would write it.
  const byName = [...paths].filter((entry) => entry.endsWith(`/${path}`));
  return byName.length === 1 ? text : null;
}

export function questionsOf(answer: FinderAnswer, paths: ReadonlySet<string>): ReviewQuestion[] {
  return answer.questions.map((question) => ({
    text: question.text,
    ...(question.path && paths.has(question.path) ? { path: question.path, ...(question.line > 0 ? { line: question.line } : {}) } : {}),
  }));
}

/**
 * The brief as stored: sources checked, a why or impact without a real source made likely, behaviour rows
 * linked to findings that survived, and the reading order completed with the files nobody mentioned.
 */
export function settleBrief(answer: FinderAnswer, input: {
  sources: ContextSources;
  source: ReviewSource;
  diffs: readonly ReviewFileDiff[];
  findingIds: ReadonlyMap<number, string>;
  findings: readonly ReviewFinding[];
  omitted: readonly string[];
}): ReviewBrief {
  const b = answer.brief;
  const paths = new Set([...input.source.files.map((file) => file.path), ...input.diffs.map((diff) => diff.path)]);
  const cite = (value: string) => knownSource(value, input.sources, paths);
  // The diff shows what changed, never why: only another source makes a why firm.
  const purposeSources = [...new Set(b.purpose.sources.map(cite).filter((value): value is string => value !== null))];
  const why = purposeSources.filter((value) => value !== 'diff');
  const kept = new Set(input.findings.map((finding) => finding.id));

  const brief: ReviewBrief = {
    purpose: { text: b.purpose.text, sources: purposeSources, confidence: b.purpose.confidence === 'verified' && why.length ? 'verified' : 'likely' },
    approach: {
      text: b.approach.text,
      ...(b.approach.notChosen ? { notChosen: b.approach.notChosen } : {}),
      ...(cite(b.approach.source) ? { source: cite(b.approach.source)! } : {}),
    },
    behavior: b.behavior.filter((row) => row.input && (row.before || row.after)).slice(0, 6).map((row) => {
      const id = input.findingIds.get(row.findingIndex);
      return { input: row.input, before: row.before, after: row.after, ...(id && kept.has(id) ? { findingId: id } : {}) };
    }),
    impact: b.impact.filter((item) => item.text).map((item) => {
      const source = cite(item.source);
      return { text: item.text, confidence: item.confidence === 'verified' && source ? 'verified' : 'likely', ...(source ? { source } : {}) };
    }),
    risk: {
      level: b.risk.level,
      text: b.risk.text,
      ...(b.risk.rollback ? { rollback: b.risk.rollback } : {}),
      ...(b.risk.watch ? { watch: b.risk.watch } : {}),
    },
    tests: b.tests.filter((test) => test.text),
    checked: b.checked,
    notChecked: [...b.notChecked, ...input.omitted.map((path) => `${path} (too large to read)`)].slice(0, 12),
    readingOrder: readingOrder(b.readingOrder, input.source, input.diffs),
  };
  const asks = b.asks.filter((ask) => ask.text).map((ask) => {
    const source = cite(ask.source);
    return { ok: ask.ok, text: ask.text, ...(ask.note ? { note: ask.note } : {}), ...(source ? { source } : {}) };
  });
  if (asks.length) brief.asks = asks;
  if (b.sameBehavior) brief.sameBehavior = b.sameBehavior;
  if (b.descriptionGap && !saysNothing(b.descriptionGap)) brief.descriptionGap = b.descriptionGap;
  if (b.focus) brief.focus = b.focus;
  const effort = b.effortMinutes > 0 ? b.effortMinutes : estimateEffort(input.source);
  brief.effortMinutes = Math.min(240, Math.max(1, effort));
  return brief;
}

/** An answer that only says there is nothing ("None found…", "No gaps", "无"): treated as no answer. */
export function saysNothing(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.。!！…]+$/u, '').trim();
  if (t === '' || t === 'n/a') return true;
  // "None found — …" says nothing; "Nothing about the catalog field" is a gap, so a bare word or a clause after a dash only.
  if (/^(none( found)?|nothing( missing| left out| found)?|no gaps?( found)?)(\s*[—–,;:(-].*)?$/.test(t)) return true;
  return ['无', '没有', '未发现'].some((prefix) => t.startsWith(prefix));
}

/** About a minute per 40 changed lines, at least two. */
function estimateEffort(source: ReviewSource): number {
  const lines = source.files.reduce((sum, file) => sum + (file.generated ? 0 : file.additions + file.deletions), 0);
  return Math.max(2, Math.round(lines / 40));
}

/** The finder's order over files in the change, each once; then every other changed file, marked `other`. */
export function readingOrder(order: readonly { path: string; note: string }[], source: ReviewSource, diffs: readonly ReviewFileDiff[]): ReviewBrief['readingOrder'] {
  const files = source.files.length ? source.files.map((file) => file.path) : diffs.map((diff) => diff.path);
  const known = new Set(files);
  const out: ReviewBrief['readingOrder'] = [];
  const seen = new Set<string>();
  for (const entry of order) {
    if (!known.has(entry.path) || seen.has(entry.path)) continue;
    seen.add(entry.path);
    out.push({ path: entry.path, note: entry.note });
  }
  for (const path of files) {
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, note: '', other: true });
  }
  return out.slice(0, MAX_READING_ORDER);
}
