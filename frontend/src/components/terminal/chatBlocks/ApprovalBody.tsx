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

/** The week strip: each day lit or not, the time, the zone; read as one sentence. */
function WeekStrip({ week }: { week: NonNullable<UserInputApproval['week']> }) {
  const on = new Set(week.days);
  const spoken = `${WEEK_ORDER.filter((day) => on.has(day)).map((day) => DAY_NAME[day]).join(', ')} at ${week.time}${week.zone ? ` ${week.zone}` : ''}`;
  return (
    <span className="ask-approval-when">
      <span className="ask-approval-week" aria-hidden>
        {WEEK_ORDER.map((day) => <span key={day} data-on={on.has(day) ? '' : undefined}>{DAY_LETTER[day]}</span>)}
      </span>
      <span className="ask-approval-clock" aria-hidden>
        {week.time}
        {week.zone && <small>{week.zone}</small>}
      </span>
      <span className="sr-only">{spoken}</span>
    </span>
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
 * An approval drawn from its presentation, under its title: the week strip with when it next happens, the other facts as chips,
 * and the long text approved (a prompt, a call's arguments) under them.
 */
export function ApprovalBody({ approval, folded }: { approval: UserInputApproval; folded: React.ReactNode }) {
  const facts = approval.facts ?? [];
  const next = approval.week ? facts.filter((fact) => fact.icon === 'next') : [];
  const chips = facts.filter((fact) => !next.includes(fact));
  return (
    <>
      {approval.week && (
        <div className="ask-approval-row">
          <WeekStrip week={approval.week} />
          {next.map((fact, i) => <ApprovalFact key={i} fact={fact} />)}
        </div>
      )}
      {chips.length > 0 && <div className="ask-approval-facts">{chips.map((fact, i) => <ApprovalFact key={i} fact={fact} />)}</div>}
      {approval.body && <div className={`ask-approval-text${approval.body.code ? ' is-code' : ''}`}>{folded}</div>}
    </>
  );
}

/** An approval the card draws from its presentation rather than from its question's text. */
export function drawsApproval(approval: UserInputApproval): boolean {
  return !!approval.verb && !!approval.subject && !!(approval.week || approval.facts?.length || approval.body);
}
