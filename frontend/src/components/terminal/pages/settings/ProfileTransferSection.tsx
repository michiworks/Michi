import { useEffect, useId, useRef, useState } from 'react';
import {
  PROFILE_BUNDLE_EXTENSION,
  PROFILE_BUNDLE_MAX_BYTES,
  PROFILE_PASSPHRASE_MIN_LENGTH,
  type ProfileBundleEnvelope,
  type ProfileBundlePreview,
  type ProfileImportResult,
  type ProfileNote,
  type ProfileSectionId,
  type ProfileSectionPlan,
} from 'michi-shared';
import { Button, Checkbox } from '../../../ui/controls';
import {
  getKnownBackendConnections, isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID, subscribeBackendConnections,
} from '../../../../config/backendConnections';
import {
  downloadProfileBundle, exportProfileBundle, importProfileBundle, parseProfileBundle, previewProfileBundle,
} from '../../../../services/api/profileBundle';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow } from './SettingsStatus';

export const PROFILE_SECTION_LABELS: Record<ProfileSectionId, string> = {
  prefs: 'Preferences',
  agent: 'Runtime & model',
  memory: 'Memory',
  skills: 'Skills',
  delegation: 'Agents',
  instructions: 'Workspace instructions',
  scheduledJobs: 'Scheduled jobs',
  companion: 'Companion',
};

function noteText(note: ProfileNote): string | null {
  const names = note.names?.length ? `: ${note.names.join(', ')}${note.count > note.names.length ? '…' : ''}` : '';
  switch (note.code) {
    case 'jobs_paused': return 'Arrive paused';
    case 'workspaces_created': return `New workspace${note.count === 1 ? '' : 's'}${names}`;
    case 'skills_kept': return `Kept as here${names}`;
    case 'workspace_missing': return null;
    case 'unavailable': return 'Not kept on this Michi';
    case 'invalid': return `${note.count} unreadable`;
  }
}

