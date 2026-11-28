import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { drawMermaid } from '../lib/mermaidDiagram';
import { leaveOverlaysEvent } from '../state/appEvents';
import { CheckIcon, CopyIcon, MaximizeIcon } from './terminal/icons';
import { ModalShell } from './ui/ModalShell';

/** The width a diagram is drawn at (its viewBox), which CSS keeps it near: a
 *  wide one shrinks only so far, then scrolls. */
function naturalWidth(svg: string): number | null {
  const box = svg.match(/<svg\b[^>]*?\sviewBox="[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)/)?.[1];
  const width = box ? Number(box) : NaN;
  return Number.isFinite(width) && width > 0 ? width : null;
}

/** The same SVG under its own ids: Mermaid scopes a diagram's styles and
 *  arrowheads to its id, and the inline copy stays in the document. */
function withOwnIds(svg: string, suffix: string): string {
  const id = svg.match(/<svg\b[^>]*?\sid="([^"]+)"/)?.[1];
  return id ? svg.split(id).join(`${id}-${suffix}`) : svg;
}

function DiagramLightbox({ svg, style, onClose }: { svg: string; style: React.CSSProperties; onClose: () => void }) {
  // A notification's click opens its target over the pane this sits on.
  useEffect(() => leaveOverlaysEvent.subscribe(() => onClose()), [onClose]);
  const html = useMemo(() => withOwnIds(svg, 'full'), [svg]);
  return (
    <ModalShell
      open
      onClose={onClose}
      title="Diagram"
      aria-label="Diagram fullscreen"
      width={1400}
      maxHeight="88vh"
      captureEscape
    >
      <div className="michi-mermaid-lightbox term-scrollbar">
        <div className="michi-mermaid-svg" role="img" aria-label="Diagram" style={style} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </ModalShell>
  );
}

/**
 * A finished ```mermaid fence in an answer, drawn as its diagram. Until the
 * diagram is drawn, and when it cannot be, the fence stays the code block it
 * is (`fallback`), so nothing is lost. Copy copies the source; fullscreen
 * shows the diagram larger.
 */
export default function MarkdownMermaidBlock({ source, fallback }: { source: string; fallback: React.ReactNode }) {
  const [drawn, setDrawn] = useState<{ source: string; svg: string } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const { result, status, copy } = useCopyFeedback();
  const closeFullscreen = useCallback(() => setFullscreen(false), []);

  useEffect(() => {
    let live = true;
    drawMermaid(source).then(
      (svg) => { if (live) setDrawn({ source, svg }); },
      () => { /* Not drawable: the code block stays. */ },
    );
    return () => { live = false; };
  }, [source]);

  const svg = drawn?.source === source ? drawn.svg : null;
  const style = useMemo(() => {
    const width = svg ? naturalWidth(svg) : null;
    return (width ? { '--mermaid-width': `${width}px` } : {}) as React.CSSProperties;
  }, [svg]);

  if (!svg) return <>{fallback}</>;
  const copied = result === 'copied';
  return (
    <div className="michi-mermaid-block" data-michi-mermaid>
      <div className="michi-code-actions">
        <button
          aria-label="Copy diagram source"
          className={copied ? 'michi-code-copy is-copied' : 'michi-code-copy'}
          onClick={() => { void copy(source); }}
          title="Copy source"
          type="button"
        >
          {copied ? <CheckIcon size="lg" /> : <CopyIcon size="lg" />}
        </button>
        <button
          aria-label="View diagram fullscreen"
          className="michi-code-copy"
          onClick={() => setFullscreen(true)}
          title="Full screen"
          type="button"
        >
          <MaximizeIcon size="lg" />
        </button>
      </div>
      <span className="sr-only" role="status">{status}</span>
      <div className="michi-mermaid-scroll term-scrollbar">
        <div
          aria-label="Diagram"
          className="michi-mermaid-svg"
          dangerouslySetInnerHTML={{ __html: svg }}
          role="img"
          style={style}
        />
      </div>
      <AnimatePresence>
        {fullscreen && (
          <DiagramLightbox key="fullscreen" svg={svg} style={style} onClose={closeFullscreen} />
        )}
      </AnimatePresence>
    </div>
  );
}
