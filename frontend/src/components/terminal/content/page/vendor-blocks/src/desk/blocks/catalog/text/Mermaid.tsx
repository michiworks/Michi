import {useEffect,useState} from 'react';
import type {BlockProps} from '../../types';
import './text.css';
import {L} from '../../../../../shared/i18n';
import {drawMermaid} from '../../../../../../../../../../lib/mermaidDiagram';

/** Drawn by Michi's shared Mermaid (lib/mermaidDiagram), in the page's font and palette. Michi's chat block brings its own chrome,
 * so the page draws its own. A bad diagram leaves nothing behind; then the source shows instead. */
export function MermaidBlock({block}:BlockProps<'mermaid'>){
 const [out,setOut]=useState<{code:string;svg?:string;failed?:boolean}|null>(null);
 useEffect(()=>{
  let live=true;
  drawMermaid(block.code).then(svg=>{if(live)setOut({code:block.code,svg});},()=>{if(live)setOut({code:block.code,failed:true});});
  return()=>{live=false;};
 },[block.code]);
 const shown=out?.code===block.code?out:null;
 if(shown?.svg)return <div className="desk-mermaid" role="img" aria-label={L('流程图','Flowchart')} dangerouslySetInnerHTML={{__html:shown.svg}}/>;
 return <div className="desk-mermaid-src">
  {shown?.failed&&<p className="desk-quiet">{L('这张图画不出来，下面是原文','This diagram couldn’t be drawn. Here is the source')}</p>}
  <pre><code>{block.code}</code></pre>
 </div>;
}
