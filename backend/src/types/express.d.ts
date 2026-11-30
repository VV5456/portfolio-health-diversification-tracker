import { PublicUser } from '../repositories/userRepository.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by requireAuth for authenticated requests. */
    user?: PublicUser;
  }
}

export {};
