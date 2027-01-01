import type React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { MenuSection } from '../ContextMenu';
import { Button } from '../ui/controls';
import { HoverTip } from '../ui/Popover';
import { DUR, EASE } from '../../motion/tokens';
import type { FilePaneBar } from './filePaneBar';
import { CodeIcon } from './icons';
import './FileBarParts.css';

/** The folder after a file's name. It gives up its far end first, so the nearest folder stays. */
export function FileFolder({ folder, path }: { folder: string; path: string }) {
  if (!folder) return null;
  return <span className="file-folder" title={path}><span><bdi>{folder}</bdi></span></span>;
}

/** What happened to the file on disk, in a word. Only a file held for a comment asks for a press. */
export function FileNotice({ bar }: { bar: Pick<FilePaneBar, 'notice' | 'reload'> }) {
  return (
    <AnimatePresence initial={false} mode="wait">
      {bar.notice && (
        <motion.span key={bar.notice} className="file-notice" data-notice={bar.notice} role="status"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: DUR.brief, ease: EASE.out }}>
          {bar.notice === 'waiting'
            ? <Button size="sm" variant="ghost" draggable={false} {...keepPanePut(bar.reload)}><span aria-hidden className="file-notice__dot" />Updated · Reload</Button>
            : bar.notice === 'removed' ? 'Deleted' : 'Updated'}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/** The button each bar makes of it. */
const SOURCE_TOGGLE = { caption: 'pane-caption-icon', tab: 'pane-tab__btn', row: 't-icon-btn' };

/** </>: the file's source, where it also has a rendered view. */
export function FileSourceToggle({ source, on }: { source: NonNullable<FilePaneBar['source']>; on: keyof typeof SOURCE_TOGGLE }) {
  return (
    <HoverTip label="Source">
      <button type="button" className={`file-source-toggle ${SOURCE_TOGGLE[on]}`} aria-label="Source" aria-pressed={source.on} draggable={false} {...keepPanePut(source.toggle)}>
        <CodeIcon />
      </button>
    </HoverTip>
  );
}

/** A control on a caption or a tab, both of which drag: a cancelled mousedown never starts that drag, and the press stays the control's. */
function keepPanePut(run: () => void) {
  return {
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); run(); },
    onMouseDown: (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); },
    style: { WebkitAppRegion: 'no-drag' } as React.CSSProperties,
  };
}

export function fileMenuSections(bar: FilePaneBar | undefined): MenuSection[] {
  return bar ? [{ items: bar.actions }] : [];
}

/** Under a file's menu: where it is, then what it is. */
export function FileMenuFoot({ bar }: { bar: Pick<FilePaneBar, 'folder' | 'facts'> }) {
  return <>{bar.folder && <span>{bar.folder}</span>}{bar.facts && <span>{bar.facts}</span>}</>;
}
