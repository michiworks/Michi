import React from 'react';
import { WorkspaceTile } from '../pages/WorkspaceTile';
import { displayPath } from '../pages/workspaceList';
import { remoteMachineName } from '../../WorkspaceLocation';
import { useBackendConnections } from '../../../state/useBackendConnections';
import { InlineRenameInput } from '../../ui/InlineRenameInput';
import { MoreIcon } from '../icons';
import './manage.css';

interface Props {
  id: string;
  name: string;
  cwd?: string;
  backendConnectionId?: string;
  renaming: boolean;
  /** The name's field while it is renamed, for the opener to focus. */
  renameRef: React.RefObject<HTMLInputElement | null>;
  onRename: (name: string) => void;
  onRenameEnd: () => void;
  menuOpen: boolean;
  onMenu: (trigger: HTMLElement) => void;
}

/** A workspace page's head: its tile and name as written, where it lives, and its ⋯ menu. */
export default function ManageHeader({ id, name, cwd, backendConnectionId, renaming, renameRef, onRename, onRenameEnd, menuOpen, onMenu }: Props) {
  const machine = remoteMachineName(backendConnectionId, useBackendConnections()) ?? 'This computer';
  return (
    <header className="wm-head" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
      <WorkspaceTile id={id} name={name} size="page" />
      <div className="wm-head__text">
        {renaming ? (
          <InlineRenameInput
            ref={renameRef}
            className="wm-head__field"
            aria-label="Workspace name"
            value={name}
            onCommit={onRename}
            onEnd={onRenameEnd}
          />
        ) : <h1 className="wm-head__name" title={name}>{name}</h1>}
        <div className="wm-head__place" title={cwd ? `${machine} · ${cwd}` : machine}>
          {machine}{cwd && ` · ${displayPath(cwd)}`}
        </div>
      </div>
      <button
        type="button"
        className="t-icon-btn wm-head__more"
        aria-label="Workspace actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => onMenu(event.currentTarget)}
      >
        <MoreIcon aria-hidden="true" />
      </button>
    </header>
  );
}
