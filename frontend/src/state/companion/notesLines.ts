/**
 * Michi's working notes as the notes editor's list shows them. The notes are
 * one text, written whole by Michi or the user; the list is a view of its
 * lines, and an edit there rewrites only the lines it touches, leaving the
 * rest of the text as it was.
 */

/** One entry of the list: a "- " line with the indented lines under it, or a line of its own. */
export interface NotesLine {
  /** Its lines in the text, end exclusive; blank lines after it are its own. */
  start: number;
  end: number;
  /** Its lines as written: how an edit finds it again in a newer text. */
  raw: string;
  /** The day it opens with, as MM-DD (from 11-22 or 2026-11-22), and its year when written. */
  day: string | null;
  year: number | null;
  /** The time after the day: the start of a range such as 10:29–12:07. */
  time: string | null;
  /** A "- Plan: …" line: what Michi means to do. */
  plan: boolean;
  /** The first line up to what it says: "- 11-22 07:06 ", "- Plan: ". An edit keeps it. */
  lead: string;
  /** What it says: what the list shows and edits. */
  body: string;
}

export interface NotesGroup {
  /** `plans`, `other`, or the day (MM-DD). */
  key: string;
  kind: 'plans' | 'day' | 'other';
  lines: NotesLine[];
  /** The characters its lines take in the notes. */
  chars: number;
}

const BULLET = /^[-*•] /;
const DATED = /^(?:(\d{4})-)?(\d{2}-\d{2})\b(?:,?\s+(\d{1,2}:\d{2})(?:\s*[–-]\s*\d{1,2}:\d{2})?)?\s*/;
const PLAN = /^plans?\b\s*:?\s*/i;

function lineOf(lines: readonly string[], start: number, end: number): NotesLine {
  const first = lines[start];
  const marker = first.match(BULLET)?.[0] ?? '';
  const rest = first.slice(marker.length);
  const dated = rest.match(DATED);
  const planned = !dated && marker !== '' ? rest.match(PLAN) : null;
  const plan = planned !== null;
  const lead = marker + (dated ? dated[0] : planned ? planned[0] : '');
  let last = end;
  while (last > start + 1 && lines[last - 1].trim() === '') last -= 1;
  const body = [first.slice(lead.length), ...lines.slice(start + 1, last).map((line) => line.trim())].join('\n').trim();
  return {
    start, end, raw: lines.slice(start, end).join('\n'),
    day: dated ? dated[2] : null, year: dated?.[1] ? Number(dated[1]) : null, time: dated?.[3] ?? null,
    plan, lead, body,
  };
}

/** The notes' entries in the order written. */
export function notesLines(text: string): NotesLine[] {
  const lines = text.split('\n');
  const starts: number[] = [];
  lines.forEach((line, at) => {
    if (line.trim() === '') return;
    // A line indented under an entry belongs to it; any other line starts one.
    if (starts.length > 0 && /^\s/.test(line)) return;
    starts.push(at);
  });
  return starts.map((start, at) => lineOf(lines, start, starts[at + 1] ?? lines.length));
}

function tidy(lines: readonly string[]): string {
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** `which` found again in `text` by what they say, so an edit made on an older text still lands. */
function located(text: string, which: readonly NotesLine[]): NotesLine[] {
  const now = notesLines(text);
  const taken = new Set<number>();
  return which.flatMap((line) => {
    const at = now.findIndex((candidate, index) => !taken.has(index) && candidate.raw === line.raw);
    if (at < 0) return [];
    taken.add(at);
    return [now[at]];
  });
}

/** The notes without these entries. Entries no longer in the text are left alone. */
export function withoutLines(text: string, which: readonly NotesLine[]): string {
  const gone = located(text, which);
  if (gone.length === 0) return text;
  const lines = text.split('\n');
  const drop = new Set(gone.flatMap((line) => Array.from({ length: line.end - line.start }, (_, at) => line.start + at)));
  return tidy(lines.filter((_, at) => !drop.has(at)));
}

/**
 * The notes with this entry saying `body`, after the same lead (its marker,
 * day and time); an empty body takes the entry out. Null when the entry is no
 * longer in the text.
 */
export function withLineBody(text: string, line: NotesLine, body: string): string | null {
  const [now] = located(text, [line]);
  if (!now) return null;
  const said = body.trim();
  if (!said) return withoutLines(text, [now]);
  const lines = text.split('\n');
  const [first, ...more] = said.split('\n').map((part) => part.trim());
  // Lines after the first stay under the entry by being indented.
  const written = [now.lead + first, ...more.filter(Boolean).map((part) => `  ${part}`)];
  let blankTail = now.end;
  while (blankTail > now.start + 1 && lines[blankTail - 1].trim() === '') blankTail -= 1;
  return tidy([...lines.slice(0, now.start), ...written, ...lines.slice(blankTail, now.end), ...lines.slice(now.end)]);
}

/** The year a MM-DD day without one falls in: this year, or last year for a month after this one. */
function yearOf(line: NotesLine, now: Date): number {
  if (line.year !== null) return line.year;
  const month = Number(line.day!.slice(0, 2));
  return month > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
}

/** The entries grouped as the editor lists them: plans, then each day newest first, then the rest. */
export function notesGroups(lines: readonly NotesLine[], now: Date): NotesGroup[] {
  const chars = (group: readonly NotesLine[]) => group.reduce((sum, line) => sum + line.raw.length + 1, 0);
  const plans = lines.filter((line) => line.plan);
  const other = lines.filter((line) => !line.plan && line.day === null);
  const days = new Map<string, { sort: string; lines: NotesLine[] }>();
  for (const line of lines) {
    if (line.plan || line.day === null) continue;
    const sort = `${yearOf(line, now)}-${line.day}`;
    const entry = days.get(line.day) ?? { sort, lines: [] };
    entry.lines.push(line);
    days.set(line.day, entry);
  }
  return [
    ...(plans.length ? [{ key: 'plans', kind: 'plans' as const, lines: plans, chars: chars(plans) }] : []),
    ...[...days].sort(([, a], [, b]) => b.sort.localeCompare(a.sort))
      .map(([day, entry]) => ({ key: day, kind: 'day' as const, lines: entry.lines, chars: chars(entry.lines) })),
    ...(other.length ? [{ key: 'other', kind: 'other' as const, lines: other, chars: chars(other) }] : []),
  ];
}

/** A day's name in the list: Today, Yesterday, or its weekday and date ("Sat 11-21"). */
export function notesDayLabel(group: NotesGroup, now: Date): string {
  if (group.kind === 'plans') return 'Plans';
  if (group.kind === 'other') return 'Other';
  const sample = group.lines[0];
  const [month, date] = group.key.split('-').map(Number);
  const day = new Date(yearOf(sample, now), month - 1, date);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return `${day.toLocaleDateString('en-US', { weekday: 'short' })} ${group.key}`;
}
