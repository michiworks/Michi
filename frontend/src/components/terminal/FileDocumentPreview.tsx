import { useMemo, useRef, useState } from 'react';
import { artifactPreviewSrcdoc } from './artifacts/artifactPreviewDocument';
import { NOTE_BRIDGE_SCRIPT } from './pageview/noteBridge';
import { SteadyFrame } from './pageview/SteadyFrame';
import './pageview/pageview.css';

const noFrameRef = () => {};

/** An HTML file as it opens. Read again after a change, it stays where it was scrolled (SteadyFrame, as a saved page). */
export function FileHtmlPreview({ title, content }: { title: string; content: string }) {
  const srcDoc = useMemo(() => artifactPreviewSrcdoc(content, NOTE_BRIDGE_SCRIPT), [content]);
  const loaded = useRef(false);
  const [left, setLeft] = useState(false);
  if (left) return <button type="button" className="t-text-btn" onClick={() => { loaded.current = false; setLeft(false); }}>Reload preview</button>;
  // SteadyFrame tells of the first version's load, then only of a load that took the frame somewhere else.
  return <SteadyFrame title={title} srcdoc={srcDoc} frameRef={noFrameRef} onLoad={() => {
    if (loaded.current) setLeft(true);
    loaded.current = true;
  }} />;
}

export function FilePdfPreview({ title, dataUrl }: { title: string; dataUrl: string }) {
  if (!dataUrl.startsWith('data:application/pdf;base64,')) return <p role="alert">Invalid PDF preview</p>;
  return <object aria-label={title} type="application/pdf" data={dataUrl} style={{ display: 'block', width: '100%', height: '100%', border: 0 }}>
    <a href={dataUrl} download={title}>Download PDF</a>
  </object>;
}
