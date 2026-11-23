import { useMemo, useRef, useState } from 'react';
import { artifactPreviewSrcdoc } from './artifacts/artifactPreviewDocument';

const frameStyle = { display: 'block', width: '100%', height: '100%', border: 0 };

export function FileHtmlPreview({ title, content }: { title: string; content: string }) {
  const srcDoc = useMemo(() => artifactPreviewSrcdoc(content), [content]);
  const loaded = useRef(false);
  const [left, setLeft] = useState(false);
  if (left) return <button type="button" className="t-text-btn" onClick={() => { loaded.current = false; setLeft(false); }}>Reload preview</button>;
  return <iframe title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcDoc} style={frameStyle} onLoad={() => {
    if (loaded.current) setLeft(true);
    loaded.current = true;
  }} />;
}

export function FilePdfPreview({ title, dataUrl }: { title: string; dataUrl: string }) {
  if (!dataUrl.startsWith('data:application/pdf;base64,')) return <p role="alert">Invalid PDF preview</p>;
  return <object aria-label={title} type="application/pdf" data={dataUrl} style={frameStyle}>
    <a href={dataUrl} download={title}>Download PDF</a>
  </object>;
}
