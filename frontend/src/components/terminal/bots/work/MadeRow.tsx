import { ChevronRightIcon, NoteIcon } from '../../icons';
import './botSurface.css';

/** Something a Bot made and keeps up to date. */
export interface BotMadeItem {
  id: string;
  title: string;
  /** What it says now: "10 days, ¥465,900". */
  line?: string;
  /** What it looks like from afar, row by row: 0 empty, 1 filled, 2 lit. */
  cells?: readonly (readonly (0 | 1 | 2)[])[];
}

export function MadeRow({ item, onOpen }: { item: BotMadeItem; onOpen: () => void }) {
  return (
    <button type="button" className="bot-card bot-made" onClick={onOpen}>
      {item.cells ? <MadeCells cells={item.cells} /> : <NoteIcon size="lg" />}
      <span className="bot-made__text">
        <span className="bot-made__title">{item.title}</span>
        {item.line && <span className="bot-made__line">{item.line}</span>}
      </span>
      <ChevronRightIcon />
    </button>
  );
}

function MadeCells({ cells }: { cells: NonNullable<BotMadeItem['cells']> }) {
  return (
    <span className="bot-made__cells" aria-hidden="true">
      {cells.map((row, i) => <span key={i} className="bot-made__cells-row">{row.map((cell, j) => <i key={j} data-cell={cell} />)}</span>)}
    </span>
  );
}
