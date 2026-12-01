import { UserModel } from '../models/User.js';

/** What the rest of the app sees: never includes the password or recovery-code hashes. */
export interface PublicUser {
  id: string;
  username: string;
  createdAt: string;
}

/** Internal view for auth checks (includes the hash and session version). */
export interface UserRecord extends PublicUser {
  passwordHash: string;
  tokenVersion: number;
}

export class UsernameTakenError extends Error {
  constructor() {
    super('That username is taken.');
    this.name = 'UsernameTakenError';
  }
}

export interface IUserRepository {
  create(username: string, passwordHash: string, recoveryCodeHash: string): Promise<UserRecord>;
  findByUsername(username: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  /** Invalidates all existing sessions; returns the new version. */
  incrementTokenVersion(id: string): Promise<number>;
  /** Replaces the user's recovery code (the old one stops working). */
  setRecoveryCode(id: string, recoveryCodeHash: string): Promise<void>;
  /**
   * Account recovery, atomically: only if the code matches, set the new password, replace the
   * recovery code and bump tokenVersion (signs out every session). Null if the code is wrong.
   */
  recoverWithCode(username: string, codeHash: string, newPasswordHash: string, newCodeHash: string): Promise<UserRecord | null>;
}

export const normalizeUsername = (username: string) => username.trim().toLowerCase();

function toRecord(doc: any): UserRecord {
  return {
    id: String(doc._id),
    username: doc.username,
    createdAt: new Date(doc.createdAt).toISOString(),
    passwordHash: doc.passwordHash,
    tokenVersion: doc.tokenVersion ?? 0
  };
}

export const toPublicUser = ({ id, username, createdAt }: UserRecord | PublicUser): PublicUser => ({ id, username, createdAt });

export class UserRepository implements IUserRepository {
  async create(username: string, passwordHash: string, recoveryCodeHash: string): Promise<UserRecord> {
    try {
      const doc = await UserModel.create({ username: normalizeUsername(username), passwordHash, recoveryCodeHash });
      return toRecord(doc);
    } catch (err: any) {
      // E11000 = unique index violation: two concurrent sign-ups can't both win.
      if (err?.code === 11000) throw new UsernameTakenError();
      throw err;
    }
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const doc = await UserModel.findOne({ username: normalizeUsername(username) }).lean();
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

  async setRecoveryCode(id: string, recoveryCodeHash: string): Promise<void> {
    await UserModel.updateOne({ _id: id }, { $set: { recoveryCodeHash } });
  }

  async recoverWithCode(username: string, codeHash: string, newPasswordHash: string, newCodeHash: string): Promise<UserRecord | null> {
    // Match and update in ONE operation: two concurrent attempts can't both use the same code.
    const doc = await UserModel.findOneAndUpdate(
      { username: normalizeUsername(username), recoveryCodeHash: codeHash },
      { $set: { passwordHash: newPasswordHash, recoveryCodeHash: newCodeHash }, $inc: { tokenVersion: 1 } },
      { new: true }
    ).lean();
    return doc ? toRecord(doc) : null;
  }
}
