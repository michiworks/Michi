import React, { createContext, useCallback, useContext, useId, useMemo, useRef } from 'react';
import { GlyphSwap, LineDrawerBody, useLineDrawer } from './agentBlockMotion';
import type { FindProbe } from './findFolds';
import { TurningChevronRightIcon } from './icons';
import { MARK_SPOKEN, MarkIcon, type WorkMark } from './WorkRow';
import './Seat.css';

/**
 * A seat: one agent, command, model or task as a filled tile on the raised
 * ground (`.chat-ground`). Who it is stands in front, its status in the same
 * corner of every seat (WorkRow's marks), what it does now on the second line.
 * The one that waits for the person is filled, so it is found without reading.
 * `m` is an agent or a command, `l` an answer, `s` a task in a workflow's stage.
 */
export interface SeatProps {
  size?: 's' | 'm' | 'l';
  /** Whose seat it is: a face, a model's mark, a glyph. */
  lead?: React.ReactNode;
  /** The status in the corner; null leaves `corner` or nothing there. */
  mark: WorkMark | null;
  /** Drawn in the corner instead of a mark (a chevron on a seat that picks). */
  corner?: React.ReactNode;
  /** Read before the name; default: the mark's own word. */
  spoken?: string;
  /** Its name. */
  children: React.ReactNode;
  /** Under the name, small and muted: a model. */
  sub?: React.ReactNode;
  /** Before the corner, in muted figures: a time. */
  end?: React.ReactNode;
  /** What it does now, what it waits for, why it failed, or (`l`) the opening of its answer. */
  second?: React.ReactNode;
  secondTone?: 'muted' | 'waiting' | 'failed';
  /** Given when a click on the seat does something: the seat is then a button. */
  button?: React.ButtonHTMLAttributes<HTMLButtonElement> | null;
  className?: string;
  style?: React.CSSProperties;
}

/** Where a grid put it (SeatGrid). */
interface Place {
  row: number;
  style: React.CSSProperties;
  bodyStyle: React.CSSProperties;
}
const PlaceContext = createContext<Place | null>(null);

type DataProps = { [data: `data-${string}`]: string | undefined };

export function Seat({ size = 'm', lead, mark, corner, spoken, children, sub, end, second, secondTone = 'muted', button, className, style, ...rest }: SeatProps & DataProps) {
  const place = useContext(PlaceContext);
  const said = spoken ?? (mark ? MARK_SPOKEN[mark] : undefined);
  const content = (
    <>
      {lead !== undefined && <span className="seat__lead">{lead}</span>}
      <span className="seat__name">
        {said && <span className="sr-only">{said}: </span>}
        <span className="seat__title">{children}</span>
        {sub && <span className="seat__sub">{sub}</span>}
      </span>
      <span className="seat__end">{end}</span>
      <span className="seat__mark">
        {mark ? <GlyphSwap glyph={mark} justify="center" style={{ height: 16 }}><MarkIcon mark={mark} /></GlyphSwap> : corner}
      </span>
      {second !== undefined && second !== null && second !== '' ? <span className="seat__second" data-tone={secondTone}>{second}</span> : null}
    </>
  );
  const props = {
    ...rest,
    className: className ? `seat ${className}` : 'seat',
    style: { ...place?.style, ...style },
    'data-size': size,
    'data-mark': mark ?? undefined,
    'data-lead': lead === undefined ? 'none' : undefined,
    'data-lines': second === undefined || second === null || second === '' ? '1' : undefined,
  };
  return button ? <button type="button" {...props} {...button}>{content}</button> : <div {...props}>{content}</div>;
}

/* ── Seats side by side ── */

/** Shuts the seats open in `row`, except `key`'s: a row of seats has one panel under it. */
type Alone = (row: number, key: string) => void;
interface GridSeats { alone: Alone; join: (key: string, seat: { row: number; hide: () => void }) => () => void }
const GridContext = createContext<GridSeats | null>(null);

/**
 * Seats in rows of `columns`, one under another where the card is narrow
 * (Seat.css). A last row that is not full shares the width. What a seat opens
 * to stands under its whole row, so the seat beside it keeps its place; the
 * rows are laid out by `order`, and each body follows its seat in the DOM.
 */
