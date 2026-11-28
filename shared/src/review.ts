/**
 * The review workbench contract: one shape for every diff source (a CR, the working tree, a commit, a
 * branch, an agent turn), the threads on its lines, the drafts a person queues before one Send, and
 * Michi's read of the change. Backend providers fill it, the Review pane and chat cards render it.
 *
 * Text that came from review service or a repository (comment bodies, descriptions, file contents) is untrusted:
 * render it as text or through the sanitized markdown renderer, and wrap it as untrusted data before it
 * reaches a model.
 */

export type ReviewSourceKind = 'cr' | 'worktree' | 'commit' | 'branch' | 'turn';

/** Which revisions a CR view compares; `from: 'base'` is the change's base. */
export interface CrRevisionPair {
  from: number | 'base';
  to: number;
}

export type ReviewSourceRef =
  | { kind: 'cr'; crId: string; pair: CrRevisionPair }
  | { kind: 'worktree'; workspaceId: string; against: 'HEAD' | 'staged' | 'upstream' }
  | { kind: 'commit'; workspaceId: string; sha: string }
  | { kind: 'branch'; workspaceId: string; base: string; head: string }
  | { kind: 'turn'; workspaceId: string; nodeId: string; turnId: string };

const CR_ID = /^CR-\d{1,12}$/;

/** A stable key for caches, drafts and Michi's reads of one source. */
export function reviewSourceKey(ref: ReviewSourceRef): string {
  switch (ref.kind) {
    case 'cr': return `cr:${ref.crId}:${ref.pair.from}..${ref.pair.to}`;
    case 'worktree': return `worktree:${ref.workspaceId}:${ref.against}`;
    case 'commit': return `commit:${ref.workspaceId}:${ref.sha}`;
    case 'branch': return `branch:${ref.workspaceId}:${ref.base}..${ref.head}`;
    case 'turn': return `turn:${ref.workspaceId}:${ref.nodeId}:${ref.turnId}`;
  }
}

export function isCrId(value: unknown): value is string {
  return typeof value === 'string' && CR_ID.test(value);
}

export type ReviewFileStatus = 'A' | 'M' | 'D' | 'R' | 'C';

export interface ReviewFile {
  /** Path inside the source; a CR file is `<Package>/<path>`. */
  path: string;
  /** Set for renames and copies. */
  oldPath?: string;
  status: ReviewFileStatus;
  /** The package of a CR file. */
  package?: string;
  additions: number;
  deletions: number;
  binary?: boolean;
  /** Lockfiles and generated output: folded by default unless a thread sits on them. */
  generated?: boolean;
  /** Rename similarity in percent. */
  similarity?: number;
  /** Set when additions and deletions couldn't be counted (e.g. between two CR revisions): show none rather than zeros. */
  countsUnknown?: true;
  /** Blob ids on each side; "viewed" is keyed to `newBlobId` and lapses when it changes. */
  oldBlobId?: string;
  newBlobId?: string;
}

export interface ReviewDiffLine {
  t: ' ' | '+' | '-';
  /** Old-side line number (context and deletions). */
  o?: number;
  /** New-side line number (context and additions). */
  n?: number;
  s: string;
}

/**
 * One file's diff. With `fullContext` the lines cover the whole file, so unchanged stretches fold and
 * expand without another request.
 */
export interface ReviewFileDiff {
  path: string;
  lines: ReviewDiffLine[];
  fullContext: boolean;
  truncated?: boolean;
  /**
   * Without full context: git's section heading of a hunk (the text after its closing `@@`), by the
   * index in `lines` where that hunk starts. Labels the fold between hunks.
   */
  headings?: { at: number; text: string }[];
}

/**
 * Where a thread sits. review service threads keep their v4 location; every thread also stores the line's text,
 * three lines of context either side and the file hash, so it can be placed again on a later revision.
 * The stored anchor is never rewritten.
 */
export interface ReviewAnchor {
  /** review service `v4:<pkg>:<path>:<beforeStart>:<afterStart>:<beforeEnd>:<afterEnd>:<revision>`. */
  remoteLocation?: string;
  path: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  /** The revision the anchor was written on (CRs). */
  revision?: number;
  lineText: string;
  contextBefore: string[];
  contextAfter: string[];
  fileHash?: string;
}

