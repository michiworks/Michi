import { useId, useLayoutEffect, useRef, useState } from 'react';
import { InlineMarkdownParagraphs } from '../content/page/blocks/text';
import './QuestionContext.css';

/** Context up to this many characters reads as one quiet line under the ask; longer folds. */
const LINE_MAX_CHARS = 90;

/**
 * What a long question says around its ask (questionText.askOf), under the
 * ask: a short one as a quiet line, a long one in a quiet box that shows its
 * first three lines until it is opened. The toggle goes away when the text
 * already fits. `onResize` tells a card that measures its own height (the
 * ask card's question track) that it changed.
 */
export function QuestionContext({ text, focusable = true, onResize }: {
  text: string;
  focusable?: boolean;
  onResize?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [fits, setFits] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(false);
  const id = useId();
  const short = text.trim().length <= LINE_MAX_CHARS;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (short || open || !el) return;
    const measure = () => { if (el.clientHeight > 0) setFits(el.scrollHeight <= el.clientHeight + 1); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [short, open]);

  useLayoutEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    onResize?.();
  }, [open, fits, onResize]);

  if (short) {
    return <div className="t-q-context" data-kind="line"><InlineMarkdownParagraphs text={text} /></div>;
  }
  const folded = !open && !fits;
  return (
    <div className="t-q-context" data-kind="box">
      <div ref={bodyRef} id={`${id}-text`} className="t-q-context__text" data-folded={folded ? '' : undefined}>
        <InlineMarkdownParagraphs text={text} />
      </div>
      {(open || !fits) && (
        <button
          type="button"
          className="t-q-context__toggle"
          aria-expanded={open}
          aria-controls={`${id}-text`}
          tabIndex={focusable ? 0 : -1}
          onClick={() => setOpen((was) => !was)}
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}
