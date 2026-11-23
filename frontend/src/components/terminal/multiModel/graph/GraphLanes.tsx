import React from 'react';
import type { MultiModelGraphStepView, MultiModelGraphView, StepRecord } from 'michi-shared';
import { ModelGlyph } from '../MultiModelModelPicker';
import { inputsProgress, stepChip, stepName, stepsByWave } from './graphPresentation';

/** ① … ⑳, the waves' column heads. */
function circled(wave: number): string {
  return wave >= 1 && wave <= 20 ? String.fromCodePoint(0x245f + wave) : String(wave);
}

function Chip({ view, step, record, onOpenStep }: {
  view: MultiModelGraphView;
  step: MultiModelGraphStepView;
  record?: StepRecord;
  onOpenStep?: (stepId: string) => void;
}) {
  const chip = stepChip(step);
  const name = stepName(view, step.id);
  const inputs = record && inputsProgress(record);
  const word = inputs ? `${chip.word}, ${inputs.done} of ${inputs.of} inputs` : chip.word;
  const content = (
    <>
      <span className="ellip">{name}</span>
      {inputs && <span aria-hidden className="gn">{inputs.done}/{inputs.of}</span>}
      {chip.mark && <span aria-hidden className="gm">{chip.mark}</span>}
    </>
  );
  const props = { className: `gchip ${chip.tone}`, 'data-testid': 'graph-chip', 'data-step': step.id, 'data-tone': chip.tone };
  if (!onOpenStep) return <span {...props} title={word}>{content}</span>;
  return (
    <button type="button" {...props} aria-label={`${name}, ${word}`} title={`${word}: show the step`} onClick={() => onOpenStep(step.id)}>
      {content}
    </button>
  );
}

/**
 * The swimlane thumbnail of a workflow plan: a row per lane, a column per
 * wave (the backend's), each step a chip where its lane and wave meet. With
 * the run's `records` a step that waits on its inputs counts them ("2/3");
 * with `onOpenStep` a chip opens its step.
 */
export function GraphLanes({ view, records, onOpenStep }: {
  view: MultiModelGraphView;
  records?: readonly StepRecord[];
  onOpenStep?: (stepId: string) => void;
}) {
  const waves = stepsByWave(view);
  return (
    <div
      className="glanes term-scrollbar"
      role="group"
      aria-label="Steps by lane"
      data-testid="graph-lanes"
      style={{ gridTemplateColumns: `minmax(0, max-content) repeat(${waves.length}, minmax(64px, 1fr))` }}
    >
      <span aria-hidden />
      {waves.map(({ wave }) => <span key={wave} aria-hidden className="gwh">{circled(wave)}</span>)}
      {view.lanes.map((lane) => (
        <React.Fragment key={lane.key}>
          <span className="gln" title={lane.label}>
            <ModelGlyph runtimeId={lane.runtimeId} label={lane.runtimeLabel} />
            <span className="ellip">{lane.label}</span>
          </span>
          {waves.map(({ wave, steps }) => (
            <span key={wave} className="gcell">
              {steps.filter((step) => step.lane === lane.key).map((step) => <Chip key={step.id} view={view} step={step} record={records?.find((entry) => entry.stepId === step.id)} onOpenStep={onOpenStep} />)}
            </span>
          ))}
        </React.Fragment>
      ))}
    </div>
  );
}
