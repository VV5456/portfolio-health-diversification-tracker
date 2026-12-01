import { Router } from 'express';
import { createHoldingsController, HoldingsControllerDeps } from '../controllers/holdingsController.js';
import { createTargetsController } from '../controllers/targetsController.js';
import { createAnalysisController, AnalysisControllerDeps } from '../controllers/analysisController.js';
import { createDigestController, DigestControllerDeps } from '../controllers/digestController.js';
import { createChatController, ChatControllerDeps } from '../controllers/chatController.js';
import { byUserOrIp, createRateLimiter } from '../middleware/rateLimit.js';
import { createRequireAuth } from '../middleware/auth.js';
import { createAuthRouter } from './auth.js';
import { IUserRepository } from '../repositories/userRepository.js';
import { SessionConfig } from '../services/auth/session.js';
import { IAccountDataRepository } from '../repositories/accountDataRepository.js';

export type ApiDeps = HoldingsControllerDeps &
  AnalysisControllerDeps &
  DigestControllerDeps &
  ChatControllerDeps & {
    isDbReady?: () => boolean;
    /** Chat requests per user per minute (default 20). */
    chatRateLimitPerMin?: number;
    /** Accounts and sessions. */
    userRepo: IUserRepository;
    session: SessionConfig;
    bcryptRounds: number;
    authRateLimitPerMin?: number;
    accountData: IAccountDataRepository;
  };

/**
 * The 6 REST endpoints (+ health). Mounted at /api by app.ts.
 * Public: /health and /auth/*. Everything else requires a session and works on req.user's data only.
 *   GET  /holdings     POST /holdings     DELETE /holdings/:stockSymbol
 *   GET  /targets      POST /targets
 *   GET  /analysis
 * Plus read-only GET /digests (weekly snapshots saved by the cron job)
 * and POST /chat (the "Ask PortfolioIQ" assistant, rate-limited, read-only).
 */
export function createApiRouter(deps: ApiDeps): Router {
  const router = Router();
  const holdings = createHoldingsController(deps);
  const targets = createTargetsController(deps);
  const analysis = createAnalysisController(deps);
  const digests = createDigestController(deps);
  const chat = createChatController(deps);
  const requireAuth = createRequireAuth({ userRepo: deps.userRepo, jwtSecret: deps.session.secret });

  router.get('/health', (_req, res) => {
    const db = deps.isDbReady ? deps.isDbReady() : true;
    res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'degraded', db: db ? 'connected' : 'disconnected' });
  });

  // Accounts: signup / login / logout / me (public, plus their own per-route auth checks)
  router.use('/auth', createAuthRouter({ ...deps, requireAuth }));

  // Everything registered below needs a logged-in user: secure by default, so a route added
  // later can't be left public by accident. (Anonymous requests to unknown routes get 401 too.)
  router.use(requireAuth);

  router.get('/holdings', holdings.list);
  router.post('/holdings', holdings.save);
  router.delete('/holdings/:stockSymbol', holdings.remove);

  router.get('/targets', targets.list);
  router.post('/targets', targets.save);

  router.get('/analysis', analysis.get);
  router.get('/digests', digests.list);
  // The AI assistant spends shared provider quota: per-user minute limit here, then the
  // per-user daily allowance and the app-wide daily cap (inside the controller).
  router.post(
    '/chat',
    createRateLimiter({ limit: deps.chatRateLimitPerMin ?? 20, what: 'chat messages', keyBy: byUserOrIp }),
    chat.send
  );

  return router;
}
