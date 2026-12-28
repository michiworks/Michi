/**
 * Spaces Home and workspace home pages: the per-connection Spaces Home page,
 * one default home page per workspace, page layout rules, first-run progress,
 * the program-computed Home sections, Space activity.
 *
 * Backend routes (mounted under /api):
 *   GET    /spaces-home                              -> SpacesHomeDto
 *   GET    /spaces-home/workspaces                   -> { items: WorkspaceHomeSummaryDto[] }
 *   GET    /spaces-home/sections                     -> SpacesHomeSectionsDto
 *   GET    /spaces-home/conversations?state=&limit=  -> HomeConversationsDto
 *   GET    /spaces-home/look                         -> SpacesHomeLookDto
 *   POST   /spaces-home/look                         -> SpacesHomeLookDto (records now)
 *   GET    /spaces-home/activity?limit=              -> { items: SpaceActivityItem[] }
 *   POST   /started-conversations                    { threadNodeId, startedFromPageId } -> {} (201)
 *   GET    /workspaces/:workspaceId/home             -> WorkspaceHomeDto
 *   PATCH  /workspaces/:workspaceId/home             WorkspaceHomePatchRequest -> WorkspaceHomeDto
 *   GET    /pages/:pageId/layout-rules               -> { items: PageLayoutRule[] }
 *   POST   /pages/:pageId/layout-rules               LayoutRuleCreateRequest -> PageLayoutRule (201)
 *   DELETE /pages/:pageId/layout-rules/:ruleId       -> { items: PageLayoutRule[] }
 *   GET    /pages/:pageId/layout-preferences        -> PageLayoutPreferences
 *   PUT    /pages/:pageId/layout-preferences        LayoutPreferencesWriteRequest -> PageLayoutPreferences
 */

import type { ChangeSource, CompanionActor, PageDto } from './types';
import { BACKEND_RESTARTED_ERROR } from '../turnErrors';
import { TURN_ENDED_EARLY, turnEndMarkOf } from '../turnEnd';

export const PAGE_LAYOUT_RULE_LIMITS = { text: 500, perPage: 50 } as const;
export const PAGE_LAYOUT_PREFERENCES_LIMIT = 8_000;

/** A page-local instruction document, independent of program-applied section limits. */
export interface PageLayoutPreferences {
  text: string;
  /** Zero means no document has been saved. Writes compare this exact revision. */
  revision: number;
  updatedAt: number | null;
  updatedBy: 'user' | 'agent' | null;
}

export interface LayoutPreferencesWriteRequest {
  text: string;
  expectedRevision: number;
}

/** The chat message a layout rule came from. */
export interface LayoutRuleSourceMessage {
  nodeId: string;
  turnId: string;
  messageId: string;
}

/**
 * The part of a layout rule the program applies to a counted Home section
 * (Spaces Home only): list only items that moved within `maxAgeDays`, and at
 * most `maxItems` of them. The section's total still counts every item, so
 * "View all" keeps the rest. Absent fields set no limit.
 */
export interface LayoutRuleSectionLimit {
  section: HomeSectionKey;
  maxAgeDays?: number;
  maxItems?: number;
}

export interface PageLayoutRule {
  id: string;
  text: string;
  sourceMessage: LayoutRuleSourceMessage | null;
  createdBy: 'user' | 'agent';
  createdAt: number;
  /** Set when the rule limits a counted section; every other rule is text the agent follows. */
  sectionLimit?: LayoutRuleSectionLimit;
}

export interface SpacesHomeDto {
  role: 'spaces-home';
  page: PageDto;
  layoutRules: PageLayoutRule[];
}

export type FirstRunState = 'queued' | 'reading' | 'writing' | 'done' | 'failed';

export interface FirstRunProgressDto {
  workspaceId: string;
  startedAt: number;
  /** The workspace completion counter when the first run started; the incremental cursor starts here. */
  startSeq: number;
  readCount: number;
  total: number;
  state: FirstRunState;
  /** Set only while `state` is `failed`. */
  error: string | null;
  updatedAt: number;
}

