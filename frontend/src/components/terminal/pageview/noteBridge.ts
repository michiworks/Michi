/**
 * The pinned notes bridge of a saved HTML page (docs/features/unified-pages.md,
 * "Pinned notes"). The page runs in the Artifacts preview sandbox, an opaque
 * origin Michi cannot reach into, so a small script goes into its document
 * ahead of the page's own markup (artifactPreviewSrcdoc) and answers over
 * postMessage: in pick mode it outlines the element under the pointer and
 * reports the one clicked, swallowing the click so the prototype does not act
 * on it; given the page's element anchors it finds each element and reports
 * where its pin goes, again when the page scrolls, resizes or changes. It
 * also says how far the page is scrolled and scrolls a new document there, so
 * a file read again takes the old one's place (SteadyFrame.tsx).
 *
 * Only the viewer's full frame carries the bridge, and a file's preview
 * (FileDocumentPreview.tsx), for its scroll place alone; thumbnails and cards
 * do not. The page's own scripts share the frame's window and could post the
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
export interface BridgeSpot { key: string; fit: SpotFit; x?: number; y?: number; shown?: boolean; moved?: string; box?: SpotBox }
/** The element of a changed place, in the frame's viewport: its versions open under it. */
export interface SpotBox { left: number; top: number; right: number; bottom: number }
/** How far the page, or an element of it that scrolls, is scrolled; the page itself has no selector. */
export interface ScrollPlace { selector: string; x: number; y: number }
export type BridgeMessage =
  | { type: 'ready' }
  | { type: 'picked'; anchor: ElementAnchor; x: number; y: number }
  | { type: 'spots'; spots: BridgeSpot[] }
  | { type: 'scrolled'; places: ScrollPlace[] }
  /** The document is loaded, painted and scrolled as asked. */
  | { type: 'settled' }
  | { type: 'escape' };
export type BridgeCommand =
  | { type: 'pick'; on: boolean }
  /** `edited`: a Bot changed this place, so its selector alone finds it, and its mark goes to its corner. */
  | { type: 'anchors'; anchors: Array<Omit<ElementAnchor, 'kind' | 'hash'> & { key: string; edited?: true }> }
  /** Outlines the element of a changed place while its versions are open. */
  | { type: 'outline'; key: string | null }
  | { type: 'settle'; places: ScrollPlace[] }
  | { type: 'reveal'; key: string };

const MARK = 'michiNotes';
const MAX_SPOTS = 500;
const MAX_SCROLLED = 20;

export function postBridge(frame: HTMLIFrameElement | null, command: BridgeCommand): void {
  // The frame's origin is opaque, so no target origin can name it.
  frame?.contentWindow?.postMessage({ [MARK]: 1, ...command }, '*');
}

const num = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readBox(value: unknown): { box?: SpotBox } {
  const box = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return num(box.left) && num(box.top) && num(box.right) && num(box.bottom) ? { box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } } : {};
}