/** current: the text is on its line; moved: one best match elsewhere; changed: ambiguous or gone; missing: no file. */
export type ReviewAnchorState = 'current' | 'moved' | 'changed' | 'missing';

export interface ReviewComment {
  id: string;
  author: string;
  createdAt: number;
  /** Untrusted markdown. */
  body: string;
  isBot?: boolean;
  published: boolean;
}

export interface ReviewThread {
  id: string;
  /** Null for a CR-level thread. */
  anchor: ReviewAnchor | null;
  comments: ReviewComment[];
  resolved: boolean;
}

export type ReviewerState = 'approved' | 'changes' | 'pending';
export type ReviewCheckStatus = 'ok' | 'fail' | 'running' | 'warn' | 'skipped';

export interface CrMeta {
  crId: string;
  title: string;
  /** Untrusted markdown. */
  description: string;
  author: string;
  revisions: { n: number; createdAt: number }[];
  latest: number;
  /** `team`: a review service team, named only by its id. */
  reviewers: { login: string; state: ReviewerState; revision?: number; team?: true }[];
  packages: string[];
  checks: { name: string; status: ReviewCheckStatus; detail?: string }[];
  merged: boolean;
  /** The CR login this machine reads review service as (the Companion's CR alias, else this account): whom "For you" is for. */
  viewer?: string;
}

export interface ReviewSource {
  ref: ReviewSourceRef;
  files: ReviewFile[];
  threads: ReviewThread[];
  cr?: CrMeta;
  /** Set when some data couldn't be fetched; names what is missing. */
  partial?: { missing: string[] };
}

/* ── Drafts: every action on a card waits here until one Send ── */

export type ReviewDraftKind =
  | 'reply' | 'resolve' | 'reopen' | 'comment' | 'post' | 'desc'
  | 'fix' | 'ask'
  | 'apply' | 'dismiss';

export type ReviewDraftTarget = 'cr' | 'michi' | 'local';

/** Where a draft goes when sent: CR writes need the person's approval of the list, Michi items become the next message. */
export function reviewDraftTarget(kind: ReviewDraftKind): ReviewDraftTarget {
  switch (kind) {
    case 'reply': case 'resolve': case 'reopen': case 'comment': case 'post': case 'desc': return 'cr';
    case 'fix': case 'ask': return 'michi';
    case 'apply': case 'dismiss': return 'local';
  }
}

/** Outbox state: written before every request; `unknown` blocks further writes until a read reconciles it. */
export type ReviewDraftState = 'pending' | 'sending' | 'sent' | 'unknown' | 'failed';

export interface ReviewDraft {
  id: string;
  kind: ReviewDraftKind;
  /** reviewSourceKey of the source the draft was made on. */
  sourceKey: string;
  /** The chat this draft is sent through (the Review pane's bound chat). */
  chatNodeId: string;
  threadId?: string;
  findingId?: string;
  anchor?: ReviewAnchor;
  /** Free text for reply / comment / ask / desc; absent for toggles. */
  text?: string;
  /** A reply that uses Michi's drafted text; it keeps its AI-assisted label even after edits. */
  fromMichiDraft?: boolean;
  createdAt: number;
  state: ReviewDraftState;
  /** For CR items: where the write got to, so a retry never posts twice. */
  remoteState?: 'drafted' | 'published';
}

/* ── Michi's read of the change ── */

export type ReviewSeverity = 'block' | 'should' | 'suggest' | 'nit';
export type ReviewConfidence = 'verified' | 'likely';

export interface ReviewFinding {
  id: string;
  path: string;
  anchor: ReviewAnchor;
  severity: ReviewSeverity;
  /** verified: traced from an input to the wrong result; anything less is likely. */
  confidence: ReviewConfidence;
  title: string;
  detail: string;
  /** For verified findings: the input and the wrong result, e.g. `toMinutes('24:30') → 1470`. */
  evidence?: string;
  suggestion?: { del: string[]; add: string[] };
  draftComment?: string;
  /** The diff lines around the anchor at the revision read, for a card's mini diff (a few lines either side). */
  excerpt?: ReviewDiffLine[];
}

/** A question Michi has about the change: shown to the person, never posted. */
export interface ReviewQuestion {
  text: string;
  path?: string;
  line?: number;
}

