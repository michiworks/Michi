import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { ReviewSourceRef } from 'michi-shared';
import { ReviewError } from 'michi-review';
import { parseReviewFilePath, parseReviewSourceRef, parseReviewSourceRequest, type ReviewService, type ReviewSourceRequest } from '../services/review/service';
import { localOnlyGuard } from './middleware/localOnly';
import { requireRequestAccess } from './middleware/sessionAccess';

/** CR reads run with this machine's review provider and Authentication: only its own app, or its authenticated remote owner, may ask. */
const crLocalOnly = localOnlyGuard('CR review requires local or authenticated remote access', { allowAuthenticatedRemote: true });

function fail(res: Response, error: unknown): void {
  if (res.headersSent) return;
  if (error instanceof ReviewError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(500).json({ error: 'The review source could not be read', code: 'internal' });
}

/**
 * The parsed ref on res.locals; a CR ref also passes the local-only guards (a cloud backend has no CR
 * route). `latestCr`: a CR may leave out its pair (GET /review/source only).
 */
const withRef = (latestCr: boolean): RequestHandler => (req, res, next) => {
  let ref: ReviewSourceRequest;
  try {
    ref = latestCr ? parseReviewSourceRequest(req.query.ref) : parseReviewSourceRef(req.query.ref);
  } catch (error) {
    fail(res, error);
    return;
  }
  res.locals.reviewRef = ref;
  if (ref.kind !== 'cr') {
    next();
    return;
  }
  if (process.env.MICHI_CLOUD === '1') {
    res.status(404).json({ error: 'CR sources are not available on this server', code: 'not_found' });
    return;
  }
  const [host, control] = crLocalOnly;
  host(req, res, (error?: unknown) => (error ? next(error) : control(req, res, next as NextFunction)));
};

function abortOnClose(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  return controller.signal;
}

/**
 * GET /review/source?ref=<ReviewSourceRef JSON> → ReviewSource (a CR ref without `pair` reads base..latest,
 *   and the answer's `ref` names the pair read)
 * GET /review/file?ref=<ReviewSourceRef JSON>&path=<path in the source> → ReviewFileDiff (full context)
 *
 * The read side of the review workbench (services/review/service.ts): a CR (read-only through
 * review provider), the working tree, a commit, a branch or an agent turn. Behind the session gate; local
 * refs resolve their workspace through the same owner-checked root as routes/diff.ts, CR refs pass the
 * local-only guard and are absent on a cloud backend. 400 for a malformed ref, id or path; 404 for an
 * unknown workspace, turn, CR, revision or file; 424 when a dependency could not answer, with `code`
 * auth_expired (refresh your credentials), unavailable (review provider missing or not starting) or upstream_error (review service
 * or git answered something unreadable). Never cached by HTTP. A request that goes away stops waiting.
 */
export function setupReviewRoutes(deps: { service: () => ReviewService }): Router {
  const router = Router();

  router.get('/review/source', requireRequestAccess, withRef(true), async (req: Request, res: Response) => {
    const signal = abortOnClose(res);
    try {
      const source = await deps.service().source(req, res.locals.reviewRef as ReviewSourceRequest, signal);
      res.set('Cache-Control', 'no-store').json(source);
    } catch (error) {
      fail(res, error);
    }
  });

  router.get('/review/file', requireRequestAccess, withRef(false), async (req: Request, res: Response) => {
    let filePath: string;
    try {
      filePath = parseReviewFilePath(req.query.path);
    } catch (error) {
      fail(res, error);
      return;
    }
    const signal = abortOnClose(res);
    try {
      const diff = await deps.service().file(req, res.locals.reviewRef as ReviewSourceRef, filePath, signal);
      res.set('Cache-Control', 'no-store').json(diff);
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
