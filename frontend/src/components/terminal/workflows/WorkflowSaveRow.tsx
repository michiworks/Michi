import { BusyLabel } from '../../ui/controls';
import { useId, useState } from 'react';
import type { WorkflowSaveDto } from 'michi-shared';
import '../backgroundWork/workControls.css';
import './workflowScript.css';

/**
 * A finished run of a script that is not saved yet, saved as a template
 * (U13), styled after the preset save card: "Save as /name", where it goes
 * (this repo's .michi/workflows/, or just you), and Save. Saving trusts this
 * version, so /name runs it without a plan card next time. Once saved, one
 * line says how to run it. Without a way to save, nothing shows.
 */

export type WorkflowSaveTarget = 'repo' | 'personal';

const WHERE: Record<WorkflowSaveTarget, string> = { repo: 'This repo', personal: 'Just me' };

export function WorkflowSaveRow({ save, repoAvailable = true, pending, error, onSave }: {
  save: WorkflowSaveDto;
  /** The workspace has a folder to save into; without one only "Just me" is offered. */
  repoAvailable?: boolean;
  pending?: boolean;
  error?: string;
  onSave?: (target: WorkflowSaveTarget) => void;
}) {
  const [target, setTarget] = useState<WorkflowSaveTarget>(repoAvailable ? 'repo' : 'personal');
  const group = useId();
  if (save.saved) {
    return (
      <div className="wf-save" data-testid="workflow-save" data-state="saved">
        <span className="wf-save-done">
          Saved {save.saved.source === 'repo' ? 'in this repo' : 'for you'}. Run it with <span className="wf-save-name">/{save.name}</span>
        </span>
      </div>
    );
  }
  if (!onSave) return null;
  const choice = repoAvailable ? target : 'personal';
  return (
    <div className="wf-save" data-testid="workflow-save" data-state="ask" role="group" aria-label={`Save as /${save.name}`}>
      <span className="wf-save-label">Save as</span>
      <span className="wf-save-name wf-save-name--box">/{save.name}</span>
      <span className="wf-seg" role="radiogroup" aria-label="Where to save it">
        {(['repo', 'personal'] as const).map((where) => (
          <label key={where} data-on={choice === where || undefined} data-disabled={(where === 'repo' && !repoAvailable) || undefined}
            title={where === 'repo' ? '.michi/workflows/ in this workspace’s folder' : '~/.michi/workflows/, for you on this machine'}>
            <input type="radio" name={group} value={where} checked={choice === where} disabled={pending || (where === 'repo' && !repoAvailable)}
              onChange={() => setTarget(where)} />
            {WHERE[where]}
          </label>
        ))}
      </span>
      <span className="wf-save-spacer" />
      <button type="button" className="workflow-card-btn" data-variant="go" disabled={pending} aria-busy={pending || undefined} onClick={() => onSave(choice)}>
        <BusyLabel busy={!!pending} label="Saving…">Save</BusyLabel>
      </button>
      {save.hides === 'builtin' && <span className="wf-save-hides">Hides built-in /{save.name}</span>}
      {error && <span role="alert" className="wf-save-error">{error}</span>}
    </div>
  );
}
