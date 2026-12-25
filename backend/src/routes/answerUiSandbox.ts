import { Router } from 'express';
import { ANSWER_UI_SANDBOX_HTML } from '../services/answerUi/sandboxDocument';
import { COMPONENT_SANDBOX_HEADERS } from '../services/pages/sandboxDocument';

export function setupAnswerUiSandboxRoutes(): Router {
  const router = Router();
  // Like the Pages wrapper, both paths serve the same fixed opaque-origin runner.
  router.get(['/answer-ui-sandbox', '/answer-ui-sandbox-wrapper'], (_req, res) => {
    res.set(COMPONENT_SANDBOX_HEADERS).send(ANSWER_UI_SANDBOX_HTML);
  });
  return router;
}
