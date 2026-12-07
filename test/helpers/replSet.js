// Test helper: a single-node in-memory replica set, so MongoDB transactions
// work (stats.service.recordMatch). Tests never touch the Atlas URI in .env.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectDb, disconnectDb } from '../../server/core/db.js';

// Starts the replica set and connects Mongoose to it. Returns { stop }.
export async function startReplSet() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connectDb(replSet.getUri(), { retries: 1 });
  return {
    uri: replSet.getUri(),
    async stop() {
      await disconnectDb();
      await replSet.stop();
    },
  };
}
