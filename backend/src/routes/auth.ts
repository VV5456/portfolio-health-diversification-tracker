import { RequestHandler, Router } from 'express';
import { createAuthController, AuthControllerDeps } from '../controllers/authController.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

export interface AuthRouterDeps extends AuthControllerDeps {
  requireAuth: RequestHandler;
  /** Sign-up/login attempts per client IP per minute (brute-force protection). */
  authRateLimitPerMin?: number;
}

/**
 * /api/auth
 *   POST /signup   POST /login   POST /logout        (public, rate-limited)
 *   GET  /me       POST /logout-all                  (authenticated)
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const auth = createAuthController(deps);
  const limiter = createRateLimiter({ limit: deps.authRateLimitPerMin ?? 10 });

  router.post('/signup', limiter, auth.signup);
  router.post('/login', limiter, auth.login);
  router.post('/logout', auth.logout);
  router.post('/logout-all', deps.requireAuth, auth.logoutAll);
  router.get('/me', deps.requireAuth, auth.me);
  return router;
}
