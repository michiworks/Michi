/**
 * The workflow template library (shared/src/workflowScript.ts): `.js` files
 * in three sources, highest priority first, the first winning on a name clash:
 *  - repo: `<workspace folder>/.michi/workflows/<name>.js` (cloud mode: the
 *    owner's sandbox of the workspace, never the folder its row names);
 *  - personal: `MICHI_CONFIG_DIR/workflows/<name>.js` (default ~/.michi);
 *  - builtin: the templates compiled into the backend (./builtin).
 *
 * A file is read only when it is a regular file of at most
 * WORKFLOW_SCRIPT_MAX_BYTES whose real path stays inside its source
 * directory, itself inside its root (the workspace folder, the config
 * directory): a symlink that points out of either is not followed, whether
 * it is the file or a directory on the way. Names come from requests and
 * agents, so a name that is not isWorkflowScriptName reads as absent and is
 * never joined into a path. Writes refuse to go through a symlink.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  WORKFLOW_SCRIPT_MAX_BYTES,
  WORKFLOW_SCRIPT_SOURCES,
  isWorkflowScriptName,
  type WorkflowScriptSource,
} from 'michi-shared';
import { isWithinRoot } from '../../agents/tools/pathSandbox';
import { getMichiConfigPaths } from '../configPaths';
import { NotFoundError, verifySandbox } from '../workspaceSandbox';
import { COMPARE_WORKFLOW, compareOnWorkflow, compareScriptForRun } from './builtin/compare';
import { FANOUT_REVIEW_WORKFLOW } from './builtin/fanoutReview';
import { REVIEW_LOOP_WORKFLOW } from './builtin/reviewLoop';
import { TRIAGE_THEN_FIX_WORKFLOW } from './builtin/triageThenFix';

interface BuiltinTemplate {
  script: string;
  /** The script a run with these args runs, without the roles they do not use; null for the whole template. */
  forRun?: (args: Readonly<Record<string, unknown>>) => string | null;
  /** Its roles' runtimes are placeholders for the models a run gives them, not models the template recommends. */
  placeholderRoles?: boolean;
  /** Whether the library has it now; always when absent. */
  available?: () => boolean;
}

const BUILTIN: ReadonlyMap<string, BuiltinTemplate> = new Map([
  ['review-loop', { script: REVIEW_LOOP_WORKFLOW }],
  ['fanout-review', { script: FANOUT_REVIEW_WORKFLOW }],
  ['triage-then-fix', { script: TRIAGE_THEN_FIX_WORKFLOW }],
  // Only while propose_multi_model_plan proposes it: otherwise /compare is the multi-model run, and lists no second one.
  ['compare', { script: COMPARE_WORKFLOW, forRun: compareScriptForRun, placeholderRoles: true, available: compareOnWorkflow }],
]);

function builtinEntry(name: string): BuiltinTemplate | undefined {
  const entry = BUILTIN.get(name);
  return entry && (entry.available?.() ?? true) ? entry : undefined;
}

/** The script a run of built-in `name` with these args runs; null when it runs the template as the library lists it. */
export function builtinScriptForRun(name: string, args: Readonly<Record<string, unknown>>): string | null {
  return builtinEntry(name)?.forRun?.(args) ?? null;
}

/** Whether built-in `name` has placeholder roles: swapping one for a model is not a change of the template's own model. */
export function builtinHasPlaceholderRoles(name: string): boolean {
  return builtinEntry(name)?.placeholderRoles === true;
}

/** A directory holding more templates lists only its first ones by name. */
const MAX_TEMPLATES_PER_SOURCE = 200;

/** Where a library's files sources live; null leaves that source out. */
export interface WorkflowLibraryRoots {
  /** The workspace folder; its `.michi/workflows` is the repo source. */
  workspaceDir: string | null;
  /**
   * The workspace folder's real path as it was verified (cloud mode): the
   * repo source must lie inside it, and workspaceDir is not resolved again,
   * since a fresh realpath would follow a symlink swapped in since.
   */
  workspaceRealDir?: string;
  /** Michi's config directory; its `workflows` is the personal source. */
  configDir: string | null;
}

export interface WorkflowTemplateFile {
  name: string;
  source: WorkflowScriptSource;
  relPath: string;
  sha256: string;
  bytes: number;
  script: string;
  description?: string;
  whenToUse?: string;
  /** The higher source whose template of this name wins. */
  shadowedBy?: WorkflowScriptSource;
}

