/**
 * Approve for me on Pi: Pi's own `write` and `edit` on an ordinary file
 * inside the workspace run without a card; every shell command, and
 * everything else, asks. It has no classifier, so what it cannot read it
 * refuses (fail closed). Pure of session state: PiSession decides when the
 * tier applies (Ask, an interactive and unguarded turn).
 *
 * A write is judged in three layers, each narrowing the one before:
 *
 * 1. Default: ask. Nothing runs without a card unless both layers below let
 *    it, so another tool, an input this file cannot read, and a path outside
 *    the workspace or through a link out of it keep theirs. A workspace that
 *    is the home directory, `/` or Michi's data directory gets no tier at
 *    all, because "inside the workspace" would then mean almost anything.
 * 2. Allowlist: the file must be a kind the tier is for, by its name: source,
 *    web, prose, data and config a tool reads only when the user runs it, a
 *    few extensionless build files, and the dot-named ignore lists. This
 *    layer alone makes ordinary edits run without a card. It is a positive
 *    list so that the other requirement, that no write plants something
 *    another program loads or runs on its own start, does not rest on naming
 *    every such file: a denylist alone did, and three reviews each found a
 *    file it missed, each a bypass. A kind nobody listed now costs one card.
 * 3. Refusals: inside the allowlist, a file something loads or runs later
 *    without a new approval still asks. That is every dot-named file or
 *    directory but the ignore lists (editor, agent, CI, shell and
 *    package-manager config, version control, environment files), installed
 *    packages and virtual environments, git-directory files, agent
 *    instruction files (README.md too: Kiro loads it as context), and files
 *    a tool runs on its own start (sitecustomize.py, mise.toml).
 *
 * What passes all three is the documented meaning of the tier: edits of
 * ordinary source and build files. Those can change what a build, a test run
 * or an open editor's language server later runs (build.rs, conftest.py,
 * eslint.config.js); a command still asks, but an editor does not.
 *
 * Shell commands are left out on purpose. Whether one only reads cannot be
 * told from its text: globs expand after the check, git loads repository
 * config that can run programs, and a read reaches any file the user can.
 * Pi's own read, ls, grep and find already run without a card in Ask.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callConsequence, pathsOf } from '../callConsequence';
import { normalizeWorkspaceCwd, resolveToCwd } from '../tools/pathSandbox';
import { getMichiDataDir } from '../../services/dataDir';

/** Pi's built-in file writers; Michi's tools, MCP tools, bash and the rest keep their own rules. */
const FILE_WRITERS: ReadonlySet<string> = new Set(['write', 'edit']);

/**
 * The allowlist's extensions, lower case (names compare after
 * normalizedSegment). Executable kinds a shell or Windows runs by name (bat,
 * cmd, ps1, exe) are not on it, nor is anything else unlisted: those ask.
 */
const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
    // Source: it runs when the user builds, tests or starts the program, through a command that asks.
    // Left out because the runtime loads a file of that kind on its own start, which no refusal names:
    // m (MATLAB runs startup.m), clj (Clojure loads user.clj from the classpath), r (renv's .Rprofile
    // sources renv/activate.R on every R start).
    'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'java', 'kt', 'kts', 'scala', 'groovy', 'gradle',
    'go', 'rs', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'fs', 'swift', 'mm', 'rb', 'php', 'lua', 'dart',
    'ex', 'exs', 'erl', 'hrl', 'hs', 'ml', 'mli', 'cljs', 'jl', 'sql', 'proto', 'graphql', 'gql', 'sh', 'bash', 'zsh',
    // Web pages and styles: a browser or dev server renders them when the user opens them.
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro',
    // Prose: read, not run; agent instruction files among them are refused below.
    'md', 'mdx', 'txt', 'rst', 'adoc',
    // Data and config a tool reads only when the user runs that tool; the ones loaded on start are refused below.
    'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv', 'ini', 'cfg', 'conf', 'properties', 'lock', 'svg',
]);

