/**
 * The page picker (docs/features/unified-pages.md): ⇧⌘A, ⌘; and the top
 * bar's Pages button open it in place of the Artifacts drawer on a backend
 * with unified pages. Every page of the workspace is here, saved files and
 * native pages alike, found by title, file name or an old @name; this
 * conversation's pages lead. The highlighted page previews beside the list on
 * a wide window; Enter or a click opens it beside the chat and the picker goes
 * in the same frame.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PageDirectoryEntry, PageDto } from 'michi-shared';
import { pageBlockName } from 'michi-shared';
import { useChatActions, useChatProjects } from '../../../state/chatStore';
import { projectConnectionId } from '../../../config/backendConnections';
import { fetchPage } from '../../../services/api/pages';
import { directoryEntrySource, PAGE_KIND_LABEL, pageMatchesQuery, pageWhere, usePageDirectory } from '../../../state/pages/pageDirectory';
import { loadResource, useResource } from '../../../state/pages/resourceCache';
import { pageResourceKey } from '../../../state/pages/usePage';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { isImeComposing } from '../../../lib/ime';
import { relativeTime } from '../../../lib/relativeTime';
import { ModalShell } from '../../ui/ModalShell';
import { MenuItem } from '../../ui/Popover';
import { Button } from '../../ui/controls';
import { CloseIcon, PagesIcon, SearchIcon } from '../icons';
import { ResourceBody } from './ResourceBody';
import './pageEntries.css';
import { SkeletonList } from '../../ui/Loading';

/** The highlight has to rest this long before its preview loads, so arrowing down a list reads nothing on the way. */
const PREVIEW_SETTLE_MS = 120;
/** Lines of a native page the preview shows. */
const PREVIEW_LINES = 5;

export interface PagePickerProps {
  onClose: () => void;
  /** Close with no exit, for a pick that opens something (the picker is gone in the frame the page opens). */
  closeAtOnce?: () => void;
  /** The empty state's one action: the Pages area, where pages are made. */
  onBrowsePages?: () => void;
}

export interface PickerGroup { label: string | null; items: PageDirectoryEntry[] }