/**
 * The roots of the library a workspace of `ownerUserId` reads (null: no
 * workspace, so no repo source), with the config directory, which cloud mode
 * leaves out since every owner would share it (as the skill library does).
 * The caller has checked that the workspace is the owner's. On the desktop
 * the repo source is under the workspace's folder (none without one). In
 * cloud mode it is under the owner's sandbox of the workspace, verified on
 * disk (verifySandbox), never under the row's cwd: a client writes that, so
 * it could name another user's sandbox or any server folder. A sandbox that
 * fails the check leaves the repo source out.
 */
export function workflowLibraryRoots(workspace: { id: string; cwd?: string | null } | null, ownerUserId: string,
  env: NodeJS.ProcessEnv = process.env): WorkflowLibraryRoots {
  const configDir = env.MICHI_CLOUD === '1' ? null : getMichiConfigPaths(env).configDir;
  if (!workspace) return { workspaceDir: null, configDir };
  if (env.MICHI_CLOUD !== '1') return { workspaceDir: workspace.cwd || null, configDir };
  try {
    const { realDir } = verifySandbox(ownerUserId, workspace.id);
    return { workspaceDir: realDir, workspaceRealDir: realDir, configDir };
  } catch (error) {
    if (error instanceof NotFoundError) return { workspaceDir: null, configDir };
    throw error;
  }
}

function workflowSha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A file source's root, the root's verified real path if it has one, and its source directory; null when it has none. */
interface SourceLocation {
  root: string;
  realRoot?: string;
  dir: string;
}

function sourceDir(roots: WorkflowLibraryRoots, source: 'repo' | 'personal'): SourceLocation | null {
  if (source === 'repo') {
    if (!roots.workspaceDir) return null;
    return {
      root: roots.workspaceDir,
      ...(roots.workspaceRealDir ? { realRoot: roots.workspaceRealDir } : {}),
      dir: path.join(roots.workspaceDir, '.michi', 'workflows'),
    };
  }
  return roots.configDir ? { root: roots.configDir, dir: path.join(roots.configDir, 'workflows') } : null;
}

function realpathOrNull(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

/** The source directory's real path when it exists inside its root's, else null. */
function realSourceDir(location: SourceLocation): string | null {
  const realRoot = location.realRoot ?? realpathOrNull(location.root);
  const realDir = realRoot ? realpathOrNull(location.dir) : null;
  return realRoot && realDir && isWithinRoot(realDir, realRoot) && realDir !== realRoot ? realDir : null;
}

/** The bytes of `<realDir>/<fileName>` when it is a regular file inside realDir within the size cap, else null. */
function readContained(realDir: string, fileName: string): Buffer | null {
  const real = realpathOrNull(path.join(realDir, fileName));
  if (!real || real === realDir || !isWithinRoot(real, realDir)) return null;
  let fd: number;
  try {
    // The real path names no symlink; O_NOFOLLOW refuses one swapped in since (where the platform has it).
    // O_NONBLOCK keeps a FIFO from blocking the open until a writer comes; the isFile check below then refuses it.
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > WORKFLOW_SCRIPT_MAX_BYTES) return null;
    const buffer = Buffer.alloc(WORKFLOW_SCRIPT_MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > WORKFLOW_SCRIPT_MAX_BYTES) return null;
    }
    return buffer.subarray(0, length);
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function templateOf(source: WorkflowScriptSource, name: string, bytes: Buffer): WorkflowTemplateFile {
  const script = bytes.toString('utf8');
  return { name, source, relPath: `${name}.js`, sha256: workflowSha256(bytes), bytes: bytes.length, script, ...readMetaSummary(script) };
}

function readFileTemplate(roots: WorkflowLibraryRoots, source: 'repo' | 'personal', name: string): WorkflowTemplateFile | null {
  const location = sourceDir(roots, source);
  const realDir = location ? realSourceDir(location) : null;
  const bytes = realDir ? readContained(realDir, `${name}.js`) : null;
  return bytes ? templateOf(source, name, bytes) : null;
}

function builtinTemplate(name: string): WorkflowTemplateFile | null {
  const entry = builtinEntry(name);
  return entry ? templateOf('builtin', name, Buffer.from(entry.script, 'utf8')) : null;
}

/** The names of a file source's templates, by name. */
function fileSourceNames(roots: WorkflowLibraryRoots, source: 'repo' | 'personal'): string[] {
  const location = sourceDir(roots, source);
  const realDir = location ? realSourceDir(location) : null;
  if (!realDir) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(realDir);
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.endsWith('.js') && isWorkflowScriptName(entry.slice(0, -3)))
    .map((entry) => entry.slice(0, -3))
    .sort()
    .slice(0, MAX_TEMPLATES_PER_SOURCE);
}

