import { useState } from 'react';
import { AnimatePresence } from 'motion/react';
import ContextMenu, { menuOpenKey, type MenuSection } from '../ContextMenu';
import { workspaceRemoteNote } from '../WorkspaceLocation';
import { useRemoteRecoveryIssues } from '../../state/remoteRecovery';
import { useBackendConnections } from '../../state/useBackendConnections';
import { CheckIcon, CloseIcon, FolderIcon } from './icons';
import { composerMenuBelowEdge, composerMenusOpenBelow } from './PaneComposerToolbarLeft';

interface MinimalProject {
  id: string;
  name: string;
  backendConnectionId?: string;
}

export interface HomeWorkspaceChipProps {
  active: MinimalProject | null;
  liveProjects: ReadonlyArray<MinimalProject>;
  onSelect: (id: string) => void;
  onNewWorkspace: () => void;
  /** Leave the active workspace and chat without one. Offered only while a
   *  workspace is active: as a × over the folder icon on hover, and as a
   *  menu row for touch and keyboard. */
  onClear?: () => void;
}

const CLEAR_LABEL = 'Chat without a workspace';

export function HomeWorkspaceChip({
  active,
  liveProjects,
  onSelect,
  onNewWorkspace,
  onClear,
}: HomeWorkspaceChipProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; anchorBottom: number; preferBelow: boolean; trigger: HTMLElement } | null>(null);
  const canClear = !!active && !!onClear;
  const connections = useBackendConnections();
  const recoveryIssues = useRemoteRecoveryIssues();
  const isOffline = (connectionId?: string) => recoveryIssues.some(issue => issue.connectionId === connectionId);
  const activeOffline = isOffline(active?.backendConnectionId);

  const sections: MenuSection[] = [
    {
      trailingGlyph: true,
      items:
        liveProjects.length === 0
          ? [{ id: 'empty', label: '— no workspaces —', disabled: true, run: () => {} }]
          : liveProjects.map((p) => {
              const location = workspaceRemoteNote(p.backendConnectionId, connections);
              return {
                id: `ws-${p.id}`,
                label: p.name,
                sublabel: location && isOffline(p.backendConnectionId) ? `${location} · Offline` : location,
                glyph: active?.id === p.id ? <CheckIcon size="sm" /> : undefined,
                run: () => onSelect(p.id),
              };
            }),
    },
    {
      // Trailing slot reserved for action-style row; leading glyph keeps the
      // "+" affordance visually aligned with the row text instead of floating
      // on the right where state indicators live.
      trailingGlyph: false,
      pinned: true,
      items: [
        {
          id: 'new-workspace',
          label: 'New workspace',
          glyph: '+',
          run: () => onNewWorkspace(),
        },
        ...(canClear
          ? [{ id: 'no-workspace', label: 'No workspace', glyph: '×', run: () => onClear!() }]
          : []),
      ],
    },
  ];

  return (
    // Sized in homeCards.css: whole in the toolbar, shortened in the tray.
    <span
      className="home-workspace-chip"
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
      }}
    >
      <button
        type="button"
        className="t-toolbar-chip"
        title={activeOffline ? 'Switch workspace · Remote connection unavailable' : 'Switch workspace'}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        data-empty={active ? undefined : ''}
        onClick={(e) => {
          e.stopPropagation();
          const trigger = e.currentTarget;
          const r = trigger.getBoundingClientRect();
          const preferBelow = composerMenusOpenBelow(trigger);
          setMenu((open) => (open ? null : { x: r.left, y: composerMenuBelowEdge(trigger), anchorBottom: r.top - 6, preferBelow, trigger }));
        }}
      >
        <span className="home-workspace-chip__folder" style={{ display: 'inline-flex', color: 'var(--term-faint)', flexShrink: 0 }}>
          <FolderIcon />
        </span>
        <span className="t-chip-label home-workspace-chip__label">
          <span>{active?.name ?? 'No workspace'}</span>
          <span className="home-workspace-chip__status" role="status">
            {activeOffline ? 'Offline' : ''}
          </span>
        </span>
      </button>
      {canClear && (
        // A sibling over the folder icon, not a child: a button cannot hold
        // another button. CSS reveals it while the chip is hovered.
        <button
          type="button"
          className="home-workspace-chip__clear"
          aria-label={CLEAR_LABEL}
          title={CLEAR_LABEL}
          onClick={(e) => {
            e.stopPropagation();
            setMenu(null);
            onClear!();
          }}
        >
          <CloseIcon size="md" filled />
        </button>
      )}
      <AnimatePresence>
        {menu && (
          <ContextMenu
            key={menuOpenKey(menu)}
            x={menu.x}
            y={menu.y}
            anchorBottom={menu.anchorBottom}
            preferBelow={menu.preferBelow}
            trigger={menu.trigger}
            sections={sections}
            menuKind="workspace"
            searchable
            searchPlaceholder="Search workspaces…"
            onClose={() => setMenu(null)}
          />
        )}
      </AnimatePresence>
    </span>
  );
}
