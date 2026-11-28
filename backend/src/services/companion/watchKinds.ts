/**
 * The kinds of watch (shared CompanionWatchKind), one fetcher each: what a
 * subject looks like, which source reads it, what may narrow or quiet it,
 * how many there may be. Settings (settings.ts) validate watches with these
 * rules, the agent's companion_edit_watch and the watches.update card build
 * them with watchFromInput, and the sources read their own kinds
 * (sources/cr.ts `cr.author` and `cr.rule`, sources/pipeline.ts `pipeline`).
 *
 * Adding a kind: its name in shared COMPANION_WATCH_KINDS and
 * COMPANION_WATCH_SOURCE, its rules here, its reads and drafts in the source
 * that owns it (with a first look for what a new watch brings into view, so
 * nothing already there is news), and what the panel says of it
 * (frontend companionWatchLabel).
 */

import { createHash } from 'node:crypto';
import {
  COMPANION_LIMITS,
  COMPANION_WATCH_KINDS,
  COMPANION_WATCH_SOURCE,
  companionWatchId,
  type CompanionConfigurableSource,
  type CompanionSeverity,
  type CompanionWatch,
  type CompanionWatchInput,
  type CompanionWatchKind,
  companionCrRuleText,
  companionRuleEntryKind,
} from 'michi-shared';
import { CompanionError } from './errors';

interface CompanionWatchKindSpec {
  kind: CompanionWatchKind;
  source: CompanionConfigurableSource;
  /** What the subject is, for messages: "a user alias". */
  subjectIs: string;
  /** The subject as stored, or null when it is not one. */
  subject(value: string): string | null;
  /** Takes package patterns (`packages`). */
  packages: boolean;
  /** Takes authors and reviewers (`authors`, `reviewers`): a `cr.rule`. */
  rule: boolean;
  /** Takes a notify level (`notify`); the others keep their source's own. */
  notify: boolean;
  /** How many watches of the kind there may be. */
  max: number;
}

/** A user alias: it becomes part of a URL path, so nothing else gets in. */
const ALIAS = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** A pipeline name: it reaches a tool argument and a pipeline URL. */
const PIPELINE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
/** A package name, `*` for any run of characters. */
const PACKAGE_PATTERN = /^[A-Za-z0-9*][A-Za-z0-9._*+-]{0,127}$/;
/** A whole package name (an `owners:` entry, a package a rule can read by itself). */
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
/** An directory team name: it becomes part of a permissions.amazon.com path (encoded). */
const TEAM_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$/;
const NOTIFY: readonly CompanionSeverity[] = ['now', 'digest', 'silent'];

export const COMPANION_WATCH_KIND_SPECS: Readonly<Record<CompanionWatchKind, CompanionWatchKindSpec>> = Object.freeze({
  'cr.author': {
    kind: 'cr.author',
    source: COMPANION_WATCH_SOURCE['cr.author'],
    subjectIs: 'a user alias',
    subject: (value) => asAlias(value),
    packages: true,
    rule: false,
    notify: true,
    max: COMPANION_LIMITS.maxCrAuthorWatches,
  },
  'cr.rule': {
    kind: 'cr.rule',
    source: COMPANION_WATCH_SOURCE['cr.rule'],
    subjectIs: 'the r-<hash> its authors, reviewers and packages make',
    subject: (value) => (/^r-[0-9a-f]{12}$/.test(value.trim()) ? value.trim() : null),
    packages: true,
    rule: true,
    notify: true,
    max: COMPANION_LIMITS.maxCrRuleWatches,
  },
  pipeline: {
    kind: 'pipeline',
    source: COMPANION_WATCH_SOURCE.pipeline,
    subjectIs: 'a pipeline name',
    subject: (value) => {
      const name = value.trim();
      return PIPELINE_NAME.test(name) ? name : null;
    },
    packages: false,
    rule: false,
    notify: false,
    max: COMPANION_LIMITS.maxPipelineWatch,
  },
});

/** `@caseylee` and `caseylee@example.org` are the same person; null when it is no alias. */
function asAlias(value: string): string | null {
  const alias = value.trim().toLowerCase().replace(/^@/, '').replace(/@example\.org$/, '');
  return ALIAS.test(alias) ? alias : null;
}

