import { Request, Response } from 'express';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { UsernameTakenError, IUserRepository, toPublicUser } from '../repositories/userRepository.js';
import { DUMMY_HASH, hashPassword, validatePassword, verifyPassword } from '../services/auth/password.js';
import { SESSION_COOKIE, SessionConfig, sessionCookieOptions, signSession } from '../services/auth/session.js';
import { generateRecoveryCode, hashRecoveryCode, isPlausibleRecoveryCode } from '../services/auth/recoveryCode.js';
import { IAccountDataRepository } from '../repositories/accountDataRepository.js';

export interface AuthControllerDeps {
  userRepo: IUserRepository;
  session: SessionConfig;
  /** bcrypt cost factor: 12 in production, low in tests. */
  bcryptRounds: number;
  /** Deletes an account and all its data. */
  accountData: Pick<IAccountDataRepository, 'deleteAccount'>;
}

/** 3–20 characters: lower-case letters, digits and underscores (stored lower-cased). */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

function validateUsername(value: unknown): string | null {
  const username = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return USERNAME_PATTERN.test(username) ? null : 'Username must be 3–20 characters: letters, digits or underscores.';
}

function validateCredentials(body: any): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  const userIssue = validateUsername(body?.username);
  if (userIssue) details.push({ field: 'username', issue: userIssue });
  const pwIssue = validatePassword(body?.password);
  if (pwIssue) details.push({ field: 'password', issue: pwIssue });
  return details;
}

const INVALID_RECOVERY = () =>
  new ApiError(400, 'INVALID_RECOVERY', 'That username and recovery code do not match. Check the code you saved when you signed up.');

export function createAuthController({ userRepo, session, bcryptRounds, accountData }: AuthControllerDeps) {
  const startSession = (res: Response, userId: string, tokenVersion: number) => {
    res.cookie(SESSION_COOKIE, signSession(userId, tokenVersion, session), sessionCookieOptions(session));
  };
  const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(session);

  /** Re-checks the password for dangerous actions (a stolen session alone isn't enough). */
  const requirePassword = async (req: Request) => {
    const user = await userRepo.findById(req.user!.id);
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please log in.');
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    // 403, not 401: a wrong password here must not look like "logged out" to the app.
    if (!(await verifyPassword(password, user.passwordHash))) {
      throw new ApiError(403, 'INVALID_PASSWORD', 'Incorrect password.');
    }
    return user;
  };

  return {
    /**
     * POST /api/auth/signup { username, password } -> 201 { user, recoveryCode } + session cookie.
     * The recovery code is shown exactly once; only its hash is stored.
     */
    signup: async (req: Request, res: Response) => {
      const details = validateCredentials(req.body);
      if (details.length) throw new ApiError(400, 'INVALID_INPUT', 'Invalid sign-up details.', details);

      const recoveryCode = generateRecoveryCode();
      const passwordHash = await hashPassword(req.body.password, bcryptRounds);
      try {
        const user = await userRepo.create(req.body.username, passwordHash, hashRecoveryCode(recoveryCode));
        startSession(res, user.id, user.tokenVersion);
        res.status(201).json({ user: toPublicUser(user), recoveryCode });
      } catch (err) {
        if (err instanceof UsernameTakenError) {
          throw new ApiError(409, 'USERNAME_TAKEN', 'That username is taken. Try another one.');
        }
        throw err;
      }
    },

    /** POST /api/auth/login { username, password } -> 200 { user } + session cookie */
    login: async (req: Request, res: Response) => {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const user = username ? await userRepo.findByUsername(username) : null;

      // Always run one bcrypt comparison so "no such user" and "wrong password" take the same time.
      const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
      }
      startSession(res, user.id, user.tokenVersion);
      res.json({ user: toPublicUser(user) });
    },

    /**
     * POST /api/auth/recover { username, recoveryCode, newPassword } -> 200 { user, recoveryCode }.
     * Forgot-password without email: the saved code sets a new password, signs out every other
     * session, logs this browser in and returns a NEW code (the old one stops working).
     */
    recover: async (req: Request, res: Response) => {
      const pwIssue = validatePassword(req.body?.newPassword);
      if (pwIssue) throw new ApiError(400, 'INVALID_INPUT', 'Invalid new password.', [{ field: 'newPassword', issue: pwIssue }]);
      const { username, recoveryCode } = req.body ?? {};
      if (typeof username !== 'string' || !isPlausibleRecoveryCode(recoveryCode)) throw INVALID_RECOVERY();

      const newCode = generateRecoveryCode();
      // Hash first: the slow bcrypt step isn't part of the atomic check-and-update.
      const passwordHash = await hashPassword(req.body.newPassword, bcryptRounds);
      const user = await userRepo.recoverWithCode(username, hashRecoveryCode(recoveryCode), passwordHash, hashRecoveryCode(newCode));
      if (!user) throw INVALID_RECOVERY();
      startSession(res, user.id, user.tokenVersion);
      res.json({ user: toPublicUser(user), recoveryCode: newCode });
    },

    /** POST /api/auth/recovery-code { password } (authenticated) -> { recoveryCode }: replaces a lost code. */
    newRecoveryCode: async (req: Request, res: Response) => {
      const user = await requirePassword(req);
      const recoveryCode = generateRecoveryCode();
      await userRepo.setRecoveryCode(user.id, hashRecoveryCode(recoveryCode));
      res.json({ recoveryCode });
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

    /** DELETE /api/auth/me { password } (authenticated): permanently deletes the account and all its data. */
    deleteAccount: async (req: Request, res: Response) => {
      const user = await requirePassword(req);
      const deleted = await accountData.deleteAccount(user.id);
      res.clearCookie(SESSION_COOKIE, clearOptions);
      res.json({ status: 'ok', message: 'Your account and all its data have been deleted.', deleted });
    },

    /** GET /api/auth/me (authenticated) */
    me: async (req: Request, res: Response) => {
      res.json({ user: req.user });
    }
  };
}
