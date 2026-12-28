/**
 * Private-use code points standing in for backslash-escaped ASCII
 * punctuation (`\[`, `\_`, `\(`, …) while plainText takes the markup apart:
 * an escaped character is never read as markup, and comes back as itself.
 */
const HELD_BASE = 0xe000;
const HELD = /[\ue000-\ue07f]/g;
/** CommonMark: a backslash before any ASCII punctuation character makes it literal. */
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** An image or link, `[text][ref]` or `[text](url)`: its text may hold one level of brackets, its url one of parentheses. */
const LINK = /!?\[((?:[^[\]]|\[[^[\]]*\])*)\](?:\[[^[\]]*\]|\((?:[^()]|\([^()]*\))*\))/g;
const CODE = /(`+)(.+?)\1(?!`)/g;
const AUTOLINK = /<((?:https?|mailto):[^\s<>]*)>/gi;
const HTML_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/g;
const STARRED = /(\*{1,3})(?=\S)([^*]*?\S)\1/g;
/** Underscores mark emphasis only at word edges (CommonMark): the ones inside snake_case are text. */
const UNDERSCORED = /(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^_]*?\S)\1(?![\p{L}\p{N}_])/gu;
const STRUCK = /~~(?=\S)([^~]*?\S)~~/g;
const ENTITIES: Readonly<Record<string, string>> = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' });

/**
 * Markdown inline syntax to plain text (H#1): escapes undone, links
 * and images keep their text, emphasis, strikethrough and code marks go, HTML
 * tags become spaces. Review list pages escape what a title holds
 * (`[\[Pkg\] fix\(scope\): A\_B][19]` is `[Pkg] fix(scope): A_B`).
 */
export function plainText(cell: string): string {
  let text = cell.replace(HELD, '').replace(ESCAPED, (_match, char: string) => String.fromCharCode(HELD_BASE + char.charCodeAt(0)));
  // Markup nests (a link inside emphasis, emphasis inside a link): a few rounds take it apart.
  for (let round = 0; round < 3; round += 1) {
    const before = text;
    text = text
      .replace(LINK, '$1')
      .replace(CODE, (_match, _ticks: string, code: string) => code.trim())
      .replace(AUTOLINK, '$1')
      .replace(HTML_TAG, ' ')
      .replace(STARRED, '$2')
      .replace(UNDERSCORED, '$2')
      .replace(STRUCK, '$1');
    if (text === before) break;
  }
  return text
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_match, name: string) => ENTITIES[name] ?? _match)
    .replace(HELD, (char) => String.fromCharCode(char.charCodeAt(0) - HELD_BASE));
}
