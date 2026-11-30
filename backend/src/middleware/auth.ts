import { Request, RequestHandler } from 'express';
import { ApiError } from './errorHandler.js';
import { IUserRepository, toPublicUser } from '../repositories/userRepository.js';
import { SESSION_COOKIE, verifySession } from '../services/auth/session.js';

export interface AuthMiddlewareDeps {
  userRepo: IUserRepository;
  jwtSecret: string;
}

/**
 * Requires a valid session cookie. Loads the user on every request so that a deleted account,
 * or a bumped tokenVersion (logout everywhere / password reset), takes effect immediately.
 */
export function createRequireAuth({ userRepo, jwtSecret }: AuthMiddlewareDeps): RequestHandler {
  return async (req, _res, next) => {
    const claims = verifySession(req.cookies?.[SESSION_COOKIE], jwtSecret);
    if (!claims) return next(new ApiError(401, 'UNAUTHENTICATED', 'Please log in.'));

    const user = await userRepo.findById(claims.sub);
    if (!user || user.tokenVersion !== claims.v) {
      return next(new ApiError(401, 'UNAUTHENTICATED', 'Your session has expired. Please log in again.'));
    }
    req.user = toPublicUser(user);
    next();
  };
}

/** For features that spend shared resources (the AI assistant): email must be verified. */
export const requireVerified: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(new ApiError(401, 'UNAUTHENTICATED', 'Please log in.'));
  if (!req.user.emailVerified) {
    return next(new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address to use this feature.'));
  }
  next();
};

/**
 * The authenticated user's id, for data routes. Data is ALWAYS scoped by this id, never by
 * anything in the URL, body or (for chat) the model's tool arguments, so one user can't
 * reach another's portfolio by guessing ids.
 */
export function currentUserId(req: Request): string {
  if (!req.user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please log in.');
  return req.user.id;
}
