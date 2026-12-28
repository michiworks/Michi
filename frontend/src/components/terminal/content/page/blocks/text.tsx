import React from 'react';
import LegacyCodeBlock from '../../../../LegacyCodeBlock';
import MarkdownContent, { type MarkdownFeatureProfile } from '../../../../MarkdownContent';
import { INHERIT_PROSE_STYLE, MESSAGE_PROSE_STYLE, TERM_PROSE_CLASS, UNTRUSTED_MARKDOWN } from '../../../../markdownProse';
import type { BlockProps } from '../blockTypes';
import { httpsUrl, objects, str } from '../michiPageModel';
import { CheckIcon, ErrorIcon, InfoIcon, WarningIcon } from '../../../icons';

const TONES = new Set(['info', 'warn', 'success', 'danger']);
export const toneOf = (v: unknown): string | undefined => (typeof v === 'string' && TONES.has(v) ? v : undefined);

/** Plain text split into paragraphs on blank lines or line breaks. */
export function Paragraphs({ text }: { text: string }) {
  const parts = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return <>{parts.map((p, i) => <p key={i}>{p}</p>)}</>;
}

/** A block's own title, when it has one. */
export function BlockTitle({ text }: { text: string }) {
  return text.trim() ? <h3 className="michi-doc-block-title">{text.trim()}</h3> : null;
}

export function HeadingBlock({ block }: BlockProps) {
  const level = block.level === 1 || block.level === 3 ? block.level : 2;
  const text = str(block.text).trim();
  const Tag = level === 3 ? 'h3' : 'h2';
  return <Tag className="michi-doc-h2" data-level={level} data-michi-block="heading">{text}</Tag>;
}

/** Pages that load pictures (native pages) also show Markdown pictures at https addresses on the internet. */
const PICTURE_MARKDOWN_FEATURES: MarkdownFeatureProfile = { ...UNTRUSTED_MARKDOWN, httpsImages: true };

/** Agent prose. Images show as their alt text, except https pictures where the page loads pictures. */
export function MarkdownBlock({ block, ctx }: BlockProps) {
  return (
    <div data-michi-block="markdown">
      <MarkdownContent text={str(block.text)} size="sm" className={TERM_PROSE_CLASS} style={MESSAGE_PROSE_STYLE} features={ctx.loadImages === true ? PICTURE_MARKDOWN_FEATURES : UNTRUSTED_MARKDOWN} />
    </div>
  );
}

export function TextBlock({ block }: BlockProps) {
  return (
    <div className="michi-doc-prose" data-michi-block="text">
      <Paragraphs text={str(block.text)} />
    </div>
  );
}

/** What a callout's tone says, read out before its words: the colour alone carries nothing. */
const TONE_WORDS: Record<string, string> = { info: 'Note', warn: 'Warning', success: 'Ready', danger: 'Problem' };
/** The mark a toned callout leads with, so its tone shows where the page draws it without a fill. */
const TONE_ICONS = { info: InfoIcon, warn: WarningIcon, success: CheckIcon, danger: ErrorIcon } as const;

const THEMATIC_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LINE_START = /^(?:#{1,6}(?=[ \t]|$)|>|[-+*](?=[ \t]|$)|`{3,}|~{3,})/;
const ORDERED = /^(\d{1,9})([.)])(?=[ \t]|$)/;

/** One line of text with the Markdown that would make it a heading, quote, list item, fence or rule escaped. */
export function markdownLineAsText(line: string): string {
  if (THEMATIC_BREAK.test(line) || LINE_START.test(line)) return `\\${line}`;
  return line.replace(ORDERED, '$1\\$2');
}

const INLINE_CLASS = 'wrap-break-word';

/**
 * Plain text split into paragraphs on line breaks, like `Paragraphs`, with
 * each line's inline Markdown (bold, italic, code, links) drawn as Markdown
 * blocks draw it. A line keeps its own shape: "1." or "-" at its start is text.
 */
export function InlineMarkdownParagraphs({ text }: { text: string }) {
  const source = text.split(/\n+/).map((line) => line.trim()).filter(Boolean).map(markdownLineAsText).join('\n\n');
  if (!source) return null;
  return <MarkdownContent text={source} size="sm" displayContents className={INLINE_CLASS} style={INHERIT_PROSE_STYLE} features={UNTRUSTED_MARKDOWN} />;
}

/**
 * A note, tinted and marked by its tone: info a quiet note, warn the page's
 * Blockers, success ready, danger a conflict. Its title is the caption.
 */
