import { SPINNER_DELAY_MS } from '../../../../motion/tokens';
import { useElapsed } from '../../../ui/Loading';
import { ChoiceRows, SettingsEditor, SettingsStatusLabel, SettingsWait, useChoiceEntrance } from './SettingsMotion';
import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { ChevronRightIcon, EditIcon, MonitorIcon, MoreIcon, RetryIcon, ServerIcon, TrashIcon } from '../../icons';
import {
  deleteBackendConnection,
  listBackendConnections,
  saveBackendConnection,
  setBackendConnectionSettingsSync,
  testBackendConnection,
} from '../../../../services/api';
import {
  LOCAL_BACKEND_CONNECTION,
  setKnownBackendConnections,
  type BackendConnectionSummary,
} from '../../../../config/backendConnections';
import { redactRemoteLog } from 'michi-shared';
import { backendEntityId } from '../../../../config/backendIdentity';
import type { Project } from '../../../../state/chatTypes';
import { useCompanionName } from '../../../../state/companion/companionName';
import { useBackgroundService } from '../../scheduled/useBackgroundService';
import { Button, Switch } from '../../../ui/controls';
import { ActionMenu, type ActionMenuEntry } from '../../../ui/ActionMenu';
import { MenuPresence } from '../../../ContextMenu';
import '../../../RemoteConnection.css';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { RemoteDesktopConnect } from '../../../RemoteDesktopConnect';
import { RemoteUpdateNotice } from '../../../RemoteUpdateNotice';
import { useRemoteWorkspaces, type RemoteWorkspacesState } from './useRemoteWorkspaces';
import { KeepRunningRow, keepRunningShown, stopsOnQuit } from './KeepRunningRow';
import { MobileAccessPanel } from './MobileAccessPanel';
import { describeConnectionProblem, plainConnectionLog } from './connectionProblem';
import { SettingsFormFooter, SettingsSection } from './SettingsSection';
import { useSettingsPhone } from './settingsPhone';
import { useFocusAfterChange } from './useFocusAfterChange';
import { CrossMachineSettings } from './CrossMachineSettings';

type ConnectionDraft = {
  id?: string;
  name: string;
  transport: 'direct' | 'ssh';
  apiUrl: string;
  sshHost: string;
  sshUser: string;
  sshPort: string;
  remotePort: string;
  token: string;
};

const EMPTY_DRAFT: ConnectionDraft = {
  name: '',
  transport: 'ssh',
  apiUrl: '',
  sshHost: '',
  sshUser: '',
  sshPort: '',
  remotePort: '3000',
  token: '',
};

function draftInput(draft: ConnectionDraft) {
  const common = {
    id: draft.id,
    name: draft.name,
    transport: draft.transport,
    token: draft.token,
  } as const;
  if (draft.transport === 'direct') {
    return { ...common, transport: 'direct' as const, apiUrl: draft.apiUrl };
  }
  return {
    ...common,
    transport: 'ssh' as const,
    sshHost: draft.sshHost,
    sshUser: draft.sshUser,
    sshPort: draft.sshPort.trim() ? Number(draft.sshPort) : null,
    remotePort: draft.remotePort.trim() ? Number(draft.remotePort) : null,
  };
}

/** A connection as saved: when any of this changes, its row and the list it last answered start over. */
const connectionRevision = (connection: BackendConnectionSummary) => JSON.stringify([connection.id, connection.updatedAt, connection.transport,
  connection.apiUrl, connection.sshHost, connection.sshUser, connection.sshPort, connection.remotePort, connection.hasToken]);

