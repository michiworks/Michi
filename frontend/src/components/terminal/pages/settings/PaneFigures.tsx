import { useId } from 'react';
import type { PaneWidthMode } from '../../../../state/paneLayout';
import { paneRecedeOpacity } from '../../../../hooks/usePaneShellStyle';
import { PaneModeFigure } from '../../icons';
import './paneFigures.css';

/** Two panes, the second as far back as Dim strength puts an unfocused one (paneRecedeOpacity, as the panes read it). */
export function DimFigure({ value }: { value: number }) {
  return (
    <span className="dim-figure" aria-hidden="true" data-testid="dim-figure">
      <span className="dim-figure__pane" />
      <span className="dim-figure__pane"><i style={{ opacity: paneRecedeOpacity(value) }} /></span>
    </span>
  );
}

const MODES: ReadonlyArray<{ value: PaneWidthMode; label: string }> = [
  { value: 'fixed', label: 'Fixed width' },
  { value: 'half', label: 'Half viewport' },
  { value: 'adaptive', label: 'Half at 2, fixed at 3+' },
];

/** Pane width mode as three pictures. Native radios, so Tab, Space and the arrow keys work as in any radio group. */
export function PaneWidthPicker({ value, disabled, labelledBy, onChange }: {
  value: PaneWidthMode;
  disabled?: boolean;
  labelledBy: string;
  onChange: (value: PaneWidthMode) => void;
}) {
  const name = useId();
  return (
    <div className="pane-modes" role="radiogroup" aria-labelledby={labelledBy} aria-disabled={disabled || undefined}>
      {MODES.map((mode) => (
        <label key={mode.value} className="pane-modes__option">
          <input type="radio" className="pane-modes__input" name={name} value={mode.value} checked={mode.value === value} disabled={disabled} onChange={() => onChange(mode.value)} />
          <PaneModeFigure mode={mode.value} />
          <span>{mode.label}</span>
        </label>
      ))}
    </div>
  );
}
