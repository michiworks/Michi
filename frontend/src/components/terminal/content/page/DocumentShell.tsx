import React from 'react';
import { CjkWrap } from '../../../ui/CjkWrap';
import { BRANCHES_LAYOUT_CSS } from '../../pages/docLayout';
import '../../rail/rail.css';
import './michiPage.css';

/**
 * The document page Michi projects and Spaces share. `sheet`: a paper sheet on
 * a soft field (docLayout.ts). `column`: the
 * borderless centred column of Settings and the Spaces homes
 * (`.area-settings__doc`). Callers own what goes in
 * the sheet or column.
 */
export function DocumentShell({
  label,
  scrollerRef,
  className,
  layout = 'sheet',
  columnClassName,
  compact = false,
  busy,
  after,
  children,
  data,
}: {
  label: string;
  scrollerRef?: React.Ref<HTMLElement>;
  className?: string;
  layout?: 'sheet' | 'column';
  /** Added to the column (`layout="column"`). */
  columnClassName?: string;
  /** One column, tighter sheet: a page shown in a pane. */
  compact?: boolean;
  busy?: boolean;
  /** Rendered inside the scroller after the layout (menus, batch bars). */
  after?: React.ReactNode;
  children: React.ReactNode;
  data?: Record<`data-${string}`, string | undefined>;
}) {
  const column = layout === 'column';
  const main = (
    <main
      ref={scrollerRef as React.Ref<HTMLElement>}
      aria-label={label}
      className={[column ? 'area-settings' : '', 'michi-doc', compact ? 'michi-doc--compact' : '', className ?? ''].filter(Boolean).join(' ')}
      style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
      {...data}
    >
      {/* The column still styles an outline's rows (`.branches-directory__item`) when a caller shows one inline. */}
      <style>{BRANCHES_LAYOUT_CSS}</style>
      {column ? (
        <div className={['area-settings__doc', columnClassName ?? ''].filter(Boolean).join(' ')} aria-busy={busy || undefined}>
          {children}
        </div>
      ) : (
        <div className="branches-layout">
          <article className="branches-document" aria-busy={busy || undefined}>
            {children}
          </article>
        </div>
      )}
      {after}
    </main>
  );
  return main;
}

/** Caption and title row at the top of a document sheet. */
export function DocumentHeader({
  caption,
  title,
  titleRef,
}: {
  /** null: the row over the document says it. */
  caption: React.ReactNode;
  title: React.ReactNode;
  titleRef?: React.Ref<HTMLHeadingElement>;
}) {
  return (
    <header className="michi-doc-header">
      {caption !== null && <div className="michi-doc-caption michi-doc-caption--accent">{caption}</div>}
      <div className="michi-doc-title-row">
        <h1 ref={titleRef} className="michi-doc-title">{typeof title === 'string' ? <CjkWrap text={title} /> : title}</h1>
      </div>
    </header>
  );
}
