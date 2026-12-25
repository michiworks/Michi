import { useEffect, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon } from '../../icons';
import { questionRows, shownBand, transcriptIn, useAsksHere } from './useAsks';
import { WorkGlyph } from './WorkGlyph';
import './askLine.css';

type Way = 'up' | 'down';

/** An open question that shows less than this is out of sight: words typed now would answer something you cannot see. */
const OPEN_SHOWS_PX = 60;
/** A shut one is a single row, and may lose its padding. */
const ROW_EDGE_PX = 4;

/** Which way the question is; null while enough of it shows. With none open, any row that asks will do. */
function wayTo(root: HTMLElement, firstId: string, isOpen: boolean): Way | null {
  const scroller = transcriptIn(root);
  if (!scroller?.clientHeight) return null;
  const rows = questionRows(root).filter((row) => !isOpen || (row.dataset.question === firstId && row.dataset.open !== undefined));
  // Not drawn yet: the earliest replies are drawn last.
  if (!rows.length) return 'up';
  const view = shownBand(scroller);
  const shows = rows.some((row) => {
    const box = row.getBoundingClientRect();
    return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) >= (isOpen ? OPEN_SHOWS_PX : box.height - ROW_EDGE_PX);
  });
  if (shows) return null;
  const first = rows.findLast((row) => row.dataset.question === firstId);
  return first && first.getBoundingClientRect().top >= view.top ? 'down' : 'up';
}

/**
 * Over the composer while a question waits out of sight: a press opens it and
 * brings it back. It lies over the end of the talk, which keeps room for it
 * as long as anything waits (askLine.css), so nothing moves when it comes.
 */
export function AskLine() {
  const { here, open, root, show } = useAsksHere();
  const [way, setWay] = useState<Way | null>(null);
  const first = open ?? here[0];
  const firstId = first?.decision.id;
  const isOpen = open !== null;
  useEffect(() => {
    const around = root.current;
    if (!around || !firstId) return;
    let frame = 0;
    const look = () => { frame = 0; setWay(wayTo(around, firstId, isOpen)); };
    const soon = () => { frame ||= requestAnimationFrame(look); };
    soon();
    // A scroll does not bubble; it is heard on its way down.
    around.addEventListener('scroll', soon, { capture: true, passive: true });
    const scroller = transcriptIn(around);
    const sizes = scroller && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(soon) : null;
    if (scroller) for (const element of [scroller, ...scroller.children]) sizes?.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      around.removeEventListener('scroll', soon, { capture: true });
      sizes?.disconnect();
    };
  }, [root, firstId, isOpen, here]);
  if (!first) return null;
  const Arrow = way === 'down' ? ArrowDownIcon : ArrowUpIcon;
  return (
    <button type="button" className="ask-line" data-shown={way ? '' : undefined} aria-hidden={!way} tabIndex={way ? undefined : -1} onClick={() => show(first.decision.id)}>
      <WorkGlyph state="needs_you" />
      <span className="ask-line__question">{first.decision.question}</span>
      {here.length > 1 && !isOpen && <span className="ask-line__count">{here.length}</span>}
      <Arrow size="md" className="ask-line__way" />
    </button>
  );
}
