import { plural } from 'michi-shared';
import { SettingsEditor } from './SettingsMotion';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_BACKUP_INCLUDE, selectedBackupBytes, type BackupContents, type BackupInclude,
} from 'michi-shared';
import { Button } from '../../../ui/controls';
import {
  downloadBackup, exportBackup, fetchBackupContents, readBackupFile, restoreBackup, type BackupFile,
} from '../../../../services/api/backup';
import { useFocusAfterChange } from './useFocusAfterChange';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow } from './SettingsStatus';
import { ProfileTransferSection } from './ProfileTransferSection';
import './backup.css';

const RESTORING = 'Restoring backup…';
const EXPORTING = 'Exporting backup…';

const megabytes = (bytes: number) => bytes < 1024 * 1024 ? '<1 MB'
  : bytes < 10 * 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024 / 1024)} MB`;

/** The parts a Workspace's bar shows, in order, with the switch that includes each. */
const PARTS = [
  { key: 'conversations', tone: 'conversations', on: () => true },
  { key: 'archived', tone: 'archived', on: (include: BackupInclude) => include.archived },
  { key: 'toolOutput', tone: 'tools', on: (include: BackupInclude) => include.toolOutput },
  { key: 'archivedToolOutput', tone: 'tools', on: (include: BackupInclude) => include.toolOutput && include.archived },
  { key: 'agentRuns', tone: 'runs', on: (include: BackupInclude) => include.agentRuns },
] as const;

type Loaded = { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; contents: BackupContents };

function ExportPicker({ busy, onExport }: {
  busy: boolean;
  onExport: (selection: { workspaceIds: string[]; include: BackupInclude }, estimate: number) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [include, setInclude] = useState<BackupInclude>({ ...DEFAULT_BACKUP_INCLUDE });
  useEffect(() => {
    const controller = new AbortController();
    setLoaded({ state: 'loading' });
    fetchBackupContents(controller.signal).then(contents => setLoaded({ state: 'ready', contents }),
      error => { if (!controller.signal.aborted) setLoaded({ state: 'failed', message: error instanceof Error ? error.message : 'Couldn’t measure the data.' }); });
    return () => controller.abort();
  }, [attempt]);

  const contents = loaded.state === 'ready' ? loaded.contents : null;
  const workspaces = useMemo(() => contents?.workspaces ?? [], [contents]);
  const chosen = workspaces.filter(workspace => !unchecked.has(workspace.id));
  const sizes = useMemo(() => new Map(workspaces.map(workspace => [workspace.id, selectedBackupBytes(workspace.bytes, include)])), [workspaces, include]);
  const widest = Math.max(1, ...sizes.values());
  const raw = chosen.reduce((sum, workspace) => sum + (sizes.get(workspace.id) ?? 0), 0);
  const estimate = raw * (contents?.gzipRatio ?? 1);
  const sum = (pick: (workspace: (typeof workspaces)[number]) => number) => chosen.reduce((total, workspace) => total + pick(workspace), 0);

  if (loaded.state === 'loading') return <p className="settings-backup__note" role="status">Measuring…</p>;
  if (loaded.state === 'failed') return <SettingsErrorRow message={loaded.message} onRetry={() => setAttempt(n => n + 1)} retryLabel="Measure again" />;
  if (!workspaces.length) return <p className="settings-backup__note">No workspaces to export.</p>;

  const toggle = (id: string) => setUnchecked(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const chips: Array<{ key: keyof BackupInclude | 'conversations'; label: string; value?: string; tone: string }> = [
    { key: 'conversations', label: 'Conversations', tone: 'conversations' },
    { key: 'artifacts', label: 'Artifacts', value: String(sum(workspace => workspace.artifacts)), tone: 'artifacts' },
    { key: 'archived', label: 'Archived', value: String(sum(workspace => workspace.archivedConversations)), tone: 'archived' },
    { key: 'toolOutput', label: 'Tool output', tone: 'tools',
      value: megabytes(sum(workspace => workspace.bytes.toolOutput + (include.archived ? workspace.bytes.archivedToolOutput : 0)) * (contents?.gzipRatio ?? 1)) },
    { key: 'agentRuns', label: 'Agents', value: megabytes(sum(workspace => workspace.bytes.agentRuns) * (contents?.gzipRatio ?? 1)), tone: 'runs' },
  ];
  return <div className="settings-backup__picker">
    <div className="settings-backup__head">
      <span id="backup-workspaces">Workspaces</span>
      <span>
        <button type="button" className="t-text-btn" disabled={busy || !unchecked.size} onClick={() => setUnchecked(new Set())}>All</button>
        <button type="button" className="t-text-btn" disabled={busy || !chosen.length} onClick={() => setUnchecked(new Set(workspaces.map(workspace => workspace.id)))}>None</button>
      </span>
    </div>
    <div className="settings-backup__list" role="group" aria-labelledby="backup-workspaces">
      {workspaces.map(workspace => {
        const on = !unchecked.has(workspace.id);
        return <label key={workspace.id} className="settings-backup__workspace" data-off={on ? undefined : ''}>
          <input type="checkbox" className="ui-checkbox settings-history__check" checked={on} disabled={busy} onChange={() => toggle(workspace.id)} />
          <span className="settings-backup__name">{workspace.name}</span>
          <span className="settings-backup__count">
            {workspace.conversations + (include.archived ? workspace.archivedConversations : 0)}<span className="sr-only"> conversations</span>
          </span>
          <span className="settings-backup__bar" aria-hidden="true">
            {PARTS.filter(part => part.on(include)).map(part =>
              <i key={part.key} data-tone={part.tone} style={{ width: `${(workspace.bytes[part.key] / widest) * 100}%` }} />)}
          </span>
          <span className="settings-backup__size">{megabytes((sizes.get(workspace.id) ?? 0) * (contents?.gzipRatio ?? 1))}</span>
        </label>;
      })}
    </div>
    <div className="settings-backup__head"><span id="backup-include">Include</span></div>
    <div className="settings-backup__chips" role="group" aria-labelledby="backup-include">
      {chips.map(chip => {
        const body = <><span className="settings-backup__dot" aria-hidden="true" />{chip.label}
          {chip.value !== undefined && <span className="settings-backup__chip-value">{chip.value}</span>}</>;
        // Conversations are what a backup is: always in, so a mark rather than a switch.
        if (chip.key === 'conversations') return <span key={chip.key} className="settings-backup__chip" data-tone={chip.tone} data-fixed="">{body}</span>;
        const key = chip.key;
        return <button key={key} type="button" className="settings-backup__chip" data-tone={chip.tone}
          aria-pressed={include[key]} aria-disabled={busy || undefined}
          onClick={() => { if (!busy) setInclude(previous => ({ ...previous, [key]: !previous[key] })); }}>{body}</button>;
      })}
    </div>
    <div className="settings-backup__foot">
      <div className="settings-backup__total">
        <strong>≈ {megabytes(estimate)}</strong>
        <span>{chosen.length} of {workspaces.length} workspaces</span>
      </div>
      <Button variant="primary" disabled={!chosen.length} aria-disabled={busy || undefined} busy={busy}
        onClick={() => { if (!busy) onExport({ workspaceIds: chosen.map(workspace => workspace.id), include }, estimate); }}>
        Export backup
      </Button>
    </div>
  </div>;
}

export function BackupPane() {
  const input = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const exportAbort = useRef<AbortController | null>(null);
  const lastExport = useRef<{ selection: { workspaceIds: string[]; include: BackupInclude }; estimate: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ bytes: number; estimate: number } | null>(null);
  const [pending, setPending] = useState<{ name: string; file: BackupFile; chosen: ReadonlySet<string> } | null>(null);
  const [notice, setNotice] = useState<{ error?: boolean; text: string } | null>(null);
  const [flow, setFlow] = useState<'export' | 'restore'>('export');
  const [restored, setRestored] = useState(false);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  // The preview takes over from Choose backup…; Cancel returns to it, a restore goes on to Reload Michi.
  const previewing = !!pending && !restored;
  useFocusAfterChange(previewing, (now) => now ? restoreRef.current : restored ? reloadRef.current : chooseRef.current);
  useEffect(() => () => exportAbort.current?.abort(), []);

  async function run(label: string, action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setFlow(label === EXPORTING ? 'export' : 'restore');
    setBusy(label);
    setNotice(null);
    try { await action(); }
    catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        setNotice({ error: true, text: error instanceof Error ? error.message : 'The operation failed.' });
      }
    }
    finally { locked.current = false; setBusy(null); setProgress(null); }
  }

  const exportFile = (selection: { workspaceIds: string[]; include: BackupInclude }, estimate: number) => {
    lastExport.current = { selection, estimate };
    void run(EXPORTING, async () => {
      const controller = new AbortController();
      exportAbort.current = controller;
      setProgress({ bytes: 0, estimate });
      const result = await exportBackup(selection, { signal: controller.signal, onBytes: bytes => setProgress({ bytes, estimate }) });
      downloadBackup(result);
      setNotice({ text: `Exported ${megabytes(result.blob.size)}.` });
    });
  };
  const retryExport = () => { if (lastExport.current) exportFile(lastExport.current.selection, lastExport.current.estimate); };
  const choose = () => input.current?.click();
  const feedback = notice?.error
    ? <SettingsErrorRow message={notice.text} onRetry={flow === 'export' ? retryExport : choose}
        retryLabel={flow === 'export' ? 'Export again' : 'Choose another file'} />
    : (busy || notice) && !progress && <p role="status">{busy || notice?.text}</p>;
  const toggleRestore = (id: string) => setPending(previous => {
    if (!previous) return previous;
    const chosen = new Set(previous.chosen);
    if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
    return { ...previous, chosen };
  });
  return <><ProfileTransferSection /><SettingsSection title="Backup & restore" className="settings-backup">
    <SettingsRow label="Export"
      tip="Pages, databases, attachment files, scheduled jobs, credentials, local settings and connected remote machines are excluded.">
      <ExportPicker busy={!!busy} onExport={exportFile} />
      {progress && <div className="settings-backup__progress">
        <div className="settings-backup__progress-line">
          <span><span role="status">{EXPORTING}</span> {megabytes(progress.bytes)}</span>
          <Button size="sm" variant="ghost" onClick={() => exportAbort.current?.abort()}>Cancel export</Button>
        </div>
        <div className="settings-backup__meter" aria-hidden="true">
          <i style={{ width: `${Math.min(95, (progress.bytes / Math.max(1, progress.estimate)) * 100)}%` }} />
        </div>
      </div>}
      {flow === 'export' && feedback}
    </SettingsRow>
    <SettingsRow label="Restore"
      control={restored ? <Button ref={reloadRef} onClick={() => window.location.reload()}>Reload Michi</Button>
        : <Button ref={chooseRef} disabled={!!busy} onClick={choose}>Choose backup…</Button>}>
      <input ref={input} type="file" accept=".json,.gz,.jsonl,application/json,application/gzip" aria-label="Backup file" hidden
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          void run('Reading backup…', async () => {
            setPending(null);
            const read = await readBackupFile(file);
            setPending({ name: file.name, file: read, chosen: new Set(read.workspaces.map(workspace => workspace.id)) });
          });
        }} />
    <SettingsEditor>{pending && !restored && <div className="settings-backup__preview">
      <div className="settings-backup__head">
        <strong>{pending.name}</strong>
        {typeof pending.file.exportedAt === 'number' && Number.isFinite(new Date(pending.file.exportedAt).getTime())
          && <span>{new Date(pending.file.exportedAt).toLocaleString()}</span>}
      </div>
      <div className="settings-backup__list" role="group" aria-label="Workspaces to restore">
        {pending.file.workspaces.map(workspace => <label key={workspace.id} className="settings-backup__workspace settings-backup__workspace--restore"
          data-off={pending.chosen.has(workspace.id) ? undefined : ''}>
          <input type="checkbox" className="ui-checkbox settings-history__check" checked={pending.chosen.has(workspace.id)} disabled={!!busy}
            onChange={() => toggleRestore(workspace.id)} />
          <span className="settings-backup__name">{workspace.name}</span>
          {workspace.conversations !== undefined && <span className="settings-backup__count">
            {workspace.conversations}<span className="sr-only"> conversations</span>
          </span>}
        </label>)}
      </div>
      <p className="settings-backup__note">Restored workspaces are added as new copies.</p>
      <div className="settings-backup__actions">
        <Button ref={restoreRef} variant="primary" busy={busy === RESTORING} disabled={!pending.chosen.size}
          aria-disabled={!!busy || undefined} onClick={() => void run(RESTORING, async () => {
            const chosen = pending.file.workspaces.filter(workspace => pending.chosen.has(workspace.id)).map(workspace => workspace.id);
            const result = await restoreBackup(pending.file, chosen);
            setRestored(true);
            setPending(null);
            setNotice({ text: `Restored ${plural(result.workspaceCount, 'workspace')}. Reload when you are ready to open them.` });
          })}>Restore backup</Button>
        <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={() => { if (!busy) setPending(null); }}>Cancel</Button>
      </div>
    </div>}</SettingsEditor>
      {flow === 'restore' && feedback}
    </SettingsRow>
  </SettingsSection></>;
}
