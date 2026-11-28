import type { UserInputApproval } from "michi-shared";
import type { McpSlot } from "michi-runtime/internal/contract/mcp";

/** The runtime's Michi-owned question channel (ask_user). */
export type AskUser = NonNullable<McpSlot["onAskUser"]>;

/**
 * The text answer to `question` (else to the only question asked), trimmed.
 * An approval asks choices, never a field, so its answers are text.
 */
export function approvalAnswer(answers: Awaited<ReturnType<AskUser>> & object, question: string): string {
  const answer = answers[question] ?? Object.values(answers)[0];
  return typeof answer === "string" ? answer.trim() : "";
}

export type SingleUseApprovalResult =
  | { approved: true }
  | { approved: false; reason: "declined" | "no_answer" | "unavailable"; note?: string };

interface ApprovalChoice {
  label: string;
  description?: string;
}

/** How the card draws an approval beyond its two choices (UserInputApproval without them). */
export type ApprovalPresentation = Omit<UserInputApproval, "approve" | "decline">;

/** The question's approval mark: its choices, then how the card draws it. */
export function approvalMark(approve: string, decline: string, presentation?: ApprovalPresentation): UserInputApproval {
  return { approve, decline, ...presentation };
}

/**
 * Asks the user to approve one action. Only the exact approve option
 * counts; any other answer, including a typed one, is a decline passed
 * back to the agent as the user's note.
 */
export async function askUserSingleUseApproval(askUser: AskUser | undefined, ask: {
  question: string;
  header: string;
  approve: ApprovalChoice;
  decline: ApprovalChoice;
  presentation?: ApprovalPresentation;
}): Promise<SingleUseApprovalResult> {
  if (!askUser) return { approved: false, reason: "unavailable" };
  const answers = await askUser([{
    question: ask.question,
    header: ask.header,
    options: [ask.approve, ask.decline],
    multiSelect: false,
    approval: approvalMark(ask.approve.label, ask.decline.label, ask.presentation),
  }]);
  if (!answers) return { approved: false, reason: "no_answer" };
  const answer = approvalAnswer(answers, ask.question);
  if (answer === ask.approve.label) return { approved: true };
  if (!answer || answer === ask.decline.label) return { approved: false, reason: "declined" };
  return { approved: false, reason: "declined", note: answer.slice(0, 500) };
}

/** What the agent is told after a declined or unanswered approval; `outcome` says what did not happen. */
export function declinedApprovalNext(reason: "declined" | "no_answer", outcome: string): string {
  return reason === "no_answer"
    ? `The user did not answer; ${outcome}. Do not retry unless the user asks.`
    : `The user declined; ${outcome}. Do not retry unless the user asks.`;
}