export interface WorkspaceHomeDto {
  role: 'workspace-home';
  workspaceId: string;
  page: PageDto;
  layoutRules: PageLayoutRule[];
  /** Hidden from Spaces by the user; the page itself is kept. */
  hiddenAt: number | null;
  firstRun: FirstRunProgressDto | null;
  /** The days the first read looked back over; null before one is queued, absent from older backends. */
  firstRunDays?: number | null;
  /** The page holds the workspace's page list as a home-section block (section pages), so the frame draws none; absent from older backends. */
  pagesBlock?: true;
  /**
   * How far incremental maintenance has read the workspace's finished
   * conversations (its completion cursor), and when an agent last changed
   * this page. Null before maintenance is set up; absent from older backends.
   */
  incremental?: { readThrough: number; tidiedAt: number | null } | null;
}

/** One live, unarchived workspace of the user's, whether or not its home page exists yet. */
export interface WorkspaceHomeSummaryDto {
  workspaceId: string;
  workspaceName: string;
  homePageId: string | null;
  /** The persisted home contains rendered content; empty first-run results are false. Absent from older backends. */
  hasContent?: boolean;
  hiddenAt: number | null;
  firstRun: FirstRunProgressDto | null;
  /** Suggestions waiting for review on the workspace home itself. Absent from older backends. */
  pendingProposals?: number;
}

/** The Spaces Home summary run: waits for every workspace's first read, then is due, runs and is done. */
export type SpacesHomeSummaryState = 'waiting' | 'held' | 'due' | 'running' | 'done';

/**
 * Answer of the first-time generation routes: each workspace's first read and the Spaces Home summary.
 *   GET  /spaces-home/first-run        -> SpacesFirstRunStatus
 *   POST /spaces-home/first-run        -> SpacesFirstRunStatus (idempotent)
 *   POST /spaces-home/first-run/retry  { workspaceId? } -> SpacesFirstRunStatus
 */
export interface SpacesFirstRunStatus {
  requestedAt: number | null;
  workspaces: WorkspaceHomeSummaryDto[];
  summary: { state: SpacesHomeSummaryState; summarizedAt: number | null };
  /** Set while a restriction check failure stops every home run until a retry. */
  haltedReason: string | null;
  /**
   * The first run is over: every first read ended and the summary that closes
   * them settled (or the summary is off). A later due or running summary is an
   * ordinary background update, not the first run. Absent from older backends.
   */
  closed?: boolean;
}

/**
 * One choice of a question the first run asks in the Meta agent's window, kept in its message's
 * `metaAgentNarration` metadata: answered by sending it, or (with `open`) by going to a conversation.
 */
export interface NarrationOption {
  label: string;
  /** Opens this conversation with `draft` in its composer instead of answering. */
  open?: { nodeId: string; workspaceId: string; draft: string };
}

export const HOME_SECTION_KEYS = ['waiting', 'stalled', 'done'] as const;
export type HomeSectionKey = typeof HOME_SECTION_KEYS[number];
/** The section headings on Home. */
export const HOME_SECTION_TITLES: Readonly<Record<HomeSectionKey, string>> = { waiting: 'Waiting on you', stalled: 'Stalled', done: 'Just done' };
/** The shorter names layout rules use for a section. */
export const HOME_SECTION_SHORT_TITLES: Readonly<Record<HomeSectionKey, string>> = { waiting: 'Waiting', stalled: 'Stalled', done: 'Done' };
/**
 * What a home-section block may draw: one of the sections above (the Pages
 * Home's attention line), or `pages`, a workspace home's list of the
 * workspace's pages, placed, moved and removed like any other block.
 */
export const HOME_SECTION_BLOCK_KEYS = [...HOME_SECTION_KEYS, 'pages'] as const;
export type HomeSectionBlockKey = typeof HOME_SECTION_BLOCK_KEYS[number];
export const HOME_SECTION_BLOCK_TITLES: Readonly<Record<HomeSectionBlockKey, string>> = { ...HOME_SECTION_TITLES, pages: 'Pages in this workspace' };