/** Build and project files without an extension, read when the user runs make, docker, bundle, rake or a Procfile runner; and prose. */
const ALLOWED_NAMES: ReadonlySet<string> = new Set([
    'makefile', 'gnumakefile', 'dockerfile', 'containerfile', 'gemfile', 'rakefile', 'procfile',
    'license', 'notice', 'changelog', 'authors',
]);

/** Build variants the user passes to docker or podman with -f (Dockerfile.dev, Containerfile.prod). */
const ALLOWED_NAME_PATTERN = /^(dockerfile|containerfile)\..+$/;

/**
 * Dot-named files a write may still touch: ignore lists and formatting data
 * that no tool runs. Every other dot-named file or directory asks, because
 * that is where editors, agents (.claude, .kiro, .codex, .cursor, .mcp.json),
 * CI, package managers and shells keep config they load and run on their own.
 */
const ALLOWED_DOT_NAMES: ReadonlySet<string> = new Set([
    '.gitignore', '.dockerignore', '.prettierignore', '.eslintignore', '.npmignore', '.editorconfig', '.gitkeep', '.keep',
]);

/** Directory names (any depth) holding installed code that runs without a build: a write there is not an edit of the project. */
const REFUSED_SEGMENTS: ReadonlySet<string> = new Set([
    'node_modules', 'site-packages', 'dist-packages', '__pycache__', 'bower_components', 'jspm_packages',
]);

/** File names that git reads as a repository, agents read as instructions, or a tool runs on its own start. */
const REFUSED_NAMES: ReadonlySet<string> = new Set([
    // A git directory, or a pointer to one: written anywhere, git commands run there load its config.
    'head', 'config', 'packed-refs', 'commondir', 'gitdir', 'orig_head', 'fetch_head',
    'skill.md',
    // Run on their own start: Python path hooks, runtime config.
    'sitecustomize.py', 'usercustomize.py', 'bunfig.toml', 'gradle-wrapper.properties',
    // Agent config at the project root that names MCP and language-server commands the agent starts on launch.
    'opencode.json', 'opencode.jsonc', 'crush.json',
]);

/**
 * Names matched as patterns. Agents load instruction files on start, Michi's
 * runtimes included, under variants of a few names: AGENTS.override.md (Pi,
 * Codex), CLAUDE.local.md (Claude), README.md and AmazonQ.md (Kiro's default
 * context), and other agents' own (AGENT.md, CRUSH.md, QWEN.md, WARP.md).
 * mise runs hooks from any mise.*.toml or mise/ config on cd.
 */
const REFUSED_NAME_PATTERNS: readonly RegExp[] = [
    /^(agents?|claude|gemini|amazonq|readme|copilot-instructions|crush|qwen|warp)(\.[^/]*)?\.mdx?$/,
    /^mise(\.[^/]*)?\.toml$/,
];

/** Directory names whose every file a tool loads as its config. */
const REFUSED_CONFIG_SEGMENTS: ReadonlySet<string> = new Set(['mise']);

/** Refused file suffixes: Python .pth lines run on every interpreter start; a workspace file reconfigures the editor. */
const REFUSED_SUFFIXES: readonly string[] = ['.pth', '.code-workspace'];

/** One path segment as a case-insensitive filesystem compares it: NFKC, lower case, no trailing dots or spaces. */
function normalizedSegment(segment: string): string {
    return segment.normalize('NFKC').toLowerCase().replace(/[. ]+$/, (tail) => (tail === segment ? tail : ''));
}

/** The real path of `target`, with symlinks resolved in its existing part; null when it cannot be told (a dangling link, an unreadable parent). */
function canonicalPath(target: string): string | null {
    const missing: string[] = [];
    let cursor = path.resolve(target);
    for (;;) {
        try {
            return path.join(fs.realpathSync.native(cursor), ...missing.reverse());
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return null;
        }
        // A link whose target is missing is not "missing": a write through it lands outside.
        try {
            fs.lstatSync(cursor);
            return null;
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') return null;
        }
        const parent = path.dirname(cursor);
        if (parent === cursor) return null;
        missing.push(path.basename(cursor));
        cursor = parent;
    }
}

