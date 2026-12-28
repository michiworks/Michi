import { SettingsNote } from './SettingsMotion';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { ChatIcon, ClockIcon, CloseIcon, DocIcon, FolderIcon, SearchIcon, TrashIcon, UndoIcon } from '../../icons';
import { toast } from 'sonner';
import { useChatStore, useChatNodesSnapshot } from '../../../../state/chatStore';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';
import { purgePage, restorePage } from '../../../../services/api/pages';
import { notifyPageChanged } from '../../../../state/pages/pageEvents';
import { usePrefs } from '../../../../state/prefs';
import type { PageId } from '../../../../state/commands';
import { withoutSystemWorkspaces } from '../../../../state/assistant/systemWorkspace';
import { plural } from 'michi-shared';
import { threadDisplayTitle } from '../../../../state/displayTitle';
import { nodeMessageCount } from '../../../../state/nodeMessageCount';
import { workspaceAccent } from '../../workspaceAccent';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button } from '../../../ui/controls';
import { TrashIconButton, TrashMenu } from '../TrashControls';
import { menuOpenKey } from '../../../ContextMenu';
import {
  buildPageTrashEntries, buildTrashSections, entryDeletedAt, entryKey, entryRemainingDays, entryTitle, groupByBucket, groupsPastRetention,
  isExpiringSoon, relativeDeletion, type TrashEntry,
} from '../trashModel';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useSettingsPhone } from './settingsPhone';
import { useNow } from '../../../../hooks/useNow';
import {
  ConversationPreview, findRowButton, HistoryContents, HistoryDetail, HistoryEmpty, HistoryFilter, HistoryGroup, HistoryLoading, HistoryRow, HistorySearch,
  HistoryToolbar, SelectionBar, usePageTrash,
} from './HistoryList';
import { useFocusAfterChange } from './useFocusAfterChange';
import { useStructureComplete } from '../../../../state/structureCompleteness';

type Filter = 'all' | TrashEntry['kind'] | 'expiring';
const KIND_LABEL: Record<TrashEntry['kind'], string> = { thread: 'Thread', page: 'Page', workspace: 'Workspace' };
const KIND_ICON = { thread: ChatIcon, page: DocIcon, workspace: FolderIcon } as const;
const RETENTION_DAYS = [7, 14, 30, 60, 90];

const identityOf = (entry: Extract<TrashEntry, { kind: 'page' }>) =>
  ({ backendConnectionId: entry.project.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID, workspaceId: entry.project.id, pageId: entry.page.root.id });
const wsStyle = (id: string) => ({ '--ws-accent': workspaceAccent(id) }) as React.CSSProperties;
const fullDate = (ts: number) => ts ? new Date(ts).toLocaleString() : 'Unknown date';
const shortDate = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * Settings › Trash: deleted threads, pages and workspaces, newest first in
 * time groups, with how long Trash keeps threads and a way to empty it.
 * Opening an item shows it read-only as a level of the page.
 */
type TrashProps = { onNav?: (page: PageId) => void };
export function TrashPane({ pages, ...props }: TrashProps & { pages?: ReturnType<typeof usePageTrash> }) {
  return pages ? <TrashContents {...props} pages={pages} /> : <StandaloneTrash {...props} />;
}

function StandaloneTrash(props: TrashProps) {
  const { projects } = useChatStore();
  const workspaces = useMemo(() => withoutSystemWorkspaces(projects), [projects]);
  const pages = usePageTrash(workspaces);
  return <TrashContents {...props} pages={pages} />;
}

