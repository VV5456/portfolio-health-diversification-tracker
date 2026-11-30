import jwt from 'jsonwebtoken';
import { CookieOptions } from 'express';

export const SESSION_COOKIE = 'piq_session';

export interface SessionClaims {
  /** User id. */
  sub: string;
  /** User's tokenVersion when the session was issued. */
  v: number;
}

export interface SessionConfig {
  secret: string;
  ttlDays: number;
  /** Secure cookies (HTTPS only): true in production. */
  secureCookies: boolean;
}

export function signSession(userId: string, tokenVersion: number, cfg: SessionConfig): string {
  return jwt.sign({ v: tokenVersion }, cfg.secret, {
    subject: userId,
    algorithm: 'HS256',
    expiresIn: `${cfg.ttlDays}d`
  });
}

/** Returns the claims, or null for a missing, tampered, wrongly-signed or expired token. */
export function verifySession(token: string | undefined, secret: string): SessionClaims | null {
  if (!token) return null;
  try {
    // Pin the algorithm: never let the token choose (prevents "alg: none" style attacks).
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (typeof payload.sub !== 'string' || typeof payload.v !== 'number') return null;
    return { sub: payload.sub, v: payload.v };
  } catch {
    return null;
  }
}

/**
 * httpOnly: page JavaScript can't read it (XSS can't steal the session).
 * sameSite=lax: not sent on cross-site POSTs (basic CSRF protection).
 * secure: HTTPS only in production.
 */
export function sessionCookieOptions(cfg: SessionConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: cfg.secureCookies,
    path: '/',
    maxAge: cfg.ttlDays * 24 * 60 * 60 * 1000
  };
}
