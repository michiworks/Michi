import type {BlockProps} from '../../types';
import {fmt} from './format';

/** A conversation's rows: name, a grey bar as long as its share of the largest value, the value. Below zero there is no bar. */
function BarRows({items}:{items:BlockProps<'leaderboard'>['block']['items']}){
 const top=Math.max(0,...items.map(it=>it.value));
 return <ol className="t-db-board">{items.map((it,i)=><li key={i}>
  <span className="t-db-board__name">{it.name}{it.note&&<small>{it.note}</small>}</span>
  <span className="t-db-board__bar" aria-hidden="true"><i style={{width:`${top>0?Math.max(0,it.value)/top*100:0}%`}}/></span>
  <span className="t-db-board__value">{fmt(it.value)}</span>
 </li>)}</ol>;
}

/** Highest value first, whatever order it came in; the first three are bold. */
export function LeaderboardBlock({block:{title,items},ctx,hid}:BlockProps<'leaderboard'>){
 const ranked=items.toSorted((a,b)=>b.value-a.value);
 return <>
  <h2 id={hid} className="desk-block-title">{title}</h2>
  {ctx.conversation?<BarRows items={ranked}/>:<ol className="desk-lb">{ranked.map((it,i)=><li key={i} className={i<3?'is-top':undefined}>
   <span className="desk-lb-rank">{i+1}</span>
   <span className="desk-lb-name">{it.name}{it.note&&<small>{it.note}</small>}</span>
   <span className="desk-lb-value">{fmt(it.value)}</span>
  </li>)}</ol>}
 </>;
}
