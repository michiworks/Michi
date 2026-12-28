import type { MichiPageBlock } from 'michi-shared';
import { list, num, str } from '../content/page/michiPageModel';
import { ARROWS, Spark, directionOf } from '../content/page/blocks/data';

/** A change that says its own direction needs no arrow. */
const SIGNED = /^\s*[-+−–↑↓→]/;

/** Past this many characters a figure does not fit the narrowest column whole. */
const LONG_FIGURE = 9;

/**
 * Stat blocks in a chat reply, unframed: equal columns across the reply, at
 * most four in a row (a page draws each in a box of its own). The change
 * follows the figure in muted words; the arrow is there only when the words
 * leave the direction out.
 */
export function ChatStats({ blocks }: { blocks: readonly MichiPageBlock[] }) {
  return (
    <div className="t-cb-stats" data-count={blocks.length} data-long={blocks.some((block) => str(block.value).length > LONG_FIGURE) || undefined}>
      {blocks.map((block, i) => {
        const delta = str(block.delta).trim();
        const dir = delta ? directionOf(delta, block.deltaTone) : 'flat';
        const spark = list(block.spark).map(num).filter((n): n is number => n !== null);
        return (
          <div key={str(block.id) || i} className="t-cb-stat" data-michi-block="stat" data-block-id={str(block.id) || undefined}>
            <span className="t-cb-stat__label">{str(block.label)}</span>
            <span className="t-cb-stat__figure">
              <span className="t-cb-stat__value">{str(block.value)}</span>
              {delta && <span className="t-cb-stat__delta">{dir !== 'flat' && !SIGNED.test(delta) && <span aria-hidden="true">{ARROWS[dir]} </span>}{delta}</span>}
            </span>
            {spark.length >= 2 && <Spark values={spark} />}
          </div>
        );
      })}
    </div>
  );
}
