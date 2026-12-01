import { Request, Response } from 'express';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { EmailTakenError, IUserRepository, toPublicUser } from '../repositories/userRepository.js';
import { DUMMY_HASH, hashPassword, validatePassword, verifyPassword } from '../services/auth/password.js';
import { SESSION_COOKIE, SessionConfig, sessionCookieOptions, signSession } from '../services/auth/session.js';
import {
  createOneTimeToken,
  EMAIL_VERIFY_TTL_MS,
  hashToken,
  isWellFormedToken,
  issuedRecently,
  PASSWORD_RESET_TTL_MS
} from '../services/auth/oneTimeToken.js';
import { EmailService } from '../services/email/emailService.js';
import { IAccountDataRepository } from '../repositories/accountDataRepository.js';
import { passwordResetEmail, verificationEmail } from '../services/email/templates.js';

export interface AuthControllerDeps {
  userRepo: IUserRepository;
  session: SessionConfig;
  /** bcrypt cost factor: 12 in production, low in tests. */
  bcryptRounds: number;
  emailService: EmailService;
  /** Deletes an account and all its data. */
  accountData: Pick<IAccountDataRepository, 'deleteAccount'>;
  /** Public address of the app, for links in emails (no trailing slash). */
  appBaseUrl: string;
  /** Injected in tests to move time forward. */
  now?: () => number;
}

const FORGOT_PASSWORD_RESPONSE = {
  status: 'ok',
  message: "If an account exists for that email, we've sent a link to reset the password."
};

const invalidToken = (what: string) =>
  new ApiError(400, 'INVALID_TOKEN', `This ${what} link is invalid or has expired. Please request a new one.`);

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

export function createAuthController(deps: AuthControllerDeps) {
  const { userRepo, session, bcryptRounds, emailService, appBaseUrl, accountData } = deps;
  const now = deps.now ?? Date.now;
  const startSession = (res: Response, userId: string, tokenVersion: number) => {
    res.cookie(SESSION_COOKIE, signSession(userId, tokenVersion, session), sessionCookieOptions(session));
  };
  const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(session);

  /** Issues a new verification token (replacing any older one) and emails the link. */
  const sendVerification = async (user: { id: string; email: string }) => {
    const { token, hash, expiresAt } = createOneTimeToken(EMAIL_VERIFY_TTL_MS, now());
    await userRepo.setEmailVerifyToken(user.id, hash, expiresAt);
    await emailService.send(verificationEmail(user.email, `${appBaseUrl}/verify-email?token=${token}`));
  };

  return {
    /** POST /api/auth/signup { email, password } -> 201 { user } + session cookie */
    signup: async (req: Request, res: Response) => {
      const details = validateCredentials(req.body);
      if (details.length) throw new ApiError(400, 'INVALID_INPUT', 'Invalid sign-up details.', details);

      const passwordHash = await hashPassword(req.body.password, bcryptRounds);
      try {
        const user = await userRepo.create(req.body.email, passwordHash);
        startSession(res, user.id, user.tokenVersion);
        // The account exists even if the email fails; the user can ask for it again.
        await sendVerification(user).catch((err) =>
          console.warn(`[auth] verification email failed: ${(err as Error)?.message}`)
        );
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

    /** POST /api/auth/verify-email { token } -> 200 { user }. No session needed (the link may open in another browser). */
    verifyEmail: async (req: Request, res: Response) => {
      const token = req.body?.token;
      if (!isWellFormedToken(token)) throw invalidToken('verification');
      const user = await userRepo.consumeEmailVerifyToken(hashToken(token), new Date(now()));
      if (!user) throw invalidToken('verification');
      res.json({ user: toPublicUser(user) });
    },

    /** POST /api/auth/resend-verification (authenticated) */
    resendVerification: async (req: Request, res: Response) => {
      const user = await userRepo.findById(req.user!.id);
      if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please log in.');
      if (user.emailVerified) {
        res.json({ status: 'ok', alreadyVerified: true });
        return;
      }
      if (issuedRecently(user.emailVerifyExpiresAt, EMAIL_VERIFY_TTL_MS, now())) {
        res.setHeader('Retry-After', '60');
        throw new ApiError(429, 'RATE_LIMITED', 'We just sent you an email. Please wait a minute before asking for another.');
      }
      try {
        await sendVerification(user);
      } catch (err) {
        console.warn(`[auth] verification email failed: ${(err as Error)?.message}`);
        throw new ApiError(503, 'EMAIL_UNAVAILABLE', "We couldn't send the email right now. Please try again later.");
      }
      res.json({ status: 'ok' });
    },

    /**
     * POST /api/auth/forgot-password { email } -> always the same 200 response, so it can't be used
     * to discover which emails have accounts. The email is sent in the background, so the response
     * time doesn't give it away either.
     */
    forgotPassword: async (req: Request, res: Response) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        throw new ApiError(400, 'INVALID_INPUT', 'Invalid request.', [
          { field: 'email', issue: 'A valid email address is required.' }
        ]);
      }
      const user = await userRepo.findByEmail(email);
      if (user && !issuedRecently(user.passwordResetExpiresAt, PASSWORD_RESET_TTL_MS, now())) {
        const { token, hash, expiresAt } = createOneTimeToken(PASSWORD_RESET_TTL_MS, now());
        await userRepo.setPasswordResetToken(user.id, hash, expiresAt);
        void emailService
          .send(passwordResetEmail(user.email, `${appBaseUrl}/reset-password?token=${token}`))
          .catch((err) => console.warn(`[auth] password reset email failed: ${(err as Error)?.message}`));
      }
      res.json(FORGOT_PASSWORD_RESPONSE);
    },

    /**
     * POST /api/auth/reset-password { token, password } -> 200 { user } + a fresh session cookie.
     * Every other session (other devices, or an attacker's) is signed out.
     */
    resetPassword: async (req: Request, res: Response) => {
      const token = req.body?.token;
      const pwIssue = validatePassword(req.body?.password);
      if (pwIssue) throw new ApiError(400, 'INVALID_INPUT', 'Invalid new password.', [{ field: 'password', issue: pwIssue }]);
      if (!isWellFormedToken(token)) throw invalidToken('password reset');

      // Hash first, so the slow step isn't part of the atomic token update.
      const passwordHash = await hashPassword(req.body.password, bcryptRounds);
      const user = await userRepo.consumePasswordResetToken(hashToken(token), passwordHash, new Date(now()));
      if (!user) throw invalidToken('password reset');
      startSession(res, user.id, user.tokenVersion);
      res.json({ user: toPublicUser(user) });
    },

    /**
     * DELETE /api/auth/me { password } (authenticated): permanently deletes the account and all
     * its data. The password is asked again so a stolen session alone can't destroy the account.
     * 403 (not 401) for a wrong password, so the app doesn't treat it as "logged out".
     */
    deleteAccount: async (req: Request, res: Response) => {
      const user = await userRepo.findById(req.user!.id);
      if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please log in.');
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!(await verifyPassword(password, user.passwordHash))) {
        throw new ApiError(403, 'INVALID_PASSWORD', 'Incorrect password. Your account was not deleted.');
      }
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
