import { useCallback, type ReactNode, type RefObject } from 'react';
import { useDiffViewPrefs } from '../../state/prefs';
import { filePreviewKind } from '../../lib/filePreviewKind';
import { FileHtmlPreview, FilePdfPreview } from './FileDocumentPreview';
import FileMarkdownView from './FileMarkdownView';
import FileOutline from './FileOutline';
import FileSourceView from './FileSourceView';
import PaneFind from './PaneFind';
import { collectFileRanges } from './paneFindMatches';
import { usePaneFindCommand } from './usePaneFindCommand';
import './FileFrame.css';

/** A file that has been read, as its views draw it. */
export interface ShownFile {
  name: string;
  extension: string;
  format: 'text' | 'image' | 'pdf';
  /** Text, or an image's or a PDF's typed data URL. */
  content: string;
  imageSize?: { width: number; height: number };
}

export type FileView = 'markdown' | 'html' | 'pdf' | 'image' | 'source';

/** Which view a file opens in: what it is, and, where it has two, the one chosen. */
export function fileViewOf(file: Pick<ShownFile, 'extension' | 'format'>, viewMode: 'rendered' | 'source'): FileView {
  if (file.format !== 'text') return file.format;
  const kind = filePreviewKind(`file.${file.extension}`);
  return viewMode === 'rendered' && (kind === 'markdown' || kind === 'html') ? kind : 'source';
}

/** Whether a file reads both rendered and as source. */
export function hasTwoViews(file: Pick<ShownFile, 'extension' | 'format'>): boolean {
  return fileViewOf(file, 'rendered') !== fileViewOf(file, 'source');
}

interface FileFrameProps {
  /** The pane whose ⌘F this is. */
  paneId: string;
  focused: boolean;
  file: ShownFile | null;
  view: FileView | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** A read is in flight behind what is shown. */
  busy: boolean;
  surface: string;
  targetLine?: number | null;
  /** How wide the text runs where the pane is alone; null fills the pane. */
  contentMaxWidth?: number | null;
  /** The scroller's own marks (data-file-body, data-files-preview). */
  scrollProps?: Record<`data-${string}`, string>;
  /** What is drawn in the scroller before the file: its selection bar, a loading note, a failed read. */
  children?: ReactNode;
}

/**
 * A file, as the File pane and the Files pane's preview show it: its view in
 * one scroller, its contents beside it (Markdown) and ⌘F over it.
 */
export default function FileFrame({ paneId, focused, file, view, scrollRef, busy, surface, targetLine = null, contentMaxWidth = null, scrollProps, children }: FileFrameProps) {
  const { wrap } = useDiffViewPrefs();
  const find = usePaneFindCommand(paneId, focused);
  const { close } = find;
  const closeFind = useCallback(() => {
    close();
    scrollRef.current?.focus({ preventScroll: true });
  }, [close, scrollRef]);
  const searchable = view === 'markdown' || view === 'source';
  return (
    <div className="file-frame" data-view={view ?? undefined} data-measured={contentMaxWidth !== null || undefined}
      style={contentMaxWidth !== null ? { '--file-measure': `${contentMaxWidth}px` } as React.CSSProperties : undefined}>
      <div ref={scrollRef} className="file-frame__scroll term-scrollbar" tabIndex={-1} aria-busy={busy || undefined} {...scrollProps}>
        {children}
        {file && view === 'markdown' && <FileMarkdownView text={file.content} />}
        {file && view === 'html' && <FileHtmlPreview title={file.name} content={file.content} />}
        {file && view === 'pdf' && <FilePdfPreview title={file.name} dataUrl={file.content} />}
        {file && view === 'image' && <div className="file-image"><img {...file.imageSize} src={file.content} alt={file.name} /></div>}
        {file && view === 'source' && <FileSourceView content={file.content} language={file.extension} wrap={wrap} surface={surface} targetLine={targetLine} />}
      </div>
      {file && view === 'markdown' && <FileOutline rootRef={scrollRef} content={file.content} />}
      {searchable && <PaneFind open={find.open} focusNonce={find.focusNonce} rootRef={scrollRef} onClose={closeFind} collect={collectFileRanges} />}
    </div>
  );
}
