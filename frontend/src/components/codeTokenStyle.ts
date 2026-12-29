import type { CSSProperties } from 'react';
import type { HighlightResult } from './shikiCodePlugin';

type HighlightToken = HighlightResult['tokens'][number][number];
type CSSVars = CSSProperties & Record<`--${string}`, string | number | undefined>;

/** A highlighted token's inline style. A module of its own: what draws tokens can load without the highlighter. */
export function tokenStyle(token: HighlightToken): CSSVars | undefined {
  const htmlStyle = token.htmlStyle;
  if (!htmlStyle) return undefined;

  const style: CSSVars = {};
  for (const [key, value] of Object.entries(htmlStyle)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    if (key === 'color') {
      style['--michi-code-token'] = value;
    } else if (key === 'background-color') {
      style['--michi-code-token-bg'] = value;
    } else {
      (style as Record<string, string | number | undefined>)[key] = value;
    }
  }
  return Object.keys(style).length > 0 ? style : undefined;
}
