/**
 * Review sources from a workspace's own git repository: the working tree (against HEAD, the index, or
 * the merge base with its upstream), one commit, a branch against a base, and the files one agent turn
 * edited. Everything stays inside the workspace: diffs run with --relative from the workspace root, so a
 * workspace that is a subdirectory of a larger repository never shows the rest of it.
 *
 * - worktree / HEAD: staged and unstaged changes plus untracked files, against HEAD (an unborn branch
 *   against the empty tree);
 * - worktree / staged: the index against HEAD;
 * - worktree / upstream: the working tree against the merge base of HEAD and @{upstream}, untracked
 *   files included (404 when the branch tracks nothing);
 * - commit: the commit against its first parent;
 * - branch: `head` against its merge base with `base` (what a pull request of head into base shows);
 * - turn: the paths the turn's write and edit calls touched (turnPaths.ts), diffed live against HEAD.
 *   Known limitation: this is the files' state now, not a record of the turn. Later turns, the user's
 *   own edits and commits show in it too; a touched path with no uncommitted change falls back to the
 *   last commit's change to it (routes/diff.ts does the same), and one with neither is left out.
 *
 * Per file: status with rename and copy detection (similarity), additions and deletions (numstat),
 * binary detection, and blob ids on both sides. A working-tree file's new blob id is hashed without
 * filters (git hash-object --no-filters), so "viewed" lapses exactly when its bytes change.
 *
 * A file's diff is full context (`git diff -U<large>`), capped at REVIEW_MAX_DIFF_LINES rows and
 * REVIEW_MAX_DIFF_CHARS characters, past which it is cut and marked truncated.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ReviewFile, ReviewFileDiff, ReviewFileStatus, ReviewSource, ReviewSourceRef } from 'michi-shared';
import { addedFileDiff, FULL_CONTEXT, parseUnifiedDiff, REVIEW_MAX_DIFF_CHARS, unchangedFileDiff } from './diffLines';
import { ReviewError } from './errors';
import { hasBinarySuffix, isGeneratedPath, looksBinary } from './fileKinds';
import type { GitRunner } from './git';

export type LocalReviewRef = Exclude<ReviewSourceRef, { kind: 'cr' }>;

export interface LocalReviewContext {
  /** The workspace root (already resolved and owner-checked by the caller). */
  root: string;
  /** For a turn: the workspace-relative paths it edited. */
  turnPaths?: readonly string[];
  /** The host's git (createGitRunner). */
  git: GitRunner;
}

/** git's empty tree: what an unborn branch or a root commit is compared against. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const ZERO_BLOB = /^0+$/;
/** Untracked files listed per source; more are left out and named in `partial`. */
export const MAX_UNTRACKED_FILES = 2_000;
/** Untracked files larger than this are listed without a line count. */
const MAX_COUNTED_BYTES = 4 * 1024 * 1024;
const DIFF_FLAGS = ['--relative', '-M', '--no-ext-diff', '--no-textconv', '--no-color'];

interface Range {
  /** The arguments before `--` that pick the two sides. */
  args: string[];
  /** The new side is the working tree: its blob ids are hashed, and untracked files belong to it. */
  worktree: boolean;
}

interface Entry {
  file: ReviewFile;
  range: Range;
  untracked?: boolean;
}

// ── Ranges ──────────────────────────────────────────────────────────────────

