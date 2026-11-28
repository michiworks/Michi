import type { ToolCallState } from '../../../state/chatTypes';
import { editLineDelta } from '../../../lib/editLineDelta';
import { NBSP, capitalize, clip } from './phraseText';
import { isDenied, isFailedStatus, isRunningStatus, isStoppedStatus, toolErrorLine, toolExitCode } from './toolStatus';
import { isRedirected } from './subagentTools';
import { inputField, parseDetailObject, toolCommand, toolPath, toolRowDetail } from './toolInput';
import { bareToolName } from './toolTitle';
import { michiCopy, toolKind } from './toolKind';
import { commandGist, commandHead, commandPhrase, isSimpleCommand } from './commandPhrase';
import { BUCKET_BASE, intentText, objectOf } from './toolPhrase';

/** A step's name: the agent's words as written, else Michi's fact in the base form ("Edit index.css"). */
export function stepName(tool: ToolCallState): { text: string; said?: true } {
  const kind = toolKind(tool);
  const intent = kind === 'subagent' ? null : intentText(tool);
  if (intent) return { text: clip(intent, 120), said: true };
  if (kind === 'subagent') return { text: `Run ${objectOf(tool, kind)}` };
  if (kind === 'bash') {
    const command = toolCommand(tool);
    const p = command ? commandPhrase(command) : null;
    if (p) return { text: `${capitalize(p.verb)} ${p.object}` };
    return { text: `Run ${command ? commandHead(command) : 'a command'}` };
  }
  if (kind === 'unknown') {
    const copy = michiCopy(tool);
    return { text: copy ? `${capitalize(copy.verb)} ${copy.object}` : `Use ${bareToolName(tool.title)}` };
  }
  return { text: `${capitalize(BUCKET_BASE[kind])} ${objectOf(tool, kind)}` };
}

/** A home directory at the start of a path (`/home/me`, `/local/home/me`, `/Users/me`, `C:/Users/me`, `/root`, `~`). */
const HOME = /^(?:(?:[A-Za-z]:)?\/(?:(?:local\/)?home|Users)\/[^/]+|\/root|~)(?=\/|$)/;
/** A temporary directory, whose first folder is a scratch checkout (`/tmp/michi-sync`). */
const TEMP = /^(?:\/private)?\/(?:var\/)?tmp(?=\/|$)/;
/** A folder that holds checkouts: the one inside it is a project (`~/w/worktrees/fix-x`, `.claude/worktrees/x`). */
const CHECKOUTS = /^\.?worktrees$/;
const ABSOLUTE = /^(?:\/|[A-Za-z]:\/|~(?:\/|$))/;
const ROOT_CHARS = 24;
const LABEL_CHARS = 36;

const slashed = (p: string) => p.replace(/\\/g, '/');
/** A path's folders, its home written `~`, so `/home/me/x` and `~/x` compare equal. */
const segmentsOf = (p: string) => slashed(p).replace(HOME, '~').split('/').filter(Boolean);

/**
 * The project folder an absolute path belongs to, and how many of its
 * segments lead to it. The deepest of: a workspace folder or the call's
 * cwd that holds it (its basename), and a checkout inside a `worktrees`
 * folder. Else `~` for a path under home, a temporary directory's first
 * folder, or the path's first folder.
 */
function pathRoot(parts: readonly string[], abs: string, roots: readonly string[]): { name: string; depth: number } {
  let best: { name: string; depth: number } | undefined;
  for (const root of roots) {
    const r = segmentsOf(root);
    const holds = r.length > 0 && r.length <= parts.length && r.every((s, i) => s === parts[i]);
    if (holds && (!best || r.length > best.depth)) best = { name: r[r.length - 1], depth: r.length };
  }
  for (let i = 0; i < parts.length - 1; i++) {
    if (CHECKOUTS.test(parts[i]) && (!best || i + 2 > best.depth)) best = { name: parts[i + 1], depth: i + 2 };
  }
  if (best) return best;
  if (parts[0] === '~') return { name: '~', depth: 1 };
  const temp = TEMP.exec(abs);
  if (temp && parts.length > 1) { const depth = temp[0].split('/').filter(Boolean).length + 1; return { name: parts[depth - 1], depth }; }
  return { name: `${abs.startsWith('/') ? '/' : ''}${parts[0]}`, depth: 1 };
}

/**
 * A path short enough to sit beside a step's name. Up to three folders stay
 * as they are; a longer relative path keeps its last three. A longer absolute
 * one keeps the project folder it belongs to (pathRoot) and its last two
 * folders, one when the label runs long, so the same file in a worktree and
 * in the main checkout read apart: `Michi/…/terminal/companion`.
 */
