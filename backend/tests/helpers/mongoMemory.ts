import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { connectMongo, disconnectMongo } from '../../src/db/mongo.js';
// Register models so connectMongo() builds their indexes.
import '../../src/models/Holding.js';
import '../../src/models/TargetAllocation.js';
import '../../src/models/Digest.js';
import '../../src/models/User.js';
import '../../src/models/Usage.js';
import '../../src/models/SummaryCache.js';

/**
 * Spins up a throwaway in-memory MongoDB per test file.
 * Usage:  const db = useInMemoryMongo();  (call at the top of a describe block)
 */
export function useInMemoryMongo() {
  let server: MongoMemoryServer;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await connectMongo(server.getUri('portfolioiq-test'));
  }, 120_000);

  afterEach(async () => {
    const collections = await mongoose.connection.db!.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
  });

  afterAll(async () => {
    await disconnectMongo();
    await server?.stop();
  });
}
