import {
  COMPANION_CHECKIN_KINDS,
  COMPANION_SOURCE_WORDS,
  companionAgo,
  companionSourceTroubles,
  companionItemRaise,
  companionGroupMatches,
  backendEntityId,
  entityConnectionId,
  type CompanionTodayGroup,
  type CompanionCheckinKind,
  type CompanionConfigurableSource,
  type CompanionItemDto,
  type CompanionItemSubtype,
  type CompanionRunDto,
  type CompanionSettings,
  type ScheduledRunTarget,
} from 'michi-shared';
import { companionClock, companionItemTime, companionItemWaitStart } from './companionView';

/**
 * Where everything Michi watches goes on Today, whatever source it came from.
 * The question a row answers is who waits on whom:
 *
 *   waiting  someone or something is blocked until the user acts. At most
 *            three rows; items of one kind share one row, and the rest fold
 *            as the same rows. What interrupts comes first, then the row
 *            that has waited longest (the Needs you notice's order).
 *   mine     the user's own work, nobody else is blocked: one folded line
 *            per kind.
 *   aside    news, nothing to do: one fold.
 *   health   Michi cannot see, or cannot think, or a machine's sign-in ends
 *            within the hour: one line per cause, on top.
 *
 * There is no brief: the header counts what waits, and the rows are the same
 * data, so the two can never disagree (the brief's headline was written once
 * and then went stale). What the brief used to say in prose a check-in now
 * says on the item itself, by raising it with a reason (CompanionItemRaise):
 * a raised item waits on the user today whatever its kind. Pure: the Today
 * tab and its tests share it.
 */

const WAITING = 'waiting';
const MINE = 'mine';
const ASIDE = 'aside';
const HEALTH = 'health';

type CompanionTodayPlace = typeof WAITING | typeof MINE | typeof ASIDE | typeof HEALTH;

/** How many rows of "Waiting on you" stand open; the rest fold. */
export const COMPANION_TODAY_ROWS = 3;

/**
 * What a row's primary button does: open the item (its target), or finish it
 * (a reminder is done by being acknowledged, not by going anywhere).
 */
type CompanionTodayAction =
  | { kind: 'open'; label: string; item: CompanionItemDto }
  | { kind: 'done'; label: string };

/**
 * A fact a row shows as a tag ahead of its summary, not as words in it
 * (owner, 2026-11-22): `due` a deadline the item states, `wait` what a
 * conversation waits for or how long a CR has, `fail` a turn that failed,
 * `plain` anything else (a CR's revision). `title` is the whole sentence,
 * for a pointer over the tag; `icon` a glyph ahead of its words.
 */
export interface CompanionTodayTag { tone: 'due' | 'wait' | 'fail' | 'plain'; text: string; title?: string; icon?: 'reply' }

/** One row: a single item, or several of one kind that read as one line. */
export interface CompanionTodayEntry {
  /** Stable across renders and snapshots: the fold and group state is kept by it. */
  key: string;
  kind: string;
  /** Oldest first (in what waits, the longest wait): a group opens with its oldest member on top. */
  items: CompanionItemDto[];
  title: string;
  summary: string | null;
  /** The age or clock time on the right. */
  meta: string;
  action: CompanionTodayAction | null;
  /** A member interrupts (severity now): the row's icon says so. */
  now: boolean;
  /** Several items of one kind: the rows behind the summary line. */
  members: CompanionTodayEntry[] | null;
  /** Facts shown as tags before the summary. */
  tags?: CompanionTodayTag[];
  /** Who it is from (a CR's author): the row shows their initials. */
  people?: string[];
  /** Why Michi put it here (its judgement of a mail, or a check-in's raise): folded away until the user asks (owner, 2026-11-22). */
  reason?: string | null;
}

export interface CompanionTodayFold {
  group?: CompanionTodayGroup;
  key: string;
  summary: string;
  meta: string;
  entries: CompanionTodayEntry[];
  count: number;
}

/** What a health line offers: everything it can actually reach from here. */
type CompanionTodayRemedy =
  | { kind: 'check'; label: string; sources?: readonly CompanionConfigurableSource[] }
  | { kind: 'settings'; label: string };

export interface CompanionTodayHealth {
  key: string;
  text: string;
  remedy: CompanionTodayRemedy;
}

export interface CompanionTodayView {
  health: CompanionTodayHealth[];
  waiting: { count: number; rows: CompanionTodayEntry[]; spill: CompanionTodayEntry[]; spillCount: number };
  mine: { count: number; folds: CompanionTodayFold[] };
  aside: { count: number; entries: CompanionTodayEntry[] };
  /** When a check-in last really looked (it ran and said something or stayed quiet); null when none did. */
  lastLookAt: number | null;
}

// ── words ───────────────────────────────────────────────────────────────────

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "3 days", or "1–4 days" when the items differ. */
function spanText(values: readonly (number | null)[], word: string): string {
  const numbers = values.filter((value): value is number => value !== null).map((value) => Math.floor(value)).sort((a, b) => a - b);
  if (numbers.length === 0) return '';
  const low = numbers[0];
  const high = numbers[numbers.length - 1];
  return low === high ? plural(low, word) : `${low}–${high} ${word}s`;
}

const list = (parts: readonly string[]): string => parts.join(', ');

