import type { MultiModelGraphPresetDraftView } from 'michi-shared';
import { RUN_CHIP_COLOR } from '../multiModelPresentation';
import { ModelGlyph } from '../MultiModelModelPicker';
import { ForkIcon } from '../../icons';
import '../../workflows/runChip.css';
import '../../workflows/WorkflowRunCard.css';
import '../MultiModelRunCard.css';
import './graph.css';

const ENDED = {
  saved: (name: string, version?: number) => `Saved as /${name}${version ? ` (version ${version})` : ''}`,
  discarded: () => 'Not saved',
  replaced: () => 'Replaced by a newer draft below',
} as const;

/**
 * A workflow preset the agent drafted from a finished run, for the user to
 * save or discard: its name and what it suits, the arguments /name takes and
 * the model each slot starts on. Saving over a preset of that name says which
 * version it replaces. Once saved, discarded or drafted again, one line.
 */
export function PresetSaveCard({ draft, overwrites, savedRevision, state, pending, error, readOnly, onConfirm, onDiscard }: {
  draft: Pick<MultiModelGraphPresetDraftView, 'name' | 'title' | 'whenToUse' | 'args' | 'slots'>;
  /** The version of the preset of this name that saving replaces. */
  overwrites?: number;
  /** saved: the version of the preset the save made. */
  savedRevision?: number;
  /** replaced: the agent drafted the preset again, in a later reply, before this one was answered. */
  state: 'proposed' | 'saved' | 'discarded' | 'replaced';
  pending?: 'confirm' | 'discard';
  error?: string;
  /** A Scheduled-only transcript: the draft without its buttons. */
  readOnly?: boolean;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  if (state !== 'proposed') {
    return (
      <article className="workflow-run-card mm-card is-compact" data-testid="preset-save-card" data-state={state} aria-label={`Workflow preset ${draft.name}, ${state}`}>
        <span className="eb"><span className="ic"><ForkIcon /></span>Workflow preset</span>
        <h3 className="title">{draft.title}</h3>
        <span className="gone">{ENDED[state](draft.name, savedRevision)}</span>
      </article>
    );
  }
  const busy = !!pending;
  return (
    <article className="workflow-run-card mm-card is-plan" data-testid="preset-save-card" data-state="proposed" aria-label={`Workflow preset ${draft.name}, needs you`}>
      <div className="top">
        <span className="eb"><span className="ic"><ForkIcon /></span>Workflow preset</span>
        <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}><span className="dot" />Needs you</span>
      </div>
      <h3 className="title">{draft.title}</h3>
      <p className="gmeta">
        /{draft.name}
        {overwrites !== undefined && ` · Overwrites ${draft.name} version ${overwrites} → version ${overwrites + 1}`}
      </p>
      <p className="gsum">{draft.whenToUse}</p>
      <h4 className="gsec">Arguments</h4>
      <div className="list2">
        {draft.args.map((arg) => (
          <div key={arg.name} className="prow2" data-testid="preset-arg">
            <div className="r1">
              <span className="who"><b>{`{${arg.name}}`}</b>{arg.hint && ` · ${arg.hint}`}</span>
              <span className="gbadge">{arg.required ? 'Required' : 'Optional'}</span>
            </div>
          </div>
        ))}
      </div>
      {draft.slots.length > 0 && (
        <>
          <h4 className="gsec">Models</h4>
          <div className="list2">
            {draft.slots.map((slot) => (
              <div key={slot.key} className="prow2" data-testid="preset-slot">
                <div className="r1">
                  <ModelGlyph runtimeId={slot.runtimeId} label={slot.runtimeLabel} />
                  <span className="who"><b>{slot.label}</b> · {slot.runtimeLabel} · {slot.modelLabel}</span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {!readOnly && (
        <div className="btns">
          <button type="button" className="qbtn pri" disabled={busy} onClick={onConfirm}>{pending === 'confirm' ? 'Saving…' : 'Confirm'}</button>
          <button type="button" className="qbtn" disabled={busy} onClick={onDiscard}>{pending === 'discard' ? 'Discarding…' : 'Discard'}</button>
        </div>
      )}
      {error && <div role="alert" className="alert">{error}</div>}
    </article>
  );
}