export function CalloutBlock({ block }: BlockProps) {
  const tone = toneOf(block.tone);
  const title = str(block.title).trim();
  const ToneIcon = tone ? TONE_ICONS[tone as keyof typeof TONE_ICONS] : null;
  return (
    <div className="michi-doc-callout" data-tone={tone} data-michi-block="callout">
      {ToneIcon && <span className="michi-doc-callout__icon" aria-hidden="true"><ToneIcon /></span>}
      <div className="michi-doc-callout__body">
        {tone && <span className="sr-only">{TONE_WORDS[tone]}: </span>}
        {title && <h3 className="michi-doc-callout__title">{title}</h3>}
        <InlineMarkdownParagraphs text={str(block.text)} />
      </div>
    </div>
  );
}

export function QuoteBlock({ block }: BlockProps) {
  const cite = str(block.cite).trim();
  return (
    <figure className="michi-doc-quote" data-michi-block="quote">
      <blockquote><Paragraphs text={str(block.text)} /></blockquote>
      {cite && <figcaption>— {cite}</figcaption>}
    </figure>
  );
}

export function DividerBlock() {
  return <hr className="michi-doc-divider" data-michi-block="divider" />;
}

/** Past this many characters a value needs a wider column than a third of the block. */
const LONG_VALUE = 24;

/** Names and their values: two columns on a page; in a conversation each name stands over its value, up to three across. */
export function KeyValueBlock({ block, ctx }: BlockProps) {
  const items = objects(block.items).filter((it) => str(it.key).trim() || str(it.value).trim());
  return (
    <div data-michi-block="keyvalue">
      <BlockTitle text={str(block.title)} />
      {ctx.conversation ? (
        <dl className="t-db-kv" data-long={items.some((it) => str(it.value).length > LONG_VALUE) || undefined}>
          {items.map((it, i) => <div key={i}><dt>{str(it.key)}</dt><dd>{str(it.value)}</dd></div>)}
        </dl>
      ) : (
        <dl className="michi-doc-kv">
          {items.map((it, i) => (
            <React.Fragment key={i}>
              <dt>{str(it.key)}</dt>
              <dd>{str(it.value)}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
    </div>
  );
}

export function TagsBlock({ block }: BlockProps) {
  const items = objects(block.items).filter((it) => str(it.label).trim());
  return (
    <ul className="michi-doc-tags" data-michi-block="tags">
      {items.map((it, i) => (
        <li key={i} className="michi-doc-tag" data-tone={toneOf(it.tone)}>
          {toneOf(it.tone) && <span className="michi-doc-dot" aria-hidden="true" />}
          {str(it.label)}
        </li>
      ))}
    </ul>
  );
}

/** The page's overall verdict: a toned badge, the summary it stands for as the lead under it, and a muted note on what it rests on. */
export function StatusBlock({ block }: BlockProps) {
  const label = str(block.label).trim();
  const summary = str(block.summary).trim();
  const note = str(block.note).trim();
  return (
    <div className="michi-doc-status" data-michi-block="status">
      {label && (
        <span className="michi-doc-status__badge" data-tone={toneOf(block.tone)}>
          <span className="michi-doc-dot" aria-hidden="true" />
          {label}
        </span>
      )}
      {summary && <p className="michi-doc-status__summary">{summary}</p>}
      {note && <p className="michi-doc-status__note">{note}</p>}
    </div>
  );
}

/** Code is shown, never run. Only https addresses link, as in LinkBlock. The code's own header names its language. */
export function CodeBlock({ block }: BlockProps) {
  const title = str(block.title).trim();
  const lang = str(block.lang).trim();
  return (
    <div data-michi-block="code">
      {title && (
        <div className="michi-doc-block-head">
          <h3 className="michi-doc-block-title">{title}</h3>
        </div>
      )}
      <LegacyCodeBlock text={str(block.code)} language={lang} httpsLinksOnly />
    </div>
  );
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** A link card with the words the agent wrote; nothing is fetched. Only https addresses link. */
export function LinkBlock({ block }: BlockProps) {
  const href = httpsUrl(block.url);
  const title = str(block.title).trim() || str(block.url);
  const description = str(block.description).trim();
  const site = str(block.site).trim() || (href ? siteOf(href) : str(block.url));
  const body = (
    <>
      <span className="michi-doc-link-card__title">{title}</span>
      {description && <span className="michi-doc-link-card__desc">{description}</span>}
      {site && <span className="michi-doc-link-card__site">{site}{href ? ' ↗' : ''}</span>}
    </>
  );
  return href ? (
    <a className="michi-doc-link-card" href={href} target="_blank" rel="noopener noreferrer" data-michi-block="link">{body}</a>
  ) : (
    <div className="michi-doc-link-card" data-michi-block="link">{body}</div>
  );
}
