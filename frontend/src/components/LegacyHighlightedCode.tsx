import React, { useEffect, useState } from 'react';
import { cachedHighlight, createCodePlugin } from './shikiCodePlugin';
import type { CodeHighlighterPlugin, HighlightResult } from './shikiCodePlugin';
import { tokenStyle } from './codeTokenStyle';
import CodeBlockPlainLines, { codeLineLinks, linkifyLine } from './CodeBlockPlainLines';

type HighlightOptions = Parameters<CodeHighlighterPlugin['highlight']>[0];
type HighlightToken = HighlightResult['tokens'][number][number];

const CODE_THEMES: HighlightOptions['themes'] = ['github-light', 'github-dark'];
const codeHighlighter = createCodePlugin({ themes: CODE_THEMES });

export function cachedCode(source: string, language: string) {
  return cachedHighlight(source, language, CODE_THEMES);
}

function useShikiHighlight(source: string, language: string) {
  const [previous, setPrevious] = useState(() => ({ language, result: cachedHighlight(source, language, CODE_THEMES) }));
  const cached = cachedCode(source, language);
  useEffect(() => {
    let active = true;

    const next = codeHighlighter.highlight(
      {
        code: source,
        language: (language || 'text') as HighlightOptions['language'],
        themes: CODE_THEMES,
      },
      (asyncResult) => {
        if (active) setPrevious({ language, result: asyncResult });
      },
    );
    if (next) setPrevious(prev => prev.result === next && prev.language === language ? prev : { language, result: next });

    return () => {
      active = false;
    };
  }, [source, language]);

  return cached ?? (previous.language === language ? previous.result : undefined);
}

/** A line's tokens, cut where links start and end so each link holds the token pieces it covers. */
function lineTokens(line: HighlightToken[], lineIndex: number, httpsLinksOnly: boolean): React.ReactNode[] {
  const links = codeLineLinks(line.map(token => token.content).join(''), httpsLinksOnly);
  if (!links.length) {
    return line.map((token, tokenIndex) => (
      <span className="michi-code-token" key={`${lineIndex}-${tokenIndex}`} style={tokenStyle(token)}>
        {token.content}
      </span>
    ));
  }
  const out: React.ReactNode[] = [];
  let anchor: React.ReactNode[] = [];
  let linkIndex = 0;
  let offset = 0;
  for (const [tokenIndex, token] of line.entries()) {
    const style = tokenStyle(token);
    let pos = 0;
    while (pos < token.content.length) {
      const link = links[linkIndex];
      const inside = link !== undefined && offset + pos >= link.start;
      const linkEnd = link ? link.start + link.url.length : Infinity;
      const stop = Math.min(token.content.length, (inside ? linkEnd : link?.start ?? Infinity) - offset);
      const piece = (
        <span className="michi-code-token" key={`${lineIndex}-${tokenIndex}-${pos}`} style={style}>
          {token.content.slice(pos, stop)}
        </span>
      );
      if (!inside) {
        out.push(piece);
      } else {
        anchor.push(piece);
        if (offset + stop === linkEnd) {
          out.push(
            <a key={`link-${link.start}`} href={link.href} target="_blank" rel="noopener noreferrer">
              {anchor}
            </a>,
          );
          anchor = [];
          linkIndex += 1;
        }
      }
      pos = stop;
    }
    offset += token.content.length;
  }
  return out;
}

function HighlightedCodeLines({
  result,
  source,
  tail,
  lineNumbers,
  httpsLinksOnly,
}: {
  result: HighlightResult;
  source: string;
  tail?: React.ReactNode;
  lineNumbers?: boolean;
  httpsLinksOnly: boolean;
}) {
  const lines = source.split('\n');
  return (
    <>
      {lines.map((text, lineIndex) => {
        const line = result.tokens[lineIndex];
        return (
          <span
            className="michi-code-line"
            data-line-number={lineNumbers ? lineIndex + 1 : undefined}
            key={lineIndex}
          >
            {line && line.map(token => token.content).join('') === text
              ? lineTokens(line, lineIndex, httpsLinksOnly) : linkifyLine(text, httpsLinksOnly)}
            {lineIndex === lines.length - 1 ? tail : null}
          </span>
        );
      })}
    </>
  );
}

export default function LegacyHighlightedCode({
  source,
  language,
  tail,
  lineNumbers = false,
  httpsLinksOnly = false,
}: {
  source: string;
  language: string;
  tail?: React.ReactNode;
  lineNumbers?: boolean;
  httpsLinksOnly?: boolean;
}) {
  const result = useShikiHighlight(source, language);
  return result
    ? <HighlightedCodeLines source={source} result={result} tail={tail} lineNumbers={lineNumbers} httpsLinksOnly={httpsLinksOnly} />
    : <CodeBlockPlainLines source={source} tail={tail} lineNumbers={lineNumbers} httpsLinksOnly={httpsLinksOnly} />;
}