export interface ReviewBrief {
  purpose: { text: string; sources: string[]; confidence: ReviewConfidence };
  /** Each requirement from the linked task or description, checked against the diff. */
  asks?: { ok: boolean; text: string; note?: string; source?: string }[];
  approach: { text: string; notChosen?: string; source?: string };
  /** Before and after per input; behaviour-preserving parts go in `sameBehavior`. */
  behavior: { input: string; before: string; after: string; findingId?: string }[];
  sameBehavior?: string;
  impact: { text: string; confidence: ReviewConfidence; source?: string }[];
  risk: { level: 'low' | 'med' | 'high'; text: string; watch?: string;
    /** Whether a revert is enough, or what it leaves behind. */
    rollback?: string };
  tests: { ok: boolean; text: string }[];
  /** What the CR description leaves out or contradicts. */
  descriptionGap?: string;
  effortMinutes?: number;
  focus?: string;
  checked: string[];
  notChecked: string[];
  /** Bottom layer first; `other` marks the files no part of the read mentioned ("Other changes"), last. */
  readingOrder: { path: string; note: string; other?: boolean }[];
}

export type ReviewVerdict = 'ship' | 'fix' | 'rework';

export interface ReviewRead {
  sourceKey: string;
  /** The CR revision read; a later upload makes the read stale. */
  revision?: number;
  createdAt: number;
  brief: ReviewBrief;
  findings: ReviewFinding[];
  /**
   * What became of the last round's feedback, from thread state and the interdiff. `fixed` only with
   * `evidence` (the interdiff changed the anchored line); `answered`: resolved with no code change.
   */
  priorFeedback?: ReviewPriorFeedback[];
  /** Michi's questions about the change; never posted. */
  questions?: ReviewQuestion[];
  /** full: the change as a whole; interdiff: only what changed since `fromRevision`. */
  mode?: 'full' | 'interdiff';
  fromRevision?: number;
  /** A hash of the diffs read, so a source without revisions can tell a read is stale. */
  diffHash?: string;
  /** The model that wrote the read, when known. */
  model?: string;
}

export interface ReviewPriorFeedback {
  threadId: string;
  label: string;
  /**
   * fixed: its lines, or lines next to them, changed since; resolved: resolved while the change moved
   * elsewhere; answered: resolved and nothing in the change moved since; open; gone: file left the change.
   */
  fate: 'fixed' | 'open' | 'gone' | 'answered' | 'resolved';
  /** What shows the fate: the changed line for `fixed`, the missing file for `gone`. */
  evidence?: string;
}

/** A read is stale once a later revision exists, or, for a source without revisions, once its diffs changed. */
export function isReviewReadStale(read: Pick<ReviewRead, 'revision' | 'diffHash'>,
  current: { latestRevision?: number; diffHash?: string }): boolean {
  if (read.revision !== undefined && current.latestRevision !== undefined) return current.latestRevision > read.revision;
  if (read.diffHash && current.diffHash) return read.diffHash !== current.diffHash;
  return false;
}

/** GET /review/reads/latest: the newest stored read of a source and whether one is being written. */
export interface ReviewReadStatusDto {
  sourceKey: string;
  state: 'none' | 'reading' | 'ready' | 'failed';
  read: ReviewRead | null;
  /** When the running read started. */
  startedAt?: number;
  /** Why the last read failed (state failed); a stored older read may still be there. */
  error?: string;
  /** Stable code for the failure, e.g. no_structured_model. */
  code?: string;
}

/** POST /review/reads: start a full read of `ref`, or an interdiff read from `fromRevision`. */
export interface ReviewReadStartRequest {
  ref: ReviewSourceRef;
  mode?: 'full' | 'interdiff';
  fromRevision?: number;
}

/**
 * The verdict is computed from verified findings, never written by a model: a verified blocker means
 * rework, a verified should-fix means fix-then-ship, anything else ships however many nits remain.
 */
export function computeReviewVerdict(
  findings: readonly ReviewFinding[],
  isOpen: (finding: ReviewFinding) => boolean = () => true,
): { verdict: ReviewVerdict; because: string[] } {
  const open = findings.filter((f) => f.confidence === 'verified' && isOpen(f));
  const block = open.filter((f) => f.severity === 'block');
  if (block.length) return { verdict: 'rework', because: block.map((f) => f.id) };
  const should = open.filter((f) => f.severity === 'should');
  if (should.length) return { verdict: 'fix', because: should.map((f) => f.id) };
  return { verdict: 'ship', because: [] };
}
