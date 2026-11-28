/**
 * `show_to_user`: what the agent tells the user from a collaboration turn
 * (services/collaborationTurn.ts), one another thread started. The user's view folds such a turn, and the agent's answer stays
 * inside the fold (it still reaches the thread that sent the message); the
 * frontend draws this call's `text` as an ordinary reply right after the
 * fold. The call has no other effect, and its input is the message, so the
 * wire carries that input whole (routes/toolOutputTransport.ts PARSED_INPUT_TOOLS).
 *
 * In any other turn the answer is what the user reads, so the call is
 * refused and the agent answers directly. A turn Michi cannot read (no
 * database, no running turn) lets the call through: it only shows text.
 *
 * The text is capped at SHOW_TO_USER_MAX_CHARS, well inside the 16 KB a
 * stored tool input keeps (TOOL_PAYLOAD_MAX) once JSON escapes it.
 */

import { turnViewOf } from "../services/collaborationTurn";
import { codedErrorResult, type McpTextResult } from "./tools/types";

export const SHOW_TO_USER_TOOL = "show_to_user";
export const SHOW_TO_USER_MAX_CHARS = 4_000;

/** Session-bound: the calling chat and, when the runtime names it, its running turn. Never from tool arguments. */
interface ShowToUserCaller {
  nodeId: string | null | undefined;
  turnId?: string | null;
}

export function showToUserTool(caller: ShowToUserCaller, args: unknown): McpTextResult {
  const raw = args && typeof args === "object" ? (args as { text?: unknown }).text : undefined;
  if (typeof raw !== "string") return codedErrorResult("INVALID_ARGUMENT", "text is required: the message for the user");
  const text = raw.trim();
  if (!text) return codedErrorResult("INVALID_ARGUMENT", "text is empty; nothing was shown");
  if (text.length > SHOW_TO_USER_MAX_CHARS) {
    return codedErrorResult("INVALID_ARGUMENT", `text is ${text.length} characters; at most ${SHOW_TO_USER_MAX_CHARS}. Nothing was shown`);
  }
  if (turnViewOf(caller.nodeId, caller.turnId) === "shown") {
    return codedErrorResult("NOT_FOLDED",
      "the user reads this turn's answer as it is: answer directly instead. show_to_user is for turns another thread started. Nothing was shown");
  }
  return { content: [{ type: "text", text: "Shown to the user." }] };
}
