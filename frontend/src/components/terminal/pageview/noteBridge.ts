/**
 * The pinned notes bridge of a saved HTML page (docs/features/unified-pages.md,
 * "Pinned notes"). The page runs in the Artifacts preview sandbox, an opaque
 * origin Michi cannot reach into, so a small script goes into its document
 * ahead of the page's own markup (artifactPreviewSrcdoc) and answers over
 * postMessage: in pick mode it outlines the element under the pointer and
 * reports the one clicked, swallowing the click so the prototype does not act
 * on it; given the page's element anchors it finds each element and reports
 * where its pin goes, again when the page scrolls, resizes or changes.
 *
 * Only the viewer's full frame carries the bridge; thumbnails and cards do
 * not. The page's own scripts share the frame's window and could post the
 * same messages: the viewer checks the shape of every message, and the worst
 * a page can do is misplace the pins on itself.
 */
import { NOTE_ANCHOR_LIMITS, parseNoteAnchor, type NoteAnchor } from 'michi-shared';

export type ElementAnchor = Extract<NoteAnchor, { kind: 'element' }>;
export type SpotFit = 'pinned' | 'changed' | 'lost';
/**
 * Where an element anchor's pin goes, in the frame's viewport; `shown` while that point is inside it. `moved`: the
 * element was found by its words elsewhere, and this is its selector now.
 */
export interface BridgeSpot { key: string; fit: SpotFit; x?: number; y?: number; shown?: boolean; moved?: string }
export type BridgeMessage =
  | { type: 'ready' }
  | { type: 'picked'; anchor: ElementAnchor; x: number; y: number }
  | { type: 'spots'; spots: BridgeSpot[] }
  | { type: 'escape' };
export type BridgeCommand =
  | { type: 'pick'; on: boolean }
  | { type: 'anchors'; anchors: Array<Omit<ElementAnchor, 'kind' | 'hash'> & { key: string }> }
  | { type: 'reveal'; key: string };

const MARK = 'michiNotes';
const MAX_SPOTS = 500;

export function postBridge(frame: HTMLIFrameElement | null, command: BridgeCommand): void {
  // The frame's origin is opaque, so no target origin can name it.
  frame?.contentWindow?.postMessage({ [MARK]: 1, ...command }, '*');
}

const num = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A message from the bridge, checked field by field; null for anything else the frame posts. */
export function readBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object' || (data as Record<string, unknown>)[MARK] !== 1) return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case 'ready': return { type: 'ready' };
    case 'escape': return { type: 'escape' };
    case 'picked': {
      const picked = message.anchor && typeof message.anchor === 'object' ? message.anchor as Record<string, unknown> : null;
      const anchor = picked && parseNoteAnchor({
        kind: 'element', selector: picked.selector, tag: picked.tag, x: picked.x, y: picked.y,
        ...(typeof picked.text === 'string' && picked.text ? { text: picked.text } : {}),
      });
      return anchor?.kind === 'element' && num(message.x) && num(message.y) ? { type: 'picked', anchor, x: message.x, y: message.y } : null;
    }
    case 'spots': {
      if (!Array.isArray(message.spots) || message.spots.length > MAX_SPOTS) return null;
      const spots: BridgeSpot[] = [];
      for (const raw of message.spots as unknown[]) {
        const spot = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
        if (!spot || typeof spot.key !== 'string' || !['pinned', 'changed', 'lost'].includes(spot.fit as string)) return null;
        spots.push(spot.fit === 'lost' || !num(spot.x) || !num(spot.y)
          ? { key: spot.key, fit: 'lost' }
          : { key: spot.key, fit: spot.fit as SpotFit, x: spot.x, y: spot.y, shown: spot.shown === true,
            ...(typeof spot.moved === 'string' && spot.moved && spot.moved.length <= NOTE_ANCHOR_LIMITS.selector ? { moved: spot.moved } : {}) });
      }
      return { type: 'spots', spots };
    }
    default: return null;
  }
}

/**
 * The bridge itself, as the frame runs it. Plain ES2017 in one script; it
 * keeps no state the page can see but the outline and cursor style it adds
 * while picking (both marked data-michi-notes and ignored by its own observer).
 */