export function SeatGrid({ label, columns = 2, className, children }: { label?: string; columns?: 2 | 3; className?: string; children: React.ReactNode }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const seats = useRef(new Map<string, { row: number; hide: () => void }>());
  const grid = useMemo((): GridSeats => ({
    join: (key, seat) => {
      seats.current.set(key, seat);
      return () => { if (seats.current.get(key) === seat) seats.current.delete(key); };
    },
    alone: (row, key) => {
      const tracks = gridRef.current ? getComputedStyle(gridRef.current).gridTemplateColumns.split(' ').length : 1;
      if (tracks < 2) return;
      for (const [other, seat] of seats.current) if (other !== key && seat.row === row) seat.hide();
    },
  }), []);
  const items = React.Children.toArray(children) as React.ReactElement[];
  // The lines under the seats (SeatMore) are no seats: they do not fill a row.
  const count = items.filter((item) => item.type !== SeatMore).length;
  return (
    <GridContext.Provider value={grid}>
      <div ref={gridRef} className={className ? `seat-grid ${className}` : 'seat-grid'} role={label ? 'group' : undefined} aria-label={label}>
        {items.map((child, index) => <Placed key={child.key ?? index} index={index} count={count} columns={columns}>{child}</Placed>)}
      </div>
    </GridContext.Provider>
  );
}

function Placed({ index, count, columns, children }: { index: number; count: number; columns: number; children: React.ReactNode }) {
  const place = useMemo((): Place => {
    const row = index < count ? Math.floor(index / columns) : count + index;
    const inRow = index < count ? Math.min(columns, count - row * columns) : 1;
    const own = (order: number, narrow: number, span: number) => ({ '--seat-order': order, '--seat-order-narrow': narrow, '--seat-span': span }) as React.CSSProperties;
    return { row, style: own(row * 10 + (index % columns), index * 2, 6 / inRow), bodyStyle: own(row * 10 + 9, index * 2 + 1, 6) };
  }, [index, count, columns]);
  return <PlaceContext.Provider value={place}>{children}</PlaceContext.Provider>;
}

/** A seat that opens in place, to `body`; the pane remembers it open by `foldKey`, and find looks inside with `find`. */
export function SeatFold({ foldKey, body, find, startOpen, ...seat }: Omit<SeatProps, 'button'> & DataProps & {
  foldKey: string;
  body: React.ReactNode;
  find?: FindProbe;
  startOpen?: () => boolean;
}) {
  const drawer = useLineDrawer(foldKey, startOpen);
  const bodyId = useId();
  const place = useContext(PlaceContext);
  const grid = useContext(GridContext);
  const { hide, toggle, open } = drawer;
  const row = place?.row ?? 0;
  React.useEffect(() => (open ? grid?.join(foldKey, { row, hide }) : undefined), [grid, foldKey, row, hide, open]);
  const click = useCallback(() => {
    if (!open) grid?.alone(row, foldKey);
    toggle();
  }, [grid, row, foldKey, open, toggle]);
  return (
    <>
      <Seat {...seat} button={{ 'aria-expanded': open, 'aria-controls': bodyId, onClick: click }} />
      <LineDrawerBody drawer={drawer} id={bodyId} className="seat-body" style={place?.bodyStyle} innerClassName={seat.mark === 'waiting' ? 'seat-panel is-waiting' : 'seat-panel'} find={find}>{body}</LineDrawerBody>
    </>
  );
}

/** The rest of the seats in one line across the card: their faces, how many, and a click that shows them. */
export function SeatMore({ faces, children, button }: { faces?: React.ReactNode; children: React.ReactNode; button: React.ButtonHTMLAttributes<HTMLButtonElement> }) {
  const place = useContext(PlaceContext);
  return (
    <button type="button" className="seat-more" style={place?.style} {...button}>
      {faces && <span className="seat-more__faces" aria-hidden="true">{faces}</span>}
      <span>{children}</span>
      <TurningChevronRightIcon size="sm" className="seat-more__chev" groupClassName="seat-more__chev-g" />
    </button>
  );
}

/** The small ways on at the foot of an opened seat; the one marked `end` stands at the right. */
export function SeatLinks({ children }: { children: React.ReactNode }) {
  return <div className="seat-links">{children}</div>;
}
export function SeatLink({ strong, end, ...button }: React.ButtonHTMLAttributes<HTMLButtonElement> & { strong?: boolean; end?: boolean }) {
  return <button type="button" className="seat-link" data-strong={strong ? '' : undefined} data-end={end ? '' : undefined} {...button} />;
}
