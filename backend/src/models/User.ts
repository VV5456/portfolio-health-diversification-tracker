import { Schema, model } from 'mongoose';

export interface UserDoc {
  email: string;
  passwordHash: string;
  emailVerified: boolean;
  /**
   * Bumped to invalidate every existing session at once (logout everywhere, password reset).
   * Each session JWT carries the version it was issued with.
   */
  tokenVersion: number;
  /** SHA-256 of the one-time email-verification token (the raw token is only ever emailed). */
  emailVerifyTokenHash?: string;
  emailVerifyExpiresAt?: Date;
  /** SHA-256 of the one-time password-reset token. */
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    passwordHash: { type: String, required: true },
    emailVerified: { type: Boolean, default: false },
    tokenVersion: { type: Number, default: 0 },
    emailVerifyTokenHash: { type: String },
    emailVerifyExpiresAt: { type: Date },
    passwordResetTokenHash: { type: String },
    passwordResetExpiresAt: { type: Date }
  },
  { versionKey: false, collection: 'users', timestamps: true }
);

// One account per email (stored lower-cased, so the check is case-insensitive).
userSchema.index({ email: 1 }, { unique: true });
// One-time tokens are looked up by their hash; sparse because most users have none pending.
userSchema.index({ emailVerifyTokenHash: 1 }, { sparse: true });
userSchema.index({ passwordResetTokenHash: 1 }, { sparse: true });

export const UserModel = model<UserDoc>('User', userSchema);
