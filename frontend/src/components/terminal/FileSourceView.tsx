import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HighlightResult, ThemePair } from '../shikiCodePlugin';
import { tokenStyle } from '../codeTokenStyle';
import { sharedEnds } from './filePlace';
import './FileSourceView.css';

type TokenLine = HighlightResult['tokens'][number];
/** One line's colours, or null while it has none. */
type Colours = ReadonlyArray<TokenLine | null>;

const THEMES: ThemePair = ['github-light', 'github-dark'];
/** Lines laid out, coloured and skipped together. */
const BLOCK_LINES = 60;
/** A longer file stays plain: its tokens would take far more memory than its text. */
const HIGHLIGHT_MAX_CHARS = 1024 * 1024;
/** A file this short is laid out and coloured whole; in a longer one a block is as it nears the view. */
const WHOLE_LINES = 1500;
/** How far outside the view that is. */
const NEAR = '100% 0px';

// Shiki loads only with the first file shown as source; then its cache answers at once.
let shiki: Pick<typeof import('../shikiCodePlugin'), 'cachedHighlight' | 'highlightInSlices'> | null = null;
const loadShiki = async () => {
  const { cachedHighlight, highlightInSlices } = await import('../shikiCodePlugin');
  return (shiki ??= { cachedHighlight, highlightInSlices });
};

const NO_COLOURS: Colours = [];

/**
 * The colours of `lines`, filled in from the top while the rest stays plain.
 * A file read again keeps what it had: the same lines at its start and its end
 * hold their colours until the new ones land, so an edit does not flash.
 */
function useFileColours(content: string, lines: readonly string[], language: string): Colours {
  const coloured = content.length <= HIGHLIGHT_MAX_CHARS;
  const shown = useRef<{ lines: readonly string[]; language: string; colours: Colours }>({ lines: [], language, colours: NO_COLOURS });
  const start = useMemo<Colours>(() => {
    if (!coloured) return NO_COLOURS;
    const cached = shiki?.cachedHighlight(content, language, THEMES)?.tokens;
    if (cached) return cached;
    const before = shown.current;
    if (before.language !== language || before.colours.length === 0) return NO_COLOURS;
    const { prefix, suffix } = sharedEnds(before.lines, lines);
    const kept: Array<TokenLine | null> = new Array(lines.length).fill(null);
    for (let index = 0; index < prefix; index++) kept[index] = before.colours[index] ?? null;
    for (let back = 1; back <= suffix; back++) kept[lines.length - back] = before.colours[before.lines.length - back] ?? null;
    return kept;
  }, [content, language, lines, coloured]);
  const [progress, setProgress] = useState<{ start: Colours; colours: Colours } | null>(null);
  const colours = progress?.start === start ? progress.colours : start;
  useLayoutEffect(() => { shown.current = { lines, language, colours }; }, [lines, language, colours]);
  useEffect(() => {
    if (!coloured || shiki?.cachedHighlight(content, language, THEMES)) return undefined;
    let cancel: (() => void) | undefined;
    let left = false;
    void loadShiki().then(({ highlightInSlices }) => {
      if (left) return;
      const next: Array<TokenLine | null> = lines.map((_, index) => start[index] ?? null);
      let at = 0;
      cancel = highlightInSlices(content, language, THEMES, (run) => {
        for (const line of run) next[at++] = line;
        setProgress({ start, colours: next.slice() });
      });
    }, () => {});
    return () => { left = true; cancel?.(); };
  }, [content, language, lines, start, coloured]);
  return colours;
}

/** The columns its leading blanks take, where a wrapped line's next rows start. */
function indentOf(line: string): number {
  let columns = 0;
  for (const character of line) {
    if (character === ' ') columns += 1;
    else if (character === '\t') columns += 2;
    else break;
  }
  return Math.min(columns, 24);
}

/** A wide character (CJK, fullwidth) takes two columns, a tab two. */
function columnsOf(line: string): number {
  let columns = line.length;
  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index);
    if (code === 9 || code >= 0x2e80) columns += 1;
  }
  return columns;
}

interface SourceBlockProps {
  start: number;
  end: number;
  lines: readonly string[];
  colours: Colours;
  last: boolean;
  target: number | null;
  /** Calls back once the block nears the view; null colours it at once. */
  watch: WatchBlock | null;
}

