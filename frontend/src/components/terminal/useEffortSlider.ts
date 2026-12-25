import type { InputHTMLAttributes } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AgentReasoning } from '../../services/api';
import { REASONING_LABELS } from './PaneComposerToolbarLeft';

/**
 * The effort slider of both model pickers: which level it shows while a pick
 * is dragged, saved and on its way back, and the range input's props. A
 * caller keys the component that uses it by the model and its levels.
 */
export function useEffortSlider({ levels, value, onSelect }: {
  levels: readonly AgentReasoning[]; value?: AgentReasoning;
  onSelect: (value: AgentReasoning) => Promise<boolean>;
}) {
  const [preview, setPreview] = useState<AgentReasoning | null>(null);
  const dragging = useRef(false);
  // The newest pick until the value shows it, and every pick made here.
  const awaiting = useRef<AgentReasoning | null>(null);
  const picked = useRef(new Set<AgentReasoning>());
  const current = preview ?? value;
  const index = Math.max(0, levels.findIndex((level) => level === current));
  const label = current ? REASONING_LABELS[current] ?? current : 'Default';
  // A save can settle before the caller's binding catches up (Home reloads
  // agent status afterwards), so a saved pick stays shown until the value
  // arrives, through an earlier pick's value on the way; only a failed save
  // returns the slider to the saved value.
  useLayoutEffect(() => {
    if (dragging.current) return;
    if (awaiting.current !== null && value !== awaiting.current && value !== undefined && picked.current.has(value)) return;
    awaiting.current = null;
    setPreview(null);
  }, [value]);
  const commit = (next: AgentReasoning) => {
    if (next === value && awaiting.current === null) { setPreview(null); return; }
    awaiting.current = next;
    picked.current.add(next);
    setPreview(next);
    void onSelect(next).then((saved) => {
      if (saved || awaiting.current !== next) return;
      awaiting.current = null;
      setPreview(null);
    });
  };
  return {
    current, index, label, commit,
    /** Where the shown level sits, 0 for the lowest to 1 for the highest. */
    progress: levels.length > 1 ? index / (levels.length - 1) : 0,
    rangeProps: {
      type: 'range', 'aria-label': 'Thinking effort', 'aria-valuetext': label, min: 0, max: levels.length - 1, step: 1, value: index,
      onPointerDown: (event) => { dragging.current = true; event.currentTarget.setPointerCapture?.(event.pointerId); },
      onChange: (event) => { const next = levels[Number(event.target.value)]; setPreview(next); if (!dragging.current) commit(next); },
      onPointerUp: (event) => { dragging.current = false; commit(levels[Number(event.currentTarget.value)]); },
      onPointerCancel: () => { dragging.current = false; setPreview(null); },
    } satisfies InputHTMLAttributes<HTMLInputElement>,
  };
}
