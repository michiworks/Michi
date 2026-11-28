/**
 * Collaboration turns: turns whose user message no person wrote, which call
 * the user only when the agent says so with show_to_user.
 *
 * A collaboration turn starts from a thread message or a thread reply (a
 * send_to_thread message or its wake: user-message metadata `threadMessage`).
 * These stay ordinary turns: a multi-model plan's steps (`threadMessage.plan`:
 * the user started the plan), the Companion's sends into a conversation it
 * started (`companionSend`), and a Scheduled Job's runs (`scheduledJobId`):
 * the user set the job up to read what it answers. A message a person steered
 * into the turn makes it theirs. Michi's continuation of a turn that stopped
 * early (`autoContinue`) is classified as the turn it continued
 * (continuedTurnId): callers resolve it before asking.
 *
 * A collaboration turn that finished without calling show_to_user is silent:
 * it is no completion (turnPersistence.core.ts counts none, so the thread is
 * not unread, no "done" lists it and no completion notification goes out),
 * and windows fold it into one line. One that called show_to_user is an
 * ordinary completed reply. Approvals and questions it raises reach the user
 * either way, and its failure is reported as any turn's.
 */
import { michiBareToolName } from './michiToolNames';
import { isPersonChatMessage } from './pages/chatBlocks';
import { parseThreadMessageSource } from './threadMessage';
import { parseAutoContinueSource } from './turnEnd';

/** The Michi tool an agent tells the user something with from a collaboration turn. */
export const SHOW_TO_USER_TOOL = 'show_to_user';

/** Whether a tool call's title names Michi's show_to_user, in any runtime's spelling (michiBareToolName). */
export function isShowToUserToolTitle(title: string): boolean {
  return michiBareToolName(title)?.toLowerCase() === SHOW_TO_USER_TOOL;
}

/** Statuses of a call that did not run to its end: it showed nothing. */
const UNSHOWN_TOOL_STATUSES: ReadonlySet<string> = new Set(['failed', 'error', 'cancelled', 'canceled', 'rejected', 'interrupted']);

/**
 * What a refused show_to_user call answers, whatever status a runtime gives
 * it (an isError result can arrive as completed): its own refusals (text
 * missing, empty or too long; a turn that is not folded), a gate's, or the
 * MCP client's input validation. A shown call answers "Shown to the user.".
 */
const REFUSED_OUTPUT = /^\s*(?:INVALID_ARGUMENT|NOT_FOLDED|REFUSED):|MCP error -?\d+/;

/**
 * The turn called show_to_user and the call was not refused. A call whose
 * output never arrived counts: some runtimes report no output.
 */
export function calledShowToUser(toolCalls: readonly { title: string; status?: string; output?: string }[]): boolean {
  return toolCalls.some((call) => isShowToUserToolTitle(call.title)
    && !UNSHOWN_TOOL_STATUSES.has((call.status ?? '').toLowerCase())
    && !REFUSED_OUTPUT.test(call.output ?? ''));
}

/**
 * The user-message fields that say who started a turn, as stored (untrusted
 * JSON) or as a window maps them onto its message.
 */
export type TurnInputOrigin = Partial<Record<'threadMessage' | 'scheduledJobId' | 'companionSend' | 'autoContinue', unknown>>;

const present = (value: unknown): boolean => value !== undefined && value !== null;

/** How many continuations back a caller follows continuedTurnId (AUTO_CONTINUE_LIMITS.IN_A_ROW is far below it). */
export const CONTINUATION_LOOKBACK = 8;

/** The turn a continuation Michi sent (`autoContinue`) continued, whose input classifies it; null for any other input. */
export function continuedTurnId(input: TurnInputOrigin | null | undefined): string | null {
  return parseAutoContinueSource(input?.autoContinue)?.fromTurnId ?? null;
}

/** The turn's input is a collaboration turn's (see the header). */
export function isCollaborationInput(input: TurnInputOrigin | null | undefined): boolean {
  if (!input || present(input.companionSend)) return false;
  return !!parseThreadMessageSource(input.threadMessage) && !present((input.threadMessage as Record<string, unknown>).plan);
}

export interface CollaborationTurnFacts {
  /** The turn's user message (null: none, a turn the runtime began itself); a continuation's, the turn's it continued. */
  input: TurnInputOrigin | null | undefined;
  /** Messages accepted into the running turn (steers), as their metadata. */
  steered?: readonly (TurnInputOrigin | null | undefined)[];
  /** The reply's tool calls. */
  toolCalls: readonly { title: string; status?: string; output?: string }[];
}

/** A collaboration turn no person stepped into that did not call show_to_user: nothing in it is for the user. */
export function isSilentCollaborationTurn(turn: CollaborationTurnFacts): boolean {
  if (!isCollaborationInput(turn.input)) return false;
  if (turn.steered?.some((message) => isPersonChatMessage(message))) return false;
  return !calledShowToUser(turn.toolCalls);
}
