import React, { useMemo } from 'react';

/** Han, kana and Hangul: scripts a browser breaks between any two characters. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

let cached: { ctor: typeof Intl.Segmenter; segmenter: Intl.Segmenter } | null = null;

/** One word segmenter, made on first use; null where Intl.Segmenter is missing. */
function wordSegmenter(): Intl.Segmenter | null {
  const ctor = typeof Intl === 'undefined' ? undefined : Intl.Segmenter;
  if (typeof ctor !== 'function') return null;
  // ICU's word dictionary covers Chinese and Japanese alike; 'zh' only names it.
  if (cached?.ctor !== ctor) cached = { ctor, segmenter: new ctor('zh', { granularity: 'word' }) };
  return cached.segmenter;
}

/**
 * `text` cut where its lines may break: between two words, one of them CJK.
 * Punctuation and spaces stay on their word's side, so line breaking still
 * keeps "，" off the start of a line. Joined, the runs are `text`. Null
 * when the text has no CJK, or the browser no Intl.Segmenter.
 */
export function cjkWrapRuns(text: string): string[] | null {
  if (!CJK.test(text)) return null;
  const segmenter = wordSegmenter();
  if (!segmenter) return null;
  const runs: string[] = [];
  let run = '';
  let last: Intl.SegmentData | null = null;
  for (const piece of segmenter.segment(text)) {
    if (last?.isWordLike && piece.isWordLike && (CJK.test(last.segment) || CJK.test(piece.segment))) {
      runs.push(run);
      run = '';
    }
    run += piece.segment;
    last = piece;
  }
  runs.push(run);
  return runs;
}

/**
 * A title or card line that wraps onto two lines or more, broken between
 * words when it holds Chinese, Japanese or Korean. Browsers break CJK
 * anywhere, which splits a word over two lines ("开发分" / "支"), and
 * Chrome's `word-break: auto-phrase` covers Japanese only. Word boundaries
 * become `<wbr>` under `word-break: keep-all` (`.cjk-wrap`), and
 * `overflow-wrap: anywhere` still breaks a word longer than its line. No
 * character is added, so the text, find, selection and copy stay `text`.
 * Other text, and browsers without Intl.Segmenter, render `text` as it is.
 * Not for message bodies, prose or one-line truncated rows.
 */
export function CjkWrap({ text }: { text: string }) {
  const runs = useMemo(() => cjkWrapRuns(text), [text]);
  if (!runs) return <>{text}</>;
  return (
    <span className="cjk-wrap">
      {runs.map((run, index) => <React.Fragment key={index}>{index > 0 && <wbr />}{run}</React.Fragment>)}
    </span>
  );
}