function TrashContents({ onNav, pages }: TrashProps & { pages: ReturnType<typeof usePageTrash> }) {
  const { projects, hydrated, restoreDeletion, purgeDeletionAsync, emptyTrashAsync, revealNode, restoreProject, purgeProject, selectProject } = useChatStore();
  const structureComplete = useStructureComplete();
  const nodes = useChatNodesSnapshot();
  const { prefs, setPref } = usePrefs();
  const ttl = prefs.trashTTLDays;
  const phone = useSettingsPhone();
  const now = useNow(60_000);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [oldestFirst, setOldestFirst] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [phoneSelecting, setPhoneSelecting] = useState(false);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLButtonElement } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pageTrash, setPageTrash } = pages;
  const operation = useRef(false);
  const mounted = useRef(true);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusFrame = useRef<number | undefined>(undefined);
  const ttlId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (focusFrame.current) cancelAnimationFrame(focusFrame.current); };
  }, []);
  // The assistant's system workspace keeps its own history out of Trash.
  const workspaces = useMemo(() => withoutSystemWorkspaces(projects), [projects]);
  const sections = useMemo(() => buildTrashSections(workspaces, nodes), [workspaces, nodes]);
  const pageEntries = useMemo(() => buildPageTrashEntries(workspaces, pageTrash), [workspaces, pageTrash]);
  // A deleted workspace is one item; its own deleted threads open from its detail.
  const listed = useMemo<TrashEntry[]>(() => [
    ...sections.flatMap((section): TrashEntry[] => section.project.deletedAt
      ? [{ kind: 'workspace', ...section }]
      : section.groups.map(group => ({ kind: 'thread', project: section.project, group }))),
    ...pageEntries,
  ], [sections, pageEntries]);
  const lookup = useMemo(() => new Map<string, TrashEntry>([
    ...listed.map(entry => [entryKey(entry), entry] as const),
    ...sections.filter(section => section.project.deletedAt).flatMap(section => section.groups.map(group => {
      const entry: TrashEntry = { kind: 'thread', project: section.project, group };
      return [entryKey(entry), entry] as const;
    })),
  ]), [listed, sections]);
  const total = listed.length;
  const expiring = listed.filter(entry => isExpiringSoon(entry, ttl, now));
  const needle = query.trim().toLocaleLowerCase();
  const visible = listed
    .filter(entry => filter === 'all' || (filter === 'expiring' ? isExpiringSoon(entry, ttl, now) : entry.kind === filter))
    .filter(entry => !needle || [entryTitle(entry), entry.project.name, entry.project.cwd ?? ''].some(text => text.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => (oldestFirst ? 1 : -1) * (entryDeletedAt(a) - entryDeletedAt(b)));
  const detail = detailKey ? lookup.get(detailKey) : undefined;
  const menuEntry = menu ? lookup.get(menu.key) : undefined;
  const shownSelected = visible.filter(entry => selected.has(entryKey(entry)));
  const selecting = phone ? phoneSelecting : shownSelected.length > 0;
  // Select gives way to the selection bar, and its Cancel or Escape to Select or the search.
  const cancelRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLButtonElement>(null);
  useFocusAfterChange(selecting, (now) => now ? cancelRef.current : phone ? selectRef.current : search.current);

  // An item restored or deleted elsewhere leaves the detail and the selection.
  useEffect(() => { if (detailKey && !lookup.has(detailKey)) setDetailKey(null); }, [detailKey, lookup]);
  useEffect(() => {
    setSelected(current => {
      const next = new Set([...current].filter(key => lookup.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [lookup]);

  /** After rows go away, focus the row that took their place, then the search. */
  const focusNearby = (keys: readonly string[]) => {
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-history-open]') ?? []);
    const index = Math.max(0, buttons.findIndex(button => keys.includes(button.dataset.historyOpen ?? '')));
    const candidates = [...buttons.slice(index), ...buttons.slice(0, index).reverse()].map(button => button.dataset.historyOpen).filter(key => !keys.includes(key ?? ''));
    return () => {
      focusFrame.current = requestAnimationFrame(() => {
        if (!mounted.current) return;
        const current = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-history-open]') ?? []);
        const next = candidates.map(key => current.find(button => button.dataset.historyOpen === key)).find(Boolean);
        (next ?? search.current)?.focus({ preventScroll: true });
      });
    };
  };
  const closeDetail = useCallback(() => {
    const key = detailKey;
    setDetailKey(null);
    focusFrame.current = requestAnimationFrame(() => {
      findRowButton(root.current, key)?.focus({ preventScroll: true });
    });
  }, [detailKey]);
  const openDetail = (entry: TrashEntry) => { setMenu(null); setDetailKey(entryKey(entry)); };
  const toggle = (key: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const clearSelection = () => { setSelected(new Set()); setPhoneSelecting(false); };

  /** Put a thread or workspace back, at once; a thread in a deleted workspace brings the workspace back too. */
  const restoreOne = (entry: Exclude<TrashEntry, { kind: 'page' }>): string | null => {
    if (entry.project.deletedAt) restoreProject(entry.project.id);
    return entry.kind === 'thread' ? restoreDeletion(entry.group.id) : null;
  };
  const restorePageOne = async (entry: Extract<TrashEntry, { kind: 'page' }>) => {
    const identity = identityOf(entry);
    await restorePage(entry.page.root.id, identity);
    notifyPageChanged(identity);
    setPageTrash(current => new Map(current).set(entry.project.id, (current.get(entry.project.id) ?? []).filter(item => item.deletionGroupId !== entry.page.deletionGroupId)));
  };
  /**
   * Put items back. A page waits for its backend, one request after another,
   * under the pane's busy state; threads and workspaces come back at once.
   * Says what came back; a page that did not stays listed and selected, under the error.
   */
  const restore = async (entries: readonly TrashEntry[]) => {
    if (operation.current || !entries.length) return;
    const trigger = document.activeElement as HTMLElement | null;
    const refocus = detail ? null : focusNearby(entries.map(entryKey));
    setMenu(null);
    setError(null);
    const restored: Array<{ entry: TrashEntry; root: string | null }> = [];
    const failures: unknown[] = [];
    const waits = entries.some(entry => entry.kind === 'page');
    if (waits) {
      operation.current = true;
      setBusy(true);
    }
    try {
      for (const entry of entries) {
        if (entry.kind !== 'page') restored.push({ entry, root: restoreOne(entry) });
        else {
          try {
            await restorePageOne(entry);
            restored.push({ entry, root: null });
          } catch (reason) {
            failures.push(reason);
          }
        }
      }
    } finally {
      if (waits) {
        operation.current = false;
        // Commit before any queued focus runs, as purge does: a disabled button can't take focus.
        if (mounted.current) flushSync(() => setBusy(false));
      }
    }
    if (!mounted.current) return;
    const keys = restored.map(({ entry }) => entryKey(entry));
    setSelected(current => new Set([...current].filter(key => !keys.includes(key))));
    if (detail && keys.includes(entryKey(detail))) setDetailKey(null);
    if (failures.length) {
      const [reason] = failures;
      setError(`Could not restore ${entries.length === 1 ? 'this page' : plural(failures.length, 'page')}: ${reason instanceof Error ? reason.message : 'Request failed'}`);
    }
    const [only] = restored;
    if (restored.length > 1) toast.success(`${plural(restored.length, 'item')} restored`);
    else if (only?.entry.kind === 'page') toast.success('Page restored');
    else if (only) toast.success(only.entry.kind === 'thread' ? 'Thread restored' : 'Workspace restored', {
      ...(onNav ? { action: { label: 'Open', onClick: () => {
        // The restored thread is in no slot yet: reveal it in its own thread.
        if (!only.root || !revealNode(only.root, { workspaceId: only.entry.project.id })) selectProject(only.entry.project.id);
        onNav('dashboard');
      } } } : {}),
    });
    // What failed is still there: focus goes back to what asked.
    if (failures.length) focusFrame.current = requestAnimationFrame(() => {
      if (mounted.current) (trigger?.isConnected ? trigger : search.current)?.focus({ preventScroll: true });
    });
    else if (refocus) refocus();
    else focusFrame.current = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
  };
  const purgeOne = async (entry: TrashEntry) => {
    if (entry.kind === 'thread') await purgeDeletionAsync(entry.group.id);
    else if (entry.kind === 'workspace') await purgeProject(entry.project.id);
    else {
      const identity = identityOf(entry);
      await purgePage(entry.page.root.id, identity);
      notifyPageChanged(identity);
      setPageTrash(current => new Map(current).set(entry.project.id, (current.get(entry.project.id) ?? []).filter(item => item.deletionGroupId !== entry.page.deletionGroupId)));
    }
  };
  /** Delete some items, or with none, everything in Trash. Asks first; stops at the first failure. */
  const purge = async (entries?: readonly TrashEntry[]) => {
    if (operation.current) return;
    const trigger = document.activeElement as HTMLElement | null;
    let returnFocus = false;
    // Guard the confirmation as well as the request: persistence only has one pause gate.
    operation.current = true;
    setBusy(true);
    setMenu(null);
    const refocus = focusNearby(entries?.map(entryKey) ?? []);
    const [only] = entries ?? [];
    const contents = !entries
      ? `${total === 1 ? 'Its 1 item is' : `All ${total} items are`} deleted, including the contents of deleted workspaces.`
      : entries.length > 1
        ? entries.some(entry => entry.kind === 'workspace') ? 'This includes the contents of deleted workspaces.' : ''
        : only.kind === 'workspace' ? 'This workspace and all of its contents are deleted.'
          : only.kind === 'thread' ? `This thread and its ${plural(only.group.members.length, 'chat')} are deleted.`
            : only.page.pages.length > 1 ? `This page and its ${plural(only.page.pages.length - 1, 'child page')} are deleted.` : 'This page is deleted.';
    try {
      const confirmed = await confirmDialog({
        title: !entries ? 'Empty Trash?' : entries.length > 1 ? `Delete ${plural(entries.length, 'item')} permanently?` : `Delete “${entryTitle(only)}” permanently?`,
        message: `${contents} This can’t be undone.`.trim(), confirmLabel: !entries ? 'Empty Trash' : 'Delete permanently', danger: true,
      });
      if (!confirmed || !mounted.current) { returnFocus = true; return; }
      setError(null);
      if (entries) {
        for (const entry of entries) {
          await purgeOne(entry);
          if (mounted.current) setSelected(current => { const next = new Set(current); next.delete(entryKey(entry)); return next; });
        }
      } else {
        // Finish thread purges before deleting their parent workspaces.
        await emptyTrashAsync();
        for (const entry of pageEntries) {
          const identity = identityOf(entry);
          await purgePage(entry.page.root.id, identity);
          notifyPageChanged(identity);
        }
        setPageTrash(new Map());
        for (const project of workspaces.filter(project => project.deletedAt)) await purgeProject(project.id);
      }
      if (mounted.current) {
        if (detail) setDetailKey(null);
        toast.success(!entries ? 'Trash emptied' : entries.length > 1 ? `${plural(entries.length, 'item')} permanently deleted` : `${KIND_LABEL[only.kind]} permanently deleted`);
        refocus();
      }
    } catch (reason) {
      if (mounted.current) setError(`Could not ${!entries ? 'empty Trash' : entries.length > 1 ? 'delete every item' : 'delete this item'}: ${reason instanceof Error ? reason.message : 'Request failed'}`);
      returnFocus = true;
    } finally {
      operation.current = false;
      if (mounted.current) {
        // Commit before any queued focus runs: the row buttons are disabled
        // while busy, and focusing a still-disabled button silently fails.
        flushSync(() => setBusy(false));
        if (returnFocus) focusFrame.current = requestAnimationFrame(() => {
          if (mounted.current) (trigger?.isConnected ? trigger : search.current)?.focus({ preventScroll: true });
        });
      }
    }
  };
  /** Shortening retention deletes older threads at once, so that asks first. */
  const changeRetention = async (days: number) => {
    if (operation.current) return;
    const doomed = days > 0 && (ttl <= 0 || days < ttl) ? groupsPastRetention(sections, days, Date.now()) : [];
    if (doomed.length && !(await confirmDialog({
      title: `Delete ${plural(doomed.length, 'thread')} now?`,
      message: `${doomed.length === 1 ? 'One thread has' : `${doomed.length} threads have`} been in Trash longer than ${plural(days, 'day')}. ${doomed.length === 1 ? 'It is' : 'They are'} deleted permanently as soon as this changes. This can’t be undone.`,
      confirmLabel: 'Delete and change', danger: true,
    }))) return;
    setPref('trashTTLDays', days);
    if (!doomed.length) return;
    // The backend's daily pass would delete them later; confirmed, they go now.
    operation.current = true;
    if (mounted.current) { setError(null); setBusy(true); }
    try {
      for (const group of doomed) await purgeDeletionAsync(group.id);
    } catch (reason) {
      if (mounted.current) setError(`Couldn’t delete every thread: ${reason instanceof Error ? reason.message : 'Request failed'}`);
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const retentionOptions = RETENTION_DAYS.includes(ttl) || ttl <= 0 ? RETENTION_DAYS : [...RETENTION_DAYS, ttl].sort((a, b) => a - b);
  const kindCounts = (['thread', 'page', 'workspace'] as const).map(kind => ({ value: kind, label: `${KIND_LABEL[kind]}s`, count: listed.filter(entry => entry.kind === kind).length })).filter(option => option.count > 0);

  const row = (entry: TrashEntry) => {
    const key = entryKey(entry);
    const deletedAt = entryDeletedAt(entry);
    const days = entryRemainingDays(entry, ttl, now);
    const soon = days !== null && days <= 3;
    const meta: React.ReactNode[] = [];
    if (entry.kind !== 'workspace') meta.push(<span className="settings-history__ws" style={wsStyle(entry.project.id)}>{entry.project.name}</span>);
    if (entry.kind === 'thread') meta.push(plural(entry.group.members.length, 'chat'), ...(phone ? [] : [plural(entry.group.messageCount, 'message')]));
    else if (entry.kind === 'page') meta.push(plural(entry.page.pages.length, 'page'));
    else meta.push(plural(entry.project.trees.filter(tree => !nodes[tree.rootNodeId]?.deletedAt).length + entry.groups.length, 'thread'), ...(phone || !entry.project.cwd ? [] : [entry.project.cwd]));
    return <HistoryRow key={key} id={key} icon={KIND_ICON[entry.kind]} title={entryTitle(entry)} query={query} meta={meta}
      when={{ label: soon ? (days === 0 ? 'Due today' : `${plural(days, 'day')} left`) : relativeDeletion(deletedAt, now), soon,
        dateTime: deletedAt ? new Date(deletedAt).toISOString() : undefined, title: deletedAt ? `Deleted ${fullDate(deletedAt)}` : undefined }}
      selected={selected.has(key)} selecting={selecting} busy={busy} menuOpen={menu?.key === key}
      primary={{ label: 'Restore', icon: UndoIcon }}
      onOpen={() => openDetail(entry)} onToggle={() => toggle(key)} onPrimary={() => { void restore([entry]); }}
      onMenu={anchor => setMenu(current => current?.key === key ? null : { key, anchor })} />;
  };

  if (detail) return <div className="settings-history" ref={root} aria-busy={busy}>
    {error && <ErrorBar text={error} onDismiss={() => setError(null)} />}
    <TrashItem key={detailKey} entry={detail} nodes={nodes} ttl={ttl} now={now} busy={busy} onBack={closeDetail}
      onRestore={() => { void restore([detail]); }} onDelete={() => { void purge([detail]); }} onOpen={openDetail} />
  </div>;

  let list: React.ReactNode;
  // Trashed threads come with the full read after a first screen: none yet is not none.
  if (!hydrated || (!total && !structureComplete)) list = <HistoryLoading label="Loading Trash" />;
  else if (!total) list = <HistoryEmpty icon={TrashIcon} title="Trash is empty">
    Deleted threads, pages and workspaces appear here.
  </HistoryEmpty>;
  else if (!visible.length) list = <HistoryEmpty icon={SearchIcon} title="No matching items"
    action={<Button size="sm" onClick={() => { setQuery(''); setFilter('all'); search.current?.focus(); }}>Show all items</Button>}>
    {needle ? `Nothing in Trash matches “${query.trim()}”.` : 'Nothing of this kind is in Trash.'}
  </HistoryEmpty>;
  else list = groupByBucket(visible, entryDeletedAt, now).map(group => <HistoryGroup key={group.bucket} title={group.bucket} count={group.items.length} countScope={`${filter}:${needle}`} population={total}>{group.items.map(row)}</HistoryGroup>);

  return <div className="settings-history" ref={root} aria-busy={busy || !hydrated}>
    <SettingsSection title="Cleanup">
      <SettingsRow label="Delete automatically" labelFor={ttlId}
        description="Deletes threads for good; pages and workspaces stay."
        control={<select id={ttlId} className="ui-select settings-row__select" value={ttl > 0 ? ttl : 0} disabled={busy}
          onChange={event => { void changeRetention(Number(event.target.value)); }}>
          {retentionOptions.map(days => <option key={days} value={days}>After {plural(days, 'day')}</option>)}
          <option value={0}>Never</option>
        </select>} />
    </SettingsSection>
    {hydrated && total > 0 && <HistoryToolbar selecting={selecting} onClearSelection={clearSelection}>
      {selecting ? <SelectionBar count={shownSelected.length} total={visible.length} onCancel={clearSelection} cancelRef={cancelRef}
        onToggleAll={() => setSelected(shownSelected.length === visible.length ? new Set() : new Set(visible.map(entryKey)))}>
        <Button disabled={busy || !shownSelected.length} onClick={() => { void restore(shownSelected); }}><UndoIcon aria-hidden="true" />Restore</Button>
        <Button danger disabled={busy || !shownSelected.length} onClick={() => { void purge(shownSelected); }}><TrashIcon aria-hidden="true" />{phone ? 'Delete…' : 'Delete permanently…'}</Button>
      </SelectionBar> : <>
        <HistorySearch inputRef={search} value={query} onChange={value => { setQuery(value); setMenu(null); }} label="Search Trash" placeholder="Search Trash" />
        <HistoryFilter label="Show" value={filter === 'expiring' ? 'all' : filter} onChange={value => setFilter(value)}
          options={[{ value: 'all' as const, label: 'All', count: total }, ...kindCounts]} />
        {!phone && <select className="ui-select" aria-label="Sort deleted items" value={oldestFirst ? 'oldest' : 'newest'} onChange={event => setOldestFirst(event.target.value === 'oldest')}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>}
        {phone && <Button ref={selectRef} onClick={() => setPhoneSelecting(true)}>Select</Button>}
      </>}
    </HistoryToolbar>}
    <SettingsNote>{hydrated && visible.length > 0 && !needle && (filter === 'expiring'
      ? <div className="settings-history__notice" role="status"><ClockIcon aria-hidden="true" /><span>Showing threads that will be deleted within 3 days.</span><Button size="sm" onClick={() => setFilter('all')}>Show all</Button></div>
      : expiring.length > 0 && <div className="settings-history__notice"><ClockIcon aria-hidden="true" /><span>{plural(expiring.length, 'thread')} will be deleted automatically within 3 days.</span><Button size="sm" onClick={() => setFilter('expiring')}>Show them</Button></div>)}</SettingsNote>
    {error && <ErrorBar text={error} onDismiss={() => setError(null)} />}
    <div className="settings-history__list" data-history-selecting={selecting || undefined}>{list}</div>
    {total > 0 && <SettingsSection title="Empty Trash">
      <SettingsRow label="Empty Trash"
        control={<Button danger disabled={!hydrated || busy} onClick={() => { void purge(); }}>{busy ? 'Working…' : 'Empty Trash…'}</Button>} />
    </SettingsSection>}
    <AnimatePresence>{menu && menuEntry && !busy && <TrashMenu key={menuOpenKey(menu)} anchor={menu.anchor} onClose={() => setMenu(null)}
      onPreview={() => openDetail(menuEntry)} onRestore={() => { void restore([menuEntry]); }} onDelete={() => { void purge([menuEntry]); }} />}</AnimatePresence>
  </div>;
}

function ErrorBar({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return <div className="settings-history__error" role="alert"><span>{text}</span><TrashIconButton icon={CloseIcon} tooltip="Dismiss error" aria-label="Dismiss error" onClick={onDismiss} /></div>;
}

function TrashItem({ entry, nodes, ttl, now, busy, onBack, onRestore, onDelete, onOpen }: {
  entry: TrashEntry;
  nodes: ReturnType<typeof useChatNodesSnapshot>;
  ttl: number;
  now: number;
  busy: boolean;
  onBack: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onOpen: (entry: TrashEntry) => void;
}) {
  const days = entryRemainingDays(entry, ttl, now);
  const deletedAt = entryDeletedAt(entry);
  const liveTrees = entry.kind === 'workspace' ? entry.project.trees.filter(tree => !nodes[tree.rootNodeId]?.deletedAt) : [];
  const details = [
    entry.kind === 'workspace'
      ? { label: 'Location', value: entry.project.cwd ? <code>{entry.project.cwd}</code> : 'No folder' }
      : { label: 'Workspace', value: <span className="settings-history__ws" style={wsStyle(entry.project.id)}>{entry.project.name}</span> },
    { label: 'Deleted', value: fullDate(deletedAt) },
    {
      label: 'Deleted for good', soon: days !== null && days <= 3,
      value: entry.kind !== 'thread' ? `Not automatically. ${KIND_LABEL[entry.kind]}s stay until you delete them.`
        : days === null ? 'Not automatically' : `${days === 0 ? 'Today' : `In ${plural(days, 'day')}`} · ${shortDate(entry.group.oldestDeletedAt + ttl * 86_400_000)}`,
    },
    {
      label: 'Contains',
      value: entry.kind === 'thread' ? `${plural(entry.group.members.length, 'chat')} · ${plural(entry.group.messageCount, 'message')}`
        : entry.kind === 'page' ? plural(entry.page.pages.length, 'page') : plural(liveTrees.length + entry.groups.length, 'thread'),
    },
  ];
  const noun = entry.kind;
  return <HistoryDetail backLabel="All items" onBack={onBack} icon={KIND_ICON[entry.kind]} kind={KIND_LABEL[entry.kind]} title={entryTitle(entry)} details={details}
    note={entry.kind === 'workspace' ? 'Restores to your workspaces' : `Restores to ${entry.project.name}`}
    actions={<>
      <Button variant="primary" disabled={busy} onClick={onRestore}><UndoIcon aria-hidden="true" />Restore {noun}</Button>
      <Button danger disabled={busy} aria-label={`Delete ${entryTitle(entry)} permanently`} onClick={onDelete}><TrashIcon aria-hidden="true" />Delete permanently…</Button>
    </>}>
    {entry.kind === 'thread' && <>
      <ConversationPreview key={entry.group.root.nodeId} node={entry.group.root} project={entry.project}
        messageCount={nodeMessageCount(entry.group.root)} />
      {entry.group.members.length > 1 && <HistoryContents title="Chats" items={entry.group.members.map(node => ({
        id: node.nodeId, icon: ChatIcon, label: node.title || 'Untitled chat', note: node.nodeId === entry.group.root.nodeId ? 'Root' : undefined,
      }))} />}
    </>}
    {entry.kind === 'page' && <>
      <HistoryContents title="Pages" items={entry.page.pages.map(page => ({ id: page.id, icon: DocIcon, label: page.title, note: page.id === entry.page.root.id && entry.page.pages.length > 1 ? 'Root' : undefined }))} />
      {entry.page.databases.length > 0 && <p className="settings-history__note">Includes {plural(entry.page.databases.length, 'database')} moved to Trash with this page.</p>}
    </>}
    {entry.kind === 'workspace' && (liveTrees.length + entry.groups.length > 0
      ? <HistoryContents title="Threads" items={[
        ...liveTrees.map(tree => ({ id: tree.id, icon: ChatIcon, label: threadDisplayTitle(tree, nodes[tree.rootNodeId], 'Untitled thread'), note: tree.archivedAt ? 'Archived' : undefined })),
        ...entry.groups.map(group => ({
          id: group.id, icon: ChatIcon, note: 'In Trash',
          label: <button type="button" onClick={() => onOpen({ kind: 'thread', project: entry.project, group })}>{group.title}</button>,
        })),
      ]} />
      : <p className="settings-history__note">No threads in this workspace.</p>)}
  </HistoryDetail>;
}
