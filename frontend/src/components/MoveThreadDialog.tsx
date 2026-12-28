import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ellipsize } from 'michi-shared';
import { ModalShell } from './ui/ModalShell';
import { MenuItem } from './ui/Popover';
import { foundRange, Marked, usePaletteList } from './ui/paletteList';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { isImeComposing } from '../lib/ime';
import { relativeTime } from '../lib/relativeTime';
import { useChatNodesSnapshot, useChatProjects } from '../state/chatStore';
import { workspaceLastUsedAt } from '../state/home/homeWorkspaceOrder';
import type { MoveTargetWorkspace } from '../state/moveTargets';

interface Props {
  open: boolean;
  threadLabel: string;
  targets: readonly MoveTargetWorkspace[];
  onClose: () => void;
  onPick: (targetProjectId: string) => void;
}

/** How much of the thread's title the placeholder has room for, in Latin letters; a wide (CJK) one takes two. */
const TITLE_ROOM = 36;
const TITLE_ROOM_PHONE = 22;

/** `title` cut to `room`, so the words after it in the placeholder stay in view. */
function shortTitle(title: string, room: number): string {
  let used = 0;
  let end = 0;
  for (const char of title) {
    used += /[\u1100-\u115f\u2e80-\uffdc]|[\u{1f000}-\u{3ffff}]/u.test(char) ? 2 : 1;
    if (used > room) return ellipsize(title, end);
    end += char.length;
  }
  return title;
}

/**
 * Pick the workspace a thread moves to. It wears the command palette's look
 * (Menu.css, ui/paletteList.tsx); the input's placeholder is its title.
 */
export default function MoveThreadDialog({ open, threadLabel, targets, onClose, onPick }: Props) {
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      anchor="top"
      motion="enter"
      width={480}
      maxHeight="min(78vh, 720px)"
      aria-label={`Move “${threadLabel}” to a workspace`}
    >
      <MoveTargets threadLabel={threadLabel} targets={targets} onClose={onClose} onPick={onPick} />
    </ModalShell>
  );
}

/** The dialog's content: mounted while it is open, so each opening starts with an empty input. */
function MoveTargets({ threadLabel, targets, onClose, onPick }: Omit<Props, 'open'>) {
  const { projects } = useChatProjects();
  const nodes = useChatNodesSnapshot();
  const phone = usePhoneLayout();
  const listId = useId();
  const [filter, setFilter] = useState('');
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  // Read once, when the dialog opens.
  const [usedAt] = useState(() => new Map(projects.map((project) => [project.id, workspaceLastUsedAt(project, nodes)])));
  const words = filter.trim();
  const filtered = useMemo(() => {
    const q = words.toLowerCase();
    if (!q) return targets;
    return targets.filter((t) => (t.name || 'Untitled').toLowerCase().includes(q));
  }, [targets, words]);
  const active = Math.min(at, Math.max(0, filtered.length - 1));
  const { listRef, pointerSetActive, syncClipped } = usePaletteList({ active, count: filtered.length, view: filter, onActive: setAt });

  const commit = (idx: number) => {
    const t = filtered[idx];
    if (!t) return;
    onPick(t.id);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(filtered.length - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, active - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); commit(active); }
  };

  return (
    <>
      <div className="palette-prompt">
        <input
          ref={inputRef}
          className="palette-input"
          value={filter}
          placeholder={`Move “${shortTitle(threadLabel, phone ? TITLE_ROOM_PHONE : TITLE_ROOM)}” to…`}
          role="combobox"
          aria-label="Find a workspace"
          aria-expanded={filtered.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={filtered.length > 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => { setFilter(e.target.value); setAt(0); }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div
        ref={listRef}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
        className="hide-sb michi-menu-scope"
        data-menu="palette"
        onScroll={syncClipped}
      >
        {filtered.length === 0 && <div className="palette-empty" role="status">No matching workspaces</div>}
        <ul id={listId} role="listbox" aria-label="Workspaces" className="michi-menu-list" hidden={filtered.length === 0}>
          {filtered.map((t, idx) => {
            const used = usedAt.get(t.id);
            const name = t.name || 'Untitled';
            return (
              <MenuItem
                key={t.id}
                id={`${listId}-${idx}`}
                role="option"
                aria-selected={idx === active}
                active={idx === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={(e) => pointerSetActive(idx, e)}
                onClick={() => commit(idx)}
              >
                <span className="michi-menu-label"><Marked text={name} ranges={foundRange(name, words)} /></span>
                {used ? <span className="palette-state">{relativeTime(used)}</span> : null}
              </MenuItem>
            );
          })}
        </ul>
      </div>
    </>
  );
}
