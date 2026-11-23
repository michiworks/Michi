import React from 'react';
import MarkdownContent from '../MarkdownContent';
import { usePrefs } from '../../state/prefs';
import { DARK_PALETTES } from './tokens';

/** Prose colours of a rendered Markdown file: the palette's text roles, links in accent words. */
const FILE_PROSE_VARS: React.CSSProperties = {
  '--tw-prose-body': 'var(--term-fg)',
  '--tw-prose-headings': 'var(--term-fg)',
  '--tw-prose-bold': 'var(--term-fg)',
  '--tw-prose-code': 'var(--term-fg)',
  '--tw-prose-quotes': 'var(--term-mid)',
  '--tw-prose-links': 'var(--term-accent-text)',
  '--tw-prose-counters': 'var(--term-mid)',
  '--tw-prose-bullets': 'var(--term-mid)',
} as React.CSSProperties;

/**
 * A Markdown file as it reads, the way a File pane renders it: shared by
 * FilePane and a saved page's ResourceBody, so a file reads the same in both.
 */
export default function FileMarkdownView({ text }: { text: string }) {
  const { prefs } = usePrefs();
  const dark = DARK_PALETTES.has(prefs.terminalPalette);
  return <MarkdownContent text={text} className={`prose prose-sm max-w-none wrap-break-word${dark ? ' prose-invert' : ''}`} style={FILE_PROSE_VARS} />;
}
