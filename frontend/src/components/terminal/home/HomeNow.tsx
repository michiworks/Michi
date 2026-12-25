import { useId, useLayoutEffect, useRef, useState } from 'react';
import { HOME_NOW_ROWS, homeWhen, type HomeNowRow, type HomeSinceYouLeft } from '../../../state/home/homeNow';
import { needYou } from '../../../lib/needYou';
import { CheckIcon, ChevronRightIcon, SpinnerIcon } from '../icons';
import './homeCards.css';

/**
 * Under Home's composer, on the desktop and the phone alike (owner
 * 2026-12-23, replacing the work strip and the Jump back in cards): one line
 * when something waits on the person, the conversations that finished unread
 * ("Since you left"), and the ones still running ("Still going"). Each part
 * shows only when it has something to say; with none, nothing is rendered.
 * Every row opens its conversation. Background work and Michi's own changes
 * are not listed (owner 2026-11-26).
 */
export function HomeNow({ waiting, since, going, now, onOpenToday, onOpen }: {
  /** How many things wait on the person (Today's count); 0 hides the line, as does Michi being off. */
  waiting: number;
  since: HomeSinceYouLeft;
  going: readonly HomeNowRow[];
  now: number;
  onOpenToday: () => void;
  onOpen: (row: HomeNowRow) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const expanded = useRef(false);
  const shown = showAll ? since.rows : since.rows.slice(0, HOME_NOW_ROWS);
  const more = since.total - HOME_NOW_ROWS;
  // "N more" opens the rest in place: focus lands on the first row it added, where the button was.
  useLayoutEffect(() => {
    if (!showAll || !expanded.current) return;
    expanded.current = false;
    list.current?.querySelectorAll<HTMLElement>('.home-now__row')[HOME_NOW_ROWS]?.focus();
  }, [showAll]);
  if (waiting === 0 && since.total === 0 && going.length === 0) return null;
  return (
    <div className="home-now">
      {waiting > 0 && (
        <button type="button" className="home-now__wait" aria-label={`${waiting} ${needYou(waiting)}, open Today`} onClick={onOpenToday}>
          <i aria-hidden="true" />
          <span><b>{waiting}</b> {needYou(waiting)}</span>
          <span className="home-now__open" aria-hidden="true">Open Today<ChevronRightIcon size="sm" /></span>
        </button>
      )}
      {since.total > 0 && (
        <section className="home-now__part" aria-label={`Since you left, ${since.total}`}>
          <h3 className="michi-home-caption home-now__head">Since you left<span className="home-now__count">{since.total}</span></h3>
          <ul ref={list} id={listId} className="home-now__rows">
            {shown.map((row) => <Row key={row.nodeId} row={row} now={now} onOpen={onOpen} />)}
          </ul>
          {more > 0 && !showAll && (
            <button type="button" className="home-now__more" aria-expanded={false} aria-controls={listId}
              onClick={() => { expanded.current = true; setShowAll(true); }}>
              {more} more
            </button>
          )}
        </section>
      )}
      {going.length > 0 && (
        <section className="home-now__part" aria-label="Still going">
          <h3 className="michi-home-caption home-now__head">Still going</h3>
          <ul className="home-now__rows">
            {going.map((row) => <Row key={row.nodeId} row={row} now={now} running onOpen={onOpen} />)}
          </ul>
        </section>
      )}
    </div>
  );
}

function Row({ row, now, running = false, onOpen }: { row: HomeNowRow; now: number; running?: boolean; onOpen: (row: HomeNowRow) => void }) {
  // A running row has no second line: nothing on a conversation says what its turn is doing now.
  const result = running ? null : row.result;
  return (
    <li>
      <button type="button" className="home-now__row" data-testid="home-now-row" data-running={running ? '' : undefined} onClick={() => onOpen(row)}>
        <span className="home-now__mark" aria-hidden="true">{running ? <SpinnerIcon size="sm" /> : <CheckIcon size="sm" />}</span>
        <span className="home-now__title">{row.title}</span>
        {!running && row.at > 0 && <span className="home-now__when">{homeWhen(row.at, now)}</span>}
        {running && <span className="sr-only">, running</span>}
        {result && <span className="home-now__result">{result}</span>}
      </button>
    </li>
  );
}
