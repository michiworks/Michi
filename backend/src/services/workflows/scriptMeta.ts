/**
 * A workflow script's checks before it runs (shared/src/workflowScript.ts):
 * the size and characters, `export const meta = {...}` read as a plain
 * literal without running anything, meta's fields and roles (resolveRole),
 * the runtimes its roles name, the primitives the body calls against
 * `meta.uses`, and a QuickJS compile of the body. Every problem names its
 * field (`meta.agents.codexRev.runtime`) or line (`script:12`) and says how
 * to fix it, so propose_workflow hands the agent all of them at once.
 *
 * The body is the script with `export` taken off meta: it still reads
 * `meta`, and runs inside `async (args) => { … }` (runner/worker.ts), where
 * a top-level `return` and `await` are allowed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EvalFlags, QuickJS } from 'quickjs-wasi';
import {
  WORKFLOW_SCRIPT_CARDS,
  WORKFLOW_SCRIPT_MAX_BYTES,
  WORKFLOW_SCRIPT_NAME,
  WORKFLOW_SCRIPT_USES,
  type DelegationPolicyV1,
  type WorkflowRoleExecutor,
  type WorkflowRoleAccess,
  type WorkflowScriptCard,
  type WorkflowScriptMetaV1,
  type WorkflowScriptPhaseV1,
  type WorkflowScriptProblem,
  type WorkflowScriptUse,
  type WorkflowTemplateShapeV1,
} from 'michi-shared';
import { resolveRole, type ResolvedRole } from './roles';

export const WORKFLOW_META_LIMITS = {
  description: 400,
  whenToUse: 400,
  argName: 40,
  argText: 400,
  args: 20,
  roles: 20,
  roleName: 32,
  phases: 20,
  phaseTitle: 60,
  phaseDetail: 400,
  /** tokens below this is a typo, not a budget. */
  minTokens: 1_000,
} as const;

/** Lines the runner adds before the body (`(async (args) => {`): compile errors are reported on the script's own lines. */
export const BODY_LINE_OFFSET = 1;

/** Whether a runtime can run a role on this executor here; a sentence why not, or null when it can. */
export type RuntimeCheck = (runtimeId: string, executor: WorkflowRoleExecutor, access: WorkflowRoleAccess) => string | null;

export interface CompileScriptOptions {
  /** The chat's effective delegation policy: taskClass and profile roles resolve under it. */
  policy: DelegationPolicyV1 | null;
  runtimeCheck: RuntimeCheck;
  /** Roles whose runtime the run replaces (run_workflow's `agents`): the template's own need not run here. */
  runtimeReplaced?: ReadonlySet<string>;
  /** False when the chat's workspace is not a Git repository: roles that write work in the checkout. */
  workspaceIsGit?: boolean;
}

export interface CompiledScript {
  meta: WorkflowScriptMetaV1;
  /** The script with `export` taken off meta, as the runner runs it. */
  body: string;
  roles: Record<string, ResolvedRole>;
}

