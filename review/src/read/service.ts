/**
 * Starting and serving Michi's reads. A read runs in the background (two
 * model calls can take minutes); the Overview asks for the source's status
 * until it is ready. One read per owner and source runs at a time, at most
 * MAX_RUNNING in all. A failure is kept in memory beside the newest stored
 * read, which stays served.
 *
 * A CR read loads, besides the pair it reads, the interdiff from each earlier
 * revision a thread sits on (at most PRIOR_INTERDIFFS), so earlier feedback
 * can be called fixed only on evidence. An interdiff read (automatic reads)
 * loads only what changed since `fromRevision`, and is stored under the CR's
 * base pair, where the Review pane looks for it.
 */

import {
  reviewSourceKey, type ReviewFileDiff, type ReviewRead, type ReviewReadStartRequest, type ReviewReadStatusDto, type ReviewSourceRef,
} from 'michi-shared';
import { ReviewError } from '../errors';
import { silentReviewLog, type ReviewLog } from '../host';
import { runReviewRead } from './pipeline';
import { ReviewReadError, type ReviewReadModel, type ReviewReadOrigin, type ReviewReadSourceLoader } from './types';

const MAX_RUNNING = 3;
const PRIOR_INTERDIFFS = 3;
/** How long a read may run in all before it is stopped. */
const READ_DEADLINE_MS = 12 * 60_000;

/** Where reads are kept, per owner (Michi: data.db, services/review/read/repository.ts). */
export interface ReviewReadStore {
  save(ownerUserId: string, ref: ReviewSourceRef, read: ReviewRead, origin: ReviewReadOrigin): void;
  latest(ownerUserId: string, sourceKey: string): ReviewRead | null;
}

export interface ReviewReadServiceDeps {
  /** The review sources provider; null until one is registered. */
  loader(): ReviewReadSourceLoader | null;
  /** The model for an owner; throws ReviewReadError when none can read (e.g. no structured call). */
  model(ownerUserId: string): ReviewReadModel;
  store: ReviewReadStore;
  log?: ReviewLog;
  now?: () => number;
}

interface Job {
  origin: ReviewReadOrigin;
  startedAt: number;
  controller: AbortController;
  done: Promise<void>;
  /** Stopped by the stop switch: it ends without a failure. */
  stopped: boolean;
}

export interface ReviewReadStartOptions {
  origin?: ReviewReadOrigin;
  /** Called once the read is stored (ok) or has failed; not for a read that was stopped. */
  onSettled?(ok: boolean): void;
}

const jobKey = (ownerUserId: string, sourceKey: string) => `${ownerUserId}\0${sourceKey}`;

/** Where a read is stored: an interdiff read of a CR goes with the CR's base pair. */
function storageRef(request: ReviewReadStartRequest): ReviewSourceRef {
  const { ref } = request;
  if (ref.kind === 'cr' && request.mode === 'interdiff') return { kind: 'cr', crId: ref.crId, pair: { from: 'base', to: ref.pair.to } };
  return ref;
}

/** What is loaded for the read itself. */
function loadRef(request: ReviewReadStartRequest): ReviewSourceRef {
  const { ref } = request;
  if (ref.kind === 'cr' && request.mode === 'interdiff') return { kind: 'cr', crId: ref.crId, pair: { from: request.fromRevision!, to: ref.pair.to } };
  return ref;
}

export function validateStartRequest(body: unknown): ReviewReadStartRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReviewReadError(400, 'invalid_request', 'Request body must be a JSON object');
  const { ref, mode, fromRevision, ...rest } = body as Record<string, unknown>;
  const extra = Object.keys(rest)[0];
  if (extra !== undefined) throw new ReviewReadError(400, 'invalid_request', `Unknown field: ${extra}`);
  if (mode !== undefined && mode !== 'full' && mode !== 'interdiff') throw new ReviewReadError(400, 'invalid_request', 'mode must be full or interdiff');
  const parsed = parseRef(ref);
  if (mode === 'interdiff') {
    if (parsed.kind !== 'cr') throw new ReviewReadError(400, 'invalid_request', 'Only a CR has an interdiff read');
    if (typeof fromRevision !== 'number' || !Number.isInteger(fromRevision) || fromRevision < 1 || fromRevision >= parsed.pair.to) {
      throw new ReviewReadError(400, 'invalid_request', 'fromRevision must be an earlier revision');
    }
    return { ref: parsed, mode, fromRevision };
  }
  if (fromRevision !== undefined) throw new ReviewReadError(400, 'invalid_request', 'fromRevision is for an interdiff read');
  return { ref: parsed, ...(mode ? { mode } : {}) };
}

const ID = /^[A-Za-z0-9._@/-]{1,200}$/;
const id = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !ID.test(value)) throw new ReviewReadError(400, 'invalid_request', `ref.${field} is not valid`);
  return value;
};
const revision = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000) throw new ReviewReadError(400, 'invalid_request', `ref.${field} must be a revision number`);
  return value;
};