/** This conversation's pages first, then the rest, each newest first; one unlabeled group when nothing came from here. */
export function groupPickerEntries(entries: readonly PageDirectoryEntry[], query: string, focusedNodeId: string | null): PickerGroup[] {
  const found = entries.filter((entry) => pageMatchesQuery(entry, query)).sort((a, b) => b.updatedAt - a.updatedAt);
  const here = focusedNodeId ? found.filter((entry) => entry.originNodeId === focusedNodeId) : [];
  if (!here.length) return found.length ? [{ label: null, items: found }] : [];
  const rest = found.filter((entry) => entry.originNodeId !== focusedNodeId);
  return [{ label: 'From this conversation', items: here }, ...(rest.length ? [{ label: 'Other pages', items: rest }] : [])];
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function rowMeta(entry: PageDirectoryEntry): string {
  return [pageWhere(entry), entry.notesCount ? plural(entry.notesCount, 'note') : null].filter(Boolean).join(' · ');
}

/** A native page's first lines, read once into the page cache the viewer shares. */
function NativePreview({ entry, backendConnectionId }: { entry: PageDirectoryEntry; backendConnectionId: string }) {
  const key = pageResourceKey(backendConnectionId, entry.workspaceId, entry.id);
  const snapshot = useResource<PageDto>(key);
  // Once per page shown (this component is keyed by page): a failed read stays failed until it shows again.
  const asked = useRef(false);
  const held = snapshot.data !== null;
  useEffect(() => {
    if (asked.current || held) return;
    asked.current = true;
    void loadResource(key, () => fetchPage(entry.id, { backendConnectionId, workspaceId: entry.workspaceId }));
  }, [backendConnectionId, entry.id, entry.workspaceId, held, key]);
  const lines = useMemo(() => (snapshot.data?.blocks ?? []).flatMap((block) => {
    const name = pageBlockName(block, 120);
    return name ? [name] : [];
  }).slice(0, PREVIEW_LINES), [snapshot.data]);
  if (!snapshot.data) {
    if (snapshot.status === 'error') return <div className="pg-preview__lines" role="status">No preview</div>;
    return <SkeletonList rows={PREVIEW_LINES} label="Loading preview…" slowAfterMs={false} />;
  }
  return (
    <div className="pg-preview__lines">
      {lines.length ? lines.map((line, index) => <p key={index}>{line}</p>) : <p className="pg-preview__empty">This page is empty.</p>}
    </div>
  );
}

function Preview({ entry, backendConnectionId }: { entry: PageDirectoryEntry; backendConnectionId: string }) {
  const source = directoryEntrySource(entry);
  const where = source?.kind === 'file' ? source.path : source?.kind === 'link' ? source.url : null;
  return (
    <div className="pg-preview" aria-label={`Preview of ${entry.title}`}>
      <div className="pg-preview__shot">
        {source
          ? <ResourceBody key={entry.id} workspaceId={entry.workspaceId} source={source} mode="thumb" />
          : <NativePreview key={entry.id} entry={entry} backendConnectionId={backendConnectionId} />}
      </div>
      <div className="pg-preview__about">
        <strong>{entry.title}</strong>
        <span>{PAGE_KIND_LABEL[entry.kind]}{where ? ` · ${where}` : ''}</span>
        {entry.aliases[0] && <span>Old name @{entry.aliases[0]}</span>}
        <span>{entry.notesCount ? `${plural(entry.notesCount, 'note')} · ` : ''}Updated {relativeTime(entry.updatedAt)}</span>
      </div>
    </div>
  );
}

export default function PagePicker({ onClose, closeAtOnce = onClose, onBrowsePages }: PagePickerProps) {
  const { activeProject, focusedNodeId } = useChatProjects();
  const { openPagePane } = useChatActions();
  const backendConnectionId = activeProject ? projectConnectionId(activeProject) : null;
  const workspaceId = activeProject?.id ?? null;
  const directory = usePageDirectory({ backendConnectionId, workspaceId });
  const phone = usePhoneLayout();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => groupPickerEntries(directory.entries ?? [], query, focusedNodeId), [directory.entries, query, focusedNodeId]);
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const positions = useMemo(() => new Map(flat.map((entry, position) => [entry.id, position])), [flat]);
  const index = Math.min(at, Math.max(0, flat.length - 1));
  const current = flat[index] ?? null;
  const optionId = (entry: PageDirectoryEntry) => `${listId}-${positions.get(entry.id) ?? 0}`;

  // The preview follows the highlight once it rests; the first one shows at once.
  const [previewed, setPreviewed] = useState<PageDirectoryEntry | null>(null);
  useEffect(() => {
    if (phone) return undefined;
    if (!previewed || !current) { setPreviewed(current); return undefined; }
    if (current.id === previewed.id) { if (current !== previewed) setPreviewed(current); return undefined; }
    const timer = setTimeout(() => setPreviewed(current), PREVIEW_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [current, phone, previewed]);

  // A keyboard move keeps its row in view; a pointer move is already there.
  const keyMoved = useRef(false);
  useEffect(() => {
    if (!keyMoved.current || !current) return;
    keyMoved.current = false;
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  });

  const pick = (entry: PageDirectoryEntry) => {
    if (!backendConnectionId) return;
    closeAtOnce();
    try {
      openPagePane({ pageId: entry.id, workspaceId: entry.workspaceId, backendConnectionId, title: entry.title });
    } catch (error) {
      console.warn('[pages] could not open the page', error);
    }
  };

  const move = (delta: number) => {
    if (!flat.length) return;
    keyMoved.current = true;
    setAt(Math.max(0, Math.min(flat.length - 1, index + delta)));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'PageDown') { event.preventDefault(); move(8); }
    else if (event.key === 'PageUp') { event.preventDefault(); move(-8); }
    else if (event.key === 'Enter' && current) { event.preventDefault(); pick(current); }
  };

  const entries = directory.entries;
  const trimmed = query.trim();
  let status: React.ReactNode = null;
  if (!entries && directory.status === 'error') {
    status = (
      <div className="pg-picker__state pg-picker__state--failed" role="alert">
        <p>Could not load pages{directory.error ? `: ${directory.error}` : '.'}</p>
        <Button size="sm" onClick={directory.refresh}>Retry</Button>
      </div>
    );
  } else if (!entries) {
    status = <SkeletonList rows={5} label="Loading pages…" onRetry={directory.refresh} />;
  } else if (!entries.length) {
    status = (
      <div className="pg-picker__state pg-picker__state--empty">
        <PagesIcon size={30} aria-hidden="true" />
        <h2>No pages yet</h2>
        <p>Pages you write and files agents save show up here.</p>
        {onBrowsePages && <Button size="sm" onClick={onBrowsePages}>Open Pages</Button>}
      </div>
    );
  } else if (!flat.length) {
    status = (
      <div className="pg-picker__state" role="status">
        <p>No matches for “{trimmed}”</p>
        <Button size="sm" onClick={() => { setQuery(''); setAt(0); inputRef.current?.focus(); }}>Clear search</Button>
      </div>
    );
  }

  return (
    <ModalShell
      open
      onClose={onClose}
      anchor="top"
      motion="enter"
      width={phone ? 560 : 880}
      maxHeight="min(78vh, 680px)"
      title="Pages"
      titleGlyph={<PagesIcon size="sm" />}
      headerTrailing={entries ? <span className="pg-picker__count">{entries.length}</span> : null}
      aria-label="Pages"
    >
      <div className="pg-picker" data-layout={phone ? 'single' : 'split'}>
        <div className="pg-picker__search">
          <label className="ui-search">
            <SearchIcon size="sm" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              placeholder="Find a page by title, file name or old @name"
              role="combobox"
              aria-label="Find a page"
              aria-expanded={flat.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={current ? optionId(current) : undefined}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => { setQuery(event.target.value); setAt(0); }}
              onKeyDown={onKeyDown}
            />
            {query && (
              <button type="button" aria-label="Clear" onClick={() => { setQuery(''); setAt(0); inputRef.current?.focus(); }}>
                <CloseIcon size="sm" />
              </button>
            )}
          </label>
        </div>
        <div className="pg-picker__body">
          <div className="pg-picker__results michi-menu-scope term-scrollbar" data-menu="pages">
            {status}
            <ul id={listId} role="listbox" aria-label="Pages" className="michi-menu-list" hidden={!flat.length}>
              {groups.map((group) => (
                <li key={group.label ?? 'all'} role="presentation" className="pg-picker__group">
                  {group.label && <div className="michi-menu-section" aria-hidden="true">{group.label}</div>}
                  <ul role="group" aria-label={group.label ?? 'Pages'} className="pg-picker__options">
                    {group.items.map((entry) => (
                      <MenuItem
                        key={entry.id}
                        id={optionId(entry)}
                        role="option"
                        aria-selected={entry === current}
                        active={entry === current}
                        className="pg-pick"
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => { if (entry !== current) setAt(positions.get(entry.id) ?? 0); }}
                        onClick={() => pick(entry)}
                      >
                        <span className="pg-kind" data-kind={entry.kind}>{PAGE_KIND_LABEL[entry.kind]}</span>
                        <span className="pg-pick__title">{entry.title || 'Untitled page'}</span>
                        <span className="pg-pick__meta">{rowMeta(entry)}</span>
                        <span className="pg-pick__time">{relativeTime(entry.updatedAt)}</span>
                      </MenuItem>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
          {!phone && (
            <div className="pg-picker__preview">
              {previewed && backendConnectionId ? <Preview entry={previewed} backendConnectionId={backendConnectionId} /> : null}
            </div>
          )}
        </div>
        {!phone && (
          <footer className="pg-picker__keys" aria-hidden="true">
            <span><kbd>↑↓</kbd>select</span><span><kbd>↵</kbd>open beside the chat</span><span><kbd>esc</kbd>close</span>
          </footer>
        )}
      </div>
    </ModalShell>
  );
}
