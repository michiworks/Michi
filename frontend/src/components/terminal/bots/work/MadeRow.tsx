import { useState, type ReactNode } from 'react';
import type { BotMadePage } from 'michi-shared';
import { ChevronRightIcon } from '../../icons';
import { madeTitle } from './madeKind';
import { MadeShot, MadeThumb } from './MadeThumb';
import { useLivePages } from './useLivePages';
import './made.css';

interface MadeProps {
  page: BotMadePage;
  /** Under its name: what it is, where it comes from. */
  line: string;
  onOpen: () => void;
}

/** A page a Bot made: small, its name and a line about it. The whole row opens it. */
export function MadeRow({ page, line, aside = <ChevronRightIcon />, current, onOpen }: MadeProps & { aside?: ReactNode; current?: boolean }) {
  const [missing, setMissing] = useState(false);
  return (
    <div className="made-row" data-current={current || undefined}>
      <MadeThumb page={page} onMissing={setMissing} />
      <Words page={page} line={missing ? 'File missing' : line} current={current} onOpen={onOpen} />
      {aside}
    </div>
  );
}

/** The same with its content large enough to read, over its name. `live`: read again as Bots work. */
export function MadePreview({ page, line, live, onOpen }: MadeProps & { live: boolean }) {
  const [missing, setMissing] = useState(false);
  useLivePages(live ? page.workspaceId : null);
  return (
    <div className="made-preview">
      <div className="made-preview__shot" aria-hidden="true" inert><MadeShot page={page} onMissing={setMissing} /></div>
      <div className="made-preview__foot">
        <Words page={page} line={missing ? 'File missing' : line} onOpen={onOpen} />
        <ChevronRightIcon />
      </div>
    </div>
  );
}

function Words({ page, line, current, onOpen }: MadeProps & { current?: boolean }) {
  return (
    <span className="made-words">
      <button type="button" className="made-words__open" aria-current={current || undefined} onClick={onOpen}>{madeTitle(page)}</button>
      <span className="made-words__line">{line}</span>
    </span>
  );
}
