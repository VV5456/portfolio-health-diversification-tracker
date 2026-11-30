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
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

function toRecord(doc: any): UserRecord {
  return {
    id: String(doc._id),
    email: doc.email,
    emailVerified: !!doc.emailVerified,
    createdAt: new Date(doc.createdAt).toISOString(),
    passwordHash: doc.passwordHash,
    tokenVersion: doc.tokenVersion ?? 0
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
}