const invalid = (message: string) => new CompanionError(400, 'invalid_settings', message);

function shown(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  const line = text.replace(/\s+/g, ' ');
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function isCompanionWatchKind(value: unknown): value is CompanionWatchKind {
  return (COMPANION_WATCH_KINDS as readonly unknown[]).includes(value);
}

/** Trimmed, de-duplicated package patterns (case kept, matched without it). */
function parseWatchPackages(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${path} must be a list of package names`);
  const seen = new Set<string>();
  const packages: string[] = [];
  for (const entry of value) {
    const name = typeof entry === 'string' ? entry.trim() : entry;
    if (typeof name !== 'string' || !PACKAGE_PATTERN.test(name) || /^\*+$/.test(name)) {
      throw invalid(`${path}: ${shown(entry)} is not a package name (letters, digits, ".", "_", "+", "-", and "*" for any run of characters)`);
    }
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    packages.push(name);
  }
  if (packages.length > COMPANION_LIMITS.maxWatchPackages) throw invalid(`${path} can hold at most ${COMPANION_LIMITS.maxWatchPackages} packages`);
  return packages;
}

function parseNote(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid(`${path} must be text`);
  const note = value.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (Array.from(note).length > COMPANION_LIMITS.maxWatchNoteChars) throw invalid(`${path} is at most ${COMPANION_LIMITS.maxWatchNoteChars} characters`);
  return note || null;
}

/** A watch as written: what defines it, and who added it and when when known (a stored or a full one); null where it is not. */
export type CompanionWatchDraft = Omit<CompanionWatch, 'origin' | 'addedAt'> & {
  origin: CompanionWatch['origin'] | null;
  addedAt: number | null;
};

const WATCH_FIELDS = new Set(['id', 'kind', 'subject', 'packages', 'authors', 'reviewers', 'notify', 'note', 'origin', 'addedAt']);

/** One author or reviewer of a rule (CompanionRuleEntry), as stored: `me`, an alias, `team:`, `reports:` or `owners:`; null when it is none. */
export function parseRuleEntry(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (text.toLowerCase() === 'me') return 'me';
  const kind = companionRuleEntryKind(text);
  const rest = text.slice(text.indexOf(':') + 1).trim();
  if (kind === 'team') return TEAM_NAME.test(rest) ? `team:${rest}` : null;
  if (kind === 'reports') {
    const alias = asAlias(rest);
    return alias ? `reports:${alias}` : null;
  }
  if (kind === 'owners') return PACKAGE_NAME.test(rest) ? `owners:${rest}` : null;
  return asAlias(text);
}

/** A rule's authors or reviewers: each an entry, the first of the same one kept (without case). */
function parseRuleEntries(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${path} must be a list`);
  const entries: string[] = [];
  for (const item of value) {
    const entry = parseRuleEntry(item);
    if (entry === null) {
      throw invalid(`${path}: ${shown(item)} is none of: me, an alias, team:<directory team>, reports:<manager alias>, owners:<package>`);
    }
    if (!entries.some((other) => other.toLowerCase() === entry.toLowerCase())) entries.push(entry);
  }
  if (entries.length > COMPANION_LIMITS.maxRuleEntries) throw invalid(`${path} can hold at most ${COMPANION_LIMITS.maxRuleEntries} entries`);
  return entries;
}

