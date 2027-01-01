import type { UserInputApproval, UserInputApprovalFact } from 'michi-shared';
import {
  BellIcon, CalendarClockIcon, ClockIcon, EyeOffIcon, FastForwardIcon, FolderIcon, InfoIcon, PlayIcon,
  ShieldAskIcon, ShieldOffIcon, ThreadIcon, TrashIcon, type IconComponent,
} from '../icons';
import './approvalBody.css';

/** The days in the order the strip shows them: Monday first. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const DAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function iconOf(fact: UserInputApprovalFact): IconComponent {
  switch (fact.icon) {
    case 'schedule': return CalendarClockIcon;
    case 'next': return PlayIcon;
    // The composer's permission glyphs: Trust strikes the shield, YOLO (full access) is ⏵⏵.
    case 'permissions': return fact.tone === 'danger' ? FastForwardIcon : fact.tone === 'warn' ? ShieldOffIcon : ShieldAskIcon;
    case 'thread': return ThreadIcon;
    case 'notify': return BellIcon;
    case 'time-limit': return ClockIcon;
    case 'visibility': return EyeOffIcon;
    case 'workspace': return FolderIcon;
    case 'removes': return TrashIcon;
    case 'note': return InfoIcon;
  }
}

/** One fact as a chip: its glyph, the stressed words, the rest. */
export function ApprovalFact({ fact }: { fact: UserInputApprovalFact }) {
  const Icon = iconOf(fact);
  return (
    <span className="ask-approval-fact" data-tone={fact.tone}>
      <Icon size="sm" aria-hidden />
      <span>
        {fact.strong && <b>{fact.strong}</b>}
        {fact.strong && ' '}
        {fact.text}
      </span>
    </span>
  );
}

/** This computer's zone as an approval names one ("GMT+9"). */
function ownZone(): string | undefined {
  return new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts().find((part) => part.type === 'timeZoneName')?.value;
}

/** The days a weekly time runs on, each lit or not. */
function WeekStrip({ days }: { days: ReadonlySet<number> }) {
  return (
    <span className="ask-approval-week" aria-hidden>
      {WEEK_ORDER.map((day) => <span key={day} data-on={days.has(day) ? '' : undefined}>{DAY_LETTER[day]}</span>)}
    </span>
  );
}

/** When it runs: the schedule in large, its zone where it is not this computer's, then the first run. */
function WhenRow({ week, schedule, next }: { week?: UserInputApproval['week']; schedule?: UserInputApprovalFact; next?: UserInputApprovalFact }) {
  const days = new Set(week?.days);
  const daily = days.size === WEEK_ORDER.length;
  const clock = week ? `${daily ? 'Every day ' : ''}${week.time}` : schedule?.strong ?? schedule?.text;
  const named = week ? week.zone : schedule?.strong && schedule.text;
  const zone = named === ownZone() ? undefined : named;
  return (
    <div className="ask-approval-when">
      {week && !daily && <>
        <WeekStrip days={days} />
        <span className="sr-only">{WEEK_ORDER.filter((day) => days.has(day)).map((day) => DAY_NAME[day]).join(', ')} at </span>
      </>}
      <span className="ask-approval-clock">{clock}{zone && <small> {zone}</small>}</span>
      {next && <span className="ask-approval-next">{next.text}</span>}
    </div>
  );
}

/** The action and what it acts on: the card's title. */
export function ApprovalTitle({ approval }: { approval: UserInputApproval }) {
  return (
    <span className="ask-card-qtitle ask-approval-title">
      <span className="ask-approval-verb">{approval.verb}</span> {approval.subject}
    </span>
  );
}

/**
 * An approval drawn from its presentation, under its title: when it runs, the other facts as chips,
 * and the long text approved (a prompt, a call's arguments) under them.
 */
export function ApprovalBody({ approval, folded }: { approval: UserInputApproval; folded: React.ReactNode }) {
  const facts = approval.facts ?? [];
  const at = facts.findIndex((fact) => fact.icon === 'next');
  const next = facts[at];
  // A schedule the strip cannot draw stands right before its first run (shared UserInputApproval.facts).
  const schedule = !approval.week && facts[at - 1]?.icon === 'schedule' ? facts[at - 1] : undefined;
  const timed = !!(approval.week || schedule);
  const chips = timed ? facts.filter((fact) => fact !== next && fact !== schedule) : facts;
  return (
    <>
      {timed && <WhenRow week={approval.week} schedule={schedule} next={next} />}
      {chips.length > 0 && <div className="ask-approval-facts">{chips.map((fact, i) => <ApprovalFact key={i} fact={fact} />)}</div>}
      {approval.body && <div className={`ask-approval-text${approval.body.code ? ' is-code' : ''}`}>{folded}</div>}
    </>
  );
}

/** An approval the card draws from its presentation rather than from its question's text. */
export function drawsApproval(approval: UserInputApproval): boolean {
  return !!approval.verb && !!approval.subject && !!(approval.week || approval.facts?.length || approval.body);
}
