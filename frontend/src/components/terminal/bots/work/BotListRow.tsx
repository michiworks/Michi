import { useEffect, useId, useRef, useState } from 'react';
import type { BotProfile } from 'michi-shared';
import { BotFace } from './BotFace';
import type { BotLine } from './botLine';
import { WORK_STATE_WORDS } from './WorkGlyph';
import { WorkRow } from './WorkRow';

/** How long the words of one that works stay before the next ones: its actions can come several in a second. */
const WORDS_STAY_MS = 5_000;

/**
 * A Bot in the sidebar: its face, its name, when, and one line. `short`: its
 * name alone. `away`: its machine is offline, so what it was at last is not
 * what it is at: it sleeps, and its group's heading says why.
 */
export function BotListRow({ bot, label, line, faceSize, short, away, current, onOpen }: {
  bot: BotProfile;
  /** Its accessible name: with the machine, for one of another. */
  label: string;
  line: BotLine;
  faceSize: number;
  short: boolean;
  away: boolean;
  current: boolean;
  onOpen: () => void;
}) {
  const id = useId();
  const face = <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={short || away ? 24 : faceSize} mood={away ? 'asleep' : line.mood} mark={away ? null : line.mark} />;
  const name = <span className="sb-row-title bot-row__title">{bot.name}</span>;
  if (short || away) {
    return <WorkRow className={away ? 'is-strong is-short is-away' : 'is-strong is-short'} label={label} current={current} onOpen={onOpen} mark={face}>{name}</WorkRow>;
  }
  return (
    <WorkRow className="is-strong" label={label} describedBy={line.text ? `${id}-line ${id}-time` : undefined} current={current} onOpen={onOpen} mark={face}>
      <span className="bot-row__words">
        <span className="bot-row__head">{name}<span id={`${id}-time`} className="bot-row__time">{line.time}</span></span>
        {line.text && (
          <span id={`${id}-line`} className="bot-row__line" data-mood={line.mood}>
            {line.ended && <span className="sr-only">{line.ended}: </span>}
            {line.mood === 'working' ? <Doing text={line.text} /> : line.text}
            {/* News hides what is still open, which its mark shows. */}
            {(line.mood === 'done' || line.mood === 'failed') && line.mark && <span className="sr-only">, {WORK_STATE_WORDS[line.mark === 'needs' ? 'needs_you' : line.mark]}</span>}
          </span>
        )}
      </span>
    </WorkRow>
  );
}

/** What it is at, changing no faster than it can be read. */
function Doing({ text }: { text: string }) {
  const [shown, setShown] = useState(text);
  const since = useRef(0);
  useEffect(() => {
    if (!since.current) since.current = Date.now();
    if (text === shown) return;
    const timer = window.setTimeout(() => { since.current = Date.now(); setShown(text); }, Math.max(0, since.current + WORDS_STAY_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [shown, text]);
  return <span key={shown} className="bot-row__doing">{shown}</span>;
}
