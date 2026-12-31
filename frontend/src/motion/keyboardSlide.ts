import { animate } from 'motion/react';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { KEYBOARD_MOVE } from './tokens';

/**
 * What moves with an iPhone's keyboard takes its final layout in one commit
 * and slides there from where it was drawn. Laying it out at every step drew
 * the whole pane again each frame, and a send already keeps the main thread
 * busy while its keyboard leaves (owner's iPhone, 2026-12-29).
 *
 * One move at a time, on one clock: the composer (or AskBar) starts it, and
 * the transcript's lines join, so a card and its lines never part.
 */
interface Move {
  /** How far along the keyboard's curve it is, 0 to 1. */
  progress: () => number;
  /** Draw `el` `start` px below its layout place at 0, sliding to it at 1. */
  play: (el: HTMLElement, start: number) => void;
  end: () => void;
}

let move: Move | null = null;
/** Each sliding element's distance at the start of the curve. */
const starts = new Map<HTMLElement, number>();

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/** How far below its layout place `el` is drawn now: take it off a rect to get the place it will rest. */
export function keyboardSlideOffset(el: HTMLElement): number {
  const start = starts.get(el);
  return move && start !== undefined ? start * (1 - move.progress()) : 0;
}

export function keyboardMoving(): boolean {
  return move !== null;
}

/**
 * `el`'s layout just moved up by `moved` px (down when negative) for the
 * keyboard: draw it where it was and slide it to its place. A move under way
 * goes on from where everything is. `caret`: the field in it has focus. iOS
 * places the caret from what the page last committed, so that move is written
 * each frame; the other runs off the main thread.
 */
export function startKeyboardMove(el: HTMLElement, moved: number, caret: boolean): void {
  const from = new Map([[el, keyboardSlideOffset(el) + moved]]);
  for (const other of starts.keys()) if (other !== el) from.set(other, keyboardSlideOffset(other));
  move?.end();
  if (!isIOS() || prefersReducedMotion() || typeof el.animate !== 'function') return;
  move = caret ? writtenMove() : composedMove();
  for (const [each, start] of from) {
    starts.set(each, start);
    move.play(each, start);
  }
}

/** `el`'s layout moved by `moved` px during a move: it slides the rest of the way with it. */
export function joinKeyboardMove(el: HTMLElement, moved: number): void {
  const left = move ? 1 - move.progress() : 0;
  if (!move || left <= 0) return;
  // The start that puts it where it is drawn now, this far along the curve.
  const start = (keyboardSlideOffset(el) + moved) / left;
  starts.set(el, start);
  move.play(el, start);
}

/** Ends the move `el` is part of, at its place. */
export function endKeyboardMove(el: HTMLElement): void {
  if (starts.has(el)) move?.end();
}

function finish(done: Move): void {
  if (move !== done) return;
  move = null;
  starts.clear();
}

function composedMove(): Move {
  const playing = new Map<HTMLElement, Animation>();
  let lead: Animation | null = null;
  const self: Move = {
    progress: () => lead?.effect?.getComputedTiming().progress ?? (lead ? 1 : 0),
    play: (el, start) => {
      playing.get(el)?.cancel();
      const animation = el.animate([{ transform: `translateY(${start}px)` }, { transform: 'none' }], {
        duration: KEYBOARD_MOVE.duration * 1000,
        easing: `cubic-bezier(${KEYBOARD_MOVE.ease.join(', ')})`,
      });
      playing.set(el, animation);
      if (!lead) {
        lead = animation;
        lead.onfinish = self.end;
        return;
      }
      // Left to itself it would start with its own first frame, which a busy page draws late.
      const first = lead;
      const follow = () => { if (playing.get(el) === animation) animation.startTime = first.startTime; };
      if (first.startTime !== null) follow();
      else void first.ready.then(follow, () => {});
    },
    end: () => {
      finish(self);
      const all = [...playing.values()];
      playing.clear();
      for (const animation of all) animation.cancel();
    },
  };
  return self;
}

function writtenMove(): Move {
  let at = 0;
  const written = new Map<HTMLElement, number>();
  const write = (el: HTMLElement, start: number) => { el.style.transform = `translateY(${start * (1 - at)}px)`; };
  const motion = animate(0, 1, {
    ...KEYBOARD_MOVE,
    onUpdate: (progress) => {
      at = progress;
      written.forEach((start, el) => write(el, start));
    },
    onComplete: () => self.end(),
  });
  const self: Move = {
    progress: () => at,
    play: (el, start) => {
      written.set(el, start);
      write(el, start);
    },
    end: () => {
      finish(self);
      motion.stop();
      for (const el of written.keys()) el.style.transform = '';
      written.clear();
    },
  };
  return self;
}
