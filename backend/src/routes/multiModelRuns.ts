import express, { type Request, type Response } from 'express';
import {
  chatPermissionChoiceParts,
  isChatPermissionChoice,
  isGraphStepId,
  parseMultiModelModelPick,
  parseMultiModelPlanEdit,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import type { StepInspection, StepPart } from '../services/multiModel/graph/stepInspection';
import { MultiModelError, type MultiModelOrchestrator } from '../services/multiModel/orchestrator';
import type { WorkflowRunHub } from '../services/workflowRunHub';
import { workflowRunOwner, workflowWorkspaceScope } from './workflowRunScope';

/**
 * Multi-model runs (services/multiModel/): the plan card's and the drawer's
 * commands. Approvals go through the generic
 * POST /workflow-runs/:id/approvals/:approvalId.
 *
 *   GET   /multi-model/ready-models?workspaceId=         ready runtimes/models
 *   PATCH /multi-model-runs/:runId/plan                  MultiModelPlanEdit
 *   POST  /multi-model-runs/:runId/start | cancel | stop | retry
 *   POST  /multi-model-runs/:runId/threads/:key/stop | retry
 *   POST  /multi-model-runs/:runId/threads/:key/replace  { pick }
 *
 * A workflow plan (plan v2) shares cancel, stop and retry, and has:
 *
 *   POST  /multi-model-runs/:runId/start                 { expectedRevision, autonomy, budgetTokens? }
 *   POST  /multi-model-runs/:runId/steps/:stepId/skip
 *   POST  /multi-model-runs/:runId/budget/continue
 *   GET   /multi-model-runs/:runId/steps/:stepId?part=&cursor=&limitBytes=
 *         a StepPartPage; without part, the StepDetail
 *   POST  /multi-model-runs/:runId/preset-draft/confirm | discard   { draftRevision }
 *         the save card's answer to the preset the agent drafted from the run
 *
 * Every run lookup is owner-scoped: another owner's run is 404.
 */

export interface MultiModelRunRouteDeps {
  orchestrator: Pick<MultiModelOrchestrator, 'readyModelsFor' | 'editPlan' | 'startRun' | 'cancelProposal' | 'stopAll'
    | 'retryRun' | 'stopThread' | 'retryThread' | 'replaceThread' | 'startRunV2' | 'skipStep' | 'continueBudget'
    | 'confirmPresetDraft' | 'discardPresetDraft'> & {
    inspection: Pick<StepInspection, 'stepDetail' | 'pagePart'>;
  };
  hub: Pick<WorkflowRunHub, 'workspaceOwnedBy'>;
}

const THREAD_KEY = /^[at][1-9][0-9]?$/;

type StartV2 = Parameters<MultiModelOrchestrator['startRunV2']>[2];

/** A workflow plan's Start body; null when it is not one (a multi-model plan's Start sends none), undefined when malformed. */
function parseStartV2(body: unknown): StartV2 | null | undefined {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (raw.expectedRevision === undefined && raw.autonomy === undefined) return null;
  if (!Number.isSafeInteger(raw.expectedRevision) || !isChatPermissionChoice(raw.autonomy)
    || (raw.budgetTokens !== undefined && typeof raw.budgetTokens !== 'number')) return undefined;
  return {
    expectedRevision: raw.expectedRevision as number,
    autonomy: chatPermissionChoiceParts(raw.autonomy),
    ...(raw.budgetTokens !== undefined ? { budgetTokens: raw.budgetTokens as number } : {}),
  };
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof MultiModelError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(502).json({ error: error instanceof Error ? error.message : 'The run rejected the request' });
}

export function setupMultiModelRunRoutes(deps: MultiModelRunRouteDeps): express.Router {
  const router = express.Router();
  const { orchestrator } = deps;

  /** Run a command for the request's owner and answer `{ run }`. */
  const command = (req: Request, res: Response, call: (ownerUserId: string) => Promise<WorkflowRunDtoV1>): void => {
    const ownerUserId = workflowRunOwner(req);
    if (!ownerUserId) { res.status(401).json({ error: 'unauthorized' }); return; }
    call(ownerUserId).then((run) => { res.json({ run }); }, (error) => sendError(res, error));
  };

  /** The `:stepId` param, or null after answering 400. */
  const graphStepId = (req: Request, res: Response): string | null => {
    const stepId = req.params.stepId;
    if (isGraphStepId(stepId)) return stepId;
    res.status(400).json({ error: 'Invalid step id' });
    return null;
  };

  /** The body's `draftRevision` (the draft the save card answers), or null after answering 400. */
  const draftRevision = (req: Request, res: Response): number | null => {
    const revision: unknown = req.body?.draftRevision;
    if (Number.isSafeInteger(revision) && (revision as number) >= 1) return revision as number;
    res.status(400).json({ error: 'Invalid draft revision' });
    return null;
  };

  /** The `:key` param, or null after answering 400. */
  const threadKey = (req: Request, res: Response): string | null => {
    const key = req.params.key;
    if (typeof key === 'string' && THREAD_KEY.test(key)) return key;
    res.status(400).json({ error: 'Invalid thread key' });
    return null;
  };

  router.get('/multi-model/ready-models', (req, res) => {
    const scope = workflowWorkspaceScope(req, res, deps.hub);
    if (!scope) return;
    orchestrator.readyModelsFor(scope.ownerUserId, scope.workspaceId).then((dto) => { res.json(dto); }, (error) => sendError(res, error));
  });

  router.patch('/multi-model-runs/:runId/plan', (req, res) => {
    const edit = parseMultiModelPlanEdit(req.body);
    if (!edit) { res.status(400).json({ error: 'Invalid plan edit' }); return; }
    command(req, res, (owner) => orchestrator.editPlan(owner, req.params.runId, edit));
  });

  router.post('/multi-model-runs/:runId/start', (req, res) => {
    const start = parseStartV2(req.body);
    if (start === undefined) { res.status(400).json({ error: 'Invalid start' }); return; }
    command(req, res, (owner) => (start ? orchestrator.startRunV2(owner, req.params.runId, start) : orchestrator.startRun(owner, req.params.runId)));
  });
  router.post('/multi-model-runs/:runId/cancel', (req, res) => command(req, res, (owner) => orchestrator.cancelProposal(owner, req.params.runId)));
  router.post('/multi-model-runs/:runId/stop', (req, res) => command(req, res, (owner) => orchestrator.stopAll(owner, req.params.runId)));
  router.post('/multi-model-runs/:runId/retry', (req, res) => command(req, res, (owner) => orchestrator.retryRun(owner, req.params.runId)));

  router.post('/multi-model-runs/:runId/threads/:key/stop', (req, res) => {
    const key = threadKey(req, res);
    if (key) command(req, res, (owner) => orchestrator.stopThread(owner, req.params.runId, key));
  });

  router.post('/multi-model-runs/:runId/threads/:key/retry', (req, res) => {
    const key = threadKey(req, res);
    if (key) command(req, res, (owner) => orchestrator.retryThread(owner, req.params.runId, key));
  });

  router.post('/multi-model-runs/:runId/threads/:key/replace', (req, res) => {
    const key = threadKey(req, res);
    if (!key) return;
    const pick = parseMultiModelModelPick(req.body?.pick);
    if (!pick) { res.status(400).json({ error: 'Invalid model pick' }); return; }
    command(req, res, (owner) => orchestrator.replaceThread(owner, req.params.runId, key, pick));
  });

  router.post('/multi-model-runs/:runId/steps/:stepId/skip', (req, res) => {
    const stepId = graphStepId(req, res);
    if (stepId) command(req, res, (owner) => orchestrator.skipStep(owner, req.params.runId, stepId));
  });

  router.post('/multi-model-runs/:runId/budget/continue', (req, res) => command(req, res, (owner) => orchestrator.continueBudget(owner, req.params.runId)));

  router.post('/multi-model-runs/:runId/preset-draft/confirm', (req, res) => {
    const revision = draftRevision(req, res);
    if (revision !== null) command(req, res, (owner) => orchestrator.confirmPresetDraft(owner, req.params.runId, revision));
  });
  router.post('/multi-model-runs/:runId/preset-draft/discard', (req, res) => {
    const revision = draftRevision(req, res);
    if (revision !== null) command(req, res, (owner) => orchestrator.discardPresetDraft(owner, req.params.runId, revision));
  });

  router.get('/multi-model-runs/:runId/steps/:stepId', (req, res) => {
    const ownerUserId = workflowRunOwner(req);
    if (!ownerUserId) { res.status(401).json({ error: 'unauthorized' }); return; }
    const stepId = graphStepId(req, res);
    if (!stepId) return;
    const { part, cursor, limitBytes } = req.query;
    if ((part !== undefined && typeof part !== 'string') || (cursor !== undefined && typeof cursor !== 'string')
      || (limitBytes !== undefined && (typeof limitBytes !== 'string' || !/^[1-9][0-9]{0,8}$/.test(limitBytes)))) {
      res.status(400).json({ error: 'Invalid step part query' });
      return;
    }
    try {
      res.json(part === undefined
        ? orchestrator.inspection.stepDetail(ownerUserId, req.params.runId, stepId)
        : orchestrator.inspection.pagePart(ownerUserId, req.params.runId, stepId, part as StepPart, cursor, limitBytes === undefined ? undefined : Number(limitBytes)));
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}
