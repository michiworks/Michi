import {
  computeReviewVerdict,
  type ReviewConfidence, type ReviewFinding, type ReviewPriorFeedback, type ReviewSeverity, type ReviewSource, type ReviewThread, type ReviewVerdict,
} from 'michi-shared';

export const VERDICT_LABEL: Record<ReviewVerdict, string> = { ship: 'Ship', fix: 'Fix, then ship', rework: 'Rework' };
export const SEVERITY_LABEL: Record<ReviewSeverity, string> = { block: 'Blocking', should: 'Should fix', suggest: 'Suggestion', nit: 'Nit' };
export const CONFIDENCE_TIP: Record<ReviewConfidence, string> = {
  verified: 'Verified: traced from an input to the wrong result',
  likely: 'Likely: not traced end to end',
};
export const RISK_LABEL = { low: 'Low', med: 'Medium', high: 'High' } as const;
export const FATE: Record<ReviewPriorFeedback['fate'], { glyph: string; tip: string }> = {
  fixed: { glyph: '✓', tip: 'Changed since' },
  open: { glyph: '○', tip: 'Still open' },
  answered: { glyph: '↩', tip: 'Resolved without a code change' },
  resolved: { glyph: '✓', tip: 'Resolved' },
  gone: { glyph: '–', tip: 'No longer in the change' },
};

/** The verdict chip: computed from verified open findings, with why in the tip. */
export function verdictOf(findings: readonly ReviewFinding[], isOpen?: (finding: ReviewFinding) => boolean): { verdict: ReviewVerdict; label: string; why: string } {
  const { verdict, because } = computeReviewVerdict(findings, isOpen);
  const titles = because.map((id) => findings.find((finding) => finding.id === id)).filter((finding): finding is ReviewFinding => !!finding)
    .map((finding) => `${baseName(finding.path)}: ${finding.title}`);
  return { verdict, label: VERDICT_LABEL[verdict], why: titles.length ? titles.join('\n') : 'No verified issues' };
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1) || path;
}

/** Text with `code` spans: the parts, for rendering as text (never as HTML). */
export function codeSpans(text: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  const re = /`([^`\n]+)`/g;
  let at = 0;
  for (const match of text.matchAll(re)) {
    const index = match.index ?? 0;
    if (index > at) parts.push({ code: false, text: text.slice(at, index) });
    parts.push({ code: true, text: match[1]! });
    at = index + match[0].length;
  }
  if (at < text.length) parts.push({ code: false, text: text.slice(at) });
  return parts;
}

/**
 * Open threads that wait on the viewer: on their own CR, any thread whose last word is someone else's; on
 * another's, a thread they took part in whose last word is not theirs.
 */
export function threadsForViewer(source: Pick<ReviewSource, 'threads' | 'cr'> | undefined, viewer: string | undefined): ReviewThread[] {
  if (!source || !viewer) return [];
  const me = viewer.toLowerCase();
  const author = source.cr?.author.toLowerCase();
  return source.threads.filter((thread) => {
    if (thread.resolved || !thread.comments.length) return false;
    const last = thread.comments[thread.comments.length - 1]!;
    if (last.author.toLowerCase() === me || last.isBot) return false;
    return author === me || thread.comments.some((comment) => comment.author.toLowerCase() === me);
  });
}

/** Michi's findings and the viewer's threads on one file, for the reading order's counts. */
export function countsByFile(findings: readonly ReviewFinding[], threads: readonly ReviewThread[]): Map<string, { you: number; ai: number }> {
  const out = new Map<string, { you: number; ai: number }>();
  const entry = (path: string) => { let value = out.get(path); if (!value) out.set(path, value = { you: 0, ai: 0 }); return value; };
  for (const finding of findings) entry(finding.path).ai++;
  for (const thread of threads) if (thread.anchor) entry(thread.anchor.path).you++;
  return out;
}
