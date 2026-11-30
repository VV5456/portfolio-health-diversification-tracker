import { MongoBinary } from 'mongodb-memory-server';

/**
 * Runs ONCE before any test file (Vitest globalSetup).
 *
 * The DB-backed test files each start their own in-memory MongoDB. On a fresh machine
 * the mongod binary (~75 MB) is not cached yet, and if ~8 test files try to download it
 * in parallel they fight over the download lock and fail. Fetching it here first means
 * every worker finds it already cached.
 */
export default async function globalSetup(): Promise<void> {
  const binaryPath = await MongoBinary.getPath();
  if (!binaryPath) throw new Error('Could not download or locate the MongoDB binary for tests');
}
