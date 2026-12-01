import { RequestHandler, Router } from 'express';
import { createAuthController, AuthControllerDeps } from '../controllers/authController.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

export interface AuthRouterDeps extends AuthControllerDeps {
  requireAuth: RequestHandler;
  /** Account requests per client IP per minute (brute-force protection). */
  authRateLimitPerMin?: number;
}

/**
 * /api/auth
 *   POST /signup   POST /login   POST /recover   POST /logout          (public)
 *   GET  /me   POST /logout-all   POST /recovery-code   DELETE /me    (authenticated)
 * Everything that checks a password or recovery code is rate-limited per client IP.
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const auth = createAuthController(deps);
  const limiter = createRateLimiter({
    limit: deps.authRateLimitPerMin ?? 10,
    what: 'account requests (sign-up, sign-in and recovery)'
  });

  router.post('/signup', limiter, auth.signup);
  router.post('/login', limiter, auth.login);
  router.post('/recover', limiter, auth.recover);
  router.post('/logout', auth.logout);
  router.post('/logout-all', deps.requireAuth, auth.logoutAll);
  router.post('/recovery-code', limiter, deps.requireAuth, auth.newRecoveryCode);
  router.get('/me', deps.requireAuth, auth.me);
  // Rate-limited: a stolen session must not be able to brute-force the password here.
  router.delete('/me', limiter, deps.requireAuth, auth.deleteAccount);
  return router;
}