function parseRef(value: unknown): ReviewSourceRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReviewReadError(400, 'invalid_request', 'ref must be a review source');
  const ref = value as Record<string, unknown>;
  switch (ref.kind) {
    case 'cr': {
      if (typeof ref.crId !== 'string' || !/^CR-\d{1,12}$/.test(ref.crId)) throw new ReviewReadError(400, 'invalid_request', 'ref.crId must be a CR id');
      const pair = ref.pair as Record<string, unknown> | undefined;
      if (!pair || typeof pair !== 'object') throw new ReviewReadError(400, 'invalid_request', 'ref.pair is required');
      const to = revision(pair.to, 'pair.to');
      const from = pair.from === 'base' ? 'base' as const : revision(pair.from, 'pair.from');
      if (from !== 'base' && from >= to) throw new ReviewReadError(400, 'invalid_request', 'ref.pair.from must be before pair.to');
      return { kind: 'cr', crId: ref.crId, pair: { from, to } };
    }
    case 'worktree': {
      if (ref.against !== 'HEAD' && ref.against !== 'staged' && ref.against !== 'upstream') throw new ReviewReadError(400, 'invalid_request', 'ref.against is not valid');
      return { kind: 'worktree', workspaceId: id(ref.workspaceId, 'workspaceId'), against: ref.against };
    }
    case 'commit': {
      if (typeof ref.sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(ref.sha)) throw new ReviewReadError(400, 'invalid_request', 'ref.sha must be a commit');
      return { kind: 'commit', workspaceId: id(ref.workspaceId, 'workspaceId'), sha: ref.sha };
    }
    case 'branch':
      return { kind: 'branch', workspaceId: id(ref.workspaceId, 'workspaceId'), base: id(ref.base, 'base'), head: id(ref.head, 'head') };
    case 'turn':
      return { kind: 'turn', workspaceId: id(ref.workspaceId, 'workspaceId'), nodeId: id(ref.nodeId, 'nodeId'), turnId: id(ref.turnId, 'turnId') };
    default:
      throw new ReviewReadError(400, 'invalid_request', 'ref.kind is not a review source');
  }
}

export class ReviewReadService {
  private readonly jobs = new Map<string, Job>();
  private readonly failures = new Map<string, { error: string; code: string }>();
  private readonly store: ReviewReadStore;
  private readonly now: () => number;
  private readonly log: ReviewLog;

  constructor(private readonly deps: ReviewReadServiceDeps) {
    this.store = deps.store;
    this.log = deps.log ?? silentReviewLog;
    this.now = deps.now ?? Date.now;
  }

  status(ownerUserId: string, sourceKey: string): ReviewReadStatusDto {
    const key = jobKey(ownerUserId, sourceKey);
    const read = this.store.latest(ownerUserId, sourceKey);
    const job = this.jobs.get(key);
    if (job) return { sourceKey, state: 'reading', read, startedAt: job.startedAt };
    // A failure is always the newest attempt: starting a read clears the last one.
    const failure = this.failures.get(key);
    if (failure) return { sourceKey, state: 'failed', read, error: failure.error, code: failure.code };
    return { sourceKey, state: read ? 'ready' : 'none', read };
  }

