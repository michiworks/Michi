import type { DiffLayout, DiffViewPrefs } from '../../../state/prefs';
import { HoverTip } from '../../ui/Popover';
import { Segmented } from '../../ui/Segmented';
import { WhitespaceIcon, WrapTextIcon } from '../icons';
import './DiffView.css';

const LAYOUTS: { value: DiffLayout; label: string }[] = [
  { value: 'unified', label: 'Unified' },
  { value: 'split', label: 'Split' },
];

/**
 * Layout, ignore whitespace and wrap for every diff. Pass the value of useDiffViewPrefs() and give
 * the same value to the DiffView it controls, so an isolated mount (no PrefsProvider) still agrees.
 */
export function DiffViewControls({ prefs, onChange }: {
  prefs: DiffViewPrefs;
  onChange: (patch: Partial<DiffViewPrefs>) => void;
}) {
  return (
    <div className="diff-view-controls">
      <Segmented opts={LAYOUTS} value={prefs.layout} onChange={(layout) => onChange({ layout })} label="Diff layout" />
      <HoverTip label="Ignore whitespace">
        <button type="button" className={`t-icon-btn t-rest-ink${prefs.ignoreWhitespace ? ' is-on' : ''}`} aria-label="Ignore whitespace"
          aria-pressed={prefs.ignoreWhitespace} onClick={() => onChange({ ignoreWhitespace: !prefs.ignoreWhitespace })}>
          <WhitespaceIcon />
        </button>
      </HoverTip>
      <HoverTip label="Wrap lines">
        <button type="button" className={`t-icon-btn t-rest-ink${prefs.wrap ? ' is-on' : ''}`} aria-label="Wrap lines"
          aria-pressed={prefs.wrap} onClick={() => onChange({ wrap: !prefs.wrap })}>
          <WrapTextIcon />
        </button>
      </HoverTip>
    </div>
  );
}
