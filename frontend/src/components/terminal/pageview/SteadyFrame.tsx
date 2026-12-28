/**
 * The viewer's HTML frame, which a new version of the file replaces without a
 * blink (docs/features/bots.md, E4). A frame cannot change its document in
 * place: it goes blank and back to the top. So the new document loads in a
 * frame of its own under the one on screen, is scrolled to where that one is,
 * and takes its place once it is painted.
 */
import { useEffect, useRef, useState, type Ref } from 'react';
import { postBridge, readBridgeMessage, type ScrollPlace } from './noteBridge';

/** A page that never says it is ready is shown all the same. */
const WAIT_MS = 3_000;

interface Doc { id: number; srcdoc: string }

export function SteadyFrame({ srcdoc, title, frameRef, onLoad }: {
  srcdoc: string;
  title: string;
  /** The frame on screen. */
  frameRef: Ref<HTMLIFrameElement>;
  onLoad: () => void;
}) {
  const [docs, setDocs] = useState<{ shown: Doc; next: Doc | null }>({ shown: { id: 0, srcdoc }, next: null });
  const { shown, next } = docs;
  if ((next ?? shown).srcdoc !== srcdoc) {
    // The one on screen again: the one on its way is not needed.
    setDocs({ shown, next: shown.srcdoc === srcdoc ? null : { id: (next ?? shown).id + 1, srcdoc } });
  }
  const box = useRef<HTMLDivElement>(null);
  const places = useRef<ScrollPlace[]>([]);

  const nextId = next?.id;
  useEffect(() => {
    const frameOf = (id: number | undefined) => (id === undefined ? null : box.current?.querySelector<HTMLIFrameElement>(`iframe[data-doc="${id}"]`) ?? null);
    const coming = frameOf(nextId);
    const swap = () => setDocs((now) => (now.next?.id === nextId && now.next ? { shown: now.next, next: null } : now));
    const onMessage = (event: MessageEvent) => {
      const from = event.source;
      if (!from) return;
      const message = readBridgeMessage(event.data);
      if (message?.type === 'scrolled' && from === frameOf(shown.id)?.contentWindow) places.current = message.places;
      if (!coming || from !== coming.contentWindow) return;
      if (message?.type === 'ready') postBridge(coming, { type: 'settle', places: places.current });
      if (message?.type === 'settled') swap();
    };
    window.addEventListener('message', onMessage);
    const timer = coming ? window.setTimeout(swap, WAIT_MS) : 0;
    return () => { window.removeEventListener('message', onMessage); window.clearTimeout(timer); };
  }, [shown.id, nextId]);

  // The order never changes: a frame moved in the document loads again.
  return (
    <div ref={box} className="pv-frames">
      {[shown, ...(next ? [next] : [])].map((doc) => {
        const on = doc === shown;
        return (
          <iframe key={doc.id} ref={on ? frameRef : undefined} data-doc={doc.id} data-mode="full" className="pv-frame" title={title} sandbox="allow-scripts"
            referrerPolicy="no-referrer" srcDoc={doc.srcdoc} onLoad={on ? onLoad : undefined} {...(on ? {} : { 'data-next': '', 'aria-hidden': true, tabIndex: -1 })} />
        );
      })}
    </div>
  );
}