  /** Starts a read unless one of the source runs already; throws ReviewReadError when it cannot start. */
  start(ownerUserId: string, request: ReviewReadStartRequest, options: ReviewReadStartOptions = {}): ReviewReadStatusDto {
    const stored = storageRef(request);
    const sourceKey = reviewSourceKey(stored);
    const key = jobKey(ownerUserId, sourceKey);
    if (this.jobs.has(key)) return this.status(ownerUserId, sourceKey);
    if (this.jobs.size >= MAX_RUNNING) throw new ReviewReadError(429, 'busy', 'Michi is reading other changes; try again shortly');
    const loader = this.deps.loader();
    if (!loader) throw new ReviewReadError(503, 'no_source_provider', 'Review sources are not available on this server');
    const model = this.deps.model(ownerUserId);
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(new ReviewReadError(504, 'timeout', 'The read took too long')), READ_DEADLINE_MS);
    deadline.unref?.();
    const origin = options.origin ?? 'open';
    const job: Job = { origin, startedAt: this.now(), controller, done: Promise.resolve(), stopped: false };
    this.jobs.set(key, job);
    this.failures.delete(key);
    job.done = this.run(ownerUserId, request, stored, sourceKey, loader, model, controller.signal, origin)
      .then(() => options.onSettled?.(true))
      .catch((caught: unknown) => {
        if (job.stopped) return;
        const error = controller.signal.aborted ? controller.signal.reason : caught;
        const message = error instanceof Error ? error.message : String(error);
        const { code, error: said } = failureOf(error);
        this.failures.set(key, { error: said, code });
        this.log('warn', 'scheduler', 'review read failed', { sourceKey, origin, code, err: message });
        options.onSettled?.(false);
      })
      .finally(() => {
        clearTimeout(deadline);
        if (this.jobs.get(key) === job) this.jobs.delete(key);
      });
    return { sourceKey, state: 'reading', read: this.store.latest(ownerUserId, sourceKey), startedAt: job.startedAt };
  }

  /** The stop switch: stops running reads of one origin (or all), which then leave no failure behind. */
  stop(origin?: ReviewReadOrigin): void {
    for (const job of this.jobs.values()) {
      if (origin && job.origin !== origin) continue;
      job.stopped = true;
      job.controller.abort(new Error('Stopped'));
    }
  }

  /** For tests and shutdown: every running read settled. */
  async idle(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((job) => job.done));
  }

  private async run(ownerUserId: string, request: ReviewReadStartRequest, stored: ReviewSourceRef, sourceKey: string,
    loader: ReviewReadSourceLoader, model: ReviewReadModel, signal: AbortSignal, origin: ReviewReadOrigin): Promise<void> {
    let loaded: Awaited<ReturnType<ReviewReadSourceLoader['load']>>;
    try {
      loaded = await loader.load(loadRef(request), { ownerUserId, signal });
    } catch (error) {
      // A load failure is the change's, not the model's: keep ReviewErrors, name anything else as unavailable.
      if (signal.aborted || error instanceof ReviewError || error instanceof ReviewReadError) throw error;
      throw new ReviewError('unavailable', error instanceof Error ? error.message : String(error));
    }
    const { source, diffs } = loaded;
    signal.throwIfAborted();
    const interdiffs = request.mode === 'interdiff' ? undefined : await this.priorInterdiffs(loader, source.ref, source.threads, ownerUserId, signal);
    const { read, trace } = await runReviewRead({
      source, diffs, interdiffs,
      mode: request.mode ?? 'full',
      ...(request.fromRevision !== undefined ? { fromRevision: request.fromRevision } : {}),
    }, model, { signal, now: this.now });
    signal.throwIfAborted();
    this.store.save(ownerUserId, stored, { ...read, sourceKey }, origin);
    this.log('info', 'scheduler', 'review read stored', { sourceKey, origin, findings: read.findings.length, ...trace });
  }

  private async priorInterdiffs(loader: ReviewReadSourceLoader, ref: ReviewSourceRef, threads: { anchor: { revision?: number } | null }[],
    ownerUserId: string, signal: AbortSignal): Promise<Map<number, readonly ReviewFileDiff[]> | undefined> {
    if (ref.kind !== 'cr') return undefined;
    const to = ref.pair.to;
    const revisions = [...new Set(threads.map((thread) => thread.anchor?.revision).filter((r): r is number => typeof r === 'number' && r >= 1 && r < to))]
      .sort((a, b) => b - a).slice(0, PRIOR_INTERDIFFS);
    const out = new Map<number, readonly ReviewFileDiff[]>();
    for (const from of revisions) {
      try {
        out.set(from, (await loader.load({ kind: 'cr', crId: ref.crId, pair: { from, to } }, { ownerUserId, signal })).diffs);
      } catch (error) {
        signal.throwIfAborted();
        // Without it, no thread written on `from` is called fixed.
        this.log('debug', 'scheduler', 'review read: interdiff unavailable', { crId: ref.crId, from, to, err: error instanceof Error ? error.message : String(error) });
      }
    }
    return out;
  }
}

/**
 * Why a read failed, as a stable code and a short sentence the Overview shows. A ReviewReadError keeps its
 * own words; loading the change and the model call each get a category, and nothing else from the error
 * text (which can carry paths or a provider's details) reaches the user.
 */
export function failureOf(error: unknown): { code: string; error: string } {
  if (error instanceof ReviewReadError) return { code: error.code, error: error.message };
  if (error instanceof ReviewError) {
    if (error.code === 'auth_expired') return { code: 'auth_expired', error: 'Authentication sign-in expired' };
    if (error.code === 'not_found') return { code: 'source_not_found', error: 'The change could not be found' };
    return { code: 'source_unavailable', error: 'The change could not be loaded' };
  }
  const text = error instanceof Error ? error.message : String(error);
  if (/(?:sign-in|session) (?:has )?expired\b/i.test(text)) return { code: 'auth_expired', error: 'Authentication sign-in expired' };
  if (/credential|unauthori[sz]ed|forbidden|expired ?token|token[^.]*expired|not (signed|logged) in/i.test(text)) return { code: 'runtime_credentials', error: 'The model runtime is not signed in' };
  if (/schema|did not match|invalid json|unexpected token/i.test(text)) return { code: 'invalid_answer', error: 'The model\'s answer could not be used' };
  return { code: 'model_error', error: 'The model call failed' };
}
