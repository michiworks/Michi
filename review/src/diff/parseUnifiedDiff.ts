import type { ReviewDiffLine, ReviewFile, ReviewFileDiff } from 'michi-shared';

/** One file of a unified diff: what the file list needs, and its lines. */
export interface ParsedFileDiff {
  file: ReviewFile;
  diff: ReviewFileDiff;
}

export interface ParseDiffOptions {
  /**
   * The text was made with enough context to hold whole files (`git diff -U<large>`). Unset, a diff
   * counts as whole when it is one hunk from the first line that ends before three lines of context.
   */
  fullContext?: boolean;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
/** Lines a default `git diff` keeps after the last change of a hunk, unless the file ends first. */
const GIT_DEFAULT_CONTEXT = 3;

interface Building {
  file: ReviewFile;
  lines: ReviewDiffLine[];
  headings: { at: number; text: string }[];
  hunks: { oldStart: number; newStart: number }[];
  sawNewHeader: boolean;
  truncated: boolean;
}

function startFile(): Building {
  return {
    file: { path: '', status: 'M', additions: 0, deletions: 0 },
    lines: [],
    headings: [],
    hunks: [],
    sawNewHeader: false,
    truncated: false,
  };
}

/** A path from a `---`/`+++` line: no `a/` or `b/` prefix, no quotes, no trailing timestamp. */
function headerPath(raw: string): string | null {
  let path = raw.replace(/\t.*$/, '').trim();
  if (path.startsWith('"') && path.endsWith('"') && path.length >= 2) path = path.slice(1, -1);
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

/** The two paths of `diff --git a/<old> b/<new>`; a path may hold spaces, so equal halves win. */
function gitHeaderPaths(rest: string): { oldPath: string; path: string } | null {
  const unquoted = rest.replace(/"/g, '');
  if (!unquoted.startsWith('a/')) return null;
  const body = unquoted.slice(2);
  const splits: number[] = [];
  for (let at = body.indexOf(' b/'); at >= 0; at = body.indexOf(' b/', at + 1)) splits.push(at);
  if (splits.length === 0) return null;
  const even = splits.find((at) => body.slice(0, at) === body.slice(at + 3));
  const at = even ?? splits[splits.length - 1];
  return { oldPath: body.slice(0, at), path: body.slice(at + 3) };
}

function finish(building: Building, options: ParseDiffOptions): ParsedFileDiff {
  const { file, lines, hunks } = building;
  if (file.oldPath === file.path) delete file.oldPath;
  file.additions = lines.filter((line) => line.t === '+').length;
  file.deletions = lines.filter((line) => line.t === '-').length;
  let trailingContext = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i].t === ' '; i--) trailingContext++;
  const whole = hunks.length === 1 && hunks[0].oldStart <= 1 && hunks[0].newStart <= 1 && trailingContext < GIT_DEFAULT_CONTEXT;
  const diff: ReviewFileDiff = {
    path: file.path,
    lines,
    fullContext: options.fullContext ?? whole,
  };
  if (building.truncated) diff.truncated = true;
  if (building.headings.length > 0) diff.headings = building.headings;
  return { file, diff };
}

/**
 * Every file of a unified diff (`git diff`, `diff -u`, or bare hunks). Tolerates a text cut off
 * mid-hunk (the file is marked truncated) and `+`/`-` lines with no hunk header, which count from
 * line 1. Binary and mode-only changes come back with no lines.
 */
export function parseUnifiedDiff(text: string, options: ParseDiffOptions = {}): ParsedFileDiff[] {
  const out: ParsedFileDiff[] = [];
  const raw = text.split('\n');
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  let current: Building | null = null;
  // Lines left in the hunk being read, on each side; Infinity for lines that came with no header.
  let oldLeft = 0;
  let newLeft = 0;
  let o = 0;
  let n = 0;

  const close = () => {
    if (current && (oldLeft > 0 || newLeft > 0) && Number.isFinite(oldLeft)) current.truncated = true;
    if (current && (current.file.path || current.lines.length > 0 || current.file.binary)) out.push(finish(current, options));
    current = null;
    oldLeft = 0;
    newLeft = 0;
  };
  const file = (): Building => {
    if (!current) current = startFile();
    return current;
  };

  for (const line of raw) {
    const implicit = !Number.isFinite(oldLeft);
    if ((oldLeft > 0 || newLeft > 0) && !(implicit && (line.startsWith('diff ') || line.startsWith('@@')))) {
      const sign = line[0];
      const body = line.slice(1);
      const building = file();
      if (sign === ' ' || line === '') {
        building.lines.push({ t: ' ', o, n, s: body });
        o++; n++; oldLeft--; newLeft--;
        continue;
      }
      if (sign === '-') {
        building.lines.push({ t: '-', o, s: body });
        o++; oldLeft--;
        continue;
      }
      if (sign === '+') {
        building.lines.push({ t: '+', n, s: body });
        n++; newLeft--;
        continue;
      }
      if (sign === '\\') continue;
      // Anything else ends the hunk early: a cut-off text, or the next file's header.
      if (!implicit) file().truncated = true;
      oldLeft = 0;
      newLeft = 0;
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('diff --git ')) {
      close();
      const building = file();
      const paths = gitHeaderPaths(line.slice('diff --git '.length));
      if (paths) {
        building.file.path = paths.path;
        building.file.oldPath = paths.oldPath;
      }
      continue;
    }
    if (line.startsWith('diff ')) {
      close();
      file();
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      const building = file();
      const oldStart = Number(hunk[1]);
      const newStart = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      // An empty side counts from the line before the hunk: `-0,0` and `-12,0`.
      o = oldLeft === 0 ? oldStart + 1 : oldStart;
      n = newLeft === 0 ? newStart + 1 : newStart;
      building.hunks.push({ oldStart, newStart });
      const heading = hunk[5].trim();
      if (heading) building.headings.push({ at: building.lines.length, text: heading });
      continue;
    }
    if (line.startsWith('--- ')) {
      // A second file in a diff with no `diff --git` lines.
      // `current` changes inside close() and file(), which narrowing does not follow.
      const open = current as Building | null;
      if (open && (open.hunks.length > 0 || open.sawNewHeader)) close();
      const building = file();
      const path = headerPath(line.slice(4));
      if (path === null) building.file.status = 'A';
      else building.file.oldPath = path;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const building = file();
      building.sawNewHeader = true;
      const path = headerPath(line.slice(4));
      if (path === null) {
        building.file.status = 'D';
        building.file.path ||= building.file.oldPath ?? '';
      } else building.file.path = path;
      continue;
    }
    if (!current && line === '') continue;
    const building = file();
    let match: RegExpExecArray | null;
    if (line.startsWith('new file mode')) building.file.status = 'A';
    else if (line.startsWith('deleted file mode')) building.file.status = 'D';
    else if (line.startsWith('rename from ')) { building.file.oldPath = line.slice(12); building.file.status = 'R'; }
    else if (line.startsWith('rename to ')) { building.file.path = line.slice(10); building.file.status = 'R'; }
    else if (line.startsWith('copy from ')) { building.file.oldPath = line.slice(10); building.file.status = 'C'; }
    else if (line.startsWith('copy to ')) { building.file.path = line.slice(8); building.file.status = 'C'; }
    else if ((match = /^similarity index (\d+)%/.exec(line))) building.file.similarity = Number(match[1]);
    else if ((match = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line))) {
      building.file.oldBlobId = match[1];
      building.file.newBlobId = match[2];
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') building.file.binary = true;
    else if (building.hunks.length === 0 && /^[+ -]/.test(line)) {
      // Changed lines with no hunk header: number them from the top.
      oldLeft = Infinity;
      newLeft = Infinity;
      o = 1;
      n = 1;
      const sign = line[0] as ReviewDiffLine['t'];
      const body = line.slice(1);
      if (sign === ' ') { building.lines.push({ t: ' ', o, n, s: body }); o++; n++; }
      else if (sign === '-') { building.lines.push({ t: '-', o, s: body }); o++; }
      else { building.lines.push({ t: '+', n, s: body }); n++; }
    }
  }
  close();
  return out;
}

/**
 * A text diff of one file as the review contract's file diff, so endpoints that return `git diff`
 * text render in DiffView. A text with several files gives the first; one with none, no lines.
 */
export function diffTextToReviewFileDiff(text: string, options: ParseDiffOptions = {}): ReviewFileDiff {
  return parseUnifiedDiff(text, options)[0]?.diff ?? { path: '', lines: [], fullContext: false };
}
