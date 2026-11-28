import type { CompanionItemDto } from './companion';

/**
 * What the user may hand an item on Today to Michi for (owner, 2026-11-23):
 * one step per kind, which the row's ✦ offers, and a few more in its menu.
 * Each is a conversation Michi starts with a first message the user reads
 * and may edit before it goes (Q4). What leaves the machine (posting, merging,
 * sending, moving a meeting) is never one of them: the message says so, and
 * the conversation is Michi's work, so such a step asks anyway
 * (services/turnGuard.ts). The messages carry identifiers only (a CR id, a
 * pipeline name, a mail's id, a time), never text someone else wrote (a
 * title, a subject): the conversation reads that itself, as any other does.
 */

export type CompanionIntentId =
  | 'review'
  | 'summarize_cr'
  | 'address'
  | 'draft_replies'
  | 'self_review'
  | 'nudge'
  | 'find_cause'
  | 'draft_reply'
  | 'summarize_mail'
  | 'suggest_fix'
  | 'prep_notes';

export interface CompanionIntent {
  id: CompanionIntentId;
  /** The button's words. */
  label: string;
  /** What the row says while it runs. */
  doing: string;
  /** The conversation's first message, which the user may edit first (withIntentResultLine ends it as it goes). */
  prompt: string;
  /** The conversation's title. */
  title: string;
}

/** How every first message ends: the row shows this line as the result. */
export const COMPANION_INTENT_RESULT_LINE = 'Start your answer with one plain line of at most 12 words that states the result (no heading), then the details.';

/**
 * The message as it goes: the user's text, then the result line. The line is
 * the row's to ask for, not the user's to read or edit (owner, 2026-11-23), so
 * the composer leaves it out and the start adds it, once.
 */
export function withIntentResultLine(text: string): string {
  const body = text.trim();
  return body.endsWith(COMPANION_INTENT_RESULT_LINE) ? body : `${body}\n\n${COMPANION_INTENT_RESULT_LINE}`;
}

