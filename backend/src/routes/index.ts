import { Router } from 'express';
import { createHoldingsController, HoldingsControllerDeps } from '../controllers/holdingsController.js';
import { createTargetsController } from '../controllers/targetsController.js';
import { createAnalysisController, AnalysisControllerDeps } from '../controllers/analysisController.js';
import { createDigestController, DigestControllerDeps } from '../controllers/digestController.js';

export type ApiDeps = HoldingsControllerDeps &
  AnalysisControllerDeps &
  DigestControllerDeps & { isDbReady?: () => boolean };

/**
 * The 6 REST endpoints (+ health). Mounted at /api by app.ts.
 *   GET  /holdings     POST /holdings     DELETE /holdings/:stockSymbol
 *   GET  /targets      POST /targets
 *   GET  /analysis
 * Plus read-only GET /digests (weekly snapshots saved by the cron job).
 */
export function createApiRouter(deps: ApiDeps): Router {
  const router = Router();
  const holdings = createHoldingsController(deps);
  const targets = createTargetsController(deps);
  const analysis = createAnalysisController(deps);
  const digests = createDigestController(deps);

  router.get('/health', (_req, res) => {
    const db = deps.isDbReady ? deps.isDbReady() : true;
    res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'degraded', db: db ? 'connected' : 'disconnected' });
  });

  router.get('/holdings', holdings.list);
  router.post('/holdings', holdings.save);
  router.delete('/holdings/:stockSymbol', holdings.remove);

  router.get('/targets', targets.list);
  router.post('/targets', targets.save);

  router.get('/analysis', analysis.get);
  router.get('/digests', digests.list);

  return router;
}
