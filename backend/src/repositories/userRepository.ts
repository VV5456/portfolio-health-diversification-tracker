import { UserModel } from '../models/User.js';

/** What the rest of the app sees: never includes the password hash or token hashes. */
export interface PublicUser {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
}

/** Internal view for auth checks (includes the hash and session version). */
export interface UserRecord extends PublicUser {
  passwordHash: string;
  tokenVersion: number;
  /** Expiry of the pending email-verification / password-reset token, if any (ISO). */
  emailVerifyExpiresAt?: string;
  passwordResetExpiresAt?: string;
}

export class EmailTakenError extends Error {
  constructor() {
    super('An account with this email already exists.');
    this.name = 'EmailTakenError';
  }
}

export interface IUserRepository {
  create(email: string, passwordHash: string): Promise<UserRecord>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  /** Invalidates all existing sessions; returns the new version. */
  incrementTokenVersion(id: string): Promise<number>;
  /** Stores (the hash of) a new verification token, replacing any previous one. */
  setEmailVerifyToken(id: string, tokenHash: string, expiresAt: Date): Promise<void>;
  /** Marks the email verified and deletes the token, atomically. Null if unknown or expired. */
  consumeEmailVerifyToken(tokenHash: string, now: Date): Promise<UserRecord | null>;
  setPasswordResetToken(id: string, tokenHash: string, expiresAt: Date): Promise<void>;
  /**
   * Sets the new password, deletes the token and bumps tokenVersion (signs out every session),
   * atomically. Also marks the email verified: the link proved the user controls the inbox.
   * Null if the token is unknown or expired.
   */
  consumePasswordResetToken(tokenHash: string, newPasswordHash: string, now: Date): Promise<UserRecord | null>;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

function toRecord(doc: any): UserRecord {
  return {
    id: String(doc._id),
    email: doc.email,
    emailVerified: !!doc.emailVerified,
    createdAt: new Date(doc.createdAt).toISOString(),
    passwordHash: doc.passwordHash,
    tokenVersion: doc.tokenVersion ?? 0,
    ...(doc.emailVerifyExpiresAt ? { emailVerifyExpiresAt: new Date(doc.emailVerifyExpiresAt).toISOString() } : {}),
    ...(doc.passwordResetExpiresAt ? { passwordResetExpiresAt: new Date(doc.passwordResetExpiresAt).toISOString() } : {})
  };
}

export const toPublicUser = ({ id, email, emailVerified, createdAt }: UserRecord | PublicUser): PublicUser => ({
  id,
  email,
  emailVerified,
  createdAt
});

export class UserRepository implements IUserRepository {
  async create(email: string, passwordHash: string): Promise<UserRecord> {
    try {
      const doc = await UserModel.create({ email: normalizeEmail(email), passwordHash });
      return toRecord(doc);
    } catch (err: any) {
      // E11000 = unique index violation: two concurrent sign-ups can't both win.
      if (err?.code === 11000) throw new EmailTakenError();
      throw err;
    }
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const doc = await UserModel.findOne({ email: normalizeEmail(email) }).lean();
    return doc ? toRecord(doc) : null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    if (!/^[a-f0-9]{24}$/i.test(id)) return null; // not an ObjectId: avoid a CastError
    const doc = await UserModel.findById(id).lean();
    return doc ? toRecord(doc) : null;
  }

  async incrementTokenVersion(id: string): Promise<number> {
    const doc = await UserModel.findByIdAndUpdate(id, { $inc: { tokenVersion: 1 } }, { new: true }).lean();
    return doc?.tokenVersion ?? 0;
  }

  async setEmailVerifyToken(id: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await UserModel.updateOne({ _id: id }, { $set: { emailVerifyTokenHash: tokenHash, emailVerifyExpiresAt: expiresAt } });
  }

  async consumeEmailVerifyToken(tokenHash: string, now: Date): Promise<UserRecord | null> {
    // One findOneAndUpdate = check and use in a single atomic step: two concurrent clicks can't both succeed.
    const doc = await UserModel.findOneAndUpdate(
      { emailVerifyTokenHash: tokenHash, emailVerifyExpiresAt: { $gt: now } },
      { $set: { emailVerified: true }, $unset: { emailVerifyTokenHash: 1, emailVerifyExpiresAt: 1 } },
      { new: true }
    ).lean();
    return doc ? toRecord(doc) : null;
  }

  async setPasswordResetToken(id: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await UserModel.updateOne({ _id: id }, { $set: { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt } });
  }

  async consumePasswordResetToken(tokenHash: string, newPasswordHash: string, now: Date): Promise<UserRecord | null> {
    const doc = await UserModel.findOneAndUpdate(
      { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: { $gt: now } },
      {
        $set: { passwordHash: newPasswordHash, emailVerified: true },
        $inc: { tokenVersion: 1 },
        $unset: { passwordResetTokenHash: 1, passwordResetExpiresAt: 1, emailVerifyTokenHash: 1, emailVerifyExpiresAt: 1 }
      },
      { new: true }
    ).lean();
    return doc ? toRecord(doc) : null;
  }
}
