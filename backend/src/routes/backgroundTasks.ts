import express from 'express';
import { BACKGROUND_TASK_LIMITS, clampText } from 'michi-shared';
import { BackgroundTaskError, type BackgroundTaskRegistry } from '../services/backgroundTaskRegistry';
import { workflowRunOwner } from './workflowRunScope';

/**
 * A chat's background commands (shells and Monitor watches its agent left
 * running; services/backgroundTaskRegistry.ts). Their list arrives on the
 * workflow-runs feed; these read one's output and stop it:
 *
 *   GET  /background-tasks/:nodeId/:taskId/output   the end of its output
 *   POST /background-tasks/:nodeId/:taskId/stop     stop a running one
 *
 * Owner-scoped: the registry holds each owner's nodes apart, so another
 * owner's node reads as not found.
 */

export interface BackgroundTaskRouteDeps {
  registry: BackgroundTaskRegistry;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= BACKGROUND_TASK_LIMITS.idLength;

function fail(res: express.Response, error: unknown): void {
  if (error instanceof BackgroundTaskError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  // The agent process refused or did not answer in time.
  const message = error instanceof Error ? error.message : String(error);
  res.status(502).json({ error: clampText(message, 300) ?? 'The agent process did not answer' });
}

export function setupBackgroundTaskRoutes(deps: BackgroundTaskRouteDeps): express.Router {
  const router = express.Router();

  const target = (req: express.Request, res: express.Response): { ownerUserId: string; nodeId: string; taskId: string } | null => {
    const ownerUserId = workflowRunOwner(req);
    if (!ownerUserId) { res.status(401).json({ error: 'unauthorized' }); return null; }
    const { nodeId, taskId } = req.params;
    if (!validId(nodeId) || !validId(taskId)) { res.status(400).json({ error: 'invalid id' }); return null; }
    return { ownerUserId, nodeId, taskId };
  };

  router.get('/background-tasks/:nodeId/:taskId/output', async (req, res) => {
    const at = target(req, res);
    if (!at) return;
    try {
      const output = await deps.registry.output(at.ownerUserId, at.nodeId, at.taskId);
      const cut = output.output.length > BACKGROUND_TASK_LIMITS.output;
      res.set('Cache-Control', 'no-store').json({
        output: cut ? output.output.slice(-BACKGROUND_TASK_LIMITS.output) : output.output,
        totalBytes: output.totalBytes,
        truncated: output.truncated || cut,
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/background-tasks/:nodeId/:taskId/stop', async (req, res) => {
    const at = target(req, res);
    if (!at) return;
    try {
      await deps.registry.stop(at.ownerUserId, at.nodeId, at.taskId);
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