/** "CRs, pipelines, mail and calendar". */
function andList(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function factNumber(item: CompanionItemDto, key: string): number | null {
  const value = item.facts[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function factText(item: CompanionItemDto, key: string): string | null {
  const value = item.facts[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** The CR's id, from the facts the collector wrote (its title's first word otherwise). */
const crOf = (item: CompanionItemDto): string => factText(item, 'cr') ?? item.title.split(' ')[0];
const pipelineOf = (item: CompanionItemDto): string => factText(item, 'pipeline') ?? item.title.replace(/^Pipeline (\S+).*$/, '$1');
/** sources/email.ts writes the sender into the title and the topic into the summary. */
const mailSender = (item: CompanionItemDto): string => item.title.replace(/^Email from /, '');
const mailTopic = (item: CompanionItemDto): string => (item.summary ?? '').split(' — ')[0] || item.title;
/** A CR item's summary ends with the CR's own title; the compact rows show only that. */
const lastClause = (item: CompanionItemDto): string | null => {
  const parts = (item.summary ?? '').split(' · ');
  return parts.length > 1 ? parts[parts.length - 1] : item.summary;
};

// ── placement ───────────────────────────────────────────────────────────────

interface Placement {
  place: CompanionTodayPlace;
  /** Breaks ties between rows of "Waiting on you" that waited as long; a group takes its smallest. */
  rank: number;
  /** Items of one kind share a row. */
  kind: string;
}

const reviewPlacement: Placement = { place: WAITING, rank: 8, kind: 'cr-review' };

/**
 * Every subtype's place. A kind's rank is about who is blocked, not about
 * which source it came from: a production deployment that failed and a
 * meeting clash in the next two hours come before a review request when
 * they have waited as long.
 * Mail (and anything else Michi only read) enters "Waiting on you" solely
 * when a check-in raised it and said why (companionTodayPlace).
 */
const PLACE: Readonly<Record<CompanionItemSubtype, (item: CompanionItemDto) => Placement>> = {
  // What is wrong with it comes from the collector's facts, not from its severity:
  // the backend calls a disabled pipeline urgent too, and that is not a production failure.
  pipeline_blocked: (item) => {
    if (item.facts.failingProd === true) return { place: WAITING, rank: 0, kind: 'pipeline-prod' };
    if (item.facts.disabled === true) return { place: WAITING, rank: 0, kind: 'pipeline-disabled' };
    if (item.facts.approvalsWaiting === true && item.facts.failing !== true) return { place: WAITING, rank: 6, kind: 'pipeline-approve' };
    return { place: WAITING, rank: 6, kind: 'pipeline-fail' };
  },
  calendar_conflict: (item) => ({ place: WAITING, rank: item.severity === 'now' ? 1 : 7, kind: 'conflict' }),
  michi_waiting: () => ({ place: WAITING, rank: 2, kind: 'michi-waiting' }),
  michi_scheduled_failed: () => ({ place: WAITING, rank: 3, kind: 'job-failed' }),
  reminder_due: () => ({ place: WAITING, rank: 3, kind: 'reminder' }),
  cr_needs_attention: () => ({ place: WAITING, rank: 4, kind: 'cr-reply' }),
  email_unread: () => ({ place: ASIDE, rank: 0, kind: 'mail' }),
  cr_review_requested: () => reviewPlacement,
  cr_review_stale: () => reviewPlacement,
  cr_approved: () => ({ place: MINE, rank: 0, kind: 'cr-approved' }),
  cr_unpublished: () => ({ place: MINE, rank: 1, kind: 'cr-draft' }),
  michi_stalled: () => ({ place: MINE, rank: 2, kind: 'michi-stalled' }),
  cr_stale: () => ({ place: MINE, rank: 3, kind: 'cr-idle' }),
  michi_done: () => ({ place: ASIDE, rank: 1, kind: 'michi-done' }),
  cr_merged: () => ({ place: ASIDE, rank: 2, kind: 'cr-merged' }),
  cr_watched: (item) => item.facts.relation === 'asks'
    ? reviewPlacement
    : { place: ASIDE, rank: 2, kind: 'cr-watched' },
  pipeline_recovered: () => ({ place: ASIDE, rank: 3, kind: 'pipeline-recovered' }),
  meeting_soon: () => ({ place: ASIDE, rank: 4, kind: 'meeting-soon' }),
  system_auth: () => ({ place: HEALTH, rank: 0, kind: 'auth' }),
  system_source_error: () => ({ place: HEALTH, rank: 1, kind: 'source-error' }),
};

/** The items that wait on the user at `now`, without wording their rows: the panel's "Needs you" pill counts the same as Today's header. */
export function companionWaitingItems(items: readonly CompanionItemDto[], now: number): CompanionItemDto[] {
  return items.filter((item) => companionTodayPlace(item, now)?.place === WAITING);
}

/** Something waits on the user that they have not seen: the Topbar button and ⌘J open the closed panel on Today. */
export function companionTodayNeedsReview(items: readonly CompanionItemDto[], now: number): boolean {
  return companionWaitingItems(items, now).some((item) => item.status === 'new');
}

/** The rank a raise gives an item: under what is plainly blocked, over the review queue. */
const RAISED_RANK = 5;

/**
 * Where this kind of item goes at `now`; unknown to this window (a newer
 * backend): out of sight, like a muted one. An item a check-in raised today
 * waits on the user whatever its kind, with the reason it gave beside it:
 * that is how anything Michi merely read (mail, a merged CR) reaches "Waiting
 * on you", and it never pushes something plainly blocked down. One that
 * already waits keeps its own kind and row, so a raised production failure
 * still shares the production failures' row, and only climbs. A raise is
 * gone at the local midnight after it (companionItemRaise). A health line is
 * never raised: Michi's own trouble is not the user's work.
 */
export function companionTodayPlace(item: CompanionItemDto, now: number): Placement | null {
  const placement = PLACE[item.subtype]?.(item) ?? null;
  if (item.source === 'email' && (item.triage?.choice === 'notify' || item.triage?.choice === 'keep')) return { place: WAITING, rank: RAISED_RANK, kind: 'raised' };
  if (!placement || placement.place === HEALTH || !companionItemRaise(item, now)) return placement;
  // Ranks are only comparable inside a place: one from elsewhere takes the raise's own.
  if (placement.place === WAITING) return { ...placement, rank: Math.min(placement.rank, RAISED_RANK) };
  return { place: WAITING, rank: RAISED_RANK, kind: 'raised' };
}

// ── rows ────────────────────────────────────────────────────────────────────

interface Row {
  title: string;
  summary: string | null;
  action: CompanionTodayAction | null;
  meta?: string;
  tags?: CompanionTodayTag[];
  people?: string[];
  reason?: string | null;
}

interface RowSpec {
  /** One item of this kind. `name` is the agent's, for the rows that quote it. */
  one(item: CompanionItemDto, now: number, name: string): Row;
  /** Several, as one line; absent for a kind that never groups. */
  many?(items: readonly CompanionItemDto[], now: number, name: string): Row;
  /** One of several, opened under that line, where it reads as `one` unless this says less (what the line already says). */
  member?(item: CompanionItemDto, now: number, name: string): Row;
}

/**
 * An item opens its target. A new thread another machine asks to start has no
 * conversation yet: its row opens the corner card that answers it (CompanionPanel, peerApprovals.ts).
 */
export function companionScheduledRunTarget(item: CompanionItemDto): ScheduledRunTarget | null {
  if (item.subtype !== 'michi_scheduled_failed') return null;
  const { jobId, runId } = item.facts;
  const node = item.target?.kind === 'node' ? item.target : null;
  const workspaceId = node?.workspaceId ?? item.facts.workspaceId;
  if (typeof jobId !== 'string' || typeof runId !== 'string' || typeof workspaceId !== 'string') return null;
  const connectionId = entityConnectionId(workspaceId);
  return { jobId: backendEntityId(connectionId, jobId), runId: backendEntityId(connectionId, runId),
    workspaceId, nodeId: node?.nodeId ?? null };
}

const opens = (item: CompanionItemDto) => item.target !== null || companionScheduledRunTarget(item) !== null || typeof item.facts.peerApproval === 'string';
const open = (label: string, item: CompanionItemDto): CompanionTodayAction | null => (opens(item) ? { kind: 'open', label, item } : null);
const first = (label: string, items: readonly CompanionItemDto[]): CompanionTodayAction | null => {
  const target = items.find(opens);
  return target ? { kind: 'open', label, item: target } : null;
};

/** A review CR's own title (cr.ts keeps it in the facts), else the summary's last clause. */
const crTitle = (item: CompanionItemDto): string | null => 'title' in item.facts
  ? factText(item, 'title') : item.summary?.includes(' · ') ? lastClause(item) : null;

/** The summary without the title cr.ts ends it with. */
function crReason(item: CompanionItemDto, title: string | null): string | null {
  return title && item.summary?.endsWith(` · ${title}`) ? item.summary.slice(0, -title.length - 3) : item.summary;
}

/** The row of one of the user's CRs before its title is known. */
const crReplyTitle = (item: CompanionItemDto): string => ((factNumber(item, 'unresolvedCritical') ?? 0) > 0 || item.facts.analyzerFailed === true
  ? `${crOf(item)} can’t merge yet`
  : `${crOf(item)} has ${plural(factNumber(item, 'threadsAwaitingYou') ?? 1, 'comment')} waiting for your reply`);

/**
 * What a conversation waits for, as a tag, and the rest of its summary
 * (sources/michi.ts writes "Waiting for your approval: …", "Asked: …",
 * "Failed: …"): the tag carries the kind, the words keep only the subject.
 */
const WAIT_TAGS: Readonly<Record<string, CompanionTodayTag>> = {
  approval: { tone: 'wait', text: 'Your approval' },
  question: { tone: 'wait', text: 'Your answer' },
  asked: { tone: 'wait', text: 'Your answer' },
  block: { tone: 'wait', text: 'Your answer' },
  failed: { tone: 'fail', text: 'Failed' },
  interrupted: { tone: 'fail', text: 'Interrupted' },
};
const WAIT_PREFIX = /^(?:Waiting for your (?:approval|answer)|Asked(?: you a question)?|Failed|Interrupted)(?::\s*|$)/;
function waitWords(item: CompanionItemDto): Pick<Row, 'summary' | 'tags'> {
  const tag = typeof item.facts.wait === 'string' ? WAIT_TAGS[item.facts.wait] : undefined;
  if (!tag) return { summary: item.summary };
  const rest = (item.summary ?? '').replace(WAIT_PREFIX, '').trim();
  return { summary: rest || null, tags: [tag] };
}

/** Where a CR came from: its Slack channel or the script watch that found it. */
function channelTags(item: CompanionItemDto): CompanionTodayTag[] {
  const channel = factText(item, 'channel');
  const source = channel ? `#${channel}` : factText(item, 'sourceName');
  return source ? [{ tone: 'plain', text: source }] : [];
}

/**
 * Why a review is back with the user, as one tag (owner, 2026-12-09):
 * someone answered their comment, or a revision came after the one they
 * commented on (`reviewedRevision`, null when they never commented: then
 * nothing says so). A backend that does not send that fact keeps the plain
 * revision.
 */
function reviewTurnTag(item: CompanionItemDto, revision: number | null): CompanionTodayTag | null {
  if (item.facts.answered === true) {
    return { tone: 'wait', icon: 'reply', text: 'Replied', title: `Someone replied to your comment${revision !== null ? ` on rev ${revision}` : ''}` };
  }
  if (item.facts.reviewedRevision === undefined) return revision !== null && revision > 1 ? { tone: 'plain', text: `rev ${revision}` } : null;
  const reviewed = factNumber(item, 'reviewedRevision');
  if (reviewed === null || revision === null || reviewed >= revision) return null;
  // The row's own time already says when it last moved; Last touched is not when the revision was posted.
  return { tone: 'wait', text: `rev ${reviewed}→${revision}`, title: `You commented on rev ${reviewed} · now rev ${revision}` };
}

/** A CR waiting on the user's review: its title, who asked, and why it is back, its wait and its channel as tags. */
function reviewRow(item: CompanionItemDto): Row {
  const author = factText(item, 'author');
  const revision = factNumber(item, 'revision');
  const days = factNumber(item, 'idleWorkdays');
  const tags: CompanionTodayTag[] = [];
  const turn = reviewTurnTag(item, revision);
  if (turn) tags.push(turn);
  if (days !== null && days >= 1) tags.push({ tone: 'wait', text: plural(Math.floor(days), 'day') });
  tags.push(...channelTags(item));
  return {
    title: crTitle(item) ?? `${crOf(item)} is waiting for your review`,
    summary: [author, crOf(item)].filter((part): part is string => !!part).join(' · '),
    people: author ? [author] : [],
    tags,
    action: open('Review it', item),
  };
}

/** A failed job's name, out of the title sources/michi.ts gives it ('Scheduled job "<name>" failed'). */
const jobName = (item: CompanionItemDto): string => item.title.replace(/^Scheduled job "(.+)" (failed|timed out)$/, '$1');

/**
 * What a group of michi waits is: a conversation that asks, or a request from another machine
 * (facts.peerApproval: a thread, an Agent Run or a scheduled job, none of them a conversation yet).
 */
const waitingNouns = (items: readonly CompanionItemDto[]): string => {
  const requests = items.filter((item) => typeof item.facts.peerApproval === 'string').length;
  const conversations = items.length - requests;
  return [conversations ? plural(conversations, 'conversation') : '', requests ? plural(requests, 'request') : ''].filter(Boolean).join(' and ');
};

/** What each row of "Waiting on you" says, and the one step it offers. */
const WAITING_ROWS: Readonly<Record<string, RowSpec>> = {
  'pipeline-prod': {
    one: (item) => ({ title: `${pipelineOf(item)} failed in production`, summary: item.summary, action: open('See the failure', item) }),
    many: (items) => ({ title: `${items.length} pipelines failed in production`, summary: list(items.map(pipelineOf)), action: first('See the first', items) }),
  },
  'pipeline-disabled': {
    one: (item) => ({ title: `${pipelineOf(item)} is disabled`, summary: item.summary, action: open('Open the pipeline', item) }),
    many: (items) => ({ title: `${items.length} pipelines are disabled`, summary: list(items.map(pipelineOf)), action: first('Open the first', items) }),
  },
  'pipeline-fail': {
    one: (item) => ({ title: `${pipelineOf(item)} is stuck`, summary: item.summary, action: open('See the failure', item) }),
    many: (items) => ({ title: `${items.length} pipelines are stuck`, summary: list(items.map(pipelineOf)), action: first('See the first', items) }),
  },
  'pipeline-approve': {
    one: (item) => ({ title: `${pipelineOf(item)} waits for a manual approval`, summary: item.summary, action: open('Go approve', item) }),
    many: (items) => ({ title: `${items.length} pipelines wait for a manual approval`, summary: list(items.map(pipelineOf)), action: first('Go approve', items) }),
  },
  conflict: {
    one: (item) => ({
      title: `Two meetings clash at ${item.title.replace(/^Calendar conflict at /, '')}`,
      summary: item.summary,
      action: open('Open the calendar', item),
    }),
    many: (items) => ({
      title: `${items.length} meetings clash in your calendar`,
      summary: list(items.map((item) => item.title.replace(/^Calendar conflict at /, ''))),
      action: first('Open the calendar', items),
    }),
  },
  'michi-waiting': {
    one: (item) => ({ title: item.title, ...waitWords(item), action: open(item.facts.wait === 'approval' ? 'Go approve' : 'Go answer', item) }),
    many: (items) => ({
      title: `${waitingNouns(items)} need you`,
      summary: list(items.map((item) => `${item.title} (${item.facts.wait === 'approval' ? 'approval' : 'answer'})`)),
      action: first('Start with the oldest', items),
    }),
  },
  'job-failed': {
    one: (item) => ({ title: item.title, summary: item.summary, action: open('See the error', item) }),
    // Under "N scheduled jobs failed" a job is its name; one that timed out says so (owner, 2026-12-02).
    member: (item) => ({
      title: jobName(item),
      summary: item.summary,
      tags: item.facts.status === 'timed_out' ? [{ tone: 'fail', text: 'Timed out' }] : undefined,
      action: open('See the error', item),
    }),
    many: (items) => ({
      title: `${items.length} scheduled jobs failed`,
      summary: list(items.map(jobName)),
      action: first('See the first error', items),
    }),
  },
  reminder: {
    // A reminder is finished by being acknowledged: Done is the step, not a place to go.
    one: (item) => ({ title: item.title, summary: item.summary, action: { kind: 'done', label: 'Done' } }),
    many: (items) => ({ title: `${items.length} reminders came due`, summary: list(items.map((item) => item.title)), action: null }),
  },
  'cr-reply': {
    one: (item) => {
      const title = crTitle(item);
      const reason = crReason(item, title);
      return title
        ? { title: title.replace(/^\[[^\]]+\]\s*(?=\S)/, ''), summary: reason ? `${crOf(item)} · ${reason}` : crOf(item), action: open('Open the CR', item) }
        : { title: crReplyTitle(item), summary: item.summary, action: open('Open the CR', item) };
    },
    many: (items) => ({ title: `${items.length} of your CRs need an answer`, summary: list(items.map(crOf)), action: first('Start with the oldest', items) }),
  },
  // What a check-in raised from elsewhere, in the words its kind already has (waitingEntry puts the reason underneath).
  raised: {
    one: (item, now) => raisedLine(item, now),
    many: (items, now, name) => ({
      title: `${items.length} things ${name} raised`,
      summary: list(items.map((item) => raisedLine(item, now).title)),
      action: first('Open the first', items),
    }),
  },
  'cr-review': {
    one: reviewRow,
    many: (items) => {
      const people = [...new Set(items.map((item) => factText(item, 'author')).filter((author): author is string => author !== null))];
      return {
        title: `${items.length} CRs to review`,
        summary: people.length ? list(people) : list(items.map(crOf)),
        people,
        meta: spanText(items.map((item) => factNumber(item, 'idleWorkdays')), 'day'),
        action: first('Start with the oldest', items),
      };
    },
  },
};

/**
 * A raised item's own words: the compact line its kind gets in "On your
 * plate" or "Everything else", so a raise changes where it sits and why,
 * never what it is called.
 */
function raisedLine(item: CompanionItemDto, now: number): Row {
  const placement = PLACE[item.subtype]?.(item) ?? null;
  const compact = placement ? COMPACT[placement.kind] : undefined;
  if (compact) return compact(item, now);
  return { title: item.title, summary: item.summary, action: open('Open it', item) };
}

/** A deadline a mail states, as the tag in front of its row's summary. */
const dueTags = (item: CompanionItemDto): CompanionTodayTag[] => (item.triage?.due ? [{ tone: 'due', text: `Due ${item.triage.due}` }] : []);

/**
 * An item's row with why Michi put it here: its judgement of a mail, or the
 * reason a check-in raised it today. The row keeps its own summary; the
 * reason waits behind "Why" (owner, 2026-11-22), and a deadline the mail
 * states goes in front as a tag.
 */
function withRaise(row: Row, item: CompanionItemDto, now: number, name: string): Row {
  const tags = [...dueTags(item), ...(row.tags ?? [])];
  if (item.triage) return { ...row, tags, reason: item.triage.reason };
  const raise = companionItemRaise(item, now);
  return { ...row, tags, reason: raise ? `${name} raised this — ${raise.reason}` : row.reason ?? null };
}

/** One item of "On your plate" or "Everything else", compact: what it is, and its one step. */
const COMPACT: Readonly<Record<string, (item: CompanionItemDto, now: number) => { title: string; summary: string | null; meta: string; action: CompanionTodayAction | null }>> = {
  'cr-approved': (item, now) => ({ title: crOf(item), summary: lastClause(item), meta: companionAgo(item.changedAt, now), action: open('Merge it', item) }),
  'cr-draft': (item, now) => ({ title: crOf(item), summary: lastClause(item), meta: companionAgo(item.changedAt, now), action: open('Publish it', item) }),
  'michi-stalled': (item) => ({
    title: item.title,
    summary: (item.summary ?? '').split(' · ').slice(1).join(' · ') || item.summary,
    meta: spanText([factNumber(item, 'waitingDays')], 'day'),
    action: open('Back to it', item),
  }),
  'cr-idle': (item) => ({
    title: crOf(item),
    summary: lastClause(item),
    meta: spanText([factNumber(item, 'idleWorkdays')], 'day'),
    action: open('Open the CR', item),
  }),
  mail: (item, now) => ({ title: mailTopic(item), summary: mailSender(item), meta: companionAgo(item.changedAt, now), action: open('Open the mail', item) }),
  'michi-done': (item, now) => ({ title: item.title, summary: item.summary, meta: companionAgo(item.changedAt, now), action: open('See the result', item) }),
  'cr-merged': (item, now) => ({ title: crOf(item), summary: lastClause(item), meta: companionAgo(item.changedAt, now), action: open('Open the CR', item) }),
  'cr-watched': (item, now) => ({
    title: [crOf(item), factText(item, 'author')].filter(Boolean).join(' · '),
    summary: factText(item, 'title') ?? lastClause(item),
    meta: companionAgo(item.changedAt, now),
    action: open('Open the CR', item),
  }),
  'pipeline-recovered': (item, now) => ({ title: pipelineOf(item), summary: item.summary, meta: companionAgo(item.changedAt, now), action: open('Open the pipeline', item) }),
  'meeting-soon': (item, now) => ({ title: item.title, summary: item.summary, meta: companionItemTime(item, now), action: open('Open the calendar', item) }),
};

/** The folded line each kind of "On your plate" gets: what it is; the fold shows how many beside it. */
const MINE_FOLDS: Readonly<Record<string, (items: readonly CompanionItemDto[], now: number) => { summary: string; meta: string }>> = {
  'cr-approved': (items, now) => ({
    summary: 'Approved, not merged',
    meta: companionAgo(Math.min(...items.map((item) => item.changedAt)), now),
  }),
  'cr-draft': () => ({
    summary: 'Unpublished drafts',
    meta: '',
  }),
  'michi-stalled': (items) => ({
    summary: 'Unanswered conversations',
    meta: spanText(items.map((item) => factNumber(item, 'waitingDays')), 'day'),
  }),
  'cr-idle': (items) => ({
    summary: 'Your CRs with no activity',
    meta: spanText(items.map((item) => factNumber(item, 'idleWorkdays')), 'day'),
  }),
};

/** The line a group of "Everything else" gets when more than one item shares a kind. */
const ASIDE_GROUPS: Readonly<Record<string, (items: readonly CompanionItemDto[]) => string>> = {
  'michi-done': (items) => `${items.length} conversations finished`,
  'cr-merged': (items) => `${items.length} CRs merged`,
  // People and channels alike (owner, 2026-12-01): each row's tag says which channel.
  'cr-watched': (items) => `${items.length} CRs you watch`,
  'pipeline-recovered': (items) => `${items.length} pipelines recovered`,
  'meeting-soon': (items) => `${items.length} meetings start soon`,
};

// ── health ──────────────────────────────────────────────────────────────────

/** The sources Auth's session stands in front of (the local conversations need none). */
const AUTH_SOURCES: readonly CompanionConfigurableSource[] = Object.freeze(['cr', 'pipeline', 'email', 'calendar']);

const CHECKIN_KINDS: ReadonlySet<CompanionCheckinKind> = new Set(COMPANION_CHECKIN_KINDS);
const isCheckin = (run: CompanionRunDto): boolean => CHECKIN_KINDS.has(run.kind as CompanionCheckinKind);

/** The first sentence of a run's detail, so a health line stays one line. */
function firstSentence(detail: string): string {
  const text = detail.replace(/\s+/g, ' ').trim();
  const end = text.search(/[.!?](\s|$)/);
  return end > 0 ? text.slice(0, end) : text;
}

/**
 * Michi could not think: the latest check-in that finished ended in an error,
 * and so did the ones before it. The count and the time come from the
 * activity the snapshot carries (its latest runs), so a window that covers
 * every run it has says "at least".
 */
function cannotThink(activity: readonly CompanionRunDto[], now: number): CompanionTodayHealth | null {
  const checkins = activity.filter((run) => isCheckin(run) && run.finishedAt !== null)
    .sort((a, b) => b.startedAt - a.startedAt);
  if (checkins.length === 0 || checkins[0].outcome !== 'error') return null;
  const failed = [];
  for (const run of checkins) {
    if (run.outcome !== 'error') break;
    failed.push(run);
  }
  const oldest = failed[failed.length - 1];
  const since = new Date(oldest.startedAt).toDateString() === new Date(now).toDateString()
    ? companionClock(oldest.startedAt)
    : companionAgo(oldest.startedAt, now);
  const count = failed.length === checkins.length ? `at least ${plural(failed.length, 'check-in')}` : plural(failed.length, 'check-in');
  const why = oldest.detail ? `: ${firstSentence(oldest.detail)}` : '';
  return {
    key: 'cannot-think',
    text: `Michi hasn’t been able to think since ${since} — ${count} failed${why}. What follows is ranked by rule, not chosen by Michi.`,
    remedy: { kind: 'settings', label: 'Open settings' },
  };
}

/** Why a source is in trouble, in a few words. */
function troubleWhy(item: CompanionItemDto): string {
  const error = factText(item, 'error');
  return error === 'timeout' ? 'it took too long'
    : item.summary ? firstSentence(item.summary).replace(/^[A-Z]/, (letter) => letter.toLowerCase())
      : 'the reason is unclear';
}

function healthLines(items: readonly CompanionItemDto[], settings: CompanionSettings, activity: readonly CompanionRunDto[], now: number): CompanionTodayHealth[] {
  const lines: CompanionTodayHealth[] = [];
  if (items.some((item) => item.subtype === 'system_auth')) {
    const blocked = AUTH_SOURCES.filter((kind) => settings.sources[kind].enabled).map((kind) => COMPANION_SOURCE_WORDS[kind]);
    lines.push({
      key: 'auth',
      text: `Auth expired, so Michi can’t see your ${andList(blocked)}. Refresh your credentials, then check again.`,
      remedy: { kind: 'check', label: 'Check again' },
    });
  }
  const think = cannotThink(activity, now);
  if (think) lines.push(think);
  // The same sources the status line names (companionSourceTroubles), so its words lead here.
  const troubles = companionSourceTroubles(items).map((trouble) => ({ ...trouble, why: troubleWhy(trouble.item) }));
  if (troubles.length === 1) {
    lines.push({
      key: 'source-error',
      text: `Michi can’t check your ${troubles[0].word} right now: ${troubles[0].why}.`,
      remedy: { kind: 'check', label: 'Try again', ...(troubles[0].kind ? { sources: [troubles[0].kind] } : {}) },
    });
  } else if (troubles.length > 1) {
    lines.push({
      key: 'source-error',
      text: `Michi can’t check ${troubles.length} sources right now: ${list(troubles.map((trouble) => `${trouble.word} (${trouble.why})`))}.`,
      remedy: { kind: 'check', label: 'Try them all', sources: troubles.map((trouble) => trouble.kind).filter((kind): kind is CompanionConfigurableSource => kind !== null) },
    });
  }
  return lines;
}

// ── the view ────────────────────────────────────────────────────────────────

const byAge = (a: CompanionItemDto, b: CompanionItemDto) => a.changedAt - b.changedAt;
const byWaitStart = (a: CompanionItemDto, b: CompanionItemDto) => companionItemWaitStart(a) - companionItemWaitStart(b);
/** When the longest wait of a row began. */
const oldestWait = (items: readonly CompanionItemDto[]): number => Math.min(...items.map(companionItemWaitStart));

function group(items: readonly CompanionItemDto[], now: number): Map<CompanionTodayPlace, Map<string, { rank: number; items: CompanionItemDto[] }>> {
  const places = new Map<CompanionTodayPlace, Map<string, { rank: number; items: CompanionItemDto[] }>>();
  for (const item of items) {
    const placement = companionTodayPlace(item, now);
    if (!placement) continue;
    const kinds = places.get(placement.place) ?? new Map();
    places.set(placement.place, kinds);
    const kind = kinds.get(placement.kind) ?? { rank: placement.rank, items: [] };
    // A kind's rank is the most urgent of its items (a clash in two hours pulls its row up).
    kind.rank = Math.min(kind.rank, placement.rank);
    kind.items.push(item);
    kinds.set(placement.kind, kind);
  }
  // What waits opens with what has waited longest: "Start with the oldest" opens it.
  for (const [place, kinds] of places) for (const kind of kinds.values()) kind.items.sort(place === WAITING ? byWaitStart : byAge);
  return places;
}

function compactEntry(kind: string, item: CompanionItemDto, now: number): CompanionTodayEntry {
  const spec = COMPACT[kind](item, now);
  return {
    key: `${kind}:${item.id}`, kind, items: [item], title: spec.title, summary: spec.summary, meta: spec.meta, action: spec.action,
    now: item.severity === 'now', members: null, tags: [...dueTags(item), ...(kind === 'cr-watched' ? channelTags(item) : [])], reason: item.triage?.reason ?? null,
  };
}

function waitingEntry(kind: string, items: readonly CompanionItemDto[], now: number, name: string): CompanionTodayEntry | null {
  const spec = WAITING_ROWS[kind];
  if (!spec) return null;
  const one = (item: CompanionItemDto) => withRaise(spec.one(item, now, name), item, now, name);
  const single = items.length === 1;
  const row = single ? one(items[0]) : spec.many?.(items, now, name);
  if (!row) return null;
  return {
    key: kind,
    kind,
    items: [...items],
    title: row.title,
    summary: row.summary,
    meta: row.meta ?? (single ? companionItemTime(items[0], now) : companionAgo(oldestWait(items), now)),
    action: row.action,
    now: items.some((item) => item.severity === 'now'),
    tags: row.tags,
    people: row.people,
    reason: row.reason ?? null,
    members: single ? null : items.map((item) => {
      const member = spec.member ? withRaise(spec.member(item, now, name), item, now, name) : one(item);
      return {
        key: `${kind}:${item.id}`, kind, items: [item], title: member.title, summary: member.summary, meta: companionItemTime(item, now), action: member.action,
        now: item.severity === 'now', members: null, tags: member.tags, people: member.people, reason: member.reason ?? null,
      };
    }),
  };
}

/** One sender's mail, or (for a single mail) that mail's own row. */
function mailEntries(items: readonly CompanionItemDto[], now: number): CompanionTodayEntry[] {
  const bySender = new Map<string, CompanionItemDto[]>();
  for (const item of items) {
    const sender = mailSender(item);
    bySender.set(sender, [...(bySender.get(sender) ?? []), item]);
  }
  const senders = [...bySender.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const entries: CompanionTodayEntry[] = [];
  const singles: CompanionItemDto[] = [];
  for (const [sender, mail] of senders) {
    if (mail.length === 1) {
      singles.push(mail[0]);
      continue;
    }
    entries.push({
      key: `mail:${sender}`,
      kind: 'mail',
      items: [...mail],
      title: sender,
      summary: list([...new Set(mail.map(mailTopic))].slice(0, 3)),
      meta: plural(mail.length, 'mail'),
      action: { kind: 'done', label: 'Clear them all' },
      now: false,
      members: mail.map((item) => compactEntry('mail', item, now)),
    });
  }
  // Mail from one person each: one line together, so a single human sender is not a group of one.
  if (singles.length === 1) entries.push({ ...compactEntry('mail', singles[0], now), title: mailSender(singles[0]), summary: mailTopic(singles[0]) });
  else if (singles.length > 1) {
    entries.push({
      key: 'mail:single-senders',
      kind: 'mail',
      items: singles,
      title: `${singles.length} mails, one from each sender`,
      summary: list(singles.map(mailSender)),
      meta: plural(singles.length, 'mail'),
      action: { kind: 'done', label: 'Clear them all' },
      now: false,
      members: singles.map((item) => ({ ...compactEntry('mail', item, now), title: mailSender(item), summary: mailTopic(item) })),
    });
  }
  return entries;
}

export interface CompanionTodayInput {
  groups?: readonly CompanionTodayGroup[];
  items: readonly CompanionItemDto[];
  settings: CompanionSettings;
  activity: readonly CompanionRunDto[];
}

/** Needs you's rows in Today's order: what interrupts (severity now) first, then the longest wait (owner, AT-07); the kind only breaks ties. */
function waitingRowsOf(places: ReturnType<typeof group>, now: number, name: string): CompanionTodayEntry[] {
  const interrupts = (items: readonly CompanionItemDto[]) => items.some((item) => item.severity === 'now');
  const waitingKinds = [...(places.get(WAITING)?.entries() ?? [])]
    .map(([kind, value]) => ({ kind, ...value }))
    .sort((a, b) => Number(interrupts(b.items)) - Number(interrupts(a.items)) || oldestWait(a.items) - oldestWait(b.items) || a.rank - b.rank);
  return waitingKinds.map((kind) => waitingEntry(kind.kind, kind.items, now, name)).filter((entry): entry is CompanionTodayEntry => entry !== null);
}

/**
 * Needs you's rows alone, shown and spilled, as Today orders them: what the
 * line over an open item counts and steps through (companionTodayLine.ts).
 */
export function companionTodayWaitingRows(items: readonly CompanionItemDto[], name: string, now: number): CompanionTodayEntry[] {
  return waitingRowsOf(group(items, now), now, name);
}

/** Everything Today draws, from the snapshot it already has. */
export function companionTodayView(input: CompanionTodayInput, now: number): CompanionTodayView {
  const places = group(input.items, now);
  const waitingRows = waitingRowsOf(places, now, input.settings.displayName);
  const shown = waitingRows.length === COMPANION_TODAY_ROWS + 1 ? waitingRows.length : COMPANION_TODAY_ROWS;
  const rows = waitingRows.slice(0, shown);
  const spill = waitingRows.slice(shown);
  const count = (entries: readonly CompanionTodayEntry[]) => entries.reduce((total, entry) => total + entry.items.length, 0);

  const mineKinds = [...(places.get(MINE)?.entries() ?? [])]
    .map(([kind, value]) => ({ kind, ...value }))
    .sort((a, b) => a.rank - b.rank);
  const folds: CompanionTodayFold[] = [];
  const placed = new Set<string>();
  for (const group of input.groups ?? []) {
    const entries = mineKinds.flatMap(({ kind, items }) => items.filter((item) => !placed.has(item.id) && companionGroupMatches(group, item, now))
      .map((item) => { placed.add(item.id); return compactEntry(kind, item, now); }));
    if (entries.length) folds.push({ key: group.id, group, summary: group.name, meta: `${entries.length} left`, count: entries.length, entries });
  }
  for (const kind of mineKinds) {
    const items = kind.items.filter((item) => !placed.has(item.id));
    if (!items.length) continue;
    const line = MINE_FOLDS[kind.kind](items, now);
    folds.push({ key: `mine:${kind.kind}`, summary: line.summary, meta: line.meta, count: items.length, entries: items.map((item) => compactEntry(kind.kind, item, now)) });
  }

  const asideKinds = [...(places.get(ASIDE)?.entries() ?? [])]
    .map(([kind, value]) => ({ kind, ...value }))
    .sort((a, b) => a.rank - b.rank);
  const aside: CompanionTodayEntry[] = [];
  for (const kind of asideKinds) {
    if (kind.kind === 'mail') {
      aside.push(...mailEntries(kind.items, now));
      continue;
    }
    if (kind.items.length === 1) {
      aside.push(compactEntry(kind.kind, kind.items[0], now));
      continue;
    }
    aside.push({
      key: `aside:${kind.kind}`,
      kind: kind.kind,
      items: [...kind.items],
      title: ASIDE_GROUPS[kind.kind](kind.items),
      summary: list(kind.items.map((item) => COMPACT[kind.kind](item, now).title)),
      meta: '',
      action: { kind: 'done', label: 'Clear them all' },
      now: false,
      members: kind.items.map((item) => compactEntry(kind.kind, item, now)),
    });
  }

  const looks = input.activity.filter((run) => isCheckin(run) && (run.outcome === 'spoke' || run.outcome === 'quiet'));
  return {
    health: healthLines(input.items, input.settings, input.activity, now),
    waiting: { count: count(waitingRows), rows, spill, spillCount: count(spill) },
    mine: { count: folds.reduce((total, fold) => total + fold.count, 0), folds },
    aside: { count: count(aside), entries: aside },
    lastLookAt: looks.length > 0 ? Math.max(...looks.map((run) => run.finishedAt ?? run.startedAt)) : null,
  };
}

/** The header over the rows: what waits, counted from the rows themselves. */
export function companionTodayHeadline(waiting: number): string {
  if (waiting === 0) return 'Nothing needs you';
  return `${waiting} need you`;
}
