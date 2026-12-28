import React from 'react';
import { RollingCount } from '../content/db/views/RowBits';
import type { ArtifactEntry } from '../../../state/chatTypes';
import { artifactType } from '../artifacts/artifactOpen';
import { manageFileType, MANAGE_LINK_TYPE } from './tokens';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { formatBytes } from '../../../lib/formatBytes';
import { MenuPresence } from '../../ContextMenu';
import { ActionMenu } from '../../ui/ActionMenu';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { FolderOpenIcon, MoreIcon, StarIcon, TrashIcon } from '../icons';
import ManageListEmpty from './ManageListEmpty';
import './manage.css';

interface Props {
  artifacts: ArtifactEntry[];
  /** What an empty list says: it is Pages where the backend keeps them so. */
  empty?: string;
  filter: string;
  onClearFilter?: () => void;
  selectedContextId: string | null;
  onSelect: (id: string) => void;
  onPin: (id: string) => void;
  onDelete: (id: string) => void;
  onOpen: (artifact: ArtifactEntry) => void;
  onAdd: () => void;
}

/** Artifact type → display group. Absent type is inferred from the URL or file extension. */
const TYPE_GROUPS: Array<{ key: 'doc' | 'file' | 'image' | 'link'; title: string }> = [
  { key: 'doc', title: 'Documents' },
  { key: 'file', title: 'Files' },
  { key: 'image', title: 'Images' },
  { key: 'link', title: 'Links' },
];

export default function ContextList({
  artifacts,
  empty = 'No artifacts yet',
  filter,
  onClearFilter,
  selectedContextId,
  onSelect,
  onPin,
  onDelete,
  onOpen,
  onAdd,
}: Props) {
  const norm = filter.trim().toLowerCase();
  const filtered = norm
    ? artifacts.filter(
        (c) =>
          c.name.toLowerCase().includes(norm) ||
          c.filePath.toLowerCase().includes(norm) ||
          (c.url ?? '').toLowerCase().includes(norm),
      )
    : artifacts;

  const totalBytes = filtered.reduce((acc, c) => acc + (c.size ?? 0), 0);
  const favoriteCount = filtered.filter((c) => c.pinnedAt).length;

  // Group by artifact type; within a group favorites sort first, then newest first.
  const byType = new Map<string, ArtifactEntry[]>();
  for (const c of filtered) {
    const t = artifactType(c);
    const arr = byType.get(t) ?? [];
    arr.push(c);
    byType.set(t, arr);
  }
  for (const arr of byType.values()) {
    arr.sort((a, b) => {
      if (!!a.pinnedAt !== !!b.pinnedAt) return a.pinnedAt ? -1 : 1;
      return (b.createdAt ?? 0) - (a.createdAt ?? 0);
    });
  }

  return (
    <>
      <div className="wm-strip">
        <span className="wm-strip__meta">
          <RollingCount key={norm} value={favoriteCount} /> {favoriteCount === 1 ? 'favorite' : 'favorites'} · {formatBytes(totalBytes, { empty: '—' })}
        </span>
        <Button className="ws-fill-btn" onClick={onAdd}>Add source</Button>
      </div>
      {filtered.length === 0 && <ManageListEmpty query={filter.trim()} empty={empty} onClearFilter={onClearFilter} />}
      {TYPE_GROUPS.map((group) => (
        <Section
          key={group.key}
          filter={norm}
          title={group.title}
          rows={byType.get(group.key) ?? []}
          selectedId={selectedContextId}
          onSelect={onSelect}
          onPin={onPin}
          onDelete={onDelete}
          onOpen={onOpen}
        />
      ))}
    </>
  );
}

interface RowActions {
  onSelect: (id: string) => void;
  onPin: (id: string) => void;
  onDelete: (id: string) => void;
  onOpen: (artifact: ArtifactEntry) => void;
}

function Section({ filter, title, rows, selectedId, ...actions }: {
  filter: string;
  title: string;
  rows: ArtifactEntry[];
  selectedId: string | null;
} & RowActions) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title}>
      <h2 className="t-small-heading wm-heading">
        <span>{title}</span> <span className="wm-heading__count"><RollingCount key={filter} value={rows.length} /></span>
      </h2>
      <ul className="wm-rows">
        {rows.map((artifact) => <ArtifactRow key={artifact.id} artifact={artifact} selected={selectedId === artifact.id} {...actions} />)}
      </ul>
    </section>
  );
}

