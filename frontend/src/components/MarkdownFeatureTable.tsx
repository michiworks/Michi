import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { CheckIcon, CopyIcon, ExportIcon, MaximizeIcon, MoreIcon } from './terminal/icons';
import { ModalShell, type ZoomFrom } from './ui/ModalShell';
import { HoverTip } from './ui/Popover';
import { useMarkdownCopyFeedback } from './useMarkdownCopyFeedback';
import { GlyphSwap, LabelSwap } from './terminal/agentBlockMotion';
import { downloadText } from '../lib/download';
import { leaveOverlaysEvent } from '../state/appEvents';

function contentTable(table: HTMLTableElement): HTMLTableElement {
  const clone = table.cloneNode(true) as HTMLTableElement;
  clone.querySelectorAll('[data-michi-table-ui]').forEach(element => element.remove());
  return clone;
}

function tableRows(table: HTMLTableElement): string[][] {
  return Array.from(contentTable(table).rows).map((row) => (
    Array.from(row.cells).map((cell) => cell.textContent?.trim() ?? '')
  ));
}
function escapeMarkdownCell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll('\n', '<br>');
}

function tableAsMarkdown(table: HTMLTableElement): string {
  const rows = tableRows(table);
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((row) => row.length));
  const normalized = rows.map((row) => Array.from(
    { length: width },
    (_, index) => escapeMarkdownCell(row[index] ?? ''),
  ));
  const header = normalized[0];
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...normalized.slice(1).map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

/**
 * Whether the message around a table is still streaming. A live table starts
 * `table-layout: fixed` and keeps it until the turn ends and its visible text drains, so nothing above the
 * reader re-fits while the answer streams (TR-34, TR-36); one whose message
 * is complete (opened from history, or finished) mounts settled, so its
 * columns never move on open.
 */
export const MarkdownTableLiveContext = createContext(false);

/** The cells that travel one by one into the fullscreen table, which lays them out wider. */
const TABLE_CELLS = 'tr:not([data-michi-table-ui]) > :is(th, td)';

/* ------------------------------------------------------------------ */
/*  TableLightbox — portal-based fullscreen table viewer              */
/* ------------------------------------------------------------------ */

interface TableLightboxProps {
  /** The original <table> element to clone into the lightbox. */
  sourceTable: HTMLTableElement;
  onClose: () => void;
  onCopy: React.MouseEventHandler<HTMLButtonElement>;
  swapKey: string;
  copied: boolean;
  copyLabel: string;
  status: string;
  onDownload: () => void;
  /** The table as the answer shows it: fullscreen grows out of it. */
  zoomFrom: ZoomFrom;
}