async function verifyCommit(git: GitRunner, root: string, rev: string): Promise<string | null> {
  const result = await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
  const sha = result.stdout.trim();
  return result.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

async function mergeBase(git: GitRunner, root: string, a: string, b: string): Promise<string | null> {
  const result = await git(root, ['merge-base', '--end-of-options', a, b]);
  const sha = result.stdout.trim();
  return result.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

async function assertRepository(git: GitRunner, root: string): Promise<void> {
  const check = await git(root, ['rev-parse', '--is-inside-work-tree']);
  if (check.code !== 0 || check.stdout.trim() !== 'true') throw new ReviewError('not_found', 'This workspace is not a git repository');
}

async function rangeFor(git: GitRunner, root: string, ref: LocalReviewRef): Promise<Range> {
  switch (ref.kind) {
    case 'worktree': {
      const head = (await verifyCommit(git, root, 'HEAD')) ?? EMPTY_TREE;
      if (ref.against === 'HEAD') return { args: [head], worktree: true };
      if (ref.against === 'staged') return { args: ['--cached', head], worktree: false };
      const upstream = await verifyCommit(git, root, '@{upstream}');
      if (!upstream || head === EMPTY_TREE) throw new ReviewError('not_found', 'This branch has no upstream');
      return { args: [(await mergeBase(git, root, upstream, head)) ?? upstream], worktree: true };
    }
    case 'commit': {
      const commit = await verifyCommit(git, root, ref.sha);
      if (!commit) throw new ReviewError('not_found', 'No such commit in this workspace');
      return { args: [(await verifyCommit(git, root, `${commit}^1`)) ?? EMPTY_TREE, commit], worktree: false };
    }
    case 'branch': {
      const base = await verifyCommit(git, root, ref.base);
      const head = await verifyCommit(git, root, ref.head);
      if (!base || !head) throw new ReviewError('not_found', 'No such branch or commit in this workspace');
      return { args: [(await mergeBase(git, root, base, head)) ?? base, head], worktree: false };
    }
    case 'turn': {
      const head = (await verifyCommit(git, root, 'HEAD')) ?? EMPTY_TREE;
      return { args: [head], worktree: true };
    }
  }
}

// ── Listing ─────────────────────────────────────────────────────────────────

function statusOf(letter: string): ReviewFileStatus {
  switch (letter) {
    case 'A': case 'D': case 'R': case 'C': return letter;
    default: return 'M';
  }
}

function pathspecs(paths: readonly string[] | undefined): string[] {
  return paths ? paths.map((p) => `./${p}`) : ['.'];
}

/** `git diff --raw -z` and `--numstat -z` of one range → its files, keyed by path. */
async function listRange(git: GitRunner, root: string, range: Range, paths?: readonly string[]): Promise<Map<string, Entry>> {
  const spec = pathspecs(paths);
  const [raw, numstat] = await Promise.all([
    git(root, ['diff', ...range.args, ...DIFF_FLAGS, '-z', '--raw', '--abbrev=40', '--', ...spec]),
    git(root, ['diff', ...range.args, ...DIFF_FLAGS, '-z', '--numstat', '--', ...spec]),
  ]);
  if (raw.code !== 0 || numstat.code !== 0) throw new ReviewError('upstream_error', 'git could not list the changes');
  const entries = new Map<string, Entry>();
  const tokens = raw.stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const meta = tokens[i];
    if (!meta.startsWith(':')) continue;
    const [oldMode, newMode, oldBlob, newBlob, code] = meta.slice(1).split(' ');
    const letter = (code ?? 'M')[0];
    const twoPaths = letter === 'R' || letter === 'C';
    const first = tokens[i + 1] ?? '';
    const second = twoPaths ? tokens[i + 2] ?? '' : '';
    i += twoPaths ? 2 : 1;
    const filePath = twoPaths ? second : first;
    if (!filePath) continue;
    const similarity = twoPaths ? Number(code.slice(1)) : NaN;
    const file: ReviewFile = {
      path: filePath,
      ...(twoPaths ? { oldPath: first } : {}),
      status: statusOf(letter),
      additions: 0,
      deletions: 0,
      ...(Number.isFinite(similarity) ? { similarity } : {}),
      ...(oldBlob && !ZERO_BLOB.test(oldBlob) ? { oldBlobId: oldBlob } : {}),
      ...(newBlob && !ZERO_BLOB.test(newBlob) && !(range.worktree && letter !== 'D') ? { newBlobId: newBlob } : {}),
      ...(isGeneratedPath(filePath) ? { generated: true } : {}),
    };
    // A submodule (mode 160000) is a commit pointer: no text, no hash of its own here.
    if (oldMode === '160000' || newMode === '160000') file.binary = true;
    entries.set(filePath, { file, range });
  }
  const counts = numstat.stdout.split('\0');
  for (let i = 0; i < counts.length; i += 1) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(counts[i]);
    if (!match) continue;
    let filePath = match[3];
    if (filePath === '') {
      // A rename or copy: the two paths follow as their own fields.
      filePath = counts[i + 2] ?? '';
      i += 2;
    }
    const entry = entries.get(filePath);
    if (!entry) continue;
    if (match[1] === '-' || match[2] === '-') entry.file.binary = true;
    else {
      entry.file.additions = Number(match[1]);
      entry.file.deletions = Number(match[2]);
    }
  }
  return entries;
}