type WatchBlock = (element: HTMLElement, onNear: () => void) => () => void;

const SourceBlock = memo(function SourceBlock({ start, end, lines, colours, last, target, watch }: SourceBlockProps) {
  const element = useRef<HTMLSpanElement>(null);
  const [seen, setNear] = useState(false);
  const near = seen || !watch;
  useLayoutEffect(() => {
    if (near || !watch || !element.current) return undefined;
    return watch(element.current, () => setNear(true));
  }, [near, watch]);
  const rows: React.ReactElement[] = [];
  for (let index = start; index < end; index++) {
    const line = lines[index];
    const colour = near ? colours[index] : null;
    rows.push(
      <span
        key={index}
        className="file-line"
        data-line={index + 1}
        data-target={target === index + 1 || undefined}
        style={{ '--file-line-indent': indentOf(line) } as React.CSSProperties}
      >
        {colour ? <>{colour.map((token, at) => <span className="michi-code-token" key={at} style={tokenStyle(token)}>{token.content}</span>)}{line.endsWith('\r') ? '\r' : null}</> : line}
        {last && index === end - 1 ? null : '\n'}
      </span>,
    );
  }
  return <span ref={element} className="file-source-block" style={{ '--file-source-lines': end - start } as React.CSSProperties}>{rows}</span>;
}, (before, after) => before.start === after.start && before.end === after.end && before.last === after.last
  && before.target === after.target && before.watch === after.watch && sameRows(before, after));

/** Every slice of colours makes a new list; only the blocks whose lines it reached draw again. */
function sameRows(before: SourceBlockProps, after: SourceBlockProps): boolean {
  for (let index = before.start; index < before.end; index++) {
    if (before.lines[index] !== after.lines[index] || (before.colours[index] ?? null) !== (after.colours[index] ?? null)) return false;
  }
  return true;
}

/** Tells a block once that it is in view or close to it. Without an observer every block is. */
function useNearBlocks(): WatchBlock {
  const [watch] = useState(() => {
    const waiting = new Map<Element, () => void>();
    let observer: IntersectionObserver | null = null;
    return (element: HTMLElement, onNear: () => void) => {
      if (typeof IntersectionObserver === 'undefined') { onNear(); return () => {}; }
      observer ??= new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          waiting.get(entry.target)?.();
          waiting.delete(entry.target);
          observer?.unobserve(entry.target);
        }
      }, { root: element.closest('.file-frame__scroll'), rootMargin: NEAR });
      waiting.set(element, onNear);
      observer.observe(element);
      return () => { waiting.delete(element); observer?.unobserve(element); };
    };
  });
  return watch;
}

/**
 * A file's text with its line numbers and colours. Every line is an element
 * that holds exactly its own characters, its line break included: a selection
 * maps back to the file, and the numbers, which are generated content, are
 * never selected, copied or found.
 */
export default function FileSourceView({ content, language, wrap, surface, targetLine }: {
  content: string;
  language: string;
  wrap: boolean;
  /** What the numbers stand on, over the code scrolled under them. */
  surface: string;
  /** The line a link opened the file at. */
  targetLine: number | null;
}) {
  const lines = useMemo(() => content.split('\n'), [content]);
  const colours = useFileColours(content, lines, language);
  const near = useNearBlocks();
  const long = lines.length > WHOLE_LINES;
  const blocks: React.ReactElement[] = [];
  for (let start = 0; start < lines.length; start += BLOCK_LINES) {
    const end = Math.min(lines.length, start + BLOCK_LINES);
    blocks.push(
      <SourceBlock
        key={start}
        start={start}
        end={end}
        lines={lines}
        colours={colours}
        last={end === lines.length}
        target={targetLine !== null && targetLine > start && targetLine <= end ? targetLine : null}
        watch={long ? near : null}
      />,
    );
  }
  // Blocks out of view are not laid out, so the longest line is counted rather than measured.
  const columns = useMemo(() => (wrap ? 0 : lines.reduce((most, line) => Math.max(most, columnsOf(line)), 0)), [lines, wrap]);
  return (
    <pre
      className="file-source"
      data-wrap={wrap ? 'on' : 'off'}
      data-long={long || undefined}
      style={{ '--file-source-surface': surface, '--file-source-digits': String(lines.length).length, '--file-source-columns': columns } as React.CSSProperties}
    >
      {blocks}
    </pre>
  );
}
