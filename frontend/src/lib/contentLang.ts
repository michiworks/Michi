import { closesFence, openingFence, type MarkdownFence } from 'michi-shared';

/** A CJK language a message container can carry as its lang. */
export type ContentLang = 'zh' | 'ja' | 'ko';

// Not read as the message's language: inline code, link targets, URLs, HTML
// tags and @mentions, whose labels name other things. A URL or mention ends
// at the first CJK character, as CJK prose runs on without a space.
const NOT_CJK = String.raw`[^\s\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+`;
const NOT_PROSE = new RegExp(String.raw`\`[^\`]*\`|\]\([^)]*\)|[a-z][a-z\d+.-]*:\/\/${NOT_CJK}|<\/?[a-z][^>]*>|@${NOT_CJK}`, 'gi');

// Letters and words counted before the language is decided. Fenced lines do
// not count toward it, so a reply that is mostly code is read to its end.
const SAMPLE = 1000;

/**
 * Characters that hold a whole sample of prose, at eight a Latin word with
 * its space and marks, so a streaming reply can be read from its head. A
 * head of code, links or inline code holds less, and decides on that.
 */
export const CONTENT_LANG_HEAD = 8 * SAMPLE;

/**
 * The language a message is written in, when it is Chinese, Japanese or
 * Korean, for its container's lang (UX-CT-07): the CJK face and a screen
 * reader's voice follow it. Undefined for text without CJK, or with more than
 * twice as many Latin words as CJK characters, so it keeps the language
 * around it. Fenced code is skipped, and so is each `@label` of `mentions`,
 * the labels a message's @mentions carry, spaces included.
 */
export function contentLang(text: string, mentions?: readonly string[]): ContentLang | undefined {
  const labels = mentions?.filter(Boolean).sort((a, b) => b.length - a.length).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mentionRe = labels?.length ? new RegExp(`@(?:${labels.join('|')})`, 'giu') : null;
  let han = 0;
  let hiragana = 0;
  let katakana = 0;
  let hangul = 0;
  let latinWords = 0;
  let fence: MarkdownFence | null = null;
  for (let start = 0; start <= text.length && han + hiragana + katakana + hangul + latinWords < SAMPLE;) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(start, end);
    start = end + 1;
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    fence = openingFence(line.trimStart());
    if (fence) continue;
    const prose = (mentionRe ? line.replace(mentionRe, ' ') : line).replace(NOT_PROSE, ' ');
    let inWord = false;
    for (let i = 0; i < prose.length; i++) {
      const c = prose.charCodeAt(i);
      if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0xc0 && c <= 0x24f && c !== 0xd7 && c !== 0xf7)) {
        if (!inWord) latinWords++;
        inWord = true;
        continue;
      }
      inWord = false;
      if (c < 0x1100) continue;
      if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff)) han++;
      else if (c >= 0x3040 && c <= 0x309f) hiragana++;
      // ・ and ー (U+30FB, U+30FC) are Chinese punctuation too.
      else if ((c >= 0x30a0 && c <= 0x30ff && c !== 0x30fb && c !== 0x30fc) || (c >= 0x31f0 && c <= 0x31ff) || (c >= 0xff66 && c <= 0xff9f)) katakana++;
      else if ((c >= 0xac00 && c <= 0xd7af) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3130 && c <= 0x318f)) hangul++;
    }
  }
  const cjk = han + hiragana + katakana + hangul;
  if (cjk === 0 || latinWords > 2 * cjk) return undefined;
  if (hangul * 2 >= cjk) return 'ko';
  if ((hiragana > 0 && hiragana * 10 >= han) || katakana > han) return 'ja';
  return 'zh';
}