const text = (item: CompanionItemDto, key: string): string | null => {
  const value = item.facts[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};
const number = (item: CompanionItemDto, key: string): number | null => {
  const value = item.facts[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};
const at = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A CR id from the facts, or from the title's own words (CR-123 is always written that way). */
function crOf(item: CompanionItemDto): string | null {
  const cr = text(item, 'cr');
  if (cr && /^CR-\d+$/.test(cr)) return cr;
  return item.title.match(/\bCR-\d+\b/)?.[0] ?? null;
}

const crUrl = (item: CompanionItemDto): string | null => {
  const url = text(item, 'url');
  return url && url.startsWith('https://') ? url : null;
};

/** The Outlook item a mail's link names (sources/email.ts writes it as ItemID). */
function mailItemId(item: CompanionItemDto): string | null {
  if (item.target?.kind !== 'url') return null;
  try {
    return new URL(item.target.url).searchParams.get('ItemID');
  } catch {
    return null;
  }
}

const intent = (id: CompanionIntentId, label: string, doing: string, subject: string, body: string): CompanionIntent => ({
  id, label, doing, title: `${label} · ${subject}`, prompt: body,
});

function crIntents(item: CompanionItemDto): CompanionIntent[] {
  const cr = crOf(item);
  if (!cr) return [];
  const url = crUrl(item);
  const where = url ? `${cr} (${url})` : cr;
  switch (item.subtype) {
    case 'cr_review_requested':
    case 'cr_review_stale':
    // A CR by someone the user watches: the same read-only steps; Michi starts its review too (companionPrework, owner 2026-11-26).
    case 'cr_watched':
      return [
        intent('review', 'Review', 'Reviewing…', cr,
          `Review ${where}. Only read: do not post comments, approve or change anything. I decide what goes on the CR.`),
        intent('summarize_cr', 'Summarize', 'Reading…', cr,
          `Summarize what ${where} changes and why, in a few bullets. Only read: do not comment or change anything.`),
      ];
    case 'cr_needs_attention':
      return [
        intent('address', 'Address comments', 'Fixing…', cr,
          `Address the unresolved review comments on my ${where}: start a new branch from the latest mainline, change only what the comments ask for, then build and test. Do not upload a revision or reply on the CR; I will.`),
        intent('draft_replies', 'Draft replies', 'Drafting…', cr,
          `Draft a reply to each unresolved review comment on my ${where}. Do not post them.`),
      ];
    case 'cr_unpublished':
      return [
        intent('self_review', 'Self-review', 'Checking…', cr,
          `Review my draft ${where} before I publish it. Only read: do not publish or change it.`),
      ];
    case 'cr_stale': {
      const days = number(item, 'idleWorkdays');
      return [
        intent('nudge', 'Draft a nudge', 'Drafting…', cr,
          `My ${where} has had no activity${days !== null ? ` for ${Math.floor(days)} workdays` : ''}. Draft a short, friendly message I can send its reviewers. Do not send anything.`),
      ];
    }
    default:
      return [];
  }
}

/**
 * What Michi can do with this item, its row's ✦ first; none for an item
 * whose next step is the user's alone (merge an approved CR, answer a
 * conversation) or that needs nothing (good news, reminders, Michi's health).
 */
export function companionIntentsFor(item: CompanionItemDto): CompanionIntent[] {
  switch (item.source) {
    case 'cr':
      return crIntents(item);
    case 'pipeline': {
      const name = text(item, 'pipeline');
      if (item.subtype !== 'pipeline_blocked' || !name || item.facts.failing !== true) return [];
      const url = text(item, 'url');
      const where = url ? `${name} (${url})` : name;
      return [
        intent('find_cause', 'Find the cause', 'Looking into it…', name,
          `Find out why the pipeline ${where} is failing: which step, the error, the likely cause and a fix. Only read: do not retry, roll back, approve or change anything.`),
      ];
    }
    case 'email': {
      const id = item.subtype === 'email_unread' ? mailItemId(item) : null;
      if (!id) return [];
      return [
        intent('draft_reply', 'Draft a reply', 'Drafting…', 'Email',
          `Read my email with the Outlook item id ${id} and draft a reply in my voice. Do not send it.`),
        intent('summarize_mail', 'Summarize', 'Reading…', 'Email',
          `Read my email with the Outlook item id ${id} and summarize it in a few bullets, with anything it asks of me. Do not reply.`),
      ];
    }
    case 'calendar': {
      if (item.subtype === 'calendar_conflict') {
        const start = number(item, 'overlapStart');
        if (start === null) return [];
        return [
          intent('suggest_fix', 'Suggest a fix', 'Checking…', 'Calendar clash',
            `Two meetings on my calendar overlap at ${at(start)}. Look at both with the calendar tools and suggest how to resolve it: which to move, decline or hand off, and free times. Do not move, decline or reply to anything.`),
        ];
      }
      if (item.subtype === 'meeting_soon') {
        const start = number(item, 'start');
        if (start === null) return [];
        return [
          intent('prep_notes', 'Prep notes', 'Gathering…', 'Meeting',
            `Prepare short notes for my meeting that starts at ${at(start)}: find it in my calendar, then gather what is open with its attendees (CRs, tickets, recent mail). Do not message anyone.`),
        ];
      }
      return [];
    }
    default:
      return [];
  }
}

/** An intent of this item by id; null when the item offers no such step. */
export function companionIntentOf(item: CompanionItemDto, id: string): CompanionIntent | null {
  return companionIntentsFor(item).find((candidate) => candidate.id === id) ?? null;
}

/** The step that stays the user's, as the words the row's sheet and composer show (null when there is none). */
export function companionYourStep(item: CompanionItemDto): string | null {
  switch (item.subtype) {
    case 'cr_review_requested':
    case 'cr_review_stale':
      return 'Posting comments';
    case 'cr_needs_attention':
      return 'Uploading the revision';
    case 'cr_unpublished':
      return 'Publishing';
    case 'cr_approved':
      return 'Merging';
    case 'cr_stale':
      return 'Sending the nudge';
    case 'pipeline_blocked':
      return item.facts.failing === true ? 'Retrying or rolling back' : 'Approving';
    case 'email_unread':
      return 'Sending';
    case 'calendar_conflict':
      return 'Moving or declining';
    default:
      return null;
  }
}

/**
 * The step Michi takes by itself, before the user asks (Q3, owner 2026-11-23):
 * a review of a CR someone asked the user to review, and the cause of a
 * pipeline that fails. Each runs once per `key`: a CR's revision, a
 * pipeline's failure (its item version), so a new revision or a new failure
 * runs again and nothing else does.
 */
export function companionPrework(item: CompanionItemDto): { intent: CompanionIntent; key: string } | null {
  if (item.subtype === 'cr_review_requested' || item.subtype === 'cr_review_stale' || item.subtype === 'cr_watched') {
    const review = companionIntentOf(item, 'review');
    const cr = crOf(item);
    if (!review || !cr) return null;
    const revision = number(item, 'revision');
    return { intent: review, key: `${cr}:r${revision ?? '?'}` };
  }
  if (item.subtype === 'pipeline_blocked') {
    const cause = companionIntentOf(item, 'find_cause');
    return cause ? { intent: cause, key: `${text(item, 'pipeline')}:${item.version}` } : null;
  }
  return null;
}

/**
 * Where a conversation an item's work started stands (CompanionItemWorkDto):
 * its turn runs, it waits on the user (an approval, a question), it finished,
 * or it failed (an error, or it was stopped).
 */
export type CompanionItemWorkState = 'running' | 'waiting' | 'done' | 'failed';

/** CompanionItemWorkDto.origin: the user's ✦, or Michi's own step (companionPrework). */
export type CompanionItemWorkOrigin = 'user' | 'prework';

/** The newest conversation started for an item (CompanionItemDto.work). */
export interface CompanionItemWorkDto {
  id: string;
  intent: string;
  /** The intent's button words when it started ("Review"). */
  label: string;
  origin: CompanionItemWorkOrigin;
  workspaceId: string;
  nodeId: string;
  startedAt: number;
  state: CompanionItemWorkState;
  /** The result's first line (done), what it waits for (waiting) or why it failed; null while it runs. */
  summary: string | null;
  endedAt: number | null;
  /** The item changed since (a new revision, another failure): the result may be out of date. */
  stale: boolean;
}

/** POST /companion/items/:id/work. */
export interface CompanionItemWorkInput {
  intent: CompanionIntentId;
  /** The first message as the user left it. */
  text: string;
  /** Where it runs; the backend's default (CompanionSnapshotDto.workWorkspace) when absent. */
  workspaceId?: string;
}
