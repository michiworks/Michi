import React, { useId } from 'react';
import { GlyphSwap, LineDrawerBody, useLineDrawer } from './agentBlockMotion';
import type { FindProbe } from './findFolds';
import { CheckIcon, CloseIcon, StepMarkIcon, TurningChevronRightIcon } from './icons';
import './WorkRow.css';

/**
 * What a row's mark says: a muted check, a still dot in the running colour, a yellow dot, a red cross, a hollow
 * ring, and a muted dot for what ended part-way.
 */
export type WorkMark = 'done' | 'running' | 'waiting' | 'failed' | 'pending' | 'stopped';

export const MARK_SPOKEN: Record<WorkMark, string> = { done: 'Done', running: 'In progress', waiting: 'Waiting for you', failed: 'Failed', pending: 'To do', stopped: 'Stopped' };

export function MarkIcon({ mark }: { mark: WorkMark }) {
  if (mark === 'done') return <CheckIcon size="lg" />;
  if (mark === 'failed') return <CloseIcon size="lg" />;
  return <StepMarkIcon size="lg" filled={mark !== 'pending'} />;
}

export interface WorkRowProps {
  /** The status in front; null leaves `glyph` or nothing there. */
  mark: WorkMark | null;
  /** Drawn instead of a mark, for a row that is not a step (a summary, a run's own icon). */
  glyph?: React.ReactNode;
  /** Read before the words; default: the mark's own word. */
  spoken?: string;
  children: React.ReactNode;
  /** At the end of the first line, in muted figures: a time or a model. */
  end?: React.ReactNode;
  /** The second line: what it does now (one line), what it waits for, or why it failed. */
  second?: React.ReactNode;
  secondTone?: 'muted' | 'waiting' | 'failed';
  /** The mark stands at the end of the line, where a seat has its corner (Seat.tsx); the chevron, in the row's own
      padding after it, shows under a pointer or the focus, and always on touch. */
  markEnd?: boolean;
  /** Given when a click on the row does something: the row is then a button with the chevron. */
  button?: React.ButtonHTMLAttributes<HTMLButtonElement> | null;
  className?: string;
}

/**
 * One row of the family that says what is being done in a reply (StepsCard,
 * agents, commands, workflows): 16px mark, words, time, 12px chevron, and a
 * second line under the words. It stands on the raised ground (`.chat-ground`).
 */
export function WorkRow({ mark, glyph, spoken, children, end, second, secondTone = 'muted', markEnd, button, className, ...rest }: WorkRowProps & { [data: `data-${string}`]: string | undefined }) {
  const said = spoken ?? (mark ? MARK_SPOKEN[mark] : undefined);
  const status = (
    <span className="work-row__glyph">
      {mark ? <GlyphSwap glyph={mark} justify="center" style={{ height: 16 }}><MarkIcon mark={mark} /></GlyphSwap> : glyph}
    </span>
  );
  const content = (
    <>
      {!markEnd && status}
      <span className="work-row__text">{said && <span className="sr-only">{said}: </span>}{children}</span>
      <span className="work-row__end">{end}</span>
      {markEnd && status}
      {button ? <TurningChevronRightIcon size="sm" className="work-row__chev" groupClassName="work-row__chev-g" /> : !markEnd && <span />}
      {second !== undefined && second !== null && second !== '' ? <span className="work-row__second" data-tone={secondTone}>{second}</span> : null}
    </>
  );
  const props = { ...rest, className: className ? `work-row ${className}` : 'work-row', 'data-mark': mark ?? undefined, 'data-mark-end': markEnd ? '' : undefined };
  return button ? <button type="button" {...props} {...button}>{content}</button> : <div {...props}>{content}</div>;
}

/** A row that opens in place, to `body`; the pane remembers it open by `foldKey`, and find looks inside with `find`. */
export function WorkFold({ foldKey, body, find, startOpen, ...row }: Omit<WorkRowProps, 'button'> & {
  foldKey: string;
  body: React.ReactNode;
  find?: FindProbe;
  startOpen?: () => boolean;
}) {
  const drawer = useLineDrawer(foldKey, startOpen);
  const bodyId = useId();
  return (
    <div className="work-fold">
      <WorkRow {...row} button={{ 'aria-expanded': drawer.open, 'aria-controls': bodyId, onClick: drawer.toggle }} />
      <LineDrawerBody drawer={drawer} id={bodyId} className="agent-line-body" innerClassName="work-fold__body" find={find}>{body}</LineDrawerBody>
    </div>
  );
}
