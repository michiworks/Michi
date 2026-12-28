/**
 * A saved page's file or link, drawn wherever a page shows it
 * (docs/features/unified-pages.md): the whole pane (`full`), a result card or
 * picker preview (`thumb`), or inside another page (`embed`). HTML runs in the
 * Artifacts preview's sandbox (artifactPreviewDocument.ts), Markdown reads
 * through FilePane's own view (FileMarkdownView), an image shows whole, a
 * link and any other file offer their one action.
 *
 * Shared by the viewer (lane B) and the picker and result cards (lane C): keep
 * the props as they are; add, don't change.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { fileKindForPath, type PageKind } from 'michi-shared';
import { ArtifactReadError, artifactImageUrl, downloadArtifactFile, fetchArtifactContent } from '../../../services/api/artifacts';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { subscribePageChanges } from '../../../state/pages/pageEvents';
import { openPreferredUrl } from '../../../services/openUrl';
import { artifactPreviewSrcdoc } from '../artifacts/artifactPreviewDocument';
import { filePreviewKind } from '../../../lib/filePreviewKind';
import { FilePdfPreview } from '../FileDocumentPreview';
import FileMarkdownView from '../FileMarkdownView';
import { Button } from '../../ui/controls';
import { NOTE_BRIDGE_SCRIPT } from './noteBridge';
import { SteadyFrame } from './SteadyFrame';
import './pageview.css';

export type ResourceSource = { kind: 'file'; path: string } | { kind: 'link'; url: string };
export type ResourceMode = 'full' | 'thumb' | 'embed';

type Text = { kind: 'loading' } | { kind: 'ready'; text: string } | { kind: 'missing' } | { kind: 'failed'; message: string };

/**
 * The file's text through the workspace read route; images and other files are not read here. It is read again when
 * the workspace's pages change (pageEvents.ts), and stands as it was meanwhile, or when that read fails.
 */
export function useResourceText(workspaceId: string, path: string, wanted: boolean, attempt = 0, pdf = false): Text {
  const [text, setText] = useState<Text>({ kind: 'loading' });
  useEffect(() => {
    if (!wanted || !path) return;
    const controller = new AbortController();
    const { signal } = controller;
    setText({ kind: 'loading' });
    let reading = false;
    /** It changed while a read was out: that one may not have it. */
    let again = false;
    const settle = (next: Text) => {
      if (signal.aborted) return;
      setText((shown) => (shown.kind === 'ready' && (next.kind === 'failed' || (next.kind === 'ready' && next.text === shown.text)) ? shown : next));
      reading = false;
      if (again) read();
    };
    const read = () => {
      again = reading;
      if (reading) return;
      reading = true;
      fetchArtifactContent(workspaceId, path, pdf ? 'contained' : false, signal).then(
        (file) => settle({ kind: 'ready', text: file.content }),
        (error: unknown) => settle(error instanceof ArtifactReadError && error.status === 404
          ? { kind: 'missing' }
          : { kind: 'failed', message: error instanceof Error ? error.message : String(error) }),
      );
    };
    read();
    const stop = subscribePageChanges({ backendConnectionId: backendConnectionIdForWorkspace(workspaceId), workspaceId }, read);
    return () => { stop(); controller.abort(); };
  }, [workspaceId, path, wanted, attempt, pdf]);
  return text;
}

export const resourceKind = (source: ResourceSource): PageKind => (source.kind === 'link' ? 'link' : fileKindForPath(source.path));

/** An HTML page laid out at desktop width and shrunk to its box; it runs, but takes no input. */
function ScaledFrame({ srcdoc, title }: { srcdoc: string; title: string }) {
  const BASE = 1280;
  const RATIO = 0.625;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} className="pv-scaled" style={{ height: width * RATIO }} aria-hidden="true" inert>
      {width > 0 && <iframe title={title} tabIndex={-1} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcdoc}
        style={{ width: BASE, height: BASE * RATIO, transform: `scale(${width / BASE})` }} />}
    </div>
  );
}

