import { Schema, model } from 'mongoose';

export interface UserDoc {
  /** Lower-case, 3–20 of [a-z0-9_]. The login name; no email is collected. */
  username: string;
  passwordHash: string;
  /**
   * Bumped to invalidate every existing session at once (logout everywhere, account recovery).
   * Each session JWT carries the version it was issued with.
   */
  tokenVersion: number;
  /** SHA-256 of the user's current one-time recovery code (the code itself is shown once, at sign-up). */
  recoveryCodeHash: string;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    username: { type: String, required: true, trim: true, lowercase: true, minlength: 3, maxlength: 20 },
    passwordHash: { type: String, required: true },
    tokenVersion: { type: Number, default: 0 },
    recoveryCodeHash: { type: String, required: true }
  },
  { versionKey: false, collection: 'users', timestamps: true }
);

// One account per username (stored lower-cased, so the check is case-insensitive).
userSchema.index({ username: 1 }, { unique: true });

export const UserModel = model<UserDoc>('User', userSchema);
