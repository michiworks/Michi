import { useId, type CSSProperties, type ReactNode } from 'react';
import { ChevronRightIcon } from '../../icons';
import { partInk, type SummaryPart } from './summaryParts';
import './settingsSummary.css';

const ink = (index: number, total: number) => ({ '--ink': `${partInk(index, total)}%` }) as CSSProperties;

/** The ground a page's summary stands on: a big number and what it counts, then what it is made of. */
export function SummaryGround({ label, count, unit, onOpen, joined, children }: {
  /** The block's name: what it opens, or what it counts. */
  label: string;
  count: number;
  unit: ReactNode;
  /** Given, the whole block is one button. */
  onOpen?: () => void;
  /** The page's first settings follow close under it. */
  joined?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section className="settings-section settings-summary" data-joined={joined ? '' : undefined} aria-labelledby={id}>
      <div className={onOpen ? 'settings-section__body settings-summary__ground settings-nav-row' : 'settings-section__body settings-summary__ground'}>
        {/* The name a search result and a screen reader find it by; what is drawn is the number. */}
        {onOpen
          ? <button id={id} type="button" className="settings-nav-row__button settings-row__label settings-summary__name" aria-describedby={`${id}-count ${id}-parts`} onClick={onOpen}>{label}</button>
          : <h2 id={id} className="settings-row__label settings-summary__name">{label}</h2>}
        <div className="settings-summary__head">
          <p id={`${id}-count`} className="settings-summary__total"><b>{count.toLocaleString()}</b> <span>{unit}</span></p>
          {onOpen && <ChevronRightIcon size={14} aria-hidden="true" />}
        </div>
        <div id={`${id}-parts`}>{children}</div>
      </div>
    </section>
  );
}

/** What a number is made of: one bar in falling ink, and a legend with each part's count, which says it all in words. */
export function SummaryBar({ parts }: { parts: readonly SummaryPart[] }) {
  return <>
    <div className="settings-summary__bar" aria-hidden="true">
      {parts.map((part, index) => part.count > 0 && <i key={part.key} style={{ ...ink(index, parts.length), flexGrow: part.count }} />)}
    </div>
    <ul className="settings-summary__legend">
      {parts.map((part, index) => <li key={part.key} style={ink(index, parts.length)}>
        <i aria-hidden="true" /><span className="settings-summary__part">{part.label}</span> <span className="settings-summary__count">{part.countText ?? part.count}</span>
      </li>)}
    </ul>
  </>;
}
