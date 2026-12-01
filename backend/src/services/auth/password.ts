import bcrypt from 'bcryptjs';

export const MIN_PASSWORD_LENGTH = 10;
/** bcrypt only uses the first 72 BYTES of a password; reject longer ones instead of silently truncating. */
export const MAX_PASSWORD_BYTES = 72;

export function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return `Password must be at most ${MAX_PASSWORD_BYTES} bytes.`;
  }
  return null;
}

/** Salted, slow hash. Cost 12 in production (~250 ms); tests use a low cost for speed. */
export function hashPassword(password: string, rounds: number): Promise<string> {
  return bcrypt.hash(password, rounds);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Compared against when the username doesn't exist, so "unknown user" takes as long as
 * "wrong password" and response timing doesn't reveal which accounts exist.
 */
export const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-real-password', 10);
