import { createHash, randomBytes } from 'node:crypto';

export const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
/** At most one email of each kind per account per minute (stops inbox flooding). */
export const EMAIL_RESEND_COOLDOWN_MS = 60 * 1000;

/** 32 random bytes, base64url: exactly 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Only the SHA-256 of a token is stored. A leaked database therefore can't be used to verify
 * emails or reset passwords. (A fast hash is fine here: the token has 256 bits of randomness,
 * so unlike a password it can't be guessed.)
 */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function createOneTimeToken(ttlMs: number, now: number) {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token), expiresAt: new Date(now + ttlMs) };
}

/** Rejects junk before it reaches the database. */
export const isWellFormedToken = (value: unknown): value is string => typeof value === 'string' && TOKEN_PATTERN.test(value);

/** True when a token of this kind was issued less than the cooldown ago. */
export function issuedRecently(expiresAt: string | undefined, ttlMs: number, now: number): boolean {
  if (!expiresAt) return false;
  const issuedAt = new Date(expiresAt).getTime() - ttlMs;
  return now - issuedAt < EMAIL_RESEND_COOLDOWN_MS;
}