/** A message from the bridge, checked field by field; null for anything else the frame posts. */
export function readBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object' || (data as Record<string, unknown>)[MARK] !== 1) return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case 'ready': return { type: 'ready' };
    case 'escape': return { type: 'escape' };
    case 'settled': return { type: 'settled' };
    case 'scrolled': {
      if (!Array.isArray(message.places) || message.places.length > MAX_SCROLLED) return null;
      const places: ScrollPlace[] = [];
      for (const raw of message.places as unknown[]) {
        const place = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
        if (!place || typeof place.selector !== 'string' || place.selector.length > NOTE_ANCHOR_LIMITS.selector || !num(place.x) || !num(place.y)) return null;
        places.push({ selector: place.selector, x: place.x, y: place.y });
      }
      return { type: 'scrolled', places };
    }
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
          : { key: spot.key, fit: spot.fit as SpotFit, x: spot.x, y: spot.y, shown: spot.shown === true, ...readBox(spot.box),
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
var K='michiNotes',top=window.parent,picking=false,outline=null,cursor=null,anchors=[],found=[],last='',pending=false,timer=0,frame=null,framed=null,scrolls=[];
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
if(same&&(a.edited||!a.text||norm(el.textContent)===a.text))return{el:el,fit:'pinned'};
if(a.text){var all=document.getElementsByTagName(a.tag),hit=null,n=0;for(var i=0;i<all.length&&n<2;i++){if(norm(all[i].textContent)===a.text){hit=all[i];n++}}if(n===1)return{el:hit,fit:'pinned',moved:true}}
return same?{el:el,fit:'changed'}:null}
function resolveAll(){found=anchors.map(find);schedule()}
function report(){pending=false;var spots=[];for(var i=0;i<anchors.length;i++){var a=anchors[i],f=found[i];
if(!f||!f.el.isConnected){spots.push({key:a.key,fit:'lost'});continue}
var r=f.el.getBoundingClientRect(),b=a.edited?extent(f.el,r):r,x=a.edited?b.right:r.left+a.x*r.width,y=a.edited?b.top:r.top+a.y*r.height;
var spot={key:a.key,fit:f.fit,x:x,y:y,shown:(r.width>0||r.height>0)&&(a.edited?r.bottom>=0&&r.right>=0&&r.left<=innerWidth:x>=0&&y>=0&&x<=innerWidth)&&y<=innerHeight};
if(a.edited)spot.box={left:b.left,top:b.top,right:b.right,bottom:b.bottom};if(f.moved)spot.moved=selectorOf(f.el);spots.push(spot)}
outlined();var s=JSON.stringify(spots);if(s===last)return;last=s;post({type:'spots',spots:spots})}
function extent(el,r){var s=getComputedStyle(el);if(s.backgroundImage!=='none'||!/^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor)||parseFloat(s.borderTopWidth))return r;
var g=document.createRange();g.selectNodeContents(el);var b=g.getBoundingClientRect();return b.width&&b.height?b:r}
function fixed(css){var d=document.createElement('div');d.setAttribute('data-michi-notes','');d.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;display:none;'+css;(document.body||document.documentElement).appendChild(d);return d}
function outlined(){var f=null;for(var i=0;i<anchors.length;i++)if(anchors[i].key===framed)f=found[i];if(!f||!f.el.isConnected){if(frame)frame.style.display='none';return}
if(!frame||!frame.isConnected)frame=fixed('border:2px solid #e8b84a;border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,.45);');
var b=extent(f.el,f.el.getBoundingClientRect()),s=frame.style;s.display='block';s.left=b.left-6+'px';s.top=b.top-6+'px';s.width=b.width+12+'px';s.height=b.height+12+'px'}
function scrolled(e){schedule();var el=e.target===document||e.target===document.documentElement||e.target===document.body&&document.scrollingElement===document.body?null:e.target;
if(el&&el.nodeType!==1)return;var p=el?{selector:selectorOf(el),x:el.scrollLeft,y:el.scrollTop}:{selector:'',x:scrollX,y:scrollY};
scrolls=scrolls.filter(function(o){return o.selector!==p.selector}).concat(p).slice(-20);post({type:'scrolled',places:scrolls})}
function settle(places){function put(){places.forEach(function(p){var el=null;try{el=p.selector?document.querySelector(p.selector):window}catch(e){}if(el)el.scrollTo({left:p.x,top:p.y,behavior:'instant'})})}
var sent=false;function done(){if(sent)return;sent=true;put();post({type:'settled'})}
function painted(){put();requestAnimationFrame(function(){requestAnimationFrame(done)});setTimeout(done,150)}
put();if(document.readyState==='complete')painted();else addEventListener('load',painted)}
function schedule(){if(pending)return;pending=true;requestAnimationFrame(report)}
function target(e){var el=document.elementFromPoint(e.clientX,e.clientY);return !el||el===document.documentElement||ours(el)?null:el}
function setPicking(on){picking=on;if(on&&!cursor){cursor=document.createElement('style');cursor.setAttribute('data-michi-notes','');cursor.textContent='*{cursor:crosshair!important}';(document.head||document.documentElement).appendChild(cursor)}
if(!on){if(cursor){cursor.remove();cursor=null}if(outline)outline.style.display='none'}}
function ring(){return outline||(outline=fixed('border:2px solid #3b6fd8;border-radius:3px;background:rgba(59,111,216,0.08);'))}
function move(e){if(!picking)return;var el=target(e),o=ring();if(!el){o.style.display='none';return}var r=el.getBoundingClientRect();o.style.display='block';o.style.left=r.left+'px';o.style.top=r.top+'px';o.style.width=r.width+'px';o.style.height=r.height+'px'}
function swallow(e){if(!picking)return;e.preventDefault();e.stopImmediatePropagation()}
['pointerdown','mousedown','pointerup','mouseup','dblclick','auxclick','contextmenu','submit'].forEach(function(t){addEventListener(t,swallow,true)});
addEventListener('click',function(e){if(!picking)return;swallow(e);var el=target(e);if(el)post({type:'picked',anchor:describe(el,e.clientX,e.clientY),x:e.clientX,y:e.clientY})},true);
addEventListener('mousemove',move,true);
addEventListener('keydown',function(e){if(e.key==='Escape'&&picking){swallow(e);post({type:'escape'})}},true);
addEventListener('scroll',scrolled,true);addEventListener('resize',schedule);addEventListener('load',resolveAll);
addEventListener('message',function(e){if(e.source!==top)return;var d=e.data;if(!d||d[K]!==1)return;
if(d.type==='pick')setPicking(!!d.on);
else if(d.type==='settle'&&Array.isArray(d.places))settle(d.places);
else if(d.type==='outline'){framed=d.key;outlined()}
else if(d.type==='anchors'&&Array.isArray(d.anchors)){anchors=d.anchors;last='';resolveAll()}
else if(d.type==='reveal'){for(var i=0;i<anchors.length;i++){if(anchors[i].key===d.key&&found[i]&&found[i].el.isConnected){found[i].el.scrollIntoView({block:'center',behavior:'smooth'});break}}}});
function watch(){if(!window.MutationObserver)return;new MutationObserver(function(list){for(var i=0;i<list.length;i++){var m=list[i],t=m.target.nodeType===1?m.target:m.target.parentElement;if(!ours(t)&&!(m.addedNodes.length===1&&ours(m.addedNodes[0]))&&!(m.removedNodes.length===1&&ours(m.removedNodes[0]))){clearTimeout(timer);timer=setTimeout(resolveAll,150);return}}}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true})}
setInterval(function(){if(anchors.length)schedule()},800);
if(document.readyState==='loading')addEventListener('DOMContentLoaded',function(){watch();post({type:'ready'})});else{watch();post({type:'ready'})}
})();`;

export const NOTE_BRIDGE_SCRIPT = `<script data-michi-notes>${BRIDGE}</script>`;
