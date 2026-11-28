/**
 * Validation of the finder's and the verifier's answers against their schemas
 * (prompts.ts). A malformed answer as a whole is an error the pipeline asks
 * again about once; a malformed finding inside a good answer is dropped and
 * counted. Every string is bounded here, before any check reads it.
 */

import type { ReviewConfidence, ReviewSeverity } from 'michi-shared';
import { isRecord } from 'michi-shared';
import { ReviewReadAnswerError } from './types';

export interface FinderFinding {
  path: string;
  side: 'old' | 'new';
  line: number;
  quote: string;
  severity: ReviewSeverity;
  confidence: ReviewConfidence;
  title: string;
  detail: string;
  input: string;
  result: string;
  suggestionDel: string[];
  suggestionAdd: string[];
  draftComment: string;
}

export interface FinderBrief {
  purpose: { text: string; sources: string[]; confidence: ReviewConfidence };
  asks: { ok: boolean; text: string; note: string; source: string }[];
  approach: { text: string; notChosen: string; source: string };
  behavior: { input: string; before: string; after: string; findingIndex: number }[];
  sameBehavior: string;
  impact: { text: string; confidence: ReviewConfidence; source: string }[];
  risk: { level: 'low' | 'med' | 'high'; text: string; rollback: string; watch: string };
  tests: { ok: boolean; text: string }[];
  descriptionGap: string;
  effortMinutes: number;
  focus: string;
  checked: string[];
  notChecked: string[];
  readingOrder: { path: string; note: string }[];
}

export interface FinderAnswer {
  findings: FinderFinding[];
  /** Findings dropped for a malformed shape. */
  malformed: number;
  questions: { path: string; line: number; text: string }[];
  priorLabels: { threadId: string; label: string }[];
  brief: FinderBrief;
}

export interface VerifierVerdict {
  index: number;
  status: 'confirmed' | 'likely' | 'refuted';
  severity: ReviewSeverity;
  quote: string;
  input: string;
  result: string;
  note: string;
}

const SEVERITIES: readonly string[] = ['block', 'should', 'suggest', 'nit'];
const CONFIDENCES: readonly string[] = ['verified', 'likely'];
const LEVELS: readonly string[] = ['low', 'med', 'high'];

/** Lengths past which text is cut: what the Overview shows, not what a model may write. */
/** short: titles and labels; cell: table cells and list items; text: paragraphs. Generous: the prompt asks for less. */
export const LIMITS = { short: 160, cell: 240, text: 600, code: 2_000, list: 12, lines: 20 } as const;

/** Text over `max`, cut at the last word boundary that keeps most of it, with an ellipsis. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.search(/\s\S*$/);
  return `${(space > max * 0.7 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** Reads fields off one record, collecting what is wrong instead of throwing at the first. */
class Reader {
  constructor(private readonly where: string, private readonly problems: string[]) {}

  record(value: unknown, field: string): Record<string, unknown> {
    if (isRecord(value)) return value;
    this.problems.push(`${this.where}${field} must be an object`);
    return {};
  }

  string(value: Record<string, unknown>, field: string, max: number = LIMITS.text): string {
    const raw = value[field];
    if (typeof raw !== 'string') { this.problems.push(`${this.where}${field} must be a string`); return ''; }
    const text = raw.trim();
    return clipText(text, max);
  }

  code(value: Record<string, unknown>, field: string): string {
    const raw = value[field];
    if (typeof raw !== 'string') { this.problems.push(`${this.where}${field} must be a string`); return ''; }
    return raw.slice(0, LIMITS.code);
  }

  int(value: Record<string, unknown>, field: string): number {
    const raw = value[field];
    if (typeof raw !== 'number' || !Number.isInteger(raw)) { this.problems.push(`${this.where}${field} must be an integer`); return 0; }
    return raw;
  }

