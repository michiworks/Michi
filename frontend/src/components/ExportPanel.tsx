import { LoadingNote } from './ui/Loading';
import { useOverlayRead } from './ui/useOverlayRead';
import MarkdownContent from './MarkdownContent';
import { TERM_PROSE_CLASS } from './markdownProse';
import { DrawerShell } from './ui/DrawerShell';
import { Button } from './ui/controls';
import './ExportPanel.css';

export type ExportPanelState =
  | { kind: 'idle' }
  | { kind: 'loading'; projectName: string; exportTitle: string }
  | { kind: 'done'; projectName: string; exportTitle: string; markdown: string; suggestedFilename: string }
  | { kind: 'error'; projectName: string; exportTitle: string; error: string };

interface ExportPanelProps {
  open: boolean;
  state: ExportPanelState;
  onClose(): void;
  onSave(): void;
}

/** The shared prose colours, with Export's own inline-code padding and corners. */
const PANEL_PROSE = `${TERM_PROSE_CLASS} [&_code]:px-1 [&_code]:rounded-(--ui-radius-sm)`;

/** The lines buildTranscriptMarkdown (lib/exportWorkspace.ts) starts a file with. */
const TRANSCRIPT_HEAD = /^# (.+)\n\nWorkspace: (.+)\nExported: (\S+)\n(?:Folder: (.+)\n)?\n/;

/**
 * A transcript as the panel shows it: its first lines set as a title and one
 * readable line. The saved file keeps them as they are. A digest has no such
 * lines and shows whole.
 */
export function transcriptPreview(markdown: string): { head: { title: string; meta: string } | null; body: string } {
  const match = TRANSCRIPT_HEAD.exec(markdown);
  const exported = match ? new Date(match[3]) : null;
  if (!match || !exported || Number.isNaN(exported.getTime())) return { head: null, body: markdown };
  const date = exported.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return { head: { title: match[1], meta: [match[2], date, match[4]].filter(Boolean).join(' · ') }, body: markdown.slice(match[0].length) };
}

export default function ExportPanel({ open, state, onClose, onSave }: ExportPanelProps) {
  const read = useOverlayRead(open && state.kind === 'loading', open ? (state.kind === 'idle' ? 'Export' : state.exportTitle) : null);
  const preview = state.kind === 'done' ? transcriptPreview(state.markdown) : null;
  return (
    <DrawerShell open={open} onClose={onClose} title="Export" width={560} headerActions={
      <Button variant="primary" onClick={onSave} disabled={state.kind !== 'done'} className="export-save">Save as…</Button>
    }>
      {/* body */}
      <div
        className="term-scrollbar"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
        }}
      >
        {state.kind === 'idle' && (
          <div
            style={{
              padding: '40px 20px',
              textAlign: 'center',
              fontSize: 'var(--fs-md)',
              color: 'var(--term-muted)',
              fontStyle: 'italic',
            }}
          >
            No export yet. Trigger Export from a thread menu.
          </div>
        )}

        {state.kind === 'error' && (
          <div role="alert" style={{ padding: '12px 20px 20px' }}>
            <div
              style={{
                fontSize: 'var(--fs-md)',
                fontWeight: 600,
                color: 'var(--term-danger-text)',
                marginBottom: 8,
              }}
            >
              Export failed
            </div>
            <div
              style={{
                fontSize: 'var(--fs-sm)',
                color: 'var(--term-muted)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {state.error}
            </div>
          </div>
        )}

        {state.kind === 'loading' && (
          <LoadingNote className="p-5" label={read.showLabel ? 'Loading conversation history…' : ''} />
        )}

        {preview && (
          <div className={read.arrived ? 'overlay-read-arrived' : undefined} style={{ padding: '12px 20px 20px' }}>
            {preview.head && <header className="export-head">
              <h1>{preview.head.title}</h1>
              <p>{preview.head.meta}</p>
            </header>}
            <MarkdownContent text={preview.body} className={PANEL_PROSE} />
          </div>
        )}
      </div>
    </DrawerShell>
  );
}
