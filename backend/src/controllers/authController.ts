import { Request, Response } from 'express';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { EmailTakenError, IUserRepository, toPublicUser } from '../repositories/userRepository.js';
import { DUMMY_HASH, hashPassword, validatePassword, verifyPassword } from '../services/auth/password.js';
import { SESSION_COOKIE, SessionConfig, sessionCookieOptions, signSession } from '../services/auth/session.js';

export interface AuthControllerDeps {
  userRepo: IUserRepository;
  session: SessionConfig;
  /** bcrypt cost factor: 12 in production, low in tests. */
  bcryptRounds: number;
}

// Pragmatic check (something@something.tld); real proof of ownership comes from email verification.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validateCredentials(body: any): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    details.push({ field: 'email', issue: 'A valid email address is required.' });
  }
  const pwIssue = validatePassword(body?.password);
  if (pwIssue) details.push({ field: 'password', issue: pwIssue });
  return details;
}

export function createAuthController({ userRepo, session, bcryptRounds }: AuthControllerDeps) {
  const startSession = (res: Response, userId: string, tokenVersion: number) => {
    res.cookie(SESSION_COOKIE, signSession(userId, tokenVersion, session), sessionCookieOptions(session));
  };
  const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(session);

  return {
    /** POST /api/auth/signup { email, password } -> 201 { user } + session cookie */
    signup: async (req: Request, res: Response) => {
      const details = validateCredentials(req.body);
      if (details.length) throw new ApiError(400, 'INVALID_INPUT', 'Invalid sign-up details.', details);

      const passwordHash = await hashPassword(req.body.password, bcryptRounds);
      try {
        const user = await userRepo.create(req.body.email, passwordHash);
        startSession(res, user.id, user.tokenVersion);
        res.status(201).json({ user: toPublicUser(user) });
      } catch (err) {
        if (err instanceof EmailTakenError) {
          throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Try logging in.');
        }
        throw err;
      }
    },

    /** POST /api/auth/login { email, password } -> 200 { user } + session cookie */
    login: async (req: Request, res: Response) => {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const user = email ? await userRepo.findByEmail(email) : null;

      // Always run one bcrypt comparison so "no such email" and "wrong password" take the same time.
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok) {
        // Same message either way: don't reveal which emails have accounts.
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
      }
      startSession(res, user.id, user.tokenVersion);
      res.json({ user: toPublicUser(user) });
    },

    /** POST /api/auth/logout: ends this browser's session. */
    logout: async (_req: Request, res: Response) => {
      res.clearCookie(SESSION_COOKIE, clearOptions);
      res.json({ status: 'ok' });
    },

    /** POST /api/auth/logout-all (authenticated): invalidates every session, on every device. */
    logoutAll: async (req: Request, res: Response) => {
      await userRepo.incrementTokenVersion(req.user!.id);
      res.clearCookie(SESSION_COOKIE, clearOptions);
      res.json({ status: 'ok' });
    },

    /** GET /api/auth/me (authenticated) */
    me: async (req: Request, res: Response) => {
      res.json({ user: req.user });
    }
  };
}