/** Most items a Home section lists; `total` counts the rest. */
export const HOME_SECTION_LIMIT = 8;

export const LAYOUT_RULE_SECTION_LIMITS = { maxAgeDays: 365, maxItems: HOME_SECTION_LIMIT } as const;

export type HomeActionTarget =
  /** A Michi conversation, and the reply the row is about when it has one. */
  | { kind: 'conversation'; nodeId: string; workspaceId: string; messageId: string | null }
  /** A page change waiting for confirmation: the page and, for a block change, the block. */
  | { kind: 'page'; pageId: string; blockId: string | null; changeId: string };

export type HomeReminderAction = 'dismiss' | 'snooze' | 'restore';

export interface HomeSectionItem {
  /** Version of this reminder; actions never hide a newer turn. */
  reminderVersion?: string;
  /** Stable within a section: `conversation:<nodeId>` or `change:<changeId>`. */
  id: string;
  kind: 'conversation' | 'proposal';
  workspaceId: string | null;
  workspaceName: string;
  /** Conversation title, or the page title for a proposal. */
  title: string;
  /** When it last moved (ms); null when the source does not know. */
  at: number | null;
  summary: string;
  /** Done because the agent said so; the user has not confirmed it. */
  agentClaim: boolean;
  target: HomeActionTarget;
}

export interface HomeSection {
  items: HomeSectionItem[];
  total: number;
  /** The Spaces Home layout rules that limited `items`, oldest first. Absent from older backends. */
  ruleIds?: string[];
}

export type HomeConversationSource =
  | { available: true }
  /** Conversation state could not be read from the selected Michi backend. */
  | { available: false; reason: string };

/** Waiting (conversations and page suggestions) and Stalled counts of one workspace. */
export interface HomeWorkspaceCounts {
  waiting: number;
  stalled: number;
}

export interface SpacesHomeSectionsDto {
  waiting: HomeSection;
  stalled: HomeSection;
  done: HomeSection;
  conversations: HomeConversationSource;
  /** Per workspace id, across every item, not just the listed ones. Absent from older backends. */
  byWorkspace?: Record<string, HomeWorkspaceCounts>;
  /** Every Michi conversation All threads lists. Absent from older backends. */
  conversationTotal?: number;
  /** Where Just done starts: the last look at the Spaces Home. Absent from older backends. */
  doneSince?: number;
}

export const HOME_CONVERSATION_LIST_LIMITS = { default: 200, max: 500 } as const;

/** Conversations one thread-states read takes: a task board's worth. */
export const THREAD_STATE_LIMITS = { nodeIds: 500 } as const;

/** A row of All threads: a Michi conversation and the section it is in, if any. */
export interface HomeConversationItem extends HomeSectionItem {
  state: HomeSectionKey | null;
}

export interface HomeConversationsDto {
  /** Newest first, at most the requested limit. */
  items: HomeConversationItem[];
  /** Every conversation in the requested state (every conversation without one). */
  total: number;
}

/**
 * Where a conversation a page's thread cards name stands now: waiting on the
 * person (stalled once that has gone on for days), running, done, or idle
 * before its first turn.
 */
export type ThreadCardState = 'waiting' | 'stalled' | 'running' | 'done' | 'idle';

/** One thread card: a conversation of the page's workspace, as it stands now. */
export interface ThreadCardItem {
  nodeId: string;
  workspaceId: string;
  title: string;
  state: ThreadCardState;
  /** What it says now: what it waits for, or the first line of its latest reply; '' before one. */
  summary: string;
  /** When it last moved (ms). */
  at: number;
  /** The reply the card is about, to open the conversation at; null before one. */
  messageId: string | null;
  /** Archived out of its thread (Settings › Archived): it opens read-only. */
  archived?: true;
}

/** The named conversations still in the workspace; one in the Trash or moved away is not among them. */
export interface ThreadCardsDto {
  items: ThreadCardItem[];
}

