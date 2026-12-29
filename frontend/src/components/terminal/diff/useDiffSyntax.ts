import { useEffect, useMemo, useState } from 'react';
import type { ReviewDiffLine } from 'michi-shared';
import type { HighlightResult, ThemePair } from '../../shikiCodePlugin';

export type TokenLine = HighlightResult['tokens'][number];

const THEMES: ThemePair = ['github-light', 'github-dark'];

// An approval's diff is part of the shell, so the highlighter comes with the first diff that has code to
// colour. Once loaded it answers at once, and a diff already highlighted paints coloured.
let loadedHighlighter: typeof import('../../shikiCodePlugin') | undefined;
const loadHighlighter = async () => (loadedHighlighter ??= await import('../../shikiCodePlugin'));

/** The highlighter's language for a path: its extension, or a bare name such as `Dockerfile`. */
export function languageOfPath(path: string): string {
  const base = path.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(dot + 1) : base).toLowerCase();
}

interface Progress {
  code: string;
  language: string;
  lines: TokenLine[];
}

/** One side's tokens by line, filled in from the top while the rest stays plain. */
function useSideTokens(code: string, language: string, enabled: boolean): readonly TokenLine[] | undefined {
  const cached = useMemo(() => (enabled ? loadedHighlighter?.cachedHighlight(code, language, THEMES)?.tokens : undefined), [code, language, enabled]);
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => {
    if (!enabled || cached || code === '') return undefined;
    let cancel: (() => void) | undefined;
    let cancelled = false;
    void loadHighlighter().then((highlighter) => {
      if (cancelled) return;
      cancel = highlighter.highlightInSlices(code, language, THEMES, (lines) => {
        setProgress((previous) => (previous?.code === code && previous.language === language
          ? { code, language, lines: [...previous.lines, ...lines] }
          : { code, language, lines: [...lines] }));
      });
    }, () => { /* The highlighter did not load: the lines stay plain. */ });
    return () => {
      cancelled = true;
      cancel?.();
    };
  }, [cached, code, language, enabled]);
  if (cached) return cached;
  return progress?.code === code && progress.language === language ? progress.lines : undefined;
}

/**
 * Syntax tokens for both sides of a diff, by each side's line index (DiffLineModel `oi` / `ni`).
 * The text of a side is its lines in order, so a whole-file diff highlights exactly; a diff of
 * hunks highlights its lines as if adjacent. Nothing runs while `enabled` is false.
 */
export function useDiffSyntax(lines: readonly ReviewDiffLine[], language: string, enabled: boolean) {
  const [oldCode, newCode] = useMemo(() => {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (const line of lines) {
      if (line.t !== '+') oldLines.push(line.s);
      if (line.t !== '-') newLines.push(line.s);
    }
    return [oldLines.join('\n'), newLines.join('\n')];
  }, [lines]);
  const oldTokens = useSideTokens(oldCode, language, enabled);
  const newTokens = useSideTokens(newCode, language, enabled);
  return { old: oldTokens, new: newTokens };
}
