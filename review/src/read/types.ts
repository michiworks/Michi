/**
 * Michi's read of a change (backend/src/services/review/read/): the narrow
 * input a read takes, the source loader that fills it (the review sources
 * provider), and the model port the read's two calls go through.
 */

import type { ReviewFileDiff, ReviewSource, ReviewSourceRef } from 'michi-shared';

/** One read's input: the source (files, threads, CR facts) and its diffs at the revision read. */
export interface ReviewReadInput {
  source: ReviewSource;
  diffs: readonly ReviewFileDiff[];
  /**
   * For a CR: the interdiff from each earlier revision a thread was written on to the revision read,
   * keyed by that earlier revision. Without one, no earlier thread can be called fixed.
   */
  interdiffs?: ReadonlyMap<number, readonly ReviewFileDiff[]>;
  /** The task the change says it implements (untrusted text). */
  task?: { id: string; title: string; body: string } | null;
  /** interdiff: `diffs` hold only what changed since `fromRevision`. Default full. */
  mode?: 'full' | 'interdiff';
  fromRevision?: number;
}

/** Fills a read's source and diffs; the review sources provider implements it. */
export interface ReviewReadSourceLoader {
  load(ref: ReviewSourceRef, ctx: { ownerUserId: string; signal: AbortSignal }): Promise<{ source: ReviewSource; diffs: ReviewFileDiff[] }>;
}

export type ReviewReadStage = 'finder' | 'verifier';

export interface ReviewModelCall {
  stage: ReviewReadStage;
  system: string;
  prompt: string;
  /** JSON Schema of the answer; the pipeline validates the value either way. */
  schema: Record<string, unknown>;
  signal: AbortSignal;
}

/**
 * The model behind a read. Implementations give it no tools at all: the read is read-only because the
 * call it makes cannot write, not because a prompt asks it not to (runtimeModel.ts).
 */
export interface ReviewReadModel {
  complete(call: ReviewModelCall): Promise<{ value: unknown; model: string | null }>;
}

/** A model answer that does not match its schema. */
export class ReviewReadAnswerError extends Error {
  constructor(readonly stage: ReviewReadStage, readonly problems: string[]) {
    super(`${stage} answer is not valid: ${problems.slice(0, 5).join('; ')}`);
  }
}

/** A read that cannot start or finish, with a code the route answers with. */
export class ReviewReadError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Who started a read: the person opening the Overview, or Michi's automatic reads. */
export type ReviewReadOrigin = 'open' | 'auto';