const BRIDGE = String.raw`(function(){
var K='michiNotes',top=window.parent,picking=false,outline=null,cursor=null,anchors=[],found=[],last='',pending=false,timer=0;
function post(m){m[K]=1;try{top.postMessage(m,'*')}catch(e){}}
function norm(t){return String(t||'').replace(/\s+/g,' ').trim().slice(0,120)}
function esc(v){return window.CSS&&CSS.escape?CSS.escape(v):String(v).replace(/[^a-zA-Z0-9_-]/g,'\\$&')}
function clamp(v){return v<0?0:v>1?1:v}
function unique(s){try{return document.querySelectorAll(s).length===1}catch(e){return false}}
function ours(n){return n&&n.nodeType===1&&n.hasAttribute('data-michi-notes')}
function selectorOf(el){var parts=[];for(var n=el;n&&n.nodeType===1&&n!==document.documentElement;n=n.parentElement){
if(n.id&&unique('#'+esc(n.id))){parts.unshift('#'+esc(n.id));break}
var tag=n.tagName.toLowerCase(),part=tag,p=n.parentElement;
if(p&&tag!=='body'){var same=0,at=0;for(var c=p.firstElementChild;c;c=c.nextElementSibling){if(c.tagName===n.tagName){same++;if(c===n)at=same}}if(same>1)part+=':nth-of-type('+at+')'}
parts.unshift(part);if(tag==='body'||parts.length>=12)break}
return parts.join(' > ').slice(0,400)}
function describe(el,x,y){var r=el.getBoundingClientRect(),t=norm(el.textContent),a={selector:selectorOf(el),tag:el.tagName.toLowerCase(),x:r.width?clamp((x-r.left)/r.width):0.5,y:r.height?clamp((y-r.top)/r.height):0.5};if(t)a.text=t;return a}
function find(a){var el=null;try{el=document.querySelector(a.selector)}catch(e){}
var same=el&&el.tagName.toLowerCase()===a.tag;
if(same&&(!a.text||norm(el.textContent)===a.text))return{el:el,fit:'pinned'};
if(a.text){var all=document.getElementsByTagName(a.tag),hit=null,n=0;for(var i=0;i<all.length&&n<2;i++){if(norm(all[i].textContent)===a.text){hit=all[i];n++}}if(n===1)return{el:hit,fit:'pinned',moved:true}}
return same?{el:el,fit:'changed'}:null}
function resolveAll(){found=anchors.map(find);schedule()}
function report(){pending=false;var spots=[];for(var i=0;i<anchors.length;i++){var a=anchors[i],f=found[i];
if(!f||!f.el.isConnected){spots.push({key:a.key,fit:'lost'});continue}
var r=f.el.getBoundingClientRect(),x=r.left+a.x*r.width,y=r.top+a.y*r.height;
var spot={key:a.key,fit:f.fit,x:x,y:y,shown:(r.width>0||r.height>0)&&x>=0&&y>=0&&x<=innerWidth&&y<=innerHeight};if(f.moved)spot.moved=selectorOf(f.el);spots.push(spot)}
var s=JSON.stringify(spots);if(s===last)return;last=s;post({type:'spots',spots:spots})}
function schedule(){if(pending)return;pending=true;requestAnimationFrame(report)}
function target(e){var el=document.elementFromPoint(e.clientX,e.clientY);return !el||el===document.documentElement||ours(el)?null:el}
function setPicking(on){picking=on;if(on&&!cursor){cursor=document.createElement('style');cursor.setAttribute('data-michi-notes','');cursor.textContent='*{cursor:crosshair!important}';(document.head||document.documentElement).appendChild(cursor)}
if(!on){if(cursor){cursor.remove();cursor=null}if(outline)outline.style.display='none'}}
function ring(){if(outline)return outline;outline=document.createElement('div');outline.setAttribute('data-michi-notes','');var s=outline.style;s.position='fixed';s.pointerEvents='none';s.zIndex='2147483647';s.border='2px solid #3b6fd8';s.borderRadius='3px';s.background='rgba(59,111,216,0.08)';s.display='none';s.boxSizing='border-box';(document.body||document.documentElement).appendChild(outline);return outline}
function move(e){if(!picking)return;var el=target(e),o=ring();if(!el){o.style.display='none';return}var r=el.getBoundingClientRect();o.style.display='block';o.style.left=r.left+'px';o.style.top=r.top+'px';o.style.width=r.width+'px';o.style.height=r.height+'px'}
function swallow(e){if(!picking)return;e.preventDefault();e.stopImmediatePropagation()}
['pointerdown','mousedown','pointerup','mouseup','dblclick','auxclick','contextmenu','submit'].forEach(function(t){addEventListener(t,swallow,true)});
addEventListener('click',function(e){if(!picking)return;swallow(e);var el=target(e);if(el)post({type:'picked',anchor:describe(el,e.clientX,e.clientY),x:e.clientX,y:e.clientY})},true);
addEventListener('mousemove',move,true);
addEventListener('keydown',function(e){if(e.key==='Escape'&&picking){swallow(e);post({type:'escape'})}},true);
addEventListener('scroll',schedule,true);addEventListener('resize',schedule);addEventListener('load',resolveAll);
addEventListener('message',function(e){if(e.source!==top)return;var d=e.data;if(!d||d[K]!==1)return;
if(d.type==='pick')setPicking(!!d.on);
else if(d.type==='anchors'&&Array.isArray(d.anchors)){anchors=d.anchors;last='';resolveAll()}
else if(d.type==='reveal'){for(var i=0;i<anchors.length;i++){if(anchors[i].key===d.key&&found[i]&&found[i].el.isConnected){found[i].el.scrollIntoView({block:'center',behavior:'smooth'});break}}}});
function watch(){if(!window.MutationObserver)return;new MutationObserver(function(list){for(var i=0;i<list.length;i++){var m=list[i],t=m.target.nodeType===1?m.target:m.target.parentElement;if(!ours(t)&&!(m.addedNodes.length===1&&ours(m.addedNodes[0]))&&!(m.removedNodes.length===1&&ours(m.removedNodes[0]))){clearTimeout(timer);timer=setTimeout(resolveAll,150);return}}}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true})}
setInterval(function(){if(anchors.length)schedule()},800);
if(document.readyState==='loading')addEventListener('DOMContentLoaded',function(){watch();post({type:'ready'})});else{watch();post({type:'ready'})}
})();`;

export const NOTE_BRIDGE_SCRIPT = `<script data-michi-notes>${BRIDGE}</script>`;