/** Machines this Michi can create workspaces on, and phone access to one of them. */
export function ConnectionsPane({ projects, onOpenWorkspace }: { projects: Project[]; onOpenWorkspace?: (projectId: string) => void }) {
  // Keep Michi running after you quit belongs to Local: the desktop app's, so a phone leaves it out.
  const phone = useSettingsPhone();
  const name = useCompanionName();
  const service = useBackgroundService();
  const keepRunning = !phone && keepRunningShown(service);
  const [connections, setConnections] = useState<BackendConnectionSummary[]>([]);
  const choice = useChoiceEntrance();
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  /** The draft's request in flight: its check, or its check and save. */
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [quickConnect, setQuickConnect] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const connectRef = useRef<HTMLButtonElement>(null);
  const manualRef = useRef<HTMLButtonElement>(null);
  const quickRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // A form opens on its first field; closing one, by Cancel or a save, puts focus on the button that opens it.
  const panel = quickConnect ? 'quick' : draft ? 'draft' : null;
  useFocusAfterChange(panel, (now, before) => {
    if (now === 'quick') return quickRef.current?.querySelector('input');
    if (now === 'draft') {
      nameRef.current?.closest('section')?.scrollIntoView?.({ block: 'nearest' });
      return nameRef.current;
    }
    return before === 'quick' ? connectRef.current : manualRef.current;
  });

  const refresh = async () => {
    const remote = await listBackendConnections();
    setKnownBackendConnections(remote);
    setConnections(remote);
  };

  useEffect(() => {
    void refresh().catch((err) => setMessage({ kind: 'error', text: (err as Error).message }));
  }, []);

  const runTest = async () => {
    if (!draft || busy) return;
    setBusy('test');
    setMessage(null);
    try {
      const result = await testBackendConnection(draftInput(draft));
      setMessage(result.ok
        ? { kind: 'ok', text: `Connected to Michi backend${result.serverId ? ` · ${result.serverId}` : ''}` }
        : { kind: 'error', text: result.error || 'Connection failed' });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy('save');
    setMessage(null);
    try {
      const input = draftInput(draft);
      const probe = await testBackendConnection(input);
      if (!probe.ok) {
        setMessage({ kind: 'error', text: probe.error || 'Connection failed' });
        return;
      }
      await saveBackendConnection(input);
      await refresh();
      setDraft(null);
      setMessage({ kind: 'ok', text: 'Connection saved. Its workspaces will appear automatically.' });
      window.dispatchEvent(new CustomEvent('michi:backend-connections-changed'));
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (connection: BackendConnectionSummary, inUse: number) => {
    // The fresh remote count includes Trash, which still needs its connection for restoration.
    if (inUse > 0) {
      setMessage({ kind: 'error', text: `${inUse} workspace${inUse === 1 ? '' : 's'} still use this connection.` });
      return;
    }
    if (!(await confirmDialog({
      title: `Remove “${connection.name}”?`,
      message: 'The remote server and its data will not be changed.',
      confirmLabel: 'Remove',
    }))) return;
    try {
      await deleteBackendConnection(connection.id);
      await refresh();
      if (draft?.id === connection.id) setDraft(null);
      window.dispatchEvent(new CustomEvent('michi:backend-connections-changed'));
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    }
  };

  const notice = message && <div role={message.kind === 'error' ? 'alert' : 'status'}
        className="remote-connection-notice" data-tone={message.kind === 'ok' ? 'success' : 'error'}>
        {message.text}
      </div>;
  const form = draft && <section className="remote-connection-panel" aria-label={draft.id ? 'Edit connection' : 'Manual connection'}>
        <div className="remote-connection-panel__heading">
          <h2>{draft.id ? 'Edit connection' : 'Manual connection'}</h2>
        </div>
        <div className="remote-connection-form">
          {!draft.id && <p className="remote-connection-form__hint">
            For a machine already running Michi.
          </p>}
          <Field label="Name">
            <input ref={nameRef} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="build-server" />
          </Field>
          <Field label="Connection type">
            <select aria-label="Connection transport" value={draft.transport}
              onChange={e => { choice.mark(); setDraft({ ...draft, transport: e.target.value as 'direct' | 'ssh' }); }}>
              <option value="ssh">SSH tunnel</option>
              <option value="direct">Direct URL</option>
            </select>
          </Field>
          <ChoiceRows pointer={choice.pointer} identity={draft.transport}>{draft.transport === 'direct' ? (
            <Field label="Server URL">
              <input value={draft.apiUrl} onChange={e => setDraft({ ...draft, apiUrl: e.target.value })} placeholder="https://michi.example.com:3000" />
            </Field>
          ) : <div className="remote-connection-form">
            <Field label="SSH host">
              <input aria-label="SSH host" value={draft.sshHost}
                onChange={e => setDraft({ ...draft, sshHost: e.target.value })} placeholder="SSH alias or hostname" />
            </Field>
            <Field label="SSH user">
              <input aria-label="SSH user" value={draft.sshUser}
                onChange={e => setDraft({ ...draft, sshUser: e.target.value })} placeholder="From SSH config" />
            </Field>
            <div className="remote-connection-form__pair">
              <Field label="SSH port">
                <input aria-label="SSH port" inputMode="numeric" value={draft.sshPort}
                  onChange={e => setDraft({ ...draft, sshPort: e.target.value })} placeholder="22 (optional)" />
              </Field>
              <Field label="Michi port">
                <input aria-label="Remote Michi port" inputMode="numeric" value={draft.remotePort}
                  onChange={e => setDraft({ ...draft, remotePort: e.target.value })} placeholder="3000" />
              </Field>
            </div>
            <p className="remote-connection-form__hint">
              Uses your SSH config. Complete your first SSH sign-in in Terminal before connecting here.
            </p>
          </div>}</ChoiceRows>
          <Field label="Access token">
            <input type="password" autoComplete="off" value={draft.token}
              onChange={e => setDraft({ ...draft, token: e.target.value })}
              placeholder={draft.id ? 'Leave blank to keep saved token' : 'MICHI_REMOTE_TOKEN'} />
          </Field>
          <p className="remote-connection-form__hint">
            {draft.id ? 'Leave blank to keep the saved token.' : 'Use the token from your remote Michi server.'} Saved securely on this computer.
          </p>
          {notice}
          <SettingsFormFooter>
            <Button busy={busy === 'test'} busyLabel="Checking…" aria-disabled={busy === 'save' || undefined}
              onClick={() => { void runTest(); }}>Test connection</Button>
            <Button variant="primary" busy={busy === 'save'} busyLabel="Saving…" aria-disabled={busy === 'test' || undefined}
              onClick={() => { void save(); }}>Save</Button>
            <Button variant="ghost" aria-disabled={!!busy || undefined} onClick={() => { if (!busy) setDraft(null); }}>Cancel</Button>
          </SettingsFormFooter>
        </div>
      </section>;

  return (<>
    <SettingsSection className="remote-connections" title="Connected machines"
      intro="Choose a machine when creating a workspace.">
      <ul className="remote-connections__list" aria-label="Machines">
        <ConnectionRow connection={LOCAL_BACKEND_CONNECTION} local>
          {keepRunning && <KeepRunningRow service={service} name={name} />}
        </ConnectionRow>
        {connections.map(connection => (
          <RemoteConnectionRow
            key={connectionRevision(connection)}
            connection={connection}
            // Local hydration determines only whether navigation is safe, never remote membership.
            canOpenWorkspace={id => projects.some(project => project.id === backendEntityId(connection.id, id)
              && project.backendConnectionId === connection.id && !project.deletedAt && !project.archivedAt)}
            onOpenWorkspace={onOpenWorkspace
              ? id => onOpenWorkspace(backendEntityId(connection.id, id))
              : undefined}
            onEdit={() => {
              setQuickConnect(false);
              setDraft({
                id: connection.id, name: connection.name, transport: connection.transport,
                apiUrl: connection.apiUrl ?? '', sshHost: connection.sshHost ?? '',
                sshUser: connection.sshUser ?? '',
                sshPort: connection.sshPort ? String(connection.sshPort) : '',
                remotePort: String(connection.remotePort ?? 3000), token: '',
              });
              setMessage(null);
            }}
            onRemove={count => remove(connection, count)}
            onSyncChanged={next => {
              setConnections(list => list.map(candidate => candidate.id === next.id ? { ...candidate, syncSettings: next.syncSettings } : candidate));
              // Known connections too: Your instructions leaves a synced machine to the sync.
              void refresh().catch(() => {});
            }}>
            <SettingsEditor>{draft?.id === connection.id ? form : null}</SettingsEditor>
          </RemoteConnectionRow>
        ))}
      </ul>

      {!quickConnect && !draft && <>
        <div className="remote-connections__actions">
          <Button ref={connectRef} variant="primary" onClick={() => { setQuickConnect(true); setMessage(null); }}>
            Connect remote
          </Button>
          <Button ref={manualRef} onClick={() => { setDraft({ ...EMPTY_DRAFT }); setMessage(null); }}>
            Manual setup
          </Button>
        </div>
        <p className="remote-connections__hint">Connect a DevDesktop or any Linux machine over SSH.</p>
      </>}

      <SettingsEditor>{quickConnect && <section ref={quickRef} className="remote-connection-panel" aria-label="Connect remote">
        <div className="remote-connection-panel__heading">
          <h2>Connect remote</h2>
        </div>
        <RemoteDesktopConnect onConnected={() => {
          void refresh().catch(err => setMessage({ kind: 'error', text: (err as Error).message }));
          window.dispatchEvent(new CustomEvent('michi:backend-connections-changed'));
        }} />
        <Button variant="ghost" onClick={() => setQuickConnect(false)}>Cancel</Button>
      </section>}</SettingsEditor>

      <SettingsEditor>{!draft?.id && form}</SettingsEditor>

      {!draft && notice}
    </SettingsSection>

    <CrossMachineSettings />
    <MobileAccessPanel connections={connections} localStopsOnQuit={!phone && stopsOnQuit(service)} />
  </>);
}

interface ConnectionRowProps {
  connection: BackendConnectionSummary;
  children?: React.ReactNode;
  local?: boolean;
  workspaceState?: RemoteWorkspacesState;
  canOpenWorkspace?: (id: string) => boolean;
  onOpenWorkspace?: (projectId: string) => void;
  onRefresh?: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
  onSyncChanged?: (connection: BackendConnectionSummary) => void;
}

function RemoteConnectionRow({ onRemove, ...props }: Omit<ConnectionRowProps, 'local' | 'workspaceState' | 'onRefresh' | 'onRemove'> & {
  onRemove: (workspaceCount: number) => Promise<void>;
}) {
  const { state, refresh } = useRemoteWorkspaces(props.connection.id, connectionRevision(props.connection));
  return <ConnectionRow {...props} workspaceState={state} onRefresh={() => { void refresh(); }} onRemove={() => {
    // Recheck on removal too: membership may have changed since the pane opened.
    void refresh().then(workspaces => { if (workspaces) return onRemove(workspaces.length); });
  }} />;
}

/** A machine's status at the right of its row, by tunnel state. */
const TUNNEL_STATUS = { connected: 'Connected', connecting: 'Connecting', error: 'Offline', disconnected: 'Connects when needed' } as const;

/**
 * One machine as a compact row: its icon, name and "SSH · host · N
 * workspaces" on the left, its status and a ⋯ menu (Refresh workspaces,
 * Edit, Remove) on the right. The workspace count opens the machine's
 * workspaces under the row. A machine Michi cannot reach shows the problem,
 * with Retry and Edit, in its row.
 */
function ConnectionRow({
  connection,
  children,
  local = false,
  workspaceState,
  canOpenWorkspace,
  onOpenWorkspace,
  onRefresh,
  onEdit,
  onRemove,
  onSyncChanged,
}: ConnectionRowProps) {
  const listId = useId();
  const [listOpen, setListOpen] = useState(false);
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const workspaces = workspaceState?.status === 'ready' ? workspaceState.workspaces.filter(workspace => !workspace.deletedAt) : [];
  const loading = workspaceState?.status === 'loading';
  const reading = loading || (workspaceState?.status === 'ready' && !!workspaceState.refreshing);
  const ssh = !local && connection.transport === 'ssh';
  const address = local ? 'Workspaces on this computer'
    : ssh
      ? `SSH · ${connection.sshUser ? `${connection.sshUser}@` : ''}${connection.sshHost}${connection.sshPort ? `:${connection.sshPort}` : ''}`
      : connection.apiUrl;
  const tunnelState = workspaceState?.status === 'ready' ? 'connected'
    : workspaceState?.status === 'loading' ? 'connecting'
      : workspaceState?.status === 'error' ? 'error' : connection.tunnelStatus ?? 'disconnected';
  const refreshing = useElapsed(reading && !loading ? SPINNER_DELAY_MS : null, connection.id);
  const statusKind = local ? 'local' : refreshing ? 'refreshing' : connection.transport === 'direct' ? 'direct' : tunnelState;
  const status = refreshing ? 'Reading workspaces…' : local ? 'Built-in' : connection.transport === 'direct' ? 'Direct URL' : TUNNEL_STATUS[tunnelState];
  // An unreachable machine says so, with Retry and Edit beside it; its workspaces wait for the retry.
  const failure = !local && workspaceState?.status === 'error' ? workspaceState.message : null;
  const tunnelLog = connection.tunnelError ? redactRemoteLog(connection.tunnelError) : '';
  const failureLog = failure === null ? '' : tunnelLog && !failure.includes(tunnelLog.trim()) ? `${failure}\n\n${tunnelLog}` : failure;
  const count = `${workspaces.length} ${workspaces.length === 1 ? 'workspace' : 'workspaces'}`;
  // Retry and Edit sit with the problem while a machine is unreachable, so its menu does not repeat them.
  const actions: ActionMenuEntry[] = local ? [] : [
    ...(onRefresh && failure === null ? [{ id: 'refresh', label: 'Refresh workspaces', icon: <RetryIcon aria-hidden="true" />, disabled: reading, onSelect: onRefresh }] : []),
    ...(onEdit && failure === null ? [{ id: 'edit', label: 'Edit', icon: <EditIcon aria-hidden="true" />, onSelect: onEdit }] : []),
    ...(onRemove ? [{ id: 'remove', label: 'Remove', icon: <TrashIcon aria-hidden="true" />, danger: true, disabled: reading, dividerBefore: failure === null, onSelect: onRemove }] : []),
  ];
  return (
    <li className="remote-machine" aria-label={connection.name}>
      {local ? <MonitorIcon className="remote-machine__icon" size="lg" aria-hidden="true" />
        : <ServerIcon className="remote-machine__icon" size="lg" aria-hidden="true" />}
      <span className="remote-machine__name">{connection.name}</span>
      <span className="remote-machine__sub">
        <span className="remote-machine__address" title={address}>{address}</span>
        {!local && failure === null && (loading
          ? <SettingsWait busy label="Reading workspaces…" />
          : workspaceState?.status === 'ready' && <button type="button" className="remote-machine__count" aria-expanded={listOpen} aria-controls={listId}
            onClick={() => setListOpen(open => !open)}>{count}<ChevronRightIcon size="sm" aria-hidden="true" /></button>)}
      </span>
      <span className="remote-machine__status" aria-busy={reading || undefined} data-state={ssh ? tunnelState : undefined}>
        {ssh && <span className="remote-machine__dot" aria-hidden="true" />}
        <SettingsStatusLabel kind={statusKind}>{status}</SettingsStatusLabel>
      </span>
      {actions.length > 0
        ? <button type="button" className="remote-machine__more" aria-label={`More actions for ${connection.name}`} aria-haspopup="menu"
          aria-expanded={!!menu} onClick={event => setMenu(menu ? null : event.currentTarget)}>
          <MoreIcon aria-hidden="true" />
        </button>
        : <span className="remote-machine__more" aria-hidden="true" />}
      <MenuPresence>{menu && <ActionMenu key="actions" anchor={menu} liftTarget={menu.closest<HTMLElement>('.remote-machine')}
        onClose={() => setMenu(null)} label={`${connection.name} actions`} items={actions} />}</MenuPresence>
      {!local && <RemoteUpdateNotice connectionId={connection.id} name={connection.name} onUpdated={onRefresh} unreachable={failure !== null} />}
      {failure !== null && <ConnectionProblemNotice name={connection.name} log={failureLog} onRetry={onRefresh} onEdit={onEdit} />}
      {/* Hidden rather than removed while unreachable, so an open list is open again after a retry. */}
      {!local && <div id={listId} className="remote-machine__workspaces" aria-busy={reading} hidden={failure !== null || !listOpen}>
        {loading && <SettingsWait busy label="Connecting to this machine and reading its current workspaces…" />}
        {workspaceState?.status === 'ready' && (workspaces.length === 0 ? <p>No workspaces on this machine.</p> : <ul aria-label={`Workspaces on ${connection.name}`}>
          {workspaces.map(workspace => <li key={workspace.id} className="remote-machine__workspace">
            <div className="remote-machine__workspace-heading">
              {onOpenWorkspace && !workspace.archivedAt && canOpenWorkspace?.(workspace.id)
                ? <Button variant="ghost" size="sm" className="remote-machine__workspace-link" onClick={() => onOpenWorkspace(workspace.id)}>{workspace.name}</Button>
                : <span className="remote-machine__workspace-name">{workspace.name}</span>}
              {!!workspace.archivedAt && <span className="remote-machine__workspace-archived">Archived</span>}
            </div>
            <span className="remote-machine__workspace-path" title={workspace.cwd ?? undefined}>{workspace.cwd || 'No folder'}</span>
          </li>)}
        </ul>)}
      </div>}
      {!local && onSyncChanged && <SyncSettingsControl connection={connection} onChanged={onSyncChanged} />}
      {children}
    </li>
  );
}

/** How long a failure to turn Sync settings on or off stays on the row. */
const SYNC_ERROR_MS = 8_000;

/**
 * A machine's Sync settings switch. Turning it on asks once whose settings
 * both machines keep; the switch moves when the backend has synced them
 * (ST-33), and a failure shows on the row for a moment.
 */
function SyncSettingsControl({ connection, onChanged }: { connection: BackendConnectionSummary; onChanged: (connection: BackendConnectionSummary) => void }) {
  const on = connection.syncSettings === true;
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<'this' | 'remote' | 'off' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const firstChoiceRef = useRef<HTMLButtonElement>(null);
  // The choice opens on its first option; closing it puts focus back on the switch.
  useEffect(() => { if (choosing) firstChoiceRef.current?.focus(); }, [choosing]);
  useFocusAfterChange(choosing, now => now ? null : lineRef.current?.querySelector<HTMLElement>('[role="switch"]'));
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), SYNC_ERROR_MS);
    return () => clearTimeout(timer);
  }, [error]);

  const change = async (next: { enabled: true; source: 'this' | 'remote' } | { enabled: false }) => {
    if (busy) return;
    setBusy(next.enabled ? next.source : 'off');
    setError(null);
    try {
      onChanged(await setBackendConnectionSettingsSync(connection.id, next));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      setChoosing(false);
    }
  };

  return <div ref={lineRef} className="remote-machine__sync">
    <div className="remote-machine__sync-line">
      {/* The switch carries the same name. */}
      <span aria-hidden="true">Sync settings</span>
      <Switch aria-label="Sync settings" on={on} busy={busy !== null}
        onChange={value => { if (!value) void change({ enabled: false }); else { setError(null); setChoosing(true); } }} />
    </div>
    <SettingsEditor>{choosing && <div className="remote-machine__sync-choice" role="group" aria-label={`Settings to keep for ${connection.name}`}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); setChoosing(false); } }}>
      <Button ref={firstChoiceRef} size="sm" busy={busy === 'this'} busyLabel="Syncing…" aria-disabled={busy === 'remote' || undefined}
        onClick={() => { void change({ enabled: true, source: 'this' }); }}>Use this machine’s settings</Button>
      <Button size="sm" busy={busy === 'remote'} busyLabel="Syncing…" aria-disabled={busy === 'this' || undefined}
        onClick={() => { void change({ enabled: true, source: 'remote' }); }}>Use {connection.name}’s settings</Button>
      <Button size="sm" variant="ghost" aria-disabled={!!busy || undefined} onClick={() => { if (!busy) setChoosing(false); }}>Cancel</Button>
    </div>}</SettingsEditor>
    {error && <p role="alert" className="remote-machine__sync-error">{error}</p>}
  </div>;
}

/** A machine Michi cannot reach: what is wrong in one sentence, why when the log shows it, then the log itself. */
function ConnectionProblemNotice({ name, log, onRetry, onEdit }: { name: string; log: string; onRetry?: () => void; onEdit?: () => void }) {
  const { title, cause } = describeConnectionProblem(name, log);
  const plain = plainConnectionLog(log);
  return (
    <div className="remote-problem">
      <div className="remote-problem__text" role="alert">
        <p className="remote-problem__title">{title}</p>
        {cause && <p className="remote-problem__cause">{cause}</p>}
      </div>
      {(onRetry || onEdit) && <div className="remote-problem__actions">
        {onRetry && <Button variant="primary" size="sm" onClick={onRetry}>Retry</Button>}
        {onEdit && <Button size="sm" onClick={onEdit}>Edit</Button>}
      </div>}
      {plain && <details className="remote-problem__log">
        <summary>Show log</summary>
        <pre>{plain}</pre>
      </details>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactElement<{ className?: string }> }) {
  return <label className="remote-connection-form__field">
    <span>{label}</span>
    {cloneElement(children, { className: children.type === 'select' ? 'ui-select' : 'ui-input' })}
  </label>;
}
