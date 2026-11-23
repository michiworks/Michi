/**
 * `@page:<encoded id>`: a page mentioned in a message's wire text
 * (docs/features/unified-pages.md), encoded the way nodeMentionTokens.ts
 * encodes `@node:` so a remote renderer id (`remote:<connection>:<id>`)
 * survives the prose around it. Only backends with unified pages get these:
 * the @ list inserts them for pages from the page directory.
 */
export interface PageMentionToken {
  pageId: string;
  start: number;
  end: number;
}

/** Encode the complete id once, punctuation included, so the token's end is unambiguous. */
export function encodePageMentionToken(pageId: string): string {
  const payload = encodeURIComponent(pageId).replace(/[.!~*'()]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `@page:${payload}`;
}

const TOKEN_PATTERN = /@page:((?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2})+)(?![A-Za-z0-9_%])/g;

/** Every complete token, decoded; a token with a broken escape is prose. */
export function readPageMentionTokens(text: string): PageMentionToken[] {
  const tokens: PageMentionToken[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    let pageId: string;
    try {
      pageId = decodeURIComponent(match[1]!);
    } catch {
      continue;
    }
    if (pageId) tokens.push({ pageId, start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

/** Each page a text mentions, once, in the order it first appears. */
export function mentionedPageIds(text: string): string[] {
  return [...new Set(readPageMentionTokens(text).map((token) => token.pageId))];
}

/** Replace complete tokens; `replace` gets the id and the spaces that followed the token. */
export function replacePageMentionTokens(text: string, replace: (pageId: string, trailing: string) => string): string {
  let result = '';
  let cursor = 0;
  for (const token of readPageMentionTokens(text)) {
    let end = token.end;
    while (text[end] === ' ' || text[end] === '\t') end += 1;
    result += text.slice(cursor, token.start) + replace(token.pageId, text.slice(token.end, end));
    cursor = end;
  }
  return result + text.slice(cursor);
}

/** The text as people read it: each token as `@<title>`, the title from `titleOf` (or "page" when none is known). */
export function rewritePageMentionsForDisplay(text: string, titleOf: (pageId: string) => string | undefined): string {
  return replacePageMentionTokens(text, (pageId, trailing) => `@${titleOf(pageId) || 'page'}${trailing}`);
}

/**
 * A sent message's text shows each page it mentioned as @<label>; to send it
 * again (retry, edit), put the tokens back for the mentions still in it.
 * Longer labels first, so @Plan does not cut into @Plan B.
 */
export function restorePageMentionTokens(
  text: string,
  mentions: ReadonlyArray<{ kind: string; refId: string; label: string }> | undefined,
): string {
  const pages = (mentions ?? []).filter((mention) => mention.kind === 'page' && mention.label);
  return [...pages]
    .sort((a, b) => b.label.length - a.label.length)
    .reduce((result, mention) => result.split(`@${mention.label}`).join(encodePageMentionToken(mention.refId)), text);
}