  bool(value: Record<string, unknown>, field: string): boolean {
    const raw = value[field];
    if (typeof raw !== 'boolean') { this.problems.push(`${this.where}${field} must be true or false`); return false; }
    return raw;
  }

  oneOf<T extends string>(value: Record<string, unknown>, field: string, allowed: readonly string[]): T {
    const raw = value[field];
    if (typeof raw !== 'string' || !allowed.includes(raw)) { this.problems.push(`${this.where}${field} must be one of ${allowed.join(', ')}`); return allowed[allowed.length - 1] as T; }
    return raw as T;
  }

  strings(value: Record<string, unknown>, field: string, max: number = LIMITS.short, count: number = LIMITS.list, code = false): string[] {
    const raw = value[field];
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) { this.problems.push(`${this.where}${field} must be a list of strings`); return []; }
    const items = (raw as string[]).map((item) => (code ? item.slice(0, max) : item.trim().slice(0, max)));
    return (code ? items : items.filter(Boolean)).slice(0, count);
  }

  list(value: Record<string, unknown>, field: string): unknown[] {
    const raw = value[field];
    if (!Array.isArray(raw)) { this.problems.push(`${this.where}${field} must be a list`); return []; }
    return raw;
  }
}

function finding(raw: unknown): FinderFinding | null {
  const problems: string[] = [];
  const r = new Reader('', problems);
  const value = r.record(raw, 'finding');
  const out: FinderFinding = {
    path: r.string(value, 'path', 400),
    side: r.oneOf(value, 'side', ['old', 'new']),
    line: r.int(value, 'line'),
    quote: r.code(value, 'quote'),
    severity: r.oneOf(value, 'severity', SEVERITIES),
    confidence: r.oneOf(value, 'confidence', CONFIDENCES),
    title: r.string(value, 'title', LIMITS.short),
    detail: r.string(value, 'detail'),
    input: r.string(value, 'input', LIMITS.short),
    result: r.string(value, 'result', LIMITS.short),
    suggestionDel: r.strings(value, 'suggestionDel', 400, LIMITS.lines, true),
    suggestionAdd: r.strings(value, 'suggestionAdd', 400, LIMITS.lines, true),
    draftComment: r.string(value, 'draftComment'),
  };
  return problems.length || !out.path || !out.title || !out.quote.trim() ? null : out;
}

