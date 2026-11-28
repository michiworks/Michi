/**
 * Reading the plain text an agent writes into a question or an option, so a
 * long one can be laid out: which sentence is the ask, which option is
 * marked recommended, where an option's name ends and its description
 * begins. Display only: what is sent back keeps the agent's own words.
 *
 * Each rule declines rather than guesses. A time (10:30), a URL, a path or a
 * code span never splits an option; a question mark inside code, a URL,
 * quotes or brackets never ends the ask; nothing here drops a character.
 */

const RECOMMENDED = /\s*[（(]\s*(?:recommended|推荐)\s*[)）]\s*$/i;

/** A label without its trailing "(Recommended)" / "（推荐）" mark, in any case or parenthesis width. Never empties a label. */
export function recommendedOf(label: string): { label: string; recommended: boolean } {
  const match = RECOMMENDED.exec(label);
  if (!match) return { label, recommended: false };
  const base = label.slice(0, match.index).trim();
  return base ? { label: base, recommended: true } : { label, recommended: false };
}

const OPENERS = '「『“（(《【';
const CLOSERS = '」』”）)》】';
const ENDS = '。！？!?';
/** Punctuation that ends a sentence when it closes a URL: `see https://x/y.` */
const URL_TAIL = '.,;!?。，';

/**
 * The text cut into sentences, every character kept (joining them gives the
 * text back). Code spans, URLs and quoted or bracketed text never end one;
 * an English period ends one only before whitespace or the end.
 */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let depth = 0;
  let code = false;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    current += ch;
    if (ch === '`') { code = !code; continue; }
    if (code) continue;
    if (ch === '"') { quoted = !quoted; continue; }
    if (OPENERS.includes(ch)) { depth++; continue; }
    if (CLOSERS.includes(ch)) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0 || quoted) continue;
    if (/https?:\/\/$/.test(current)) {
      while (i + 1 < text.length && !/\s/.test(text[i + 1])) {
        if (URL_TAIL.includes(text[i + 1]) && (i + 2 >= text.length || /\s/.test(text[i + 2]))) break;
        current += text[++i];
      }
      continue;
    }
    const ends = ENDS.includes(ch) || (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])));
    if (!ends) continue;
    while (i + 1 < text.length && ENDS.includes(text[i + 1])) current += text[++i];
    out.push(current);
    current = '';
  }
  if (current) out.push(current);
  return out;
}

/** Below this many characters a question reads whole: nothing to split off. */
const SPLIT_MIN_CHARS = 60;

/**
 * A long question as its ask (the last sentence that ends in a question
 * mark, wherever it sits) and the context around it. Null when the text has
 * one sentence, no question, or is short enough to read whole.
 */
export function askOf(text: string): { ask: string; context: string } | null {
  if (text.trim().length < SPLIT_MIN_CHARS) return null;
  const sentences = sentencesOf(text);
  if (sentences.length < 2) return null;
  let at = -1;
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (/[？?]\s*$/.test(sentences[i])) { at = i; break; }
  }
  if (at < 0) return null;
  const context = sentences.filter((_, i) => i !== at).join('').trim();
  return context ? { ask: sentences[at].trim(), context } : null;
}

/**
 * An option written "名称：说明" or "Name: description" as its two parts.
 * Splits only at a full-width colon or a colon followed by a space, after a
 * short name that is not a number, a time, a path, a URL or code.
 */
export function optionParts(text: string): { label: string; description?: string } {
  const match = /^(.{1,16}?)(?:：|: )(\S[\s\S]*)$/.exec(text);
  if (!match) return { label: text };
  const name = match[1];
  if (/^[\d\s]/.test(name) || /[/\\`]|https?$/i.test(name)) return { label: text };
  return { label: name.trim(), description: match[2] };
}

/**
 * An option as its tile shows it: its "(Recommended)" mark taken off
 * (recommendedOf), then its name and description (optionParts). Display only:
 * a pick still sends the option as the agent wrote it.
 */
export function optionView(text: string): { label: string; description?: string; recommended: boolean } {
  const { label, recommended } = recommendedOf(text);
  return { ...optionParts(label), recommended };
}

/** Width in Latin-letter units: a CJK character counts two. */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1;
  return width;
}

/** Options this short (and with no description) keep their own width in a row, instead of filling columns. */
const SHORT_OPTION_WIDTH = 24;

export function areShortOptions(options: ReadonlyArray<{ label: string; description?: string }>): boolean {
  return options.length > 0 && options.every((option) => !option.description && textWidth(option.label) <= SHORT_OPTION_WIDTH);
}
