import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { sinceYouLeft, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { useNow } from '../../../../hooks/useNow';
import { homeWhen } from '../../../../state/home/homeNow';
import { Button } from '../../../ui/controls';
import { BotFace } from './BotFace';
import { WORK_STATE_WORDS, WorkGlyph } from './WorkGlyph';
import '../../home/homeCards.css';
import './sinceYouLeft.css';

/** How long a row is on screen, with nothing moving, before it counts as seen. */
export const SEEN_AFTER_MS = 1_000;

export interface SeenNews { taskIds: string[]; decisionIds: string[] }

export interface SinceYouLeftProps {
  snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions'>;
  botId: string;
  /** The clock "7h ago" counts from; tests pass a fixed one. */
  now?: number;
  onOpenTask: (taskId: string) => void;
  /** The user takes another option than the one the Bot took. */
  onChange: (decisionId: string, option: number) => void;
  /** What has been on screen for a moment; each row is reported once. */
  onSeen: (seen: SeenNews) => void;
}

/** Reports the `data-news` rows under `root` once each, after they have been on screen for a moment. */
function useSeenRows(root: RefObject<HTMLElement | null>, rows: string, report: (keys: string[]) => void) {
  const reported = useRef(new Set<string>());
  const latest = useRef(report);
  useEffect(() => { latest.current = report; });
  useEffect(() => {
    const elements = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-news]') ?? []);
    if (elements.length === 0) return undefined;
    const keyOf = (element: Element) => (element as HTMLElement).dataset.news!;
    const visible = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      const fresh = [...visible].filter((key) => !reported.current.has(key));
      if (document.hidden || fresh.length === 0) return;
      timer = setTimeout(() => {
        for (const key of fresh) reported.current.add(key);
        latest.current(fresh);
      }, SEEN_AFTER_MS);
    };
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === 'undefined') {
      for (const element of elements) visible.add(keyOf(element));
      wait();
    } else {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) visible.add(keyOf(entry.target));
          else visible.delete(keyOf(entry.target));
        }
        wait();
      }, { threshold: 0.5 });
      for (const element of elements) observer.observe(element);
    }
    document.addEventListener('visibilitychange', wait);
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', wait);
    };
  }, [root, rows]);
}

/** `kept` with its rows as they are now and the news it lacks on top; the same array when nothing changed. */
function keep<T extends { id: string }>(kept: readonly T[], news: readonly T[], all: readonly T[], holds: (row: T) => boolean): readonly T[] {
  const latest = new Map(all.map((row) => [row.id, row]));
  const known = new Set(kept.map((row) => row.id));
  const next = [...news.filter((row) => !known.has(row.id)), ...kept.map((row) => latest.get(row.id) ?? row).filter(holds)];
  return next.length === kept.length && next.every((row, i) => row === kept[i]) ? kept : next;
}

/**
 * At the top of a Bot's conversation: what ended while the user was away, what
 * did not work, and what the Bot decided for them. Rows stay as long as this
 * conversation is open, also once they count as seen.
 */
export function SinceYouLeft(props: SinceYouLeftProps) {
  return <News key={props.botId} {...props} />;
}

function News({ snapshot, botId, now: fixedNow, onOpenTask, onChange, onSeen }: SinceYouLeftProps) {
  const news = sinceYouLeft(snapshot, botId);
  const [keptTasks, setKeptTasks] = useState<readonly BotsSnapshot['tasks'][number][]>(news.tasks);
  const [keptPicked, setKeptPicked] = useState<readonly DecisionDto[]>(news.picked);
  const tasks = keep(keptTasks, news.tasks, snapshot.tasks, (task) => task.outcome !== null);
  const picked = keep(keptPicked, news.picked, snapshot.decisions, (decision) => decision.status === 'answered');
  if (tasks !== keptTasks) setKeptTasks(tasks);
  if (picked !== keptPicked) setKeptPicked(picked);

  const clock = useNow(60_000, fixedNow === undefined);
  const now = fixedNow ?? clock;
  const root = useRef<HTMLElement>(null);
  const rows = [...tasks.map((task) => `task:${task.id}`), ...picked.map((decision) => `decision:${decision.id}`)];
  useSeenRows(root, rows.join(' '), (keys) => {
    const idsOf = (kind: string) => keys.filter((key) => key.startsWith(kind)).map((key) => key.slice(kind.length));
    onSeen({ taskIds: idsOf('task:'), decisionIds: idsOf('decision:') });
  });
  if (rows.length === 0) return null;
  const bot = snapshot.bots.find((one) => one.id === botId);
  return (
    <section ref={root} className="home-now__part work-since" aria-label={`Since you left, ${rows.length}`}>
      <h3 className="home-now__head work-since__head">Since you left<span className="home-now__count">{rows.length}</span></h3>
      <ul className="home-now__rows">
        {tasks.map((task) => {
          const result = task.result?.trim() || (task.outcome === 'done' ? '' : WORK_STATE_WORDS[task.outcome!]);
          return (
            <li key={task.id} data-news={`task:${task.id}`}>
              <button type="button" className="home-now__row" onClick={() => onOpenTask(task.id)}>
                <WorkGlyph state={task.outcome!} />
                <span className="home-now__title">{task.title}</span>
                {task.closedAt !== null && <span className="home-now__when">{homeWhen(task.closedAt, now)}</span>}
                {result && <span className="home-now__result">{result}</span>}
              </button>
            </li>
          );
        })}
        {picked.map((decision) => (
          <Picked key={decision.id} decision={decision} now={now} onChange={onChange}
            face={bot && <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={16} />} />
        ))}
      </ul>
    </section>
  );
}

/** One the Bot decided: Change opens the other options under it. */
function Picked({ decision, face, now, onChange }: { decision: DecisionDto; face: React.ReactNode; now: number; onChange: SinceYouLeftProps['onChange'] }) {
  const [open, setOpen] = useState(false);
  const optionsId = useId();
  const change = useRef<HTMLButtonElement>(null);
  const others = decision.options.flatMap((option, index) => (option.label === decision.answer ? [] : [{ ...option, index }]));
  return (
    <li className="work-since__picked" data-news={`decision:${decision.id}`}>
      <span className="home-now__mark">{face}</span>
      <span className="work-since__title">{decision.answeredBy === 'user' ? 'You picked' : 'Picked for you'}: {decision.answer}</span>
      {others.length > 0 ? (
        <button ref={change} type="button" className="t-text-btn work-since__change" aria-expanded={open} aria-controls={open ? optionsId : undefined}
          aria-label={`Change: ${decision.question}`} onClick={() => setOpen(!open)}>Change</button>
      ) : decision.answeredAt !== null && <span className="home-now__when">{homeWhen(decision.answeredAt, now)}</span>}
      <span className="work-since__question">{decision.question}</span>
      {open && (
        <span id={optionsId} role="group" aria-label={decision.question} className="work-since__options">
          {others.map((option) => (
            <Button key={option.index} size="sm" onClick={() => {
              setOpen(false);
              change.current?.focus();
              onChange(decision.id, option.index);
            }}>
              {option.label}{option.facts?.length ? <span className="work-since__facts">{option.facts.join(' · ')}</span> : null}
            </Button>
          ))}
        </span>
      )}
    </li>
  );
}