/** The finder's answer, or ReviewReadAnswerError naming what is wrong with its shape. */
export function parseFinderAnswer(value: unknown): FinderAnswer {
  const problems: string[] = [];
  const top = new Reader('', problems);
  if (!isRecord(value)) throw new ReviewReadAnswerError('finder', ['the answer must be a JSON object']);
  const rawFindings = top.list(value, 'findings');
  const findings = rawFindings.map(finding);
  const questions = top.list(value, 'questions').flatMap((raw) => {
    const r = new Reader('questions[].', problems);
    const item = r.record(raw, '');
    const text = r.string(item, 'text');
    return text ? [{ path: r.string(item, 'path', 400), line: r.int(item, 'line'), text }] : [];
  }).slice(0, 5);
  const priorLabels = top.list(value, 'priorLabels').flatMap((raw) => {
    const r = new Reader('priorLabels[].', problems);
    const item = r.record(raw, '');
    const threadId = r.string(item, 'threadId', 200), label = r.string(item, 'label', 40);
    return threadId && label ? [{ threadId, label }] : [];
  });

  const b = new Reader('brief.', problems);
  const brief = b.record(value.brief, '');
  const purpose = new Reader('brief.purpose.', problems);
  const purposeValue = purpose.record(brief.purpose, '');
  const approach = new Reader('brief.approach.', problems);
  const approachValue = approach.record(brief.approach, '');
  const risk = new Reader('brief.risk.', problems);
  const riskValue = risk.record(brief.risk, '');
  const each = <T>(field: string, read: (r: Reader, item: Record<string, unknown>) => T): T[] =>
    b.list(brief, field).slice(0, LIMITS.list).map((raw) => {
      const r = new Reader(`brief.${field}[].`, problems);
      return read(r, r.record(raw, ''));
    });

  const parsed: FinderAnswer = {
    findings: findings.filter((item): item is FinderFinding => item !== null),
    malformed: findings.filter((item) => item === null).length,
    questions,
    priorLabels,
    brief: {
      purpose: { text: purpose.string(purposeValue, 'text'), sources: purpose.strings(purposeValue, 'sources', 120, 6), confidence: purpose.oneOf(purposeValue, 'confidence', CONFIDENCES) },
      asks: each('asks', (r, item) => ({ ok: r.bool(item, 'ok'), text: r.string(item, 'text', LIMITS.cell), note: r.string(item, 'note'), source: r.string(item, 'source', 120) })),
      approach: { text: approach.string(approachValue, 'text'), notChosen: approach.string(approachValue, 'notChosen'), source: approach.string(approachValue, 'source', 120) },
      behavior: each('behavior', (r, item) => ({ input: r.string(item, 'input', LIMITS.cell), before: r.string(item, 'before', LIMITS.cell), after: r.string(item, 'after', LIMITS.cell), findingIndex: r.int(item, 'findingIndex') })),
      sameBehavior: b.string(brief, 'sameBehavior'),
      impact: each('impact', (r, item) => ({ text: r.string(item, 'text'), confidence: r.oneOf<ReviewConfidence>(item, 'confidence', CONFIDENCES), source: r.string(item, 'source', 120) })),
      risk: { level: risk.oneOf(riskValue, 'level', LEVELS), text: risk.string(riskValue, 'text'), rollback: risk.string(riskValue, 'rollback'), watch: risk.string(riskValue, 'watch') },
      tests: each('tests', (r, item) => ({ ok: r.bool(item, 'ok'), text: r.string(item, 'text', LIMITS.cell) })),
      descriptionGap: b.string(brief, 'descriptionGap'),
      effortMinutes: b.int(brief, 'effortMinutes'),
      focus: b.string(brief, 'focus'),
      checked: b.strings(brief, 'checked', 80, 8),
      notChecked: b.strings(brief, 'notChecked', 80, 8),
      readingOrder: b.list(brief, 'readingOrder').slice(0, 200).map((raw) => {
        const r = new Reader('brief.readingOrder[].', problems);
        const item = r.record(raw, '');
        return { path: r.string(item, 'path', 400), note: r.string(item, 'note', LIMITS.cell) };
      }),
    },
  };
  if (!parsed.brief.purpose.text) problems.push('brief.purpose.text must not be empty');
  if (problems.length) throw new ReviewReadAnswerError('finder', problems);
  return parsed;
}

/** The verifier's verdicts by finding index; a malformed verdict is left out (its finding stays unverified). */
export function parseVerifierAnswer(value: unknown, count: number): Map<number, VerifierVerdict> {
  if (!isRecord(value) || !Array.isArray(value.verdicts)) throw new ReviewReadAnswerError('verifier', ['the answer must be an object with a verdicts list']);
  const out = new Map<number, VerifierVerdict>();
  for (const raw of value.verdicts) {
    const problems: string[] = [];
    const r = new Reader('verdicts[].', problems);
    const item = r.record(raw, '');
    const verdict: VerifierVerdict = {
      index: r.int(item, 'index'),
      status: r.oneOf(item, 'status', ['confirmed', 'likely', 'refuted']),
      severity: r.oneOf(item, 'severity', SEVERITIES),
      quote: r.code(item, 'quote'),
      input: r.string(item, 'input', LIMITS.short),
      result: r.string(item, 'result', LIMITS.short),
      note: r.string(item, 'note'),
    };
    if (problems.length || verdict.index < 0 || verdict.index >= count || out.has(verdict.index)) continue;
    out.set(verdict.index, verdict);
  }
  return out;
}
