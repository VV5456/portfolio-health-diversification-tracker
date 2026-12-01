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
 *   POST /signup   POST /login   POST /logout                           (public)
 *   POST /verify-email   POST /forgot-password   POST /reset-password     (public)
 *   GET  /me   POST /logout-all   POST /resend-verification   DELETE /me   (authenticated)
 * Everything that checks a password, token or email is rate-limited per client IP.
 */
export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const auth = createAuthController(deps);
  const limiter = createRateLimiter({ limit: deps.authRateLimitPerMin ?? 10, what: 'account requests (sign-in, sign-up, password and email links)' });

  router.post('/signup', limiter, auth.signup);
  router.post('/login', limiter, auth.login);
  router.post('/logout', auth.logout);
  router.post('/verify-email', limiter, auth.verifyEmail);
  router.post('/forgot-password', limiter, auth.forgotPassword);
  router.post('/reset-password', limiter, auth.resetPassword);
  router.post('/resend-verification', limiter, deps.requireAuth, auth.resendVerification);
  router.post('/logout-all', deps.requireAuth, auth.logoutAll);
  router.get('/me', deps.requireAuth, auth.me);
  // Rate-limited: a stolen session must not be able to brute-force the password here.
  router.delete('/me', limiter, deps.requireAuth, auth.deleteAccount);
  return router;
}
