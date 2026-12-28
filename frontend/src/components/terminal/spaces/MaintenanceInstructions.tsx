import React from 'react';
import { MAINTENANCE_INSTRUCTIONS_MAX_LENGTH } from 'michi-shared';
import { BusyLabel } from '../../ui/controls';
import { useCompanionName } from '../../../state/companion/companionName';
import type { PageMaintenanceState } from '../../../state/pages/usePageMaintenance';

const muted: React.CSSProperties = { color: 'var(--term-muted)', fontSize: 'var(--fs-xs)' };
const field: React.CSSProperties = { width: '100%', boxSizing: 'border-box', marginTop: 4, font: 'inherit', fontSize: 'var(--fs-sm)' };
const heading: React.CSSProperties = { margin: 0, fontSize: 'var(--fs-sm)' };

export function MaintenanceInstructions({ maintenance }: { maintenance: PageMaintenanceState }) {
  const name = useCompanionName();
  const savedText = maintenance.value?.instructions?.text ?? '';
  const [text, setText] = React.useState(savedText);
  const [saved, setSaved] = React.useState(false);
  // Follow a save made elsewhere unless this editor holds unsaved changes.
  const lastSaved = React.useRef(savedText);
  React.useEffect(() => {
    setText((current) => (current === lastSaved.current ? savedText : current));
    lastSaved.current = savedText;
  }, [savedText]);
  const dirty = text.trim() !== savedText;
  if (!maintenance.value?.config) return null;
  return (
    <form aria-label="Workspace instructions" style={{ borderTop: '1px solid var(--term-line)', marginTop: 12, paddingTop: 12 }} onSubmit={(event) => {
      event.preventDefault();
      void maintenance.saveInstructions(text).then(() => setSaved(true), () => undefined);
    }}>
      <h4 style={heading}>Instructions for this workspace</h4>
      <p style={{ ...muted, margin: '3px 0 0' }}>{name} follows these in every update of this workspace: conversation maintenance and its first page.</p>
      <textarea aria-label="Instructions for this workspace" style={field} rows={3} value={text}
        maxLength={MAINTENANCE_INSTRUCTIONS_MAX_LENGTH}
        placeholder="For example: Keep the summary in English. Every task names its owner."
        onChange={(event) => { setText(event.target.value); setSaved(false); }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
        <button type="submit" disabled={maintenance.busy || !dirty}><BusyLabel busy={maintenance.busy} label="Saving…">Save instructions</BusyLabel></button>
        {saved && !dirty && <span role="status" style={muted}>Saved</span>}
      </div>
    </form>
  );
}
