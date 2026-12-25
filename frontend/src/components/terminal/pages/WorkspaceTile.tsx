import type { CSSProperties } from 'react';
import { initialOf, workspaceAccent } from '../workspaceAccent';
import './WorkspaceTile.css';

/** A workspace's initial in a tint of its own colour: `list` in the Workspaces page's rows, `page` in a workspace page's head. */
export function WorkspaceTile({ id, name, size = 'list' }: { id: string; name: string; size?: 'list' | 'page' }) {
  return (
    <span className="ws-tile" data-size={size} aria-hidden="true" style={{ '--tile-accent': workspaceAccent(id) } as CSSProperties}>
      {initialOf(name)}
    </span>
  );
}