function counts(plan: ProfileSectionPlan): string {
  const parts = [
    plan.add && `+${plan.add}`,
    plan.update && `${plan.update} changed`,
    plan.same && `${plan.same} same`,
    plan.skip && `${plan.skip} skipped`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Empty';
}

const actionable = (plan: ProfileSectionPlan) => plan.add + plan.update > 0;

interface Target { connectionId: string; name: string }

type Flow =
  | { step: 'idle' }
  | { step: 'export' }
  | { step: 'unlock'; file: string; bundle: ProfileBundleEnvelope }
  | { step: 'preview'; target: Target; bundle: ProfileBundleEnvelope; preview: ProfileBundlePreview; chosen: Set<ProfileSectionId> }
  | { step: 'done'; target: Target; result: ProfileImportResult };

const LOCAL_TARGET: Target = { connectionId: LOCAL_BACKEND_CONNECTION_ID, name: 'this Michi' };

function useRemoteMichis(): Target[] {
  const read = () => getKnownBackendConnections().filter((connection) => !isLocalConnectionId(connection.id))
    .map((connection) => ({ connectionId: connection.id, name: connection.name }));
  const [targets, setTargets] = useState(read);
  useEffect(() => subscribeBackendConnections(() => setTargets(read())), []);
  return targets;
}

/**
 * Settings › Backup › Move to another Michi: a passphrase-encrypted profile
 * (settings, memory, skills, delegation, scheduled jobs, Companion) to
 * download, or to send straight to a connected remote Michi; and its import,
 * which previews each part before anything is written.
 */
export function ProfileTransferSection() {
  const remotes = useRemoteMichis();
  const [flow, setFlow] = useState<Flow>({ step: 'idle' });
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [remoteId, setRemoteId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; retry?: () => void } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const locked = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const passId = useId();
  const confirmId = useId();
  const remoteSelectId = useId();
  const unlockId = useId();
  const remote = remotes.find((target) => target.connectionId === remoteId) ?? remotes[0];

  const reset = () => { setFlow({ step: 'idle' }); setPassphrase(''); setConfirm(''); setError(null); };

  async function run(label: string, action: () => Promise<void>, retry?: () => void) {
    if (locked.current) return;
    locked.current = true;
    setBusy(label);
    setError(null);
    setNotice(null);
    try { await action(); }
    catch (failure) { setError({ text: failure instanceof Error ? failure.message : 'That did not work.', retry }); }
    finally { locked.current = false; setBusy(null); }
  }

  const tooShort = [...passphrase].length < PROFILE_PASSPHRASE_MIN_LENGTH;
  const mismatch = flow.step === 'export' && confirm !== passphrase;

  const download = () => void run('Encrypting…', async () => {
    downloadProfileBundle(await exportProfileBundle(passphrase));
    reset();
    setNotice('Profile downloaded.');
  }, download);

  const preview = (target: Target, bundle: ProfileBundleEnvelope) => {
    const result = previewProfileBundle(target.connectionId, bundle, passphrase);
    return result.then((plan) => setFlow({
      step: 'preview', target, bundle, preview: plan,
      chosen: new Set(plan.sections.filter(actionable).map((section) => section.id)),
    }));
  };

  const send = () => {
    if (!remote) return;
    void run(`Sending to ${remote.name}…`, async () => preview(remote, await exportProfileBundle(passphrase)), send);
  };

  const unlock = () => {
    if (flow.step !== 'unlock') return;
    const { bundle } = flow;
    void run('Decrypting…', () => preview(LOCAL_TARGET, bundle));
  };

  const apply = () => {
    if (flow.step !== 'preview') return;
    const { target, bundle, chosen } = flow;
    void run('Importing…', async () => {
      const result = await importProfileBundle(target.connectionId, bundle, passphrase, [...chosen]);
      setPassphrase('');
      setConfirm('');
      setFlow({ step: 'done', target, result });
    }, apply);
  };

  const status = busy ? <p role="status">{busy}</p>
    : error ? (error.retry ? <SettingsErrorRow message={error.text} onRetry={error.retry} retryLabel="Try again" /> : <p role="alert">{error.text}</p>)
    : notice ? <p role="status">{notice}</p> : null;

  return <SettingsSection title="Move to another Michi" className="settings-profile">
    <SettingsRow label="Export profile" description="Settings, memory, skills, delegation, scheduled jobs. Encrypted."
      tip="Conversations, credentials, permission grants and connected machines stay here. Scheduled jobs arrive paused."
      control={flow.step === 'export' ? null : <Button disabled={!!busy} onClick={() => { reset(); setFlow({ step: 'export' }); }}>Export…</Button>}>
      {flow.step === 'export' && <div className="settings-profile__panel settings-profile__form">
        <label htmlFor={passId}>Passphrase</label>
        <input id={passId} className="ui-input" type="password" autoComplete="new-password" value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)} aria-describedby={`${passId}-hint`} />
        <label htmlFor={confirmId}>Again</label>
        <input id={confirmId} className="ui-input" type="password" autoComplete="new-password" value={confirm}
          onChange={(event) => setConfirm(event.target.value)} />
        <p id={`${passId}-hint`} className="settings-profile__hint">
          {tooShort ? `At least ${PROFILE_PASSPHRASE_MIN_LENGTH} characters` : mismatch ? 'Does not match' : 'Needed to import it'}
        </p>
        <div className="settings-backup__actions">
          <Button variant="primary" busy={busy === 'Encrypting…'} aria-disabled={!!busy || tooShort || mismatch || undefined}
            onClick={() => { if (!busy && !tooShort && !mismatch) download(); }}>Download</Button>
          {remote && <>
            {remotes.length > 1 && <select id={remoteSelectId} aria-label="Remote Michi" className="ui-select" value={remote.connectionId}
              onChange={(event) => setRemoteId(event.target.value)}>
              {remotes.map((target) => <option key={target.connectionId} value={target.connectionId}>{target.name}</option>)}
            </select>}
            <Button aria-disabled={!!busy || tooShort || mismatch || undefined}
              onClick={() => { if (!busy && !tooShort && !mismatch) send(); }}>Send to {remote.name}</Button>
          </>}
          <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={() => { if (!busy) reset(); }}>Cancel</Button>
        </div>
      </div>}
      {(flow.step === 'export' || flow.step === 'idle') && status}
    </SettingsRow>

    <SettingsRow label="Import profile" description={`From a ${PROFILE_BUNDLE_EXTENSION} file. Merges into this Michi.`}
      control={flow.step === 'done' && isLocalConnectionId(flow.target.connectionId) && flow.result.reload
        ? <Button onClick={() => window.location.reload()}>Reload Michi</Button>
        : <Button disabled={!!busy} onClick={() => fileInput.current?.click()}>Choose file…</Button>}>
      <input ref={fileInput} type="file" accept={`${PROFILE_BUNDLE_EXTENSION},application/json,application/octet-stream`}
        aria-label="Profile file" hidden onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          void run('Reading…', async () => {
            reset();
            if (file.size > PROFILE_BUNDLE_MAX_BYTES) throw new Error('This file is too large to be a Michi profile.');
            setFlow({ step: 'unlock', file: file.name, bundle: parseProfileBundle(await file.text()) });
          });
        }} />
      {flow.step === 'unlock' && <form className="settings-profile__panel settings-profile__form"
        onSubmit={(event) => { event.preventDefault(); if (!busy && passphrase) unlock(); }}>
        <strong>{flow.file}</strong>
        <label htmlFor={unlockId}>Passphrase</label>
        <input id={unlockId} className="ui-input" type="password" autoComplete="current-password" autoFocus value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)} />
        <div className="settings-backup__actions">
          <Button type="submit" variant="primary" busy={busy === 'Decrypting…'} aria-disabled={!!busy || !passphrase || undefined}>Preview</Button>
          <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={() => { if (!busy) reset(); }}>Cancel</Button>
        </div>
      </form>}
      {flow.step === 'preview' && <ProfilePreview flow={flow} busy={busy}
        onToggle={(id, on) => setFlow({ ...flow, chosen: new Set([...flow.chosen].filter((entry) => entry !== id).concat(on ? [id] : [])) })}
        onImport={apply} onCancel={() => { if (!busy) reset(); }} />}
      {flow.step === 'done' && <ProfileDone target={flow.target} result={flow.result} />}
      {flow.step !== 'export' && flow.step !== 'idle' && status}
    </SettingsRow>
  </SettingsSection>;
}

