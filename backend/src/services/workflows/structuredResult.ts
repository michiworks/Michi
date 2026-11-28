/**
 * A workflow step's structured result (design §6): agent(prompt, { schema })
 * and say(prompt, { schema }) hand the script an object that matches its
 * JSON Schema, checked here with ajv.
 *
 * How the step hands it in depends on its runtime (capabilities.structuredOutput):
 *  - 'native': an Agent Run on Claude or Codex takes the schema as its
 *    session's outputSchema (Claude's outputFormat, Codex's outputSchema),
 *    and its turn_end carries the value (agents/runs/runtimeRunExecutor.ts);
 *  - 'tool': the Michi tool submit_result, which exists only inside a
 *    workflow step: an Agent Run of a schema step (its Attempt's slot here)
 *    and a script workflow's branch thread. Michi's MCP server offers it
 *    (services/mcpServer.ts), and so does Pi's in-process catalog
 *    (agents/pi/piTools.ts), which does not use that server. Every
 *    thread step uses it, whatever its runtime: the branch is a chat whose
 *    session options cannot change from one say() to the next.
 * A runtime with neither is not verified, and the runner refuses schema
 * steps on it (structuredRefusal).
 *
 * A value that does not match, or a turn that ends without one, asks the
 * step to try again, at most twice; the third miss fails the step.
 */
import Ajv, { type ValidateFunction } from 'ajv';
import secureMetaSchema from 'ajv/dist/refs/json-schema-secure.json';
import type { AgentCapabilities } from 'michi-shared';

export const SUBMIT_RESULT_TOOL = 'submit_result';

/** Asks after the first miss: two more tries, then the step fails. */
export const STRUCTURED_RESULT_RETRIES = 2;

const ERRORS_TEXT = 1_200;
const SCHEMA_TEXT = 16_000;

export const SUBMIT_RESULT_DESCRIPTION = 'Hand in this workflow step\'s result: value is the JSON object the schema in your task asks for. '
  + 'Michi checks it against the schema and answers with what to fix when it does not match; then call it again with the whole corrected value. '
  + 'Only a workflow step that asks for a result has it.';

const AJV_OPTIONS = { allErrors: true, strict: false, validateFormats: false } as const;
// Checks step schemas against the secure meta-schema and words errors; it compiles nothing else.
const metaAjv = new Ajv(AJV_OPTIONS);
const secure = metaAjv.compile(secureMetaSchema);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type SchemaCheck = { ok: true; schema: Record<string, unknown>; validate: ValidateFunction } | { ok: false; message: string };

/**
 * A step's schema as the runner takes it: a JSON Schema of an object (native
 * structured output starts at an object) that ajv compiles and that passes
 * ajv's check for schemas that are safe to run (no unbounded patterns
 * without length limits and the like).
 */
export function checkStepSchema(raw: unknown): SchemaCheck {
  const schema = record(raw);
  if (!schema) return { ok: false, message: 'schema must be a JSON Schema object, such as {type: "object", properties: {…}}' };
  if (schema.type !== 'object') return { ok: false, message: 'schema must describe an object: give it type "object" and its properties' };
  let text: string;
  try { text = JSON.stringify(schema); } catch { return { ok: false, message: 'schema must be plain JSON' }; }
  if (text.length > SCHEMA_TEXT) return { ok: false, message: `schema is longer than ${SCHEMA_TEXT} characters` };
  if (!secure(schema)) return { ok: false, message: `schema is not safe to check: ${clip(metaAjv.errorsText(secure.errors, { dataVar: 'schema' }), ERRORS_TEXT)}` };
  try {
    // Each step schema on an instance of its own: Ajv keeps every schema it compiles and registers its $id,
    // so a shared one would grow with each step and refuse a second copy of a schema that has $id.
    return { ok: true, schema, validate: new Ajv(AJV_OPTIONS).compile(schema) };
  } catch (error) {
    return { ok: false, message: `schema is not a valid JSON Schema: ${clip(error instanceof Error ? error.message : String(error), ERRORS_TEXT)}` };
  }
}

/** How a runtime hands in a structured result; null when it has no verified way. */
export function structuredOutputOf(capabilities: Pick<AgentCapabilities, 'structuredOutput'> | null | undefined): 'native' | 'tool' | null {
  const mode = capabilities?.structuredOutput;
  return mode === 'native' || mode === 'tool' ? mode : null;
}

/**
 * The runner's refusal of a schema step on a runtime without a verified structured result; null when it has one.
 * `capableLabels` are the registry's runtimes that do have one, so the text names them without a literal list here.
 */
export function structuredRefusal(runtimeLabel: string, capabilities: Pick<AgentCapabilities, 'structuredOutput'> | null | undefined,
  capableLabels: readonly string[] = []): string | null {
  if (structuredOutputOf(capabilities)) return null;
  const where = capableLabels.length === 0 ? 'on a runtime that supports schema steps'
    : `on ${capableLabels.length === 1 ? capableLabels[0] : `${capableLabels.slice(0, -1).join(', ')} or ${capableLabels[capableLabels.length - 1]}`}`;
  return `${runtimeLabel} has no verified way to hand back a result that matches a schema: give this step a role ${where}, or leave its schema out`;
}

/** The lines a step's prompt (a thread's turn) or bootstrap (an Agent Run's) adds for its result. */
export function resultInstructions(schema: Record<string, unknown>, mode: 'native' | 'tool'): string {
  const json = JSON.stringify(schema, null, 2);
  return mode === 'tool'
    ? `When you have the result, call ${SUBMIT_RESULT_TOOL} once with {"value": <the result>}, where the result is a JSON object matching this JSON Schema:\n\`\`\`json\n${json}\n\`\`\`\n`
      + `Michi checks it: when it says the value does not match, fix it and call ${SUBMIT_RESULT_TOOL} again with the whole value.`
    : `Your final answer is the result: a JSON object matching this JSON Schema, and nothing else:\n\`\`\`json\n${json}\n\`\`\``;
}

