import mongoose from 'mongoose';

/**
 * Opens the single shared Mongoose connection used by all models.
 * Mongoose buffers model calls until the connection is ready, so this is
 * awaited once at startup (server.ts / scripts) before serving requests.
 */
export async function connectMongo(uri: string): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  // Make sure unique indexes exist before the first write.
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  return mongoose;
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}