function shortPath(p: string, roots: readonly string[] = []): string {
  const abs = slashed(p);
  const written = abs.split('/').filter(Boolean);
  if (written.length <= 3) return p;
  if (!ABSOLUTE.test(abs)) return `…/${written.slice(-3).join('/')}`;
  const parts = segmentsOf(p);
  const root = pathRoot(parts, abs, roots);
  const name = clip(root.name, ROOT_CHARS);
  const rest = parts.slice(root.depth);
  if (rest.length <= 2) return [name, ...rest].join('/');
  const label = (tail: readonly string[]) => `${name}/…/${tail.join('/')}`;
  return label(rest.slice(-2)).length > LABEL_CHARS ? label(rest.slice(-1)) : label(rest.slice(-2));
}

/** A file's path beside a name that already says the file ("Edit index.css"): its folder, else the whole path. */
function pathBeside(name: string, path: string, roots: readonly string[]): string | undefined {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const base = parts.pop();
  if (!base || !name.includes(base)) return shortPath(path, roots);
  return parts.length ? shortPath(`${/^[\\/]/.test(path) ? '/' : ''}${parts.join('/')}`, roots) : undefined;
}

/** The folders a call's paths are named from: the ones its view knows (the workspace's), and the cwd the call ran in. */
function rootsOf(tool: ToolCallState, roots: readonly string[]): readonly string[] {
  const cwd = inputField(tool, ['cwd']);
  return cwd ? [...roots, cwd] : roots;
}

/**
 * What a step touched, muted beside its name: a command's gist, a path (an edit with its lines), where a search ran.
 * A step named in the agent's words has none: they say what it was for, and its payload has the command.
 * An edit keeps its changed lines. `roots`: the folders its view knows, which name a path's project (shortPath).
 */
export function stepDetail(tool: ToolCallState, roots: readonly string[] = []): string | undefined {
  const kind = toolKind(tool);
  if (kind !== 'edit' && kind !== 'write' && intentText(tool)) return undefined;
  if (kind === 'bash') {
    const c = toolCommand(tool);
    if (!c) return undefined;
    // A simple search says where it looked; its name already has the pattern.
    const p = isSimpleCommand(c) ? commandPhrase(c) : null;
    if (p?.verb !== 'search') return commandGist(c);
    return p.where ? `in ${clip(p.where.map((w) => shortPath(w, rootsOf(tool, roots))).join(', '), 60)}` : undefined;
  }
  if (kind === 'edit' || kind === 'write') {
    const path = toolPath(tool);
    const { added: plus, removed: minus } = editLineDelta((parseDetailObject(tool.inputJson) ?? {}) as Record<string, unknown>) ?? { added: 0, removed: 0 };
    const delta = [plus ? `+${plus}` : '', minus ? `−${minus}` : ''].filter(Boolean).join(' ');
    return [delta, path && pathBeside(stepName(tool).text, path, rootsOf(tool, roots))].filter(Boolean).join(' · ') || undefined;
  }
  if (kind === 'read') { const p = toolPath(tool); return p ? pathBeside(stepName(tool).text, p, rootsOf(tool, roots)) : undefined; }
  if (kind === 'grep' || kind === 'glob') { const p = toolPath(tool); return p ? `in ${shortPath(p, rootsOf(tool, roots))}` : undefined; }
  if (kind === 'subagent' || michiCopy(tool)) return undefined;
  return toolRowDetail(tool);
}

export interface StepView {
  lead: string;
  /** The muted rest: what the step touched, or the error line that replaced it. */
  rest?: string;
  restKind: 'cmd' | 'error';
  /**
   * How it ended when not plainly: "exit 1", "rerun passed", "denied", "redirected", "stopped".
   * `srOnly`: a bare "failed" beside the error line that already says so is
   * read to screen readers (the × icon is hidden from them) but not shown.
   */
  frag: { tone: 'calm' | 'danger'; text: string; srOnly?: boolean } | null;
  /** A failure no rerun recovered: the row is marked failed. */
  loud: boolean;
}

/** A step row: its name (with an ellipsis while it runs), its detail or the error that replaced it, how it ended. */
export function stepView(tool: ToolCallState, recovered: boolean, roots: readonly string[] = []): StepView {
  const name = stepName(tool).text;
  const failed = isFailedStatus(tool.status);
  const denied = isDenied(tool) && !recovered;
  const redirected = isRedirected(tool) && !recovered;
  const loud = failed && !recovered && !denied && !redirected;
  const code = failed ? toolExitCode(tool) : undefined;
  const error = loud ? toolErrorLine(tool) : '';
  return {
    lead: isRunningStatus(tool.status) ? `${name}…` : name,
    rest: error || stepDetail(tool, roots),
    restKind: error ? 'error' : 'cmd',
    frag: isStoppedStatus(tool.status) ? { tone: 'calm', text: 'stopped' }
      : !failed ? null
        : recovered ? { tone: 'calm', text: 'rerun passed' }
          : denied ? { tone: 'calm', text: 'denied' }
            : redirected ? { tone: 'calm', text: 'redirected' }
              : code !== undefined ? { tone: 'danger', text: `exit${NBSP}${code}` }
                : { tone: 'danger', text: 'failed', ...(error ? { srOnly: true } : {}) },
    loud,
  };
}
