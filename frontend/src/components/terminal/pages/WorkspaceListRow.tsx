import React from 'react';
import { motion } from 'motion/react';
import type { BackendConnectionSummary } from '../../../config/backendConnections';
import type { ResortMotion } from '../../../motion/resort';
import { remoteMachineName } from '../../WorkspaceLocation';
import { InlineRenameInput } from '../../ui/InlineRenameInput';
import { MoreIcon, PinIcon } from '../icons';
import { LiveState } from './LiveState';
import { WorkspaceTile } from './WorkspaceTile';
import type { WorkspaceRowState } from './workspaceLive';
import { formatRelative, Highlight, matchingNodes, pathForQuery, type WorkspaceCardData } from './workspaceList';

/** The muted line under the name: the latest thread or, while searching, why the workspace matched. */
function SecondLine({ card, query, host }: { card: WorkspaceCardData; query: string; host?: string }) {
  const matches = React.useMemo(() => matchingNodes(card.nodes, query), [card.nodes, query]);
  const has = (text: string | undefined) => !!text && text.toLowerCase().includes(query.toLowerCase());
  if (query) {
    const top = matches[0];
    if (top) {
      return (
        <>
          {top.kind === 'digest' && <i className="ws-row__digest" aria-hidden="true" />}
          <span className="ws-row__detail"><Highlight text={top.title} q={query} /></span>
          {matches.length > 1 && <span className="ws-row__hits">+{matches.length - 1}</span>}
        </>
      );
    }
    const path = card.cwd && pathForQuery(card.cwd, query);
    if (path && has(path)) return <span className="ws-row__detail"><Highlight text={path} q={query} /></span>;
    if (host && has(host) && !has(card.name)) return <span className="ws-row__detail"><Highlight text={host} q={query} /></span>;
  }
  return <span className="ws-row__detail">{card.threads[0]?.title ?? 'No threads yet'}</span>;
}

interface Props {
  card: WorkspaceCardData;
  state: WorkspaceRowState;
  query: string;
  connections: BackendConnectionSummary[];
  phone: boolean;
  archived?: boolean;
  menuOpen: boolean;
  renaming?: boolean;
  onOpen: () => void;
  /** Opens the row's menu at a point: from its ⋯ (`trigger`), a right click or a long press. */
  onMenu: (row: HTMLElement, point: { x: number; y: number }, trigger?: HTMLElement) => void;
  onRename?: (name: string) => void;
  onRenameEnd?: () => void;
  /** The list's re-sort motion (motion/resort.ts): the row glides only when this changes. */
  resort?: ResortMotion;
}

/** One workspace in the Workspaces page's list, on the desktop and on a phone. */
export function WorkspaceListRow({
  card, state, query, connections, phone, archived = false, menuOpen, renaming = false, onOpen, onMenu, onRename, onRenameEnd, resort,
}: Props) {
  const renameRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!renaming) return;
    const frame = requestAnimationFrame(() => {
      renameRef.current?.focus();
      renameRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [renaming]);

  const machine = remoteMachineName(card.backendConnectionId, connections);
  const connection = connections.find((item) => item.id === card.backendConnectionId);
  const address = connection?.transport === 'ssh' ? connection.sshHost : connection?.apiUrl;
  return (
    <motion.li
      layout={resort ? 'position' : false}
      layoutDependency={resort?.dependency}
      transition={resort?.transition}
      className="ws-row t-reveal-host"
      data-testid={`workspace-list-row-${card.id}`}
      data-archived={archived || undefined}
      data-context-target=""
      onContextMenu={(event) => {
        if (renaming) return;
        event.preventDefault();
        onMenu(event.currentTarget, { x: event.clientX, y: event.clientY });
      }}
    >
      <WorkspaceTile id={card.id} name={card.name} />
      <span className="ws-row__text">
        <span className="ws-row__line1">
          {renaming ? (
            <InlineRenameInput
              ref={renameRef}
              className="ws-row__field"
              aria-label="Workspace name"
              value={card.name}
              onCommit={(name) => onRename?.(name)}
              onEnd={() => onRenameEnd?.()}
              onKeyDown={(event) => event.stopPropagation()}
            />
          ) : (
            <button
              type="button"
              className="ws-row__open"
              title={card.cwd}
              aria-current={card.active ? 'true' : undefined}
              aria-haspopup={archived ? 'menu' : undefined}
              onClick={(event) => {
                if (!archived) { onOpen(); return; }
                // An archived workspace opens to what can be done with it.
                const row = event.currentTarget.closest('li')!;
                const box = event.currentTarget.getBoundingClientRect();
                onMenu(row, event.detail ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom + 4 });
              }}
            >
              <Highlight text={card.name} q={query} />
            </button>
          )}
          {card.pinnedAt !== null && !archived && (
            <span className="ws-row__pin" role="img" aria-label="Pinned"><PinIcon size={13} aria-hidden="true" /></span>
          )}
          {machine && <span className="ws-row__machine" title={address}><Highlight text={machine} q={query} /></span>}
        </span>
        <span className="ws-row__line2"><SecondLine card={card} query={query} host={connection?.sshHost} /></span>
      </span>
      {state !== 'idle' && !archived && (
        <LiveState tone={state} dotOnly={phone} title={state === 'failed' && card.failed?.outcomeUnknown ? 'Last turn unconfirmed' : undefined} />
      )}
      <span className="ws-row__end">
        <span className="ws-row__age">{formatRelative(card.lastTs)}</span>
        <button
          type="button"
          className="t-icon-btn t-reveal ws-row__more"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const row = event.currentTarget.closest('li')!;
            onMenu(row, phone
              ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
              : { x: box.right, y: box.bottom + 4 }, event.currentTarget);
          }}
        >
          <MoreIcon size={phone ? 20 : undefined} aria-hidden="true" />
        </button>
      </span>
    </motion.li>
  );
}