const isWithin = (child: string, parent: string) => {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

/** The workspace root when it is narrow enough to mean something: not `/`, not the home directory or above it, not around Michi's data. */
function workspaceRoot(cwd: string): string | null {
    const root = canonicalPath(normalizeWorkspaceCwd(cwd));
    const home = canonicalPath(os.homedir());
    const data = canonicalPath(getMichiDataDir());
    if (!root || !home || !data || path.dirname(root) === root) return null;
    if (isWithin(home, root)) return null;
    if (isWithin(data, root) || isWithin(root, data)) return null;
    return root;
}

/** Whether a file named `fileName` is a kind the tier is for; the dot-named ignore lists refusedLocation lets through count too. */
function allowlistedName(fileName: string): boolean {
    const name = normalizedSegment(fileName);
    // On NTFS `run.bat:x.ts` is a stream of run.bat, so the extension after the colon says nothing about the file.
    if (name.includes(':')) return false;
    if (ALLOWED_NAMES.has(name) || ALLOWED_DOT_NAMES.has(name) || ALLOWED_NAME_PATTERN.test(name)) return true;
    const dot = name.lastIndexOf('.');
    return dot > 0 && ALLOWED_EXTENSIONS.has(name.slice(dot + 1));
}

/** Whether a file at `relative` (inside the workspace) is one tools may load or run without asking again. */
function refusedLocation(relative: string): boolean {
    const segments = relative.split(path.sep).map(normalizedSegment);
    const name = segments[segments.length - 1] ?? '';
    for (const [index, segment] of segments.entries()) {
        if (segment.startsWith('.') && !(index === segments.length - 1 && ALLOWED_DOT_NAMES.has(segment))) return true;
        if (REFUSED_SEGMENTS.has(segment)) return true;
        if (index < segments.length - 1 && REFUSED_CONFIG_SEGMENTS.has(segment)) return true;
    }
    return REFUSED_NAMES.has(name) || REFUSED_SUFFIXES.some((suffix) => name.endsWith(suffix))
        || REFUSED_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

/** Whether a directory between the file and the root is a Python virtual environment (it holds pyvenv.cfg), whatever its name. */
function insideVirtualEnv(file: string, root: string): boolean {
    for (let dir = path.dirname(file); isWithin(dir, root) && dir !== root; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, 'pyvenv.cfg'))) return true;
    }
    return fs.existsSync(path.join(root, 'pyvenv.cfg'));
}

/** The resolved, canonical path when it is a file inside the workspace that the tier may write; otherwise null. */
function workspaceFile(raw: string, root: string, cwd: string): string | null {
    if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0')) return null;
    const resolved = canonicalPath(resolveToCwd(raw, cwd));
    if (!resolved || resolved === root || !isWithin(resolved, root)) return null;
    const relative = path.relative(root, resolved);
    // The allowlist names what may pass; the refusals then take back what a tool would load from there on its own.
    if (!allowlistedName(path.basename(relative))) return null;
    if (refusedLocation(relative) || insideVirtualEnv(resolved, root)) return null;
    return resolved;
}

function plainRecord(input: unknown): Record<string, unknown> | null {
    return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

/** Whether Pi may run this built-in call without asking while Approve for me is on. */
export function piApproveForMeAllows(toolName: unknown, input: unknown, cwd: string): boolean {
    try {
        const record = plainRecord(input);
        if (!record || typeof toolName !== 'string' || !FILE_WRITERS.has(toolName) || typeof cwd !== 'string' || cwd === '') return false;
        const root = workspaceRoot(cwd);
        if (!root) return false;
        if (callConsequence({ toolName, input: record }).consequence !== 'local') return false;
        const paths = pathsOf(record);
        if (paths.length === 0 || typeof record.path !== 'string') return false;
        return paths.every((raw) => {
            const inside = workspaceFile(raw, root, cwd);
            // The same credential and startup-file rule, on the path as the tool will resolve it (`@.bashrc`, `~/.zshrc`).
            return inside !== null && callConsequence({ toolName, input: { path: inside } }).consequence === 'local';
        });
    } catch {
        return false;
    }
}