/** When the owner last left the Spaces Home; null before the first time. */
export interface SpacesHomeLookDto {
  lookedAt: number | null;
}

export const SPACE_ACTIVITY_LIMITS = { default: 20, max: 50 } as const;

/**
 * What one Space activity group did, for its short label: who, what happened,
 * and to which blocks or rows.
 */
export interface SpaceActivityDetail {
  /**
   * The person; the user's own agent (a CompanionActor, DESIGN-v2 §2.7: its
   * conversations, check-ins and Pages upkeep); or the conversation the change came from.
   */
  by: { kind: 'user' } | { kind: 'conversation'; title: string } | { kind: 'agent' } | CompanionActor;
  /**
   * `suggested`: nothing applied and something waits for review; `accepted` /
   * `dismissed`: the person reviewed every one. Otherwise what the applied
   * changes did; beside changes still waiting that is `updated`.
   */
  action: 'added' | 'removed' | 'rewrote' | 'updated' | 'suggested' | 'accepted' | 'dismissed';
  /** Names of the changed blocks or rows, oldest first, at most three; `targets` counts them all. */
  names: string[];
  targets: number;
  /** One block whose only changed value is this one: its name and the value before and after. */
  value?: { name: string; from: string; to: string };
  /** One list block (a timeline, checklist, next steps) that only gained or only lost entries. */
  entries?: { added: number; removed: number };
  /** Every applied change was undone since. */
  undone: boolean;
}

export type SpaceActivityItem =
  | {
    kind: 'page-change';
    /** The newest write in the group. */
    batchId: string;
    pageId: string;
    pageTitle: string;
    workspaceId: string;
    workspaceName: string;
    at: number;
    /** Changes in the group, and how many of them wait for confirmation. */
    count: number;
    pending: number;
    ops: string[];
    summary: string;
    actor: 'user' | 'agent';
    sourceKind: ChangeSource['kind'];
    sourceNodeId: string | null;
    /** Absent from older backends. */
    detail?: SpaceActivityDetail;
    /** Newer than the owner's last look at the Spaces Home, and not their own doing. Absent from older backends. */
    fresh?: boolean;
  }
  | {
    kind: 'conversation';
    threadNodeId: string;
    title: string;
    workspaceId: string;
    workspaceName: string;
    startedFromPageId: string;
    startedFromPageTitle: string | null;
    at: number;
    /** Started after the owner's last look at the Spaces Home. Absent from older backends. */
    fresh?: boolean;
  };

/** How a conversation's latest turn ended. An early stop completed without finishing its work. */
export type ConversationEndingOutcome = 'done' | 'stopped_early' | 'cancelled' | 'interrupted' | 'failed';

export interface ConversationEnding {
  outcome: ConversationEndingOutcome;
  /** What Home rows and thread cards say about it; a failure's first error line, which each surface frames. */
  note: string | null;
}

/** Why a turn a Michi restart cut short stopped. */
export const RESTART_INTERRUPTION = 'Michi stopped while it was running';

/** How the latest turn ended, from its durable row; null while it runs or before the first turn. */
export function conversationEnding(turn: { status: string | null; stopReason: string | null; error: string | null }): ConversationEnding | null {
  if (turn.status === 'completed') {
    const mark = turnEndMarkOf(turn.stopReason);
    const early = mark && mark !== 'stopped' ? TURN_ENDED_EARLY[mark] : undefined;
    return early ? { outcome: 'stopped_early', note: early } : { outcome: 'done', note: null };
  }
  if (turn.status === 'cancelled') return { outcome: 'cancelled', note: 'Stopped before it finished' };
  if (turn.status !== 'error') return null;
  if (turn.error === BACKEND_RESTARTED_ERROR) return { outcome: 'interrupted', note: `Interrupted: ${RESTART_INTERRUPTION}` };
  return { outcome: 'failed', note: turn.error?.split('\n').find((line) => line.trim())?.trim() ?? null };
}