function TableLightbox({ sourceTable, onClose, onCopy, swapKey, copied, copyLabel, status, onDownload, zoomFrom }: TableLightboxProps) {
  // A notification's click opens its target over the pane this sits on.
  useEffect(() => leaveOverlaysEvent.subscribe(() => onClose()), [onClose]);
  // Escape is captured so TerminalShell's own Escape (clear selection / leave
  // the Digest page) does not also fire in the same keypress.
  return (
    <ModalShell
      open
      onClose={onClose}
      title="Table"
      aria-label="Table fullscreen"
      width={1200}
      maxHeight="84vh"
      captureEscape
      motion="zoom"
      zoomFrom={zoomFrom}
      headerTrailing={
        <span className="michi-table-lightbox-controls">
          <HoverTip label={copyLabel}>
            <button className="ui-overlay-close" aria-label="Copy table" onClick={onCopy} type="button">
              <GlyphSwap key={swapKey} glyph={copied ? 'check' : 'copy'} justify="center">
                {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              </GlyphSwap>
            </button>
          </HoverTip>
          <span className="sr-only" role="status">{status}</span>
          <HoverTip label="Download">
            <button className="ui-overlay-close" aria-label="Download table" onClick={onDownload} type="button"><ExportIcon aria-hidden /></button>
          </HoverTip>
        </span>
      }
    >
      <div className="michi-table-lightbox-scroll term-scrollbar">
        <table
          className="michi-table-settled"
          data-zoom-content
          dangerouslySetInnerHTML={{ __html: contentTable(sourceTable).innerHTML }}
        />
      </div>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/*  MarkdownFeatureTable — inline table with toolbar + settle logic    */
/* ------------------------------------------------------------------ */

// Markdown may supply ordinary cells, highlighted cells, or raw HTML with
// spans and multiple row groups. Mount the controls beside the rendered
// content without replacing any of those cells or their React children.
function createActionSlots(doc: Document) {
  const trigger = doc.createElement('span');
  trigger.className = 'michi-table-trigger-slot';
  trigger.dataset.michiTableUi = '';
  const panel = doc.createElement('div');
  panel.className = 'michi-table-panel-slot';
  panel.dataset.michiTableUi = '';
  const row = doc.createElement('tr');
  row.dataset.michiTableUi = '';
  const cell = row.insertCell();
  return { trigger, panel, row, cell };
}

export default function MarkdownFeatureTable({
  children,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement>) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [slots] = useState(() => typeof document === 'undefined' ? null : createActionSlots(document));
  const [expanded, setExpanded] = useState(false);
  const controlsId = useId();
  const phone = usePhoneLayout();
  const [fullscreen, setFullscreen] = useState(false);
  // The final parse and the layout change share a render. A table opened
  // from history already has its final columns on its first paint.
  const settled = !useContext(MarkdownTableLiveContext);

  // Phone cards use the settled table's column labels.
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table || !settled) return;
    const rows = Array.from(table.rows).filter(row => row !== slots?.row);
    const head = rows[0];
    const firstDataRow = rows.find(row => row !== head && row.parentElement !== table.tHead && row.cells.length > 0);
    const cards = !!(head?.querySelector('th') && firstDataRow);
    table.toggleAttribute('data-cards', cards);
    if (!cards) return;
    const labels = Array.from(head.cells, cell => cell.textContent?.trim() ?? '');
    for (const row of rows) {
      row.toggleAttribute('data-cards-head', row === head && !table.tHead);
      if (row === head) continue;
      Array.from(row.cells).forEach((cell, index) => cell.setAttribute('data-label', labels[index] ?? ''));
    }
  }, [children, settled, slots]);

  // Put the same disclosure into the visible first row before paint. React
  // can replace its host cell as streamed or highlighted text changes.
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table || !slots || !fallbackRef.current) return;
    const rows = Array.from(table.rows).filter(row => row !== slots.row);
    const head = rows[0];
    const cardCell = phone && table.hasAttribute('data-cards')
      ? rows.find(row => row !== head && row.parentElement !== table.tHead && row.cells.length > 0)?.cells[0]
      : undefined;
    const anchorRow = rows.filter(row => row.parentElement === table.tHead).at(-1) ?? head;
    const headerCell = head?.cells[head.cells.length - 1];
    const host = cardCell ?? headerCell ?? fallbackRef.current;
    if (slots.trigger.parentElement !== host) host.append(slots.trigger);

    if (expanded && !cardCell && headerCell && anchorRow) {
      slots.cell.colSpan = rows.reduce((width, row) =>
        Math.max(width, Array.from(row.cells).reduce((sum, cell) => sum + cell.colSpan, 0)), 1);
      if (slots.panel.parentElement !== slots.cell) slots.cell.append(slots.panel);
      if (anchorRow.nextElementSibling !== slots.row) anchorRow.after(slots.row);
    } else {
      slots.row.remove();
      if (expanded && slots.panel.parentElement !== host) host.append(slots.panel);
      if (!expanded) slots.panel.remove();
    }
  }, [children, expanded, phone, settled, slots]);

  const { copy: copyText, result, status, swapKey } = useMarkdownCopyFeedback();
  const copyLabel = result === 'copied' ? 'Copied' : result === 'failed' ? 'Couldn’t copy' : 'Copy';
  const copy = (event: React.MouseEvent<HTMLButtonElement>) => {
    const table = tableRef.current;
    if (table) void copyText(event, tableAsMarkdown(table));
  };

  const download = () => {
    const table = tableRef.current;
    if (!table) return;
    downloadText('table.md', tableAsMarkdown(table), 'text/markdown;charset=utf-8');
  };

  return (
    <div className="michi-table-feature" data-michi-table-feature onKeyDown={event => {
      if (event.key === 'Escape' && expanded && !fullscreen) {
        event.stopPropagation();
        setExpanded(false);
        triggerRef.current?.focus();
      }
    }}>
      <div className="michi-table-fallback" ref={fallbackRef} />
      {slots && createPortal(
        <button type="button" ref={triggerRef} className="t-icon-btn" aria-label="Table actions"
          title="Table actions" aria-expanded={expanded} aria-controls={expanded ? controlsId : undefined}
          onClick={() => setExpanded(value => !value)}>
          <MoreIcon />
        </button>, slots.trigger)}
      {slots && expanded && createPortal(
        <div id={controlsId} role="group" aria-label="Table actions" className="michi-table-controls" data-michi-table-controls>
          <button className="t-text-btn" aria-label="Copy table" onClick={copy} type="button">
            <GlyphSwap key={swapKey} glyph={result === 'copied' ? 'check' : 'copy'} justify="center">
              {result === 'copied' ? <CheckIcon /> : <CopyIcon />}
            </GlyphSwap>
            <span className="michi-table-copy-label"><LabelSwap key={swapKey} k={result}>{copyLabel}</LabelSwap></span>
          </button>
          <button className="t-text-btn" aria-label="Download table" onClick={download} type="button">
            <ExportIcon /> Download
          </button>
          <button className="t-text-btn" aria-label="View table fullscreen" onClick={() => setFullscreen(true)} type="button">
            <MaximizeIcon /> Fullscreen
          </button>
        </div>, slots.panel)}
      {!fullscreen && <span className="sr-only" role="status">{status}</span>}
      <div ref={scrollRef} className="michi-table-scroll">
        <table
          {...props}
          ref={tableRef}
          className={settled ? 'michi-table-settled' : undefined}
        >
          {children}
        </table>
      </div>

      <AnimatePresence>
        {fullscreen && tableRef.current && (
          <TableLightbox
            key="fullscreen"
            sourceTable={tableRef.current}
            onClose={() => setFullscreen(false)}
            onCopy={copy}
            swapKey={swapKey}
            copied={result === 'copied'}
            copyLabel={copyLabel}
            status={status}
            onDownload={download}
            zoomFrom={{ frame: scrollRef.current, content: tableRef.current, parts: TABLE_CELLS }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
