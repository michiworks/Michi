/**
 * The review sources provider as Michi's read's loader (read/boot.ts, registerReviewReadSourceLoader):
 * the source through the same service the Review pane reads (service.ts), then each file's diff with
 * full context. Binary and generated files are listed in the source but not read: the read shows a model
 * text, and a lockfile would spend its diff budget. A CR read goes through the same review service queue and caches
 * as the pane's, so opening a CR and reading it costs each call once.
 */

import type { ReviewFileDiff } from 'michi-shared';
import { ReviewError } from 'michi-review';
import { ReviewReadError, type ReviewReadSourceLoader } from 'michi-review';
import type { ReviewService } from './service';

/** A source that could not be read fails the read with its code (auth_expired: refresh your credentials) and safe message. */
function asReadError(error: unknown): unknown {
  return error instanceof ReviewError ? new ReviewReadError(error.status, error.code, error.message) : error;
}

export function createReviewReadSourceLoader(service: () => ReviewService): ReviewReadSourceLoader {
  return {
    async load(ref, { ownerUserId, signal }) {
      // The read's owner, as the route resolved it: its workspace is checked as a request's would be.
      const caller = { user: { id: ownerUserId, email: '' } };
      try {
        const source = await service().source(caller, ref, signal);
        const diffs: ReviewFileDiff[] = [];
        for (const file of source.files) {
          if (file.binary || file.generated) continue;
          signal.throwIfAborted();
          diffs.push(await service().file(caller, ref, file.path, signal));
        }
        return { source, diffs };
      } catch (error) {
        throw asReadError(error);
      }
    },
  };
}