/** A rule's subject: a hash of what it names, so the same rule is one watch however its lists are ordered or cased. */
export function ruleSubject(rule: { authors: readonly string[]; reviewers: readonly string[]; packages: readonly string[] }): string {
  const sorted = (list: readonly string[]) => list.map((entry) => entry.toLowerCase()).sort();
  const text = JSON.stringify([sorted(rule.authors), sorted(rule.reviewers), sorted(rule.packages)]);
  return `r-${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

/** A rule that names no author or reviewer has to read its packages: then none may be a pattern. */
function ruleHasAnchor(rule: { authors: readonly string[]; reviewers: readonly string[]; packages: readonly string[] }): boolean {
  return rule.authors.length > 0 || rule.reviewers.length > 0 || (rule.packages.length > 0 && rule.packages.every((name) => !name.includes('*')));
}

/** One watch entry; strict about every field. `id`, when given, must be the one kind and subject make. A `cr.rule` without an id or subject that names one person and no reviewers is that person's `cr.author` watch. */
function parseWatchEntry(value: unknown, path: string): CompanionWatchDraft {
  if (!isRecord(value)) throw invalid(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!WATCH_FIELDS.has(key)) throw invalid(`unknown setting: ${path}.${key}`);
  if (!isCompanionWatchKind(value.kind)) throw invalid(`${path}.kind must be one of: ${COMPANION_WATCH_KINDS.join(', ')}`);
  let spec = COMPANION_WATCH_KIND_SPECS[value.kind];
  const packages = parseWatchPackages(value.packages, `${path}.packages`);
  if (!spec.packages && packages.length > 0) throw invalid(`${path}.packages: a ${spec.kind} watch takes no packages`);
  let subject: string | null;
  let rule: { authors: string[]; reviewers: string[] } | null = null;
  if (spec.rule) {
    const authors = parseRuleEntries(value.authors, `${path}.authors`);
    const reviewers = parseRuleEntries(value.reviewers, `${path}.reviewers`);
    if (!ruleHasAnchor({ authors, reviewers, packages })) {
      throw invalid(`${path}: a rule needs an author, a reviewer or a whole package name (a * pattern only narrows)`);
    }
    const one = authors.length === 1 && reviewers.length === 0 && companionRuleEntryKind(authors[0]) === 'alias' ? authors[0] : null;
    if (one !== null && value.id === undefined && value.subject === undefined) {
      spec = COMPANION_WATCH_KIND_SPECS['cr.author'];
      subject = one;
    } else {
      subject = ruleSubject({ authors, reviewers, packages });
      if (value.subject !== undefined && value.subject !== subject) throw invalid(`${path}.subject must be ${subject} (what its authors, reviewers and packages make)`);
      rule = { authors, reviewers };
    }
  } else {
    if ((Array.isArray(value.authors) && value.authors.length > 0) || (Array.isArray(value.reviewers) && value.reviewers.length > 0)) {
      throw invalid(`${path}: a ${spec.kind} watch takes no authors or reviewers (a cr.rule does)`);
    }
    subject = typeof value.subject === 'string' ? spec.subject(value.subject) : null;
    if (subject === null) throw invalid(`${path}.subject must be ${spec.subjectIs}, not ${shown(value.subject)}`);
  }
  const id = companionWatchId(spec.kind, subject);
  if (value.id !== undefined && value.id !== id) throw invalid(`${path}.id must be ${id} (its kind and subject)`);
  if (value.notify !== undefined && !(NOTIFY as readonly unknown[]).includes(value.notify)) throw invalid(`${path}.notify must be one of: ${NOTIFY.join(', ')}`);
  if (!spec.notify && value.notify !== undefined && value.notify !== 'digest') throw invalid(`${path}.notify: a ${spec.kind} watch keeps its source's own levels`);
  if (value.origin !== undefined && value.origin !== 'user' && value.origin !== 'agent') throw invalid(`${path}.origin must be user or agent`);
  if (value.addedAt !== undefined && (typeof value.addedAt !== 'number' || !Number.isFinite(value.addedAt) || value.addedAt < 0)) {
    throw invalid(`${path}.addedAt must be a time in milliseconds`);
  }
  return {
    id,
    kind: spec.kind,
    subject,
    packages,
    ...(rule ?? {}),
    notify: (value.notify as CompanionSeverity | undefined) ?? 'digest',
    note: parseNote(value.note, `${path}.note`),
    origin: (value.origin as CompanionWatch['origin'] | undefined) ?? null,
    addedAt: (value.addedAt as number | undefined) ?? null,
  };
}

/** Each kind within its limit (COMPANION_WATCH_KIND_SPECS max). */
function checkWatchLimits(watches: readonly Pick<CompanionWatch, 'kind'>[], path: string): void {
  for (const kind of COMPANION_WATCH_KINDS) {
    const count = watches.filter((watch) => watch.kind === kind).length;
    const { max } = COMPANION_WATCH_KIND_SPECS[kind];
    if (count > max) throw invalid(`${path} can hold at most ${max} ${kind} watches`);
  }
}