export function ResourceBody({ workspaceId, source, mode, markdownSource = false, onMissing, notes }: {
  workspaceId: string;
  source: ResourceSource;
  mode: ResourceMode;
  /** A Markdown file as written, not rendered (the viewer's Source switch). */
  markdownSource?: boolean;
  /** Called with whether the file is gone, as soon as that is known. */
  onMissing?: (missing: boolean) => void;
  /**
   * The viewer's pinned notes (full mode only): the HTML frame carries the notes bridge (noteBridge.ts), and the
   * frame, the rendered Markdown and the image are handed over as they mount, with the file's text once read.
   */
  notes?: {
    frameRef: Ref<HTMLIFrameElement>;
    docRef: Ref<HTMLDivElement>;
    imageRef: Ref<HTMLImageElement>;
    onText: (text: string) => void;
    onFrameLoad: () => void;
    /** What is drawn in place of the file's text: a version being tried (useEditPreview.ts). */
    draw?: (text: string) => string;
  };
}) {
  const [attempt, setAttempt] = useState(0);
  const [imageGone, setImageGone] = useState(false);
  const kind = resourceKind(source);
  const path = source.kind === 'file' ? source.path : '';
  const name = path.split('/').pop() || path;
  const preview = filePreviewKind(path);
  const showFile = kind === 'file' && mode !== 'thumb' && (preview === 'pdf' || preview === 'text');
  const text = useResourceText(workspaceId, path, kind === 'html' || kind === 'markdown' || showFile, attempt, preview === 'pdf');
  const bridged = !!notes && mode === 'full';
  const draw = notes?.draw;
  const drawn = useMemo(() => (text.kind !== 'ready' ? '' : draw ? draw(text.text) : text.text), [text, draw]);
  const srcdoc = useMemo(() => (text.kind === 'ready' && kind === 'html' ? artifactPreviewSrcdoc(drawn, bridged ? NOTE_BRIDGE_SCRIPT : '') : null), [text.kind, drawn, kind, bridged]);
  const missing = text.kind === 'missing' || imageGone;
  useEffect(() => { onMissing?.(missing); }, [missing, onMissing]);
  const onText = notes?.onText;
  useEffect(() => { if (text.kind === 'ready') onText?.(text.text); }, [text, onText]);

  if (source.kind === 'link') {
    return (
      <div className="pv-state" data-mode={mode}>
        <strong>{source.url}</strong>
        {mode !== 'thumb' && <div className="pv-state__actions"><Button size="sm" onClick={() => openPreferredUrl(source.url)}>Open link ↗</Button></div>}
      </div>
    );
  }
  if (missing) {
    if (mode === 'thumb') return <div className="pv-thumb-state" data-state="missing">File missing</div>;
    return (
      <div className="pv-state" data-state="missing" role="status">
        <strong>{name} is missing</strong>
        <p><code>{path}</code> was moved or deleted. Notes on this page are kept.</p>
        <div className="pv-state__actions"><Button size="sm" onClick={() => { setImageGone(false); setAttempt((n) => n + 1); }}>Retry</Button></div>
      </div>
    );
  }
  if (kind === 'image') {
    return (
      <div className="pv-image" data-mode={mode}>
        <img ref={mode === 'full' ? notes?.imageRef : undefined} src={artifactImageUrl(workspaceId, path)} alt={name} onError={() => setImageGone(true)} />
      </div>
    );
  }
  if (kind === 'file' && !showFile) {
    if (mode === 'thumb') return <div className="pv-thumb-state">{name}</div>;
    return (
      <div className="pv-state" data-mode={mode}>
        <strong>{name}</strong>
        <p>This file has no preview here.</p>
        <div className="pv-state__actions"><Button size="sm" onClick={() => void downloadArtifactFile(workspaceId, path)}>Download</Button></div>
      </div>
    );
  }
  if (text.kind === 'loading') return <div className={mode === 'thumb' ? 'pv-thumb-state' : 'pv-state'} role="status">Loading {name}…</div>;
  if (text.kind === 'failed') {
    return <div className="pv-state" role="alert"><strong>Couldn&apos;t show {name}</strong><p>{text.message}</p></div>;
  }
  if (srcdoc) {
    if (mode === 'thumb') return <ScaledFrame srcdoc={srcdoc} title={name} />;
    if (bridged) return <SteadyFrame key={path} srcdoc={srcdoc} title={name} frameRef={notes.frameRef} onLoad={notes.onFrameLoad} />;
    return <iframe className="pv-frame" data-mode={mode} title={name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcdoc} />;
  }
  const body = drawn;
  if (mode === 'thumb') {
    return <div className="pv-thumb-doc" aria-hidden="true"><FileMarkdownView text={body.slice(0, 900)} /></div>;
  }
  if (showFile && preview === 'pdf') return <FilePdfPreview title={name} dataUrl={body} />;
  if (markdownSource || showFile) return <pre className="pv-source term-scrollbar">{body}</pre>;
  return (
    <div className="pv-doc term-scrollbar" data-mode={mode}>
      <div ref={mode === 'full' ? notes?.docRef : undefined} className="pv-doc__text"><FileMarkdownView text={body} /></div>
    </div>
  );
}