function insideRoot(root: string, relative: string): string | null {
  const resolved = path.resolve(root, relative);
  const back = path.relative(root, resolved);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  try {
    const real = fs.realpathSync(resolved);
    const realRoot = fs.realpathSync(root);
    const rel = path.relative(realRoot, real);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? resolved : null;
  } catch {
    return null;
  }
}

function countLines(buffer: Buffer): number {
  if (buffer.length === 0) return 0;
  let lines = 0;
  for (const byte of buffer) if (byte === 0x0a) lines += 1;
  return buffer[buffer.length - 1] === 0x0a ? lines : lines + 1;
}

/** Untracked, not ignored files under the root (or among `paths`), as additions. */
async function listUntracked(git: GitRunner, root: string, range: Range, paths: readonly string[] | undefined, missing: string[]): Promise<Map<string, Entry>> {
  const result = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspecs(paths)]);
  if (result.code !== 0) throw new ReviewError('upstream_error', 'git could not list untracked files');
  const all = result.stdout.split('\0').filter(Boolean);
  if (all.length > MAX_UNTRACKED_FILES) missing.push(`${all.length - MAX_UNTRACKED_FILES} untracked files beyond the first ${MAX_UNTRACKED_FILES}`);
  const entries = new Map<string, Entry>();
  for (const relative of all.slice(0, MAX_UNTRACKED_FILES)) {
    const absolute = insideRoot(root, relative);
    if (!absolute) continue;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absolute);
    } catch {
      continue;
    }
    const file: ReviewFile = { path: relative, status: 'A', additions: 0, deletions: 0, ...(isGeneratedPath(relative) ? { generated: true } : {}) };
    if (stat.isSymbolicLink()) file.additions = 1;
    else if (!stat.isFile()) continue;
    else if (hasBinarySuffix(relative)) file.binary = true;
    else if (stat.size <= MAX_COUNTED_BYTES) {
      const content = fs.readFileSync(absolute);
      if (looksBinary(content)) file.binary = true;
      else file.additions = countLines(content);
    }
    entries.set(relative, { file, range, untracked: true });
  }
  return entries;
}

/** New-side blob ids of working-tree files, hashed as stored bytes (no filters, no textconv). */
async function hashWorktree(git: GitRunner, root: string, entries: Iterable<Entry>): Promise<void> {
  const wanted = [...entries].filter((entry) => entry.range.worktree && entry.file.status !== 'D' && !entry.file.newBlobId && !entry.file.binary);
  const hashable = wanted.filter((entry) => {
    // --stdin-paths reads one path per line: a name with a line break would name another file.
    if (/[\r\n]/.test(entry.file.path)) return false;
    const absolute = insideRoot(root, entry.file.path);
    try {
      return !!absolute && fs.lstatSync(absolute).isFile();
    } catch {
      return false;
    }
  });
  if (hashable.length === 0) return;
  const result = await git(root, ['hash-object', '--no-filters', '--stdin-paths'], { input: hashable.map((entry) => entry.file.path).join('\n') + '\n' });
  if (result.code !== 0) return;
  const ids = result.stdout.trim().split('\n');
  if (ids.length !== hashable.length) return;
  hashable.forEach((entry, index) => {
    if (/^[0-9a-f]{40,64}$/.test(ids[index])) entry.file.newBlobId = ids[index];
  });
}

interface Listing {
  entries: Map<string, Entry>;
  missing: string[];
}

