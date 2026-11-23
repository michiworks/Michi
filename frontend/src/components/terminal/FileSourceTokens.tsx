import React, { memo, useEffect, useMemo, useState } from 'react';
import { cachedHighlight, highlightInSlices, type HighlightResult, type ThemePair } from '../shikiCodePlugin';
import { tokenStyle } from '../LegacyHighlightedCode';

type TokenLine = HighlightResult['tokens'][number];

const THEMES: ThemePair = ['github-light', 'github-dark'];

interface Progress {
  content: string;
  language: string;
  runs: TokenLine[][];
}

/** One highlighter run's lines. Memoized, so each new run renders only itself. */
const Run = memo(function Run({ lines, sourceLines, start }: { lines: TokenLine[]; sourceLines: string[]; start: number }) {
  return (
    <>
      {lines.map((line, offset) => {
        const index = start + offset;
        return (
          <React.Fragment key={index}>
            {line.map((token, tokenIndex) => (
              <span className="michi-code-token" key={tokenIndex} style={tokenStyle(token)}>{token.content}</span>
            ))}
            {/* The text matches the file exactly, so a selection maps back to it. */}
            {sourceLines[index].endsWith('\r') ? '\r' : null}
            {index < sourceLines.length - 1 ? '\n' : null}
          </React.Fragment>
        );
      })}
    </>
  );
});

/** A file's text with syntax colours, filled in from the top while the rest stays plain. */
export default function FileSourceTokens({ content, language }: { content: string; language: string }) {
  const sourceLines = useMemo(() => content.split('\n'), [content]);
  const cached = useMemo(() => cachedHighlight(content, language, THEMES)?.tokens, [content, language]);
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(() => {
    if (cached) return undefined;
    return highlightInSlices(content, language, THEMES, (lines) => {
      setProgress(previous => previous?.content === content && previous.language === language
        ? { content, language, runs: [...previous.runs, lines] }
        : { content, language, runs: [lines] });
    });
  }, [cached, content, language]);

  const runs = cached ? [cached] : progress?.content === content && progress.language === language ? progress.runs : [];
  let start = 0;
  const highlighted = runs.map((lines) => {
    const run = <Run key={start} lines={lines} sourceLines={sourceLines} start={start} />;
    start += lines.length;
    return run;
  });
  return (
    <>
      {highlighted}
      {start < sourceLines.length ? sourceLines.slice(start).join('\n') : null}
    </>
  );
}
