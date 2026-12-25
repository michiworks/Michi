/**
 * Which turns and posts ChatHub refuses to start (DESIGN-v2 §2.5) and the
 * identity a retried one must keep; a post's text and metadata as it is
 * stored.
 */
import {
  COMPANION_CHECKIN_TURN_PREFIX,
  COMPANION_SEND_TURN_PREFIX,
  checkinRunId,
  companionCheckinTurnRunId,
  companionPostId,
  companionPostRunId,
  extractTurnMetadata,
  finalizeTurnContent,
  isCheckinNodeId,
  parseCompanionPostMetadata,
  selfTurnAssistantId,
  TURN_ERROR_CODES,
  type DurableMessageMetadata,
} from "michi-shared";
import { isBotMainNode } from '../services/bots/nodeRows';
import type { DurableTurnIdentity, PostSelfMessageArgs, StartRequestedSelfTurnArgs } from './chatHubTypes';
import { isAgentRunChatTurn } from '../services/agentRunChatIdentity';

/** A post that passed postSelfMessage's checks: what it stores and records. */
export interface PreparedPost {
  messageId: string;
  metadata: DurableMessageMetadata | undefined;
  untrusted: PostSelfMessageArgs['untrusted'];
  /** The text every window is sent and the message stores (postVisibleText). */
  text: string;
  /** The chips after the post: PostSelfMessageArgs.followUps, else the text's own. */
  followUps: string[];
}

/**
 * A post's text as every window receives it and its message stores it: the
 * finalized content (finalizeTurnContent), taken again until no title,
 * branch-overview or follow-up sentinel is left that a window could read
 * from it. An open window's `done` reducer reads all three from the text it
 * streamed and saves the title and branch overview to the node, so the text
 * a post streams must carry none (its chips travel as a follow_ups frame).
 * One pass removes every bracketed sentinel; each further pass removes at
 * most a prose title line or what an earlier removal joined together, so the
 * bound is generous. null when the text still carries one: refuse the post.
 */
