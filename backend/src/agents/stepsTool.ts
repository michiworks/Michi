/**
 * `steps`: the steps of the reply under way, which the window draws as one
 * card with each step's own work under it (frontend stepParts.ts). The call
 * has no other effect: its input is the list, so the wire carries that input
 * whole (routes/toolOutputTransport.ts PARSED_INPUT_TOOLS).
 *
 * Settings › Experimental › Steps for longer work turns the tool, the rule
 * that says when to use it and the card on together. A chat has the rule from
 * when its process starts.
 */

import type { ServerPrefKey } from "michi-shared";
import type { RuntimeToolProfile } from "./types";
import { codedErrorResult, type McpTextResult } from "./tools/types";

export const STEPS_TOOL = "steps";
export const STEP_STATUSES = ["pending", "in_progress", "completed", "blocked"] as const;
/** The rule asks for 2 to 7; past this a list is no longer one to follow. */
const STEPS_MAX = 20;

const STEPS_PREF: ServerPrefKey = "enableSteps";

class StepsFeatureGate {
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Reads the switch from the server prefs; true when it changed. */
  apply(prefs: Record<string, unknown> | null): boolean {
    const on = prefs?.[STEPS_PREF] === true;
    const changed = on !== this.enabled;
    this.enabled = on;
    return changed;
  }
}

/** The backend's gate: server.ts applies the prefs at boot and on every prefs write. */
export const stepsFeature = new StepsFeatureGate();

/** Whether a chat with this profile has the tool, so its prompt may name it: an allow-list has to name it too. */
export function stepsOffered(profile?: RuntimeToolProfile | null): boolean {
  if (!stepsFeature.isEnabled() || profile?.assistant === true) return false;
  return profile?.allowedToolNames ? profile.allowedToolNames.includes(STEPS_TOOL) : true;
}

/**
 * When to write steps and how to keep them. Measured in Michi on Claude, Codex
 * and Kiro (docs/features/steps-card.md): no list for 12 small jobs and
 * questions, one for each long investigation. A question changes nothing, so
 * its list needs a moment of its own: with only "before you change anything"
 * Kiro wrote one in 1 of 5.
 */
export const STEPS_RULE = `Steps. First understand the request; reading a few files for that is fine. Then decide whether steps would help the user follow the work. Write them with the \`steps\` tool when the work has several separate results the user would check, or will run long enough that the user would wonder where you are. A question that needs a long investigation gets steps too, one for each part of the answer: write them after your first look around, before you read on. Do not write them for a question that one line of reading answers, even when that takes several files, or for one small change, even when it takes several commands.
In any case write them before you change anything: 2 to 7 steps, each a short phrase in the user's language that names a result the user would recognise, not a command. Leave out the reading you have already done. If work you began without steps turns out bigger, write them then.
Set a step to in_progress before you start it and to completed as soon as it is done, one step at a time; never do the work of a later step under an earlier one. When the work turns out different, change the list first. A step that failed or waits for something is blocked, with what it waits for in its note.`;

export function stepsTool(args: unknown): McpTextResult {
  const steps = args && typeof args === "object" ? (args as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(steps) || steps.length === 0) return codedErrorResult("INVALID_ARGUMENT", "steps is required: the whole list, each {text, status}");
  if (steps.length > STEPS_MAX) return codedErrorResult("INVALID_ARGUMENT", `${steps.length} steps; at most ${STEPS_MAX}. Name results, not commands`);
  if (steps.some((step) => typeof step?.text !== "string" || !step.text.trim())) return codedErrorResult("INVALID_ARGUMENT", "every step needs a text");
  return { content: [{ type: "text", text: "Shown." }] };
}
