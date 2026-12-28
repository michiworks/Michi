import { useLayoutEffect, type RefObject } from 'react';
import type { AnswerUiProgram } from '../../lib/answerUi/sandboxBridge';

/** Elements that only place others: what they hold arrives, they do not. */
const LAYOUT = '.aui-stack, .aui-row, .aui-grid, .aui-svg > svg';
/** Elements whose children can go on arriving after them. */
const OPEN = `${LAYOUT}, .aui-card, .aui-svg`;
/** Parts of one draw follow each other by this much, the first few of them. */
const STEP_MS = 40;
const STEPS = 5;
/** The longest entrance (--t-slow) and the time a chart takes to measure itself first. */
const LAST_MS = 1200;

/**
 * Marks what a stream just added to a block, so answerUi.css brings each part
 * in once. A part is known by its place in the block and the times stay with
 * the program: the end of a stream mounts the block again, and a part then
 * carries on from where it was (a negative delay) instead of coming in twice.
 * Returns how long until every mark can go.
 */
export function markArrivals(root: Element, times: Map<string, number>, arriving: boolean, now: number): number {
  let order = 0;
  let left = 0;
  const visit = (parent: Element, place: string, withParent: boolean) => {
    [...parent.children].forEach((el, i) => {
      const key = `${place}/${i}`;
      const known = times.has(key);
      const arrives = !known && arriving && !withParent && !el.matches(LAYOUT);
      if (!known) times.set(key, arrives ? now + Math.min(order++, STEPS) * STEP_MS : -Infinity);
      const age = now - times.get(key)!;
      if (age >= LAST_MS) el.removeAttribute('data-arriving');
      else {
        left = Math.max(left, LAST_MS - age);
        // Set once: a running animation jumps when its delay changes.
        if (!el.hasAttribute('data-arriving')) {
          el.setAttribute('data-arriving', '');
          (el as HTMLElement | SVGElement).style.setProperty('--aui-delay', `${Math.round(-age)}ms`);
        }
      }
      if (el.matches(OPEN)) visit(el, key, withParent || arrives);
    });
  };
  visit(root, '', false);
  return left;
}

export function useArrivals(ref: RefObject<HTMLElement | null>, program: Pick<AnswerUiProgram, 'arrivals' | 'arriving'> | undefined): void {
  // After every draw, before it paints.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !program || (!program.arriving && !program.arrivals.size)) return;
    const left = markArrivals(root, program.arrivals, program.arriving, performance.now());
    if (!left) return;
    // A mark that stayed would play again when a hidden pane shows or a chart redraws.
    const timer = setTimeout(() => root.querySelectorAll('[data-arriving]').forEach((el) => el.removeAttribute('data-arriving')), left);
    return () => clearTimeout(timer);
  });
}