/** One template, as it is now; null when that source has no readable template of that name. */
export function readWorkflowTemplate(roots: WorkflowLibraryRoots, source: WorkflowScriptSource, name: string): WorkflowTemplateFile | null {
  if (!isWorkflowScriptName(name)) return null;
  const template = source === 'builtin' ? builtinTemplate(name) : readFileTemplate(roots, source, name);
  if (!template) return null;
  const higher = WORKFLOW_SCRIPT_SOURCES.slice(0, WORKFLOW_SCRIPT_SOURCES.indexOf(source))
    .find((candidate) => (candidate === 'builtin' ? builtinTemplate(name) : readFileTemplate(roots, candidate, name)) !== null);
  return higher ? { ...template, shadowedBy: higher } : template;
}

/** Every source's templates, repo first, each source by name; a name a higher source has is marked shadowedBy. */
export function listWorkflowTemplates(roots: WorkflowLibraryRoots): WorkflowTemplateFile[] {
  const templates: WorkflowTemplateFile[] = [];
  const winner = new Map<string, WorkflowScriptSource>();
  for (const source of WORKFLOW_SCRIPT_SOURCES) {
    const names = source === 'builtin' ? [...BUILTIN.keys()].filter((name) => builtinEntry(name)).sort() : fileSourceNames(roots, source);
    for (const name of names) {
      const template = source === 'builtin' ? builtinTemplate(name) : readFileTemplate(roots, source, name);
      if (!template) continue;
      const higher = winner.get(name);
      if (higher) templates.push({ ...template, shadowedBy: higher });
      else {
        winner.set(name, source);
        templates.push(template);
      }
    }
  }
  return templates;
}

export type SaveWorkflowTemplateResult =
  | { ok: true; template: WorkflowTemplateFile }
  | { ok: false; code: 'invalid'; message: string }
  | { ok: false; code: 'no_source'; message: string }
  | { ok: false; code: 'template_changed'; current: WorkflowTemplateFile | null };

/**
 * Writes `<name>.js` into the repo or personal source, creating the source
 * directory inside its root. `expectedSha256` is the file the user saw: null
 * when there was none; anything else than the file there now is refused, so
 * a save never overwrites changes the user has not seen. The file is
 * replaced in one rename, never written through a symlink.
 */
export function saveWorkflowTemplate(roots: WorkflowLibraryRoots, source: 'repo' | 'personal', name: string, script: string,
  expectedSha256: string | null): SaveWorkflowTemplateResult {
  if (!isWorkflowScriptName(name)) return { ok: false, code: 'invalid', message: 'name must be 2-32 lowercase letters, digits and -, starting with a letter' };
  const bytes = Buffer.from(script, 'utf8');
  if (bytes.length === 0) return { ok: false, code: 'invalid', message: 'script is empty' };
  if (bytes.length > WORKFLOW_SCRIPT_MAX_BYTES) return { ok: false, code: 'invalid', message: `script is larger than ${WORKFLOW_SCRIPT_MAX_BYTES} bytes` };
  const location = sourceDir(roots, source);
  if (!location) return { ok: false, code: 'no_source', message: source === 'repo' ? 'This workspace has no folder' : 'This backend keeps no personal templates' };
  const realDir = ensureSourceDir(location);
  if (!realDir) return { ok: false, code: 'no_source', message: `${location.dir} is not a folder inside ${location.root}` };
  const target = path.join(realDir, `${name}.js`);
  let existing: fs.Stats | null = null;
  try {
    existing = fs.lstatSync(target);
  } catch { /* A new template. */ }
  if (existing && !existing.isFile()) return { ok: false, code: 'invalid', message: `${name}.js is not a regular file` };
  const current = existing ? readFileTemplate(roots, source, name) : null;
  if ((current?.sha256 ?? null) !== expectedSha256 || (existing && !current)) return { ok: false, code: 'template_changed', current };
  const temp = path.join(realDir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o644 });
    fs.renameSync(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  const saved = readWorkflowTemplate(roots, source, name);
  if (!saved || saved.sha256 !== workflowSha256(bytes)) return { ok: false, code: 'template_changed', current: saved };
  return { ok: true, template: saved };
}