/** A list of watch entries (a patch's): strict, one entry per id, each kind within its limit. */
export function parseWatchList(value: unknown, path: string): CompanionWatchDraft[] {
  if (!Array.isArray(value)) throw invalid(`${path} must be a list of watches`);
  const watches: CompanionWatchDraft[] = [];
  value.forEach((entry, index) => {
    const watch = parseWatchEntry(entry, `${path}[${index}]`);
    if (watches.some((other) => other.id === watch.id)) throw invalid(`${path}: ${watch.id} is listed twice`);
    watches.push(watch);
  });
  checkWatchLimits(watches, path);
  return watches;
}

/** Stored watches: every readable entry, the first of an id, within the limits; the rest is dropped (a hand edit, an older or newer version). */
export function readStoredWatches(value: unknown): CompanionWatch[] {
  if (!Array.isArray(value)) return [];
  const watches: CompanionWatch[] = [];
  for (const entry of value) {
    let watch: CompanionWatchDraft;
    try {
      watch = parseWatchEntry(entry, 'watches');
    } catch {
      continue;
    }
    if (watches.some((other) => other.id === watch.id)) continue;
    if (watches.filter((other) => other.kind === watch.kind).length >= COMPANION_WATCH_KIND_SPECS[watch.kind].max) continue;
    watches.push({ ...watch, origin: watch.origin ?? 'user', addedAt: watch.addedAt ?? 0 });
  }
  return watches;
}

/** A draft made whole: who added it and when from the watch of the same id it replaces, else `origin` and `now`. */
export function settleWatch(draft: CompanionWatchDraft, previous: readonly CompanionWatch[], origin: CompanionWatch['origin'], now: number): CompanionWatch {
  const before = previous.find((watch) => watch.id === draft.id);
  return { ...draft, origin: draft.origin ?? before?.origin ?? origin, addedAt: draft.addedAt ?? before?.addedAt ?? Math.floor(now) };
}

/** A watch the agent or a card asks for (CompanionWatchInput), checked as a settings entry would be. */
export function parseWatchInput(value: unknown, path: string): CompanionWatchDraft {
  if (!isRecord(value)) throw invalid(`${path} must be an object`);
  const { kind, subject, packages, authors, reviewers, notify, note } = value as Partial<CompanionWatchInput> & Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!['kind', 'subject', 'packages', 'authors', 'reviewers', 'notify', 'note'].includes(key)) throw invalid(`unknown field: ${path}.${key}`);
  }
  // A rule's subject is what its parts make: one the caller sends is left out, so a one-person rule can become their cr.author watch.
  return parseWatchEntry({
    kind,
    ...(kind === 'cr.rule' ? {} : { subject }),
    ...(packages !== undefined ? { packages } : {}),
    ...(authors !== undefined ? { authors } : {}),
    ...(reviewers !== undefined ? { reviewers } : {}),
    ...(notify !== undefined ? { notify } : {}),
    ...(note !== undefined ? { note } : {}),
  }, path);
}

/**
 * The watches after adding (replacing by id) and removing: the order kept,
 * a new one last. Who added a replaced watch and when stay its own.
 */
export function updatedWatches(current: readonly CompanionWatch[], add: readonly CompanionWatchDraft[], remove: readonly string[], origin: CompanionWatch['origin'], now: number): CompanionWatch[] {
  const removed = new Set(remove);
  const next = current.filter((watch) => !removed.has(watch.id));
  for (const draft of add) {
    const settled = settleWatch(draft, current, origin, now);
    const at = next.findIndex((watch) => watch.id === settled.id);
    if (at >= 0) next[at] = settled;
    else next.push(settled);
  }
  return next;
}

/** `*` matches any run of characters; the rest literally, without case. */
function packageRegex(pattern: string): RegExp {
  const body = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${body}$`, 'i');
}

/** What a watch is, in Michi's words: "CRs by caseylee in ExampleCatalogService*", "the pipeline Foo". */
export function describeWatch(watch: Pick<CompanionWatch, 'kind' | 'subject' | 'packages' | 'authors' | 'reviewers'>): string {
  if (watch.kind === 'pipeline') return `the pipeline ${watch.subject}`;
  if (watch.kind === 'cr.rule') return companionCrRuleText(watch);
  return watch.packages.length > 0 ? `CRs by ${watch.subject} in ${watch.packages.join(', ')}` : `CRs by ${watch.subject}`;
}