export type CompileScriptResult = { ok: true; script: CompiledScript } | { ok: false; problems: WorkflowScriptProblem[] };

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const META_EXPORT = /^export\s+const\s+meta\s*=\s*/gm;
const ROLE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const ARG_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const META_KEYS: ReadonlySet<string> = new Set(['name', 'description', 'whenToUse', 'args', 'agents', 'uses', 'limits', 'phases', 'card']);
const PHASE_KEYS: ReadonlySet<string> = new Set(['title', 'detail', 'agents']);
const ARG_KEYS: ReadonlySet<string> = new Set(['about', 'default']);
const LIMIT_KEYS = ['tokens', 'wallMin', 'agents'] as const;
/** The primitives meta.uses must name before the body may call them. */
const DECLARED_CALLS: Readonly<Record<WorkflowScriptUse, RegExp>> = {
  loop: /\bloop\s*\(/,
  gate: /\bgate\s*\(/,
  waitFor: /\bwaitFor\s*\(/,
};

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

// ---- meta as a plain literal -------------------------------------------------

class LiteralError extends Error {
  constructor(message: string, readonly index: number) { super(message); }
}

/**
 * Reads a JavaScript object literal made only of strings, numbers, booleans,
 * null, arrays and objects with plain keys (comments and trailing commas
 * allowed): what `meta` may be. Anything else (a call, a variable, a spread,
 * a computed key, a template with `${}`) is not a plain literal.
 */
class LiteralReader {
  i: number;
  constructor(private readonly src: string, start: number) { this.i = start; }

  private fail(message: string): never {
    throw new LiteralError(message, this.i);
  }

  skip(): void {
    for (;;) {
      const c = this.src[this.i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { this.i++; continue; }
      if (c === '/' && this.src[this.i + 1] === '/') {
        while (this.i < this.src.length && this.src[this.i] !== '\n') this.i++;
        continue;
      }
      if (c === '/' && this.src[this.i + 1] === '*') {
        const end = this.src.indexOf('*/', this.i + 2);
        if (end < 0) this.fail('a comment is not closed');
        this.i = end + 2;
        continue;
      }
      return;
    }
  }

  value(depth = 0): unknown {
    if (depth > 12) this.fail('meta is nested too deep');
    this.skip();
    const c = this.src[this.i];
    if (c === '{') return this.object(depth);
    if (c === '[') return this.array(depth);
    if (c === '"' || c === "'") return this.string(c);
    if (c === '`') return this.template();
    if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return this.number();
    const word = /^[A-Za-z_$][\w$]*/.exec(this.src.slice(this.i, this.i + 64))?.[0];
    if (word === 'true' || word === 'false' || word === 'null') {
      this.i += word.length;
      return word === 'true' ? true : word === 'false' ? false : null;
    }
    this.fail(word ? `"${word}" is not a plain value` : 'expected a plain value');
  }

  private object(depth: number): Record<string, unknown> {
    this.i++;
    const out: Record<string, unknown> = {};
    for (;;) {
      this.skip();
      if (this.src[this.i] === '}') { this.i++; return out; }
      const key = this.key();
      this.skip();
      if (this.src[this.i] !== ':') this.fail(`"${key}" needs a value after ":" (no shorthand or methods)`);
      this.i++;
      if (Object.prototype.hasOwnProperty.call(out, key)) this.fail(`"${key}" appears twice`);
      Object.defineProperty(out, key, { value: this.value(depth + 1), enumerable: true, writable: true, configurable: true });
      this.skip();
      if (this.src[this.i] === ',') { this.i++; continue; }
      if (this.src[this.i] === '}') { this.i++; return out; }
      this.fail('expected "," or "}"');
    }
  }

  private key(): string {
    const c = this.src[this.i];
    if (c === '"' || c === "'") return this.string(c);
    if (c === '[') this.fail('computed keys are not plain');
    if (c === '.') this.fail('spreads are not plain');
    const word = /^[A-Za-z_$][\w$]*/.exec(this.src.slice(this.i, this.i + 200))?.[0]
      ?? /^\d+/.exec(this.src.slice(this.i, this.i + 20))?.[0];
    if (!word) this.fail('expected a key');
    this.i += word.length;
    return word;
  }

  private array(depth: number): unknown[] {
    this.i++;
    const out: unknown[] = [];
    for (;;) {
      this.skip();
      if (this.src[this.i] === ']') { this.i++; return out; }
      if (this.src[this.i] === '.') this.fail('spreads are not plain');
      out.push(this.value(depth + 1));
      this.skip();
      if (this.src[this.i] === ',') { this.i++; continue; }
      if (this.src[this.i] === ']') { this.i++; return out; }
      this.fail('expected "," or "]"');
    }
  }

  private string(quote: string): string {
    let out = '';
    this.i++;
    for (;;) {
      const c = this.src[this.i];
      if (c === undefined || c === '\n') this.fail('a string is not closed');
      this.i++;
      if (c === quote) return out;
      if (c !== '\\') { out += c; continue; }
      out += this.escape();
    }
  }

  private escape(): string {
    const c = this.src[this.i++];
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', '\\': '\\', "'": "'", '"': '"', '`': '`', '\n': '' };
    if (c in simple) return simple[c];
    if (c === 'u') {
      const braced = /^\{([0-9a-fA-F]{1,6})\}/.exec(this.src.slice(this.i, this.i + 8));
      const hex = braced ? braced[1] : this.src.slice(this.i, this.i + 4);
      if (!/^[0-9a-fA-F]+$/.test(hex) || (!braced && hex.length !== 4)) this.fail('a \\u escape is malformed');
      this.i += braced ? braced[0].length : 4;
      return String.fromCodePoint(parseInt(hex, 16));
    }
    if (c === 'x') {
      const hex = this.src.slice(this.i, this.i + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.fail('a \\x escape is malformed');
      this.i += 2;
      return String.fromCharCode(parseInt(hex, 16));
    }
    return c;
  }

  private template(): string {
    let out = '';
    this.i++;
    for (;;) {
      const c = this.src[this.i];
      if (c === undefined) this.fail('a template string is not closed');
      this.i++;
      if (c === '`') return out;
      if (c === '$' && this.src[this.i] === '{') this.fail('${…} in a template is not plain');
      if (c !== '\\') { out += c; continue; }
      out += this.escape();
    }
  }

  private number(): number {
    const match = /^[+-]?(?:0[xX][0-9a-fA-F_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)/.exec(this.src.slice(this.i, this.i + 64));
    if (!match) this.fail('expected a number');
    this.i += match[0].length;
    const value = Number(match[0].replace(/_/g, ''));
    if (!Number.isFinite(value)) this.fail(`"${match[0]}" is not a number`);
    return value;
  }
}

/** The source with string, template and comment contents blanked (same length), for the uses scan. */
function codeOnly(src: string): string {
  let out = '';
  let i = 0;
  let last = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    const regexStart = c === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last));
    if (c === '"' || c === "'" || c === '`' || regexStart) {
      const quote = c;
      out += ' ';
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { out += ' '; i++; }
        if (quote !== '`' && src[i] === '\n') break;
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += ' ';
      i++;
      last = 'a';
      continue;
    }
    out += c;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

// ---- fields --------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

class Problems {
  readonly list: WorkflowScriptProblem[] = [];
  add(path: string, message: string, fix: string): void {
    if (this.list.length < 50) this.list.push({ path, message, fix });
  }

  text(raw: Record<string, unknown>, key: string, path: string, max: number, required: boolean): string | undefined {
    const value = raw[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      this.add(path, `${path} must be text of 1-${max} characters`, required ? `Write ${path}` : `Write ${path}, or leave it out`);
      return undefined;
    }
    return value.trim();
  }

  unknown(raw: Record<string, unknown>, known: ReadonlySet<string>, path: string): void {
    for (const key of Object.keys(raw)) {
      if (!known.has(key)) this.add(`${path}.${key}`, `${path} has an unknown field "${key}"`, `Remove it; ${path} takes ${[...known].join(', ')}`);
    }
  }
}

function readArgs(raw: unknown, problems: Problems): WorkflowScriptMetaV1['args'] {
  if (raw === undefined) return undefined;
  const args = record(raw);
  if (!args) {
    problems.add('meta.args', 'meta.args must be an object of argument name → what to pass', 'Write it as {"task": "what to do"}, or leave it out');
    return undefined;
  }
  const out: NonNullable<WorkflowScriptMetaV1['args']> = {};
  const names = Object.keys(args);
  if (names.length > WORKFLOW_META_LIMITS.args) problems.add('meta.args', `meta.args has more than ${WORKFLOW_META_LIMITS.args} arguments`, 'Keep the ones the user passes');
  for (const name of names.slice(0, WORKFLOW_META_LIMITS.args)) {
    const path = `meta.args.${name}`;
    if (!ARG_NAME.test(name)) problems.add(path, `"${name}" is not an argument name`, 'Use letters, digits and "_", starting with a letter');
    const withDefault = record(args[name]);
    if (!withDefault) {
      const text = problems.text(args, name, path, WORKFLOW_META_LIMITS.argText, true);
      if (text !== undefined) out[name] = text;
      continue;
    }
    problems.unknown(withDefault, ARG_KEYS, path);
    const about = problems.text(withDefault, 'about', `${path}.about`, WORKFLOW_META_LIMITS.argText, true);
    const value = withDefault.default;
    const scalar = typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
      || (typeof value === 'string' && value.length <= WORKFLOW_META_LIMITS.argText);
    if (!scalar) problems.add(`${path}.default`, `${path}.default must be text, a number or true/false`, 'Write the value a run without this argument gets');
    if (about !== undefined && scalar) out[name] = { about, default: value as string | number | boolean };
  }
  return out;
}

function readUses(raw: unknown, problems: Problems): WorkflowScriptUse[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((use) => !WORKFLOW_SCRIPT_USES.includes(use as WorkflowScriptUse))) {
    problems.add('meta.uses', `meta.uses must list some of ${WORKFLOW_SCRIPT_USES.join(', ')}`, `Name only ${WORKFLOW_SCRIPT_USES.join(', ')}, each once`);
    return undefined;
  }
  return [...new Set(raw as WorkflowScriptUse[])];
}

function readLimits(raw: unknown, problems: Problems): WorkflowScriptMetaV1['limits'] {
  if (raw === undefined) return undefined;
  const limits = record(raw);
  if (!limits) {
    problems.add('meta.limits', 'meta.limits must be an object', 'Write it as {"tokens": 3000000, "wallMin": 120, "agents": 20}, or leave it out');
    return undefined;
  }
  problems.unknown(limits, new Set(LIMIT_KEYS), 'meta.limits');
  const out: NonNullable<WorkflowScriptMetaV1['limits']> = {};
  for (const key of LIMIT_KEYS) {
    const value = limits[key];
    if (value === undefined) continue;
    const min = key === 'tokens' ? WORKFLOW_META_LIMITS.minTokens : 1;
    if (!Number.isSafeInteger(value) || (value as number) < min) {
      problems.add(`meta.limits.${key}`, `meta.limits.${key} must be a whole number of at least ${min}`, `Write a number such as ${key === 'tokens' ? 3_000_000 : key === 'wallMin' ? 120 : 20}, or leave it out`);
      continue;
    }
    out[key] = value as number;
  }
  return out;
}

function readCard(raw: unknown, problems: Problems): WorkflowScriptCard | undefined {
  if (raw === undefined) return undefined;
  if (WORKFLOW_SCRIPT_CARDS.includes(raw as WorkflowScriptCard)) return raw as WorkflowScriptCard;
  problems.add('meta.card', `meta.card must be ${WORKFLOW_SCRIPT_CARDS.join(' or ')}`, 'Leave card out: the generic plan and run cards show any workflow');
  return undefined;
}

function readPhases(raw: unknown, roles: ReadonlySet<string>, problems: Problems): WorkflowScriptPhaseV1[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > WORKFLOW_META_LIMITS.phases) {
    problems.add('meta.phases', `meta.phases must list 1-${WORKFLOW_META_LIMITS.phases} steps`, 'Write each step the plan card shows as {"title": "Review", "detail": "review it", "agents": ["codexRev"]}');
    return [];
  }
  const titles = new Set<string>();
  return raw.flatMap((item, index): WorkflowScriptPhaseV1[] => {
    const path = `meta.phases[${index}]`;
    const phase = record(item);
    if (!phase) {
      problems.add(path, `${path} must be an object`, 'Write it as {"title": "Review", "detail": "review it"}');
      return [];
    }
    problems.unknown(phase, PHASE_KEYS, path);
    const title = problems.text(phase, 'title', `${path}.title`, WORKFLOW_META_LIMITS.phaseTitle, true);
    if (title && titles.has(title)) problems.add(`${path}.title`, `Another step is also titled "${title}"`, 'Give each step its own title: phase(title) picks it');
    if (title) titles.add(title);
    const detail = problems.text(phase, 'detail', `${path}.detail`, WORKFLOW_META_LIMITS.phaseDetail, false);
    let agents: string[] | undefined;
    if (phase.agents !== undefined) {
      if (!Array.isArray(phase.agents) || phase.agents.some((name) => typeof name !== 'string')) {
        problems.add(`${path}.agents`, `${path}.agents must list role names`, 'Name roles of meta.agents, or leave agents out');
      } else {
        agents = [...new Set(phase.agents as string[])];
        for (const name of agents) {
          if (!roles.has(name)) problems.add(`${path}.agents`, `"${name}" is not a role in meta.agents`, `Use one of: ${[...roles].join(', ') || '(no roles yet: add it to meta.agents)'}`);
        }
      }
    }
    return title ? [{ title, ...(detail ? { detail } : {}), ...(agents ? { agents } : {}) }] : [];
  });
}

function readRoles(raw: unknown, options: CompileScriptOptions, problems: Problems): {
  specs: WorkflowScriptMetaV1['agents'];
  roles: Record<string, ResolvedRole>;
} {
  const agents = record(raw);
  if (!agents) {
    problems.add('meta.agents', 'meta.agents must be an object of role name → role', 'Write it as {"reviewer": {"runtime": "codex", "access": "read-only"}}; {} when every step uses the chat\'s own model');
    return { specs: {}, roles: {} };
  }
  const names = Object.keys(agents);
  if (names.length > WORKFLOW_META_LIMITS.roles) problems.add('meta.agents', `meta.agents has more than ${WORKFLOW_META_LIMITS.roles} roles`, 'Let steps share roles');
  const specs: WorkflowScriptMetaV1['agents'] = {};
  const roles: Record<string, ResolvedRole> = {};
  for (const name of names.slice(0, WORKFLOW_META_LIMITS.roles)) {
    const path = `meta.agents.${name}`;
    if (!ROLE_NAME.test(name)) {
      problems.add(path, `"${name}" is not a role name`, `Use letters, digits, "_" and "-", starting with a letter, at most ${WORKFLOW_META_LIMITS.roleName} characters`);
      continue;
    }
    const resolved = resolveRole(options.policy, agents[name], path, { workspaceIsGit: options.workspaceIsGit });
    if (!resolved.ok) {
      for (const problem of resolved.problems) problems.add(problem.path, problem.message, problem.fix);
      continue;
    }
    const why = options.runtimeReplaced?.has(name) ? null : options.runtimeCheck(resolved.role.profile.runtimeId, resolved.role.executor, resolved.role.access);
    if (why) {
      problems.add(record(agents[name])?.runtime !== undefined ? `${path}.runtime` : path, why,
        'Pick a runtime list_ready_models shows, or another executor; a role never falls back to another runtime');
      continue;
    }
    specs[name] = agents[name] as WorkflowScriptMetaV1['agents'][string];
    roles[name] = resolved.role;
  }
  return { specs, roles };
}

/** meta read from the literal, every field checked; problems for each that is wrong. */
export function validateMeta(raw: unknown, options: CompileScriptOptions): { meta: WorkflowScriptMetaV1; roles: Record<string, ResolvedRole>; problems: WorkflowScriptProblem[] } {
  const problems = new Problems();
  const meta = record(raw) ?? {};
  problems.unknown(meta, META_KEYS, 'meta');
  const name = typeof meta.name === 'string' && WORKFLOW_SCRIPT_NAME.test(meta.name) ? meta.name : undefined;
  if (!name) problems.add('meta.name', 'meta.name must be lowercase letters, digits and "-", starting with a letter, 2-32 characters', 'Name it as /name runs it, such as "review-loop"');
  const description = problems.text(meta, 'description', 'meta.description', WORKFLOW_META_LIMITS.description, true);
  const whenToUse = problems.text(meta, 'whenToUse', 'meta.whenToUse', WORKFLOW_META_LIMITS.whenToUse, false);
  const args = readArgs(meta.args, problems);
  const { specs, roles } = readRoles(meta.agents, options, problems);
  const uses = readUses(meta.uses, problems);
  const limits = readLimits(meta.limits, problems);
  const phases = readPhases(meta.phases, new Set(Object.keys(record(meta.agents) ?? {})), problems);
  const card = readCard(meta.card, problems);
  const out: WorkflowScriptMetaV1 = {
    name: name ?? '',
    description: description ?? '',
    ...(whenToUse ? { whenToUse } : {}),
    ...(args ? { args } : {}),
    agents: specs,
    ...(uses ? { uses } : {}),
    ...(limits && Object.keys(limits).length ? { limits } : {}),
    phases,
    ...(card ? { card } : {}),
  };
  return { meta: out, roles, problems: problems.list };
}

// ---- compile ---------------------------------------------------------------------

let wasm: Buffer | undefined;

/** quickjs.wasm beside the bundle (dist/), else the package's. */
export function quickjsWasmPath(): string {
  const bundled = join(__dirname, 'quickjs.wasm');
  return existsSync(bundled) ? bundled : require.resolve('quickjs-wasi/quickjs.wasm');
}

/** A syntax error of the body, on the script's own line; null when it compiles. */
async function compileProblem(body: string): Promise<WorkflowScriptProblem | null> {
  wasm ??= readFileSync(quickjsWasmPath());
  const deadline = performance.now() + 2_000;
  const vm = await QuickJS.create({ wasm, memoryLimit: 32 * 1024 * 1024, maxStackSize: 256 * 1024, interruptHandler: () => performance.now() > deadline });
  try {
    // Compile only: evalCode reports the line of a syntax error (compile() does not), and runs nothing.
    vm.evalCode(`(async (args) => {\n${body}\n})`, '<workflow>', EvalFlags.COMPILE_ONLY).dispose();
    return null;
  } catch (error) {
    const text = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    const line = Number(/<workflow>:(\d+)/.exec(text)?.[1]);
    const message = (error instanceof Error ? error.message : String(error)).split('\n')[0];
    return {
      path: Number.isFinite(line) && line > BODY_LINE_OFFSET ? `script:${line - BODY_LINE_OFFSET}` : 'script',
      message: `The script does not compile: ${message}`,
      fix: 'Fix the syntax; the script is plain JavaScript (no import or other export), its body runs inside an async function',
    };
  } finally {
    vm.dispose();
  }
}

/**
 * The script's `export const meta = {...}` literal, read without compiling
 * the script or resolving its roles (a role's taskClass or profile needs the
 * chat's policy); null when meta is not one plain literal.
 */
function readMetaLiteral(source: string): Record<string, unknown> | null {
  const exports = [...source.matchAll(META_EXPORT)];
  if (exports.length !== 1) return null;
  const at = exports[0];
  const reader = new LiteralReader(source, at.index + at[0].length);
  try {
    if (source[reader.i] !== '{') return null;
    return record(reader.value());
  } catch (error) {
    if (error instanceof LiteralError) return null;
    throw error;
  }
}

/** meta.args as the literal has them; null when meta is not a plain literal or its args are not valid. */
export function readMetaArgs(source: string): WorkflowScriptMetaV1['args'] | null {
  const meta = readMetaLiteral(source);
  if (!meta) return null;
  const problems = new Problems();
  const args = readArgs(meta.args, problems);
  return problems.list.length > 0 ? null : args ?? {};
}

/**
 * What Settings › Skills draws (WorkflowTemplateShapeV1): meta's steps
 * with the roles each names, each role's written runtime and write access,
 * meta.uses and limits, and the argument names; null when meta is not a
 * plain literal. The body is never run.
 */
export function readMetaShape(source: string): WorkflowTemplateShapeV1 | null {
  const meta = readMetaLiteral(source);
  if (!meta) return null;
  const shape: WorkflowTemplateShapeV1 = {
    phases: [], roles: {}, uses: [], args: Object.keys(record(meta.args) ?? {}),
  };
  for (const entry of Array.isArray(meta.phases) ? meta.phases : []) {
    const phase = record(entry);
    if (typeof phase?.title !== 'string') continue;
    shape.phases.push({
      title: phase.title,
      ...(typeof phase.detail === 'string' ? { detail: phase.detail } : {}),
      agents: Array.isArray(phase.agents) ? phase.agents.filter((name) => typeof name === 'string') : [],
    });
  }
  shape.roles = Object.fromEntries(Object.entries(record(meta.agents) ?? {}).map(([name, entry]) => {
    const role = record(entry);
    return [name, {
      ...(typeof role?.runtime === 'string' ? { runtime: role.runtime } : {}),
      ...(role?.access === 'write' ? { writes: true } : {}),
    }];
  }));
  if (Array.isArray(meta.uses)) {
    shape.uses = meta.uses.filter((use): use is WorkflowScriptUse => WORKFLOW_SCRIPT_USES.includes(use));
  }
  const limits = record(meta.limits);
  for (const key of LIMIT_KEYS) {
    const value = limits?.[key];
    if (typeof value === 'number') (shape.limits ??= {})[key] = value;
  }
  return shape;
}

const WORKFLOW_IDENTIFIER = /(?<![\w$])workflow(?![\w$])/g;

/** Whether the body, comments and strings aside, calls agent(). */
export function callsAgent(body: string): boolean {
  return /\bagent\s*\(/.test(codeOnly(body));
}

/** An explicit call also needs Agent Runs when it uses the implicit caller role. */
export function usesAgentSteps(body: string, roles: Record<string, ResolvedRole>): boolean {
  return Object.entries(roles).some(([name, role]) => name !== '' && role.executor === 'run')
    || callsAgent(body);
}

/**
 * The templates a script runs with workflow(), read from its source
 * without running it: each call whose first argument is a plain string
 * literal names one. `dynamic` when the script uses workflow any other way
 * (a computed name, passed as a value, a property of another object), so
 * which template runs is known only when it runs.
 */
export function workflowCalls(source: string): { names: string[]; dynamic: boolean } {
  const code = codeOnly(source);
  const names = new Set<string>();
  let dynamic = false;
  for (const match of code.matchAll(WORKFLOW_IDENTIFIER)) {
    const before = code.slice(0, match.index).trimEnd();
    let i = match.index + match[0].length;
    while (/\s/.test(code[i] ?? '')) i++;
    if (before.endsWith('.') || code[i] !== '(') { dynamic = true; continue; }
    i++;
    while (/\s/.test(source[i] ?? '')) i++;
    const quote = source[i];
    if (quote !== '"' && quote !== "'" && quote !== '`') { dynamic = true; continue; }
    const end = source.indexOf(quote, i + 1);
    const name = end < 0 ? '' : source.slice(i + 1, end);
    let after = end + 1;
    while (/\s/.test(source[after] ?? '')) after++;
    if (!name || /[\\\n]/.test(name) || (quote === '`' && name.includes('${')) || (source[after] !== ',' && source[after] !== ')')) {
      dynamic = true;
      continue;
    }
    names.add(name);
  }
  return { names: [...names], dynamic };
}

/**
 * Every check propose_workflow and the start of a run make, in one pass:
 * an ok result has meta, the body the runner runs and each role resolved.
 */
export async function compileScript(source: unknown, options: CompileScriptOptions): Promise<CompileScriptResult> {
  if (typeof source !== 'string' || !source.trim()) {
    return { ok: false, problems: [{ path: 'script', message: 'script must be the workflow\'s JavaScript', fix: 'Pass the whole script, starting with export const meta = {...}' }] };
  }
  const bytes = Buffer.byteLength(source, 'utf8');
  if (bytes > WORKFLOW_SCRIPT_MAX_BYTES) {
    return { ok: false, problems: [{ path: 'script', message: `The script is ${bytes} bytes, over ${WORKFLOW_SCRIPT_MAX_BYTES}`, fix: 'Shorten it: the script only arranges steps; long instructions belong in the steps\' prompts' }] };
  }
  const control = CONTROL.exec(source);
  if (control) {
    return { ok: false, problems: [{ path: `script:${lineOf(source, control.index)}`, message: 'The script contains a control character', fix: 'Remove it; use \\n or \\t escapes in strings' }] };
  }
  const exports = [...source.matchAll(META_EXPORT)];
  if (exports.length !== 1) {
    return { ok: false, problems: [{ path: 'meta', message: exports.length ? 'The script exports meta more than once' : 'The script has no `export const meta = {...}` at the start of a line',
      fix: 'Start the script with export const meta = { name, description, agents, phases, ... }' }] };
  }
  const at = exports[0];
  const reader = new LiteralReader(source, at.index + at[0].length);
  let raw: unknown;
  try {
    if (source[reader.i] !== '{') throw new LiteralError('meta must be an object literal', reader.i);
    raw = reader.value();
  } catch (error) {
    if (!(error instanceof LiteralError)) throw error;
    return { ok: false, problems: [{ path: `script:${lineOf(source, error.index)}`, message: `meta is not a plain literal: ${error.message}`,
      fix: 'Write meta with only strings, numbers, true/false/null, arrays and objects; no calls, variables, spreads or computed keys' }] };
  }
  const body = `${source.slice(0, at.index)}const meta = ${source.slice(at.index + at[0].length)}`;
  const checked = validateMeta(raw, options);
  const problems = [...checked.problems];
  const code = codeOnly(source.slice(reader.i));
  const uses = new Set(checked.meta.uses ?? []);
  for (const use of WORKFLOW_SCRIPT_USES) {
    const call = DECLARED_CALLS[use].exec(code);
    if (call && !uses.has(use)) {
      problems.push({ path: `script:${lineOf(source, reader.i + call.index)}`, message: `The script calls ${use}() but meta.uses does not name it`, fix: `Add "${use}" to meta.uses` });
    }
  }
  const compile = await compileProblem(body);
  if (compile) problems.push(compile);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, script: { meta: checked.meta, body, roles: checked.roles } };
}