/** Creates the source directory when its nearest existing ancestor is inside the root; its real path, or null. */
function ensureSourceDir(location: SourceLocation): string | null {
  const realRoot = location.realRoot ?? realpathOrNull(location.root);
  if (!realRoot) return null;
  let probe = location.dir;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return null;
    probe = parent;
  }
  const realProbe = realpathOrNull(probe);
  if (!realProbe || !isWithinRoot(realProbe, realRoot)) return null;
  try {
    fs.mkdirSync(location.dir, { recursive: true });
  } catch {
    return null;
  }
  return realSourceDir(location);
}

/**
 * `description` and `whenToUse` of a script's `export const meta` literal,
 * when they are plain strings at its top level; read without running the
 * script, for the library list. Anything else in meta is scriptMeta's.
 */
function readMetaSummary(script: string): { description?: string; whenToUse?: string } {
  const start = /\bexport\s+const\s+meta\s*=\s*\{/.exec(script);
  if (!start) return {};
  const summary: { description?: string; whenToUse?: string } = {};
  let depth = 1;
  let expect: 'key' | 'colon' | 'value' | 'rest' = 'key';
  let key = '';
  let i = start.index + start[0].length;
  while (i < script.length && depth > 0) {
    const ch = script[i]!;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '/' && script[i + 1] === '/') { const end = script.indexOf('\n', i); i = end < 0 ? script.length : end; continue; }
    if (ch === '/' && script[i + 1] === '*') { const end = script.indexOf('*/', i + 2); i = end < 0 ? script.length : end + 2; continue; }
    if (ch === '"' || ch === '\'' || ch === '`') {
      const literal = readStringLiteral(script, i);
      if (!literal) return summary;
      i = literal.end;
      if (depth !== 1) continue;
      if (expect === 'key') { key = literal.value ?? ''; expect = 'colon'; }
      else if (expect === 'value') {
        if (literal.value !== undefined && (key === 'description' || key === 'whenToUse')) summary[key] = literal.value;
        expect = 'rest';
      }
      continue;
    }
    if ('{[('.includes(ch)) { depth += 1; if (depth === 2 && expect === 'value') expect = 'rest'; i += 1; continue; }
    if ('}])'.includes(ch)) { depth -= 1; i += 1; continue; }
    if (depth === 1 && ch === ',') { expect = 'key'; i += 1; continue; }
    if (depth === 1 && ch === ':' && expect === 'colon') { expect = 'value'; i += 1; continue; }
    const word = /^[A-Za-z_$][\w$]*/.exec(script.slice(i, i + 64));
    if (word) {
      if (depth === 1 && expect === 'key') { key = word[0]; expect = 'colon'; }
      else if (depth === 1 && expect === 'value') expect = 'rest';
      i += word[0].length;
      continue;
    }
    if (depth === 1 && expect === 'value') expect = 'rest';
    i += 1;
  }
  return summary;
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

/** A string literal at `start`: its value (undefined for a template with `${`) and the index after it; null when it never closes. */
function readStringLiteral(script: string, start: number): { value: string | undefined; end: number } | null {
  const quote = script[start]!;
  let value = '';
  let plain = true;
  for (let i = start + 1; i < script.length; i += 1) {
    const ch = script[i]!;
    if (ch === quote) return { value: plain ? value : undefined, end: i + 1 };
    if (quote !== '`' && ch === '\n') return null;
    if (quote === '`' && ch === '$' && script[i + 1] === '{') plain = false;
    if (ch !== '\\') { value += ch; continue; }
    const next = script[i + 1] ?? '';
    i += 1;
    if (next === 'u' || next === 'x') {
      const match = next === 'x' ? /^[0-9a-fA-F]{2}/.exec(script.slice(i + 1))
        : /^\{([0-9a-fA-F]{1,6})\}|^[0-9a-fA-F]{4}/.exec(script.slice(i + 1));
      if (!match) { plain = false; continue; }
      const code = parseInt(match[1] ?? match[0], 16);
      if (code > 0x10ffff) { plain = false; continue; }
      value += String.fromCodePoint(code);
      i += match[0].length;
    } else if (next === '\n') {
      // A line continuation adds nothing.
    } else value += ESCAPES[next] ?? next;
  }
  return null;
}
