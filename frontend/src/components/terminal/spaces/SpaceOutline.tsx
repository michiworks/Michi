import React, { useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { menuOpenKey } from '../../ContextMenu';
import { DocIcon, HomeIcon, PlusIcon, TableIcon } from '../icons';
import { pageBlockTitle, type PageBlock, type PageBlockType, type PageSummaryDto } from 'michi-shared';
import { MichiMenu } from '../content/page/MichiMenu';
import { RowKebab } from '../primitives';
import { revealPageTarget } from '../../../state/pages/revealPageTarget';
import { SkeletonList } from '../../ui/Loading';

export interface SpaceOutlineProps {
  pages: PageSummaryDto[];
  activePageId: string;
  rootId: string | null;
  blocks: readonly PageBlock[];
  readOnly: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?(): void;
  onOpen(pageId: string): void;
  onCreateChild(parentId: string): void;
  onRename(page: PageSummaryDto): void;
  onMove(page: PageSummaryDto): void;
  onTrash(page: PageSummaryDto): void;
}

/** A list's heading: a small heading (index.css .t-small-heading). */
const CAP_CLASS = 't-small-heading space-outline__cap';
const capStyle: React.CSSProperties = {
  padding: '0 16px 8px',
  fontFamily: 'var(--message-code-font)',
  fontSize: 'var(--fs-2xs)',
};

/**
 * The blocks "On this page" names besides headings: the ones drawn under a title of their own. Text is read, not outlined;
 * the Contents block (outline.ts) lists Markdown headings, and headings inside containers, by design.
 */
const OUTLINED: ReadonlySet<PageBlockType> = new Set<PageBlockType>([
  'callout', 'checklist', 'next-steps', 'timeline', 'plan-actual', 'compare', 'conflict', 'table', 'criteria', 'chart', 'gallery', 'forgot', 'threads',
]);

/** The titles these blocks draw when they have none of their own. */
const DRAWN_TITLE: Partial<Record<PageBlockType, string>> = {
  'plan-actual': 'Plan vs actual', criteria: 'Success criteria', forgot: 'You may have forgotten', threads: 'Threads',
};

export interface PageOutlineEntry { id: string; text: string; depth: 1 | 2 }

/**
 * What "On this page" lists, in page order: each heading, and the titled
 * blocks (a chart, a comparison, the success criteria) under the heading
 * above them, or on their own before the first heading.
 */
export function pageOutline(blocks: readonly PageBlock[]): PageOutlineEntry[] {
  let underHeading = false;
  return blocks.flatMap((block): PageOutlineEntry[] => {
    if (block.visibility === 'detail') return [];
    if (block.type === 'heading') {
      const text = block.text.trim();
      if (!text) return [];
      underHeading = true;
      return [{ id: block.id, text, depth: 1 }];
    }
    if (!OUTLINED.has(block.type)) return [];
    const text = pageBlockTitle(block) || DRAWN_TITLE[block.type] || '';
    return text ? [{ id: block.id, text, depth: underHeading ? 2 : 1 }] : [];
  });
}

/** The card beside a Space page: its page tree, then the headings and titled blocks of the open page. */
function SpaceOutline({ pages, activePageId, rootId, blocks, readOnly, loading, error, onRetry, onOpen, onCreateChild, onRename, onMove, onTrash }: SpaceOutlineProps) {
  const [menu, setMenu] = useState<{ page: PageSummaryDto; anchor: HTMLElement } | null>(null);
  const children = new Map<string | null, PageSummaryDto[]>();
  for (const page of pages) {
    const key = page.id === rootId ? null : page.parentId;
    const group = children.get(key) ?? [];
    group.push(page);
    children.set(key, group);
  }
  for (const group of children.values()) group.sort((a, b) => a.position - b.position || a.title.localeCompare(b.title));
  const outline = pageOutline(blocks);

  const row = (page: PageSummaryDto, depth: number): React.ReactNode => {
    const current = page.id === activePageId;
    const Glyph = depth === 0 ? HomeIcon : page.title && /list|checklist|清单|行程|database/i.test(page.title) ? TableIcon : DocIcon;
    return (
      <React.Fragment key={page.id}>
        <div className="space-outline__row t-reveal-host" data-current={current || undefined}
          data-context-target={readOnly ? undefined : ''}
          onContextMenu={readOnly ? undefined : (event) => { event.preventDefault(); setMenu({ page, anchor: event.currentTarget }); }}>
          <button
            type="button"
            className={`branches-directory__item space-outline__item${current ? ' is-current' : ''}`}
            aria-current={current ? 'page' : undefined}
            title={page.title}
            style={{ paddingLeft: 14 + depth * 16 }}
            onClick={() => onOpen(page.id)}
          >
            <Glyph aria-hidden="true" />
            <span>{depth === 0 ? 'Home' : page.title || 'Untitled page'}</span>
            {page.pendingProposals > 0 && <span className="space-outline__count" aria-label={`${page.pendingProposals} waiting for you`}>{page.pendingProposals}</span>}
          </button>
          {!readOnly && (
            <RowKebab fader={false} open={menu?.page.id === page.id} ariaLabel={`Actions for ${page.title}`}
              onOpen={(_point, button) => setMenu({ page, anchor: button })} />
          )}
        </div>
        {(children.get(page.id) ?? []).map((child) => row(child, depth + 1))}
      </React.Fragment>
    );
  };

  return (
    <nav className="branches-directory space-outline" aria-label="Page outline">
      <div className={CAP_CLASS} style={capStyle}>Pages</div>
      {loading && !pages.length && <SkeletonList variant="line" label="Loading pages…" onRetry={onRetry} />}
      {error && !pages.length && (
        <div className="space-outline__note" role="alert">{error} {onRetry && <button type="button" className="michi-doc-link-btn" onClick={onRetry}>Retry</button>}</div>
      )}
      {(children.get(null) ?? []).map((page) => row(page, 0))}
      {!readOnly && rootId && (
        <button type="button" className="branches-directory__item space-outline__item space-outline__add" style={{ paddingLeft: 30 }} onClick={() => onCreateChild(activePageId)}>
          <PlusIcon aria-hidden="true" />
          <span>New page</span>
        </button>
      )}
      {outline.length > 0 && (
        <>
          <hr className="space-outline__rule" />
          <div className={CAP_CLASS} style={capStyle}>On this page</div>
          {outline.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="branches-directory__item space-outline__section"
              data-depth={entry.depth}
              title={entry.text}
              style={{ padding: `6px 14px 6px ${entry.depth === 2 ? 30 : 14}px` }}
              onClick={() => { revealPageTarget({ targetId: entry.id }); }}
            >
              <span className="space-outline__section-text">{entry.text}</span>
            </button>
          ))}
        </>
      )}
      {/* Inside the page panel: a menu still open when the panel closes leaves with it. */}
      <AnimatePresence propagate>{menu && (
        <MichiMenu
          key={menuOpenKey(menu)}
          anchor={menu.anchor}
          label={`Actions for ${menu.page.title}`}
          width={200}
          entries={[
            { id: 'child', label: 'Add a page inside', onSelect: () => onCreateChild(menu.page.id) },
            { id: 'rename', label: 'Rename', onSelect: () => onRename(menu.page) },
            ...(menu.page.id !== rootId ? [{ id: 'move', label: 'Move…', onSelect: () => onMove(menu.page) }] : []),
            { divider: true, id: 'd' },
            { id: 'trash', label: menu.page.id === rootId ? 'Move page to trash' : 'Move to trash', danger: true, onSelect: () => onTrash(menu.page) },
          ]}
          onClose={(restore) => { const anchor = menu.anchor; setMenu(null); if (restore) anchor.focus({ preventScroll: true }); }}
        />
      )}</AnimatePresence>
    </nav>
  );
}

export default SpaceOutline;