async function listSource(git: GitRunner, root: string, ref: LocalReviewRef, turnPaths: readonly string[] | undefined): Promise<Listing> {
  await assertRepository(git, root);
  const range = await rangeFor(git, root, ref);
  const missing: string[] = [];
  if (ref.kind !== 'turn') {
    const entries = await listRange(git, root, range);
    if (range.worktree) for (const [key, entry] of await listUntracked(git, root, range, undefined, missing)) if (!entries.has(key)) entries.set(key, entry);
    await hashWorktree(git, root, entries.values());
    return { entries, missing };
  }
  const paths = turnPaths ?? [];
  if (paths.length === 0) return { entries: new Map(), missing };
  const entries = await listRange(git, root, range, paths);
  for (const [key, entry] of await listUntracked(git, root, range, paths, missing)) if (!entries.has(key)) entries.set(key, entry);
  const rest = paths.filter((p) => !entries.has(p) && ![...entries.values()].some((entry) => entry.file.oldPath === p));
  const parent = rest.length > 0 ? await verifyCommit(git, root, 'HEAD~1') : null;
  if (parent && rest.length > 0) {
    const lastCommit: Range = { args: [parent, 'HEAD'], worktree: false };
    for (const [key, entry] of await listRange(git, root, lastCommit, rest)) if (!entries.has(key)) entries.set(key, entry);
  }
  await hashWorktree(git, root, entries.values());
  return { entries, missing };
}

// ── Public ──────────────────────────────────────────────────────────────────

/** The files of a local source, sorted by path. */
export async function localReviewSource(ref: LocalReviewRef, context: LocalReviewContext): Promise<ReviewSource> {
  const { git } = context;
  const { entries, missing } = await listSource(git, context.root, ref, context.turnPaths);
  const files = [...entries.values()].map((entry) => entry.file).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { ref, files, threads: [], ...(missing.length ? { partial: { missing } } : {}) };
}

/** One file of a local source, full context; 404 when the source has no such file. */
export async function localReviewFile(ref: LocalReviewRef, context: LocalReviewContext, filePath: string): Promise<ReviewFileDiff> {
  const { git } = context;
  const { entries } = await listSource(git, context.root, ref, context.turnPaths);
  const entry = entries.get(filePath);
  if (!entry) throw new ReviewError('not_found', 'This source has no such file');
  if (entry.file.binary) return { path: filePath, lines: [], fullContext: true };
  if (entry.untracked) {
    const absolute = insideRoot(context.root, filePath);
    if (!absolute) throw new ReviewError('not_found', 'This source has no such file');
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) return addedFileDiff(filePath, fs.readlinkSync(absolute));
    const handle = fs.openSync(absolute, 'r');
    try {
      const size = Math.min(stat.size, REVIEW_MAX_DIFF_CHARS);
      const buffer = Buffer.alloc(size);
      const read = fs.readSync(handle, buffer, 0, size, 0);
      return addedFileDiff(filePath, buffer.subarray(0, read).toString('utf8'), stat.size > size);
    } finally {
      fs.closeSync(handle);
    }
  }
  const spec = entry.file.oldPath ? [`./${entry.file.oldPath}`, `./${filePath}`] : [`./${filePath}`];
  const result = await git(context.root, ['diff', ...entry.range.args, ...DIFF_FLAGS, `-U${FULL_CONTEXT}`, '--', ...spec], { maxBytes: REVIEW_MAX_DIFF_CHARS * 2 });
  if (result.code !== 0) throw new ReviewError('upstream_error', 'git could not diff this file');
  const diff = parseUnifiedDiff(filePath, result.stdout, result.capped);
  // A pure rename or a mode change has no hunks: its text, unchanged, is all context.
  if (diff.lines.length === 0 && entry.file.status !== 'D' && entry.file.additions === 0 && entry.file.deletions === 0) {
    const content = await unchangedContent(git, context.root, entry);
    if (content !== null) return unchangedFileDiff(filePath, content.text, content.capped);
  }
  return diff;
}

/** The new side's text of a file whose content did not change: the working file, or its blob. */
async function unchangedContent(git: GitRunner, root: string, entry: Entry): Promise<{ text: string; capped: boolean } | null> {
  if (entry.range.worktree) {
    const absolute = insideRoot(root, entry.file.path);
    if (!absolute || !fs.lstatSync(absolute).isFile()) return null;
    const buffer = fs.readFileSync(absolute);
    return { text: buffer.subarray(0, REVIEW_MAX_DIFF_CHARS).toString('utf8'), capped: buffer.length > REVIEW_MAX_DIFF_CHARS };
  }
  const blob = entry.file.newBlobId;
  if (!blob) return null;
  const result = await git(root, ['cat-file', 'blob', blob], { maxBytes: REVIEW_MAX_DIFF_CHARS });
  return result.code === 0 ? { text: result.stdout, capped: result.capped } : null;
}
