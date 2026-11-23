import type { MichiPageBlock } from 'michi-shared';
import { list, num, str } from '../content/page/michiPageModel';
import { ARROWS, Spark, directionOf } from '../content/page/blocks/data';

/**
 * Stat blocks in a chat reply, unframed: set in the reply like its text,
 * side by side when several come in a row (a page draws each in a box of
 * its own). The change and its trend line read as on a page.
 */
export function ChatStats({ blocks }: { blocks: readonly MichiPageBlock[] }) {
  return (
    <div className="t-cb-stats">
      {blocks.map((block, i) => {
        const delta = str(block.delta).trim();
        const dir = delta ? directionOf(delta, block.deltaTone) : 'flat';
        const spark = list(block.spark).map(num).filter((n): n is number => n !== null);
        return (
          <div key={str(block.id) || i} className="t-cb-stat" data-michi-block="stat" data-block-id={str(block.id) || undefined}>
            <span className="t-cb-stat__label">{str(block.label)}</span>
            <span className="t-cb-stat__value">{str(block.value)}</span>
            {delta && <span className="t-cb-stat__delta" data-dir={dir}><span aria-hidden="true">{ARROWS[dir]}</span> {delta}</span>}
            {spark.length >= 2 && <Spark values={spark} />}
          </div>
        );
      })}
    </div>
  );
}