export type SubmitAnswer = { accepted: true } | { accepted: false; text: string };

/**
 * One step's result while it is asked for: the values handed in, what was
 * wrong with them, and how many tries are left. Not durable: a step taken
 * up again after a restart starts a fresh one (its Run's new Attempt, or a
 * new turn in its thread).
 */
export class StructuredStepResult {
  private accepted = false;
  private result: unknown = undefined;
  private misses = 0;
  private lastProblem: string | null = null;

  constructor(readonly schema: Record<string, unknown>, private readonly validate: ValidateFunction,
    private readonly mode: 'native' | 'tool') {}

  get done(): boolean {
    return this.accepted;
  }

  get value(): unknown {
    return this.result;
  }

  /** No try is left: the step failed. */
  get exhausted(): boolean {
    return !this.accepted && this.misses > STRUCTURED_RESULT_RETRIES;
  }

  private check(value: unknown): string | null {
    if (!record(value)) return 'The result must be a JSON object';
    if (this.validate(value)) return null;
    return `It does not match the schema: ${clip(metaAjv.errorsText(this.validate.errors, { dataVar: 'value' }), ERRORS_TEXT)}`;
  }

  private take(value: unknown): void {
    this.accepted = true;
    this.result = value;
    this.lastProblem = null;
  }

  /** submit_result: the value, or what to fix (each miss uses up a try). An accepted result stands. */
  submit(value: unknown): SubmitAnswer {
    if (this.accepted) return { accepted: true };
    if (this.exhausted) return { accepted: false, text: 'This step has no tries left: it failed. End your turn.' };
    const problem = this.check(value);
    if (!problem) {
      this.take(value);
      return { accepted: true };
    }
    this.lastProblem = problem;
    this.misses += 1;
    if (this.exhausted) return { accepted: false, text: `${problem}. That was the last try: this step failed. End your turn.` };
    return { accepted: false, text: `${problem}. Fix it and call ${SUBMIT_RESULT_TOOL} again with the whole value.` };
  }

  /** A native turn's value (turn_end.structuredOutput): kept when it matches; nextTurn counts the miss. */
  offer(value: unknown): void {
    if (this.accepted) return;
    const problem = value === null || value === undefined ? 'The answer was no JSON object' : this.check(value);
    if (problem) this.lastProblem = problem;
    else this.take(value);
  }

  /**
   * After a turn of the step ended: the text of the next turn that asks
   * again, or null once the result is in or no try is left.
   */
  nextTurn(): string | null {
    if (this.accepted || this.exhausted) return null;
    this.misses += 1;
    if (this.exhausted) return null;
    const problem = this.lastProblem ?? (this.mode === 'tool' ? `You did not call ${SUBMIT_RESULT_TOOL}` : 'The answer was no JSON object');
    this.lastProblem = null;
    return this.mode === 'tool'
      ? `${problem}. Call ${SUBMIT_RESULT_TOOL} now with {"value": <the result>}, the JSON object this schema asks for:\n\`\`\`json\n${JSON.stringify(this.schema)}\n\`\`\``
      : `${problem}. Answer again with only the JSON object this schema asks for:\n\`\`\`json\n${JSON.stringify(this.schema)}\n\`\`\``;
  }

  /** Why the step failed, once it is exhausted. */
  failure(): string {
    return `The step did not hand back a result matching its schema after ${STRUCTURED_RESULT_RETRIES} retries`
      + (this.lastProblem ? `: ${this.lastProblem}` : '');
  }
}

export function openStepResult(schema: Record<string, unknown>, validate: ValidateFunction, mode: 'native' | 'tool'): StructuredStepResult {
  return new StructuredStepResult(schema, validate, mode);
}

/**
 * The steps that take submit_result now, by key: an Agent Run Attempt's id
 * (its session owner's key) or a branch thread's node id. A key holds one
 * step at a time; close() with the step that opened it.
 */
export class StepResultSlots {
  private readonly slots = new Map<string, StructuredStepResult>();

  open(key: string, step: StructuredStepResult): void {
    this.slots.set(key, step);
  }

  get(key: string): StructuredStepResult | undefined {
    return this.slots.get(key);
  }

  close(key: string, step: StructuredStepResult): void {
    if (this.slots.get(key) === step) this.slots.delete(key);
  }
}

/** Agent Run Attempts of schema steps whose runtime hands in by tool (runtimeRunExecutor). */
export const runResultSlots = new StepResultSlots();
/** Branch threads of script workflows whose running say() asks for a result (executors/threadExecutor.ts). */
export const threadResultSlots = new StepResultSlots();

/** The step a session owner holds now: an Agent Run Attempt's by its key, a branch thread's by its node id. Looked up per call: slots open and close per Attempt and per say(). */
export function workflowStepFor(target: { attemptKey: string } | { nodeId: string | null }): StructuredStepResult | undefined {
  return 'attemptKey' in target ? runResultSlots.get(target.attemptKey) : threadResultSlots.get(target.nodeId ?? '');
}

/** submit_result's answer for the step a session holds now; `step` undefined: none asks for one. */
export function submitResultText(step: StructuredStepResult | undefined, args: unknown): { text: string; isError: boolean } {
  if (!step) return { text: 'No workflow step here is asking for a result now.', isError: true };
  const answer = step.submit(record(args)?.value);
  return answer.accepted ? { text: 'Result accepted. End your turn.', isError: false } : { text: answer.text, isError: true };
}
