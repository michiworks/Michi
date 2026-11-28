import { RUN_CHIP_COLOR } from '../multiModel/multiModelPresentation';
import '../workflows/runChip.css';
import { CHAT_BLOCK_STRINGS } from './chatBlockLocale';

/**
 * The status chip of a card that waits on the person, at its header's right:
 * the run chip (runChip.css) in the waiting hue the multi-model card gives it
 * (RUN_CHIP_COLOR). Chat-block cards and the ask card share it.
 */
export function NeedsYouChip() {
  return (
    <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}>
      <span aria-hidden="true" className="term-dot-i" />{CHAT_BLOCK_STRINGS.needsYou}
    </span>
  );
}