function ArtifactRow({ artifact, selected, onSelect, onPin, onDelete, onOpen }: { artifact: ArtifactEntry; selected: boolean } & RowActions) {
  // A phone's row has no room for three finger-sized buttons: they are its ⋯ menu.
  const phone = usePhoneLayout();
  const [menu, setMenu] = React.useState<HTMLButtonElement | null>(null);
  const isLink = artifactType(artifact) === 'link';
  const type = isLink ? MANAGE_LINK_TYPE : manageFileType(artifact.filePath || artifact.name);
  const mark = artifact.kind === 'reference' ? '↗ ' : artifact.kind === 'symlink' ? '⇄ ' : '';
  const place = isLink ? artifact.url ?? '' : `${mark}${artifact.filePath}`;
  const favorite = !!artifact.pinnedAt;
  const favoriteLabel = favorite ? 'Remove from favorites' : 'Add to favorites';
  return (
    <li className="wm-row wm-row--file" data-selected={selected || undefined} data-one-line={!place || undefined}>
      <span className="wm-row__type" aria-hidden="true" style={{ background: type.fill, color: type.text }}>{type.label}</span>
      <button
        type="button"
        className="wm-row__open wm-row__title"
        title={artifact.name}
        aria-current={selected || undefined}
        onClick={() => onSelect(artifact.id)}
      >
        {artifact.name}
      </button>
      <span className="wm-row__line" title={place}>{place}</span>
      <span className="wm-row__end wm-artifact__end">
        <span className="wm-artifact__size">{formatBytes(artifact.size, { empty: '—' })}</span>
        {phone ? (
          <button type="button" className="t-icon-btn wm-row__more" aria-label={`Actions for ${artifact.name}`} aria-haspopup="menu" aria-expanded={!!menu}
            onClick={(event) => { const button = event.currentTarget; setMenu((open) => (open ? null : button)); }}>
            <MoreIcon aria-hidden="true" />
          </button>
        ) : (
          <span className="wm-artifact__actions">
            <IconBtn ariaLabel={`Preview ${artifact.name}`} title="Open or download file" onClick={() => onOpen(artifact)}><FolderOpenIcon /></IconBtn>
            <IconBtn ariaLabel={favorite ? `Remove ${artifact.name} from favorites` : `Add ${artifact.name} to favorites`}
              title={favoriteLabel} pressed={favorite} onClick={() => onPin(artifact.id)}>
              <StarIcon fill={favorite ? 'currentColor' : 'none'} />
            </IconBtn>
            <IconBtn ariaLabel={`Delete ${artifact.name}`} title="Delete" danger onClick={() => onDelete(artifact.id)}><TrashIcon /></IconBtn>
          </span>
        )}
      </span>
      <MenuPresence>
        {menu && (
          <ActionMenu
            anchor={menu}
            liftTarget={menu.closest('li')}
            label={`Actions for ${artifact.name}`}
            onClose={() => setMenu(null)}
            items={[
              { id: 'open', label: 'Open', onSelect: () => onOpen(artifact) },
              { id: 'favorite', label: favoriteLabel, onSelect: () => onPin(artifact.id) },
              { id: 'delete', label: 'Delete', danger: true, dividerBefore: true, onSelect: () => onDelete(artifact.id) },
            ]}
          />
        )}
      </MenuPresence>
    </li>
  );
}

function IconBtn({ children, onClick, ariaLabel, title, pressed, danger }: {
  children: React.ReactNode;
  onClick: () => void;
  ariaLabel: string;
  title: string;
  pressed?: boolean;
  danger?: boolean;
}) {
  return (
    <HoverTip label={title}>
      <button type="button" className="t-icon-btn wm-icon-btn" aria-label={ariaLabel} aria-pressed={pressed} data-danger={danger || undefined} onClick={onClick}>
        {children}
      </button>
    </HoverTip>
  );
}