function postVisibleText(text: string): string | null {
  const bound = 4 + (text.match(/[[\n]/g)?.length ?? 0);
  let visible = text;
  for (let pass = 0; pass < bound; pass += 1) {
    const next = finalizeTurnContent(visible);
    const left = extractTurnMetadata(next);
    if (next === visible && !left.title && !left.branchOverview && !left.followUps) return visible;
    visible = next;
  }
  return null;
}

/** Assistant purposes that are closed: never a conversation a post lands in (§2.2; W2-E renames them to 'checkin'). */
const CLOSED_ASSISTANT_PURPOSES: ReadonlySet<string> = new Set(['companion', 'checkin']);

/**
 * A turn chatHub refuses to start because of the node it is for or the id it
 * carries (DESIGN-v2 §2.5); nothing was written. `checkin_node`: a check-in
 * node runs only its own private check-in turn, and nothing is ever posted
 * into one; `reserved_turn_id`: the id is a check-in's (`cmp-`) or a
 * follow-up's (`cms-`) and this is not its node, or a user turn carries one;
 * `not_main_node`: only an assistant conversation that is neither a check-in
 * node nor recorded closed (meta purpose 'companion') takes posts;
 * `invalid_post`: the post's ids and its `companionPost` do not agree, or its
 * text is nothing but sentinels. `turn_begin_failed`: shutdown refused a new
 * turn before it wrote anything. W2-E's routes answer `checkin_node` with 409.
 */
export type TurnGuardCode = 'checkin_node' | 'reserved_turn_id' | 'not_main_node' | 'invalid_post' | typeof TURN_ERROR_CODES.beginFailed;

export class TurnGuardError extends Error {
  constructor(readonly code: TurnGuardCode, message: string) {
    super(message);
    this.name = 'TurnGuardError';
  }
}

/** New turns stop at shutdown; turns whose durable begin committed keep their normal teardown. */
export function assertTurnCanStart(shuttingDown: boolean): void {
  if (shuttingDown) {
    throw new TurnGuardError(TURN_ERROR_CODES.beginFailed, 'Message not started: the backend is restarting. Please try again.');
  }
}

/** Turn-id prefixes reserved for the backend's own turns (a user turn never uses them). */
export function hasReservedTurnPrefix(turnId: string): boolean {
  return isAgentRunChatTurn(turnId) || turnId.startsWith(COMPANION_CHECKIN_TURN_PREFIX) || turnId.startsWith(COMPANION_SEND_TURN_PREFIX);
}

/** postSelfMessage's checks, before anything is queued or written; the metadata to store. */
export function preparePost(
  hub: { isAssistantNode: (nodeId: string) => boolean; assistantPurposeOf: (nodeId: string) => string },
  args: PostSelfMessageArgs,
): PreparedPost {
  const messageId = args.messageId ?? args.turnId;
  if (!args.text.trim()) throw new TurnGuardError('invalid_post', 'a post needs text');
  if (isCheckinNodeId(args.nodeId) || isCheckinNodeId(args.chatId)) {
    throw new TurnGuardError('checkin_node', `nothing is posted into check-in node ${args.nodeId}`);
  }
  // What a Bot's routine found goes into that Bot's own conversation (services/bots/work/routines.ts).
  if (!hub.isAssistantNode(args.nodeId) && !isBotMainNode(args.nodeId)) {
    throw new TurnGuardError('not_main_node', `node ${args.nodeId} is not an assistant conversation`);
  }
  // A closed conversation (the MVP Companion's, meta purpose 'companion') is not the main one either.
  if (CLOSED_ASSISTANT_PURPOSES.has(hub.assistantPurposeOf(args.nodeId))) {
    throw new TurnGuardError('not_main_node', `node ${args.nodeId} is a closed assistant conversation, not the main one`);
  }
  const text = postVisibleText(args.text);
  if (!text) {
    throw new TurnGuardError('invalid_post', text === null
      ? `post ${args.turnId} still names the conversation after its sentinels are removed`
      : 'a post needs text besides its sentinels');
  }
  // Of the Companion's ids, a post may use only a post id (`cmp-post-<runId>`).
  const reservedForOthers = (id: string) => id.startsWith(COMPANION_SEND_TURN_PREFIX)
    || (id.startsWith(COMPANION_CHECKIN_TURN_PREFIX) && companionPostRunId(id) === null);
  if (reservedForOthers(args.turnId) || reservedForOthers(messageId)) {
    throw new TurnGuardError('reserved_turn_id', `post ${args.turnId} uses a check-in's or a follow-up's id`);
  }
  const hasPost = args.metadata?.companionPost !== undefined;
  const post = hasPost ? parseCompanionPostMetadata(args.metadata!.companionPost) : undefined;
  if (hasPost && !post) throw new TurnGuardError('invalid_post', `post ${args.turnId} carries malformed companionPost metadata`);
  const postRun = companionPostRunId(args.turnId) ?? companionPostRunId(messageId);
  if ((post || postRun !== null) && !(post
    && args.turnId === companionPostId(post.runId) && messageId === companionPostId(post.runId))) {
    // A post id without its metadata would replay its text in full (§2.8 T2), and metadata under another id would hide which run it is.
    throw new TurnGuardError('invalid_post', `post ${args.turnId} must carry the companionPost of run ${postRun ?? post?.runId} under that run's post id`);
  }
  const metadata = args.metadata ? { ...args.metadata, ...(post ? { companionPost: post } : {}) } : undefined;
  const untrusted = args.untrusted ?? (post ? { tool: 'companion_post', detail: 'checkin' } : undefined);
  const given = args.followUps?.map((value) => value.trim()).filter(Boolean) ?? [];
  const followUps = given.length ? given : extractTurnMetadata(args.text).followUps ?? [];
  return { messageId, metadata, untrusted, text, followUps };
}

export function assertPostIdentity(durable: DurableTurnIdentity, args: PostSelfMessageArgs, messageId: string): void {
  if (durable.nodeId !== args.nodeId || durable.assistantId !== messageId) {
    throw new TurnGuardError('invalid_post', `post ${args.turnId} was reused with a different durable identity`);
  }
}

/**
 * DESIGN-v2 §2.5, fail closed: a `cmp-` turn id (a check-in's own turn,
 * and so also a post's `cmp-post-`) runs only on a check-in node, and a
 * check-in node runs only its own run's check-in turn (`cmp-<runId>` on
 * `n-cmph-<runId>`), so a hidden note can never reach the conversation; a
 * `cms-` turn (a follow-up the agent sends) runs only outside the
 * assistant's workspace, so it never lands in V or a check-in.
 */
export function assertRequestedTurnAllowed(
  hub: { isAssistantNode: (nodeId: string) => boolean },
  args: StartRequestedSelfTurnArgs,
): void {
  const checkinNode = isCheckinNodeId(args.nodeId);
  if (args.turnId.startsWith(COMPANION_CHECKIN_TURN_PREFIX) && !checkinNode) {
    throw new TurnGuardError('reserved_turn_id', `turn ${args.turnId} is a check-in's and runs only on its check-in node`);
  }
  if (checkinNode) {
    const runId = companionCheckinTurnRunId(args.turnId);
    if (!runId || runId !== checkinRunId(args.nodeId)) {
      throw new TurnGuardError('checkin_node', `check-in node ${args.nodeId} runs only its own check-in turn`);
    }
  }
  if (args.turnId.startsWith(COMPANION_SEND_TURN_PREFIX) && (checkinNode || hub.isAssistantNode(args.nodeId))) {
    throw new TurnGuardError('reserved_turn_id', `follow-up turn ${args.turnId} cannot run in the assistant's own conversations`);
  }
}

export function assertRequestedTurnIdentity(durable: DurableTurnIdentity, args: StartRequestedSelfTurnArgs): void {
  const expectedAssistantId = selfTurnAssistantId(args.nodeId, args.turnId);
  if (durable.nodeId !== args.nodeId || durable.assistantId !== expectedAssistantId) {
    throw new Error(`requested Parent turn ${args.turnId} was reused with a different durable identity`);
  }
}