function ProfilePreview({ flow, busy, onToggle, onImport, onCancel }: {
  flow: Extract<Flow, { step: 'preview' }>;
  busy: string | null;
  onToggle: (id: ProfileSectionId, on: boolean) => void;
  onImport: () => void;
  onCancel: () => void;
}) {
  const { preview, chosen, target } = flow;
  const exported = Number.isFinite(new Date(preview.exportedAt).getTime()) && preview.exportedAt > 0
    ? new Date(preview.exportedAt).toLocaleString() : null;
  return <div className="settings-profile__panel settings-profile__preview">
    <strong>{isLocalConnectionId(target.connectionId) ? 'Import into this Michi' : `Import into ${target.name}`}</strong>
    {exported && <p className="settings-profile__hint">Exported {exported}{preview.sourceVersion ? ` · ${preview.sourceVersion}` : ''}</p>}
    <ul className="settings-profile__sections">
      {preview.sections.map((plan) => {
        const notes = plan.notes.map(noteText).filter((text): text is string => !!text);
        return <li key={plan.id} className="settings-profile__section" data-empty={!actionable(plan) || undefined}>
          <label className="settings-profile__pick">
            <Checkbox checked={chosen.has(plan.id)} disabled={!actionable(plan) || !!busy}
              aria-label={`Import ${PROFILE_SECTION_LABELS[plan.id]}`} onChange={(on) => onToggle(plan.id, on)} />
            <span className="settings-profile__section-text">
              <span className="settings-profile__section-name">{PROFILE_SECTION_LABELS[plan.id]}</span>
              <span className="settings-profile__counts">{counts(plan)}</span>
              {notes.map((text) => <span key={text} className="settings-profile__note">{text}</span>)}
            </span>
          </label>
        </li>;
      })}
    </ul>
    <div className="settings-backup__actions">
      <Button variant="primary" busy={busy === 'Importing…'} aria-disabled={!!busy || chosen.size === 0 || undefined}
        onClick={() => { if (!busy && chosen.size) onImport(); }}>Import</Button>
      <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={onCancel}>Cancel</Button>
    </div>
  </div>;
}

function ProfileDone({ target, result }: { target: Target; result: ProfileImportResult }) {
  const changed = result.sections.filter(actionable);
  return <div className="settings-profile__panel settings-profile__preview" role="status">
    <strong>{changed.length ? `Imported into ${target.name}` : `Nothing new for ${target.name}`}</strong>
    {changed.length > 0 && <ul className="settings-profile__sections">
      {changed.map((plan) => <li key={plan.id} className="settings-profile__section">
        <div className="settings-profile__section-text">
          <span className="settings-profile__section-name">{PROFILE_SECTION_LABELS[plan.id]}</span>
          <span className="settings-profile__counts">{counts(plan)}</span>
        </div>
      </li>)}
    </ul>}
    {result.failed.map((failure) => <p key={failure.id} role="alert">{PROFILE_SECTION_LABELS[failure.id]}: {failure.error}</p>)}
  </div>;
}
