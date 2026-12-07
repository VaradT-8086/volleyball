// Test helper: a single-node in-memory replica set, so MongoDB transactions
// work (stats.service.recordMatch). Tests never touch the Atlas URI in .env.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectDb, disconnectDb } from '../../server/core/db.js';
import { prepareCollections } from '../../server/index.js';

// Starts the replica set, connects Mongoose and creates the collections and
// indexes (as the server does at startup). Returns { stop }.
export async function startReplSet() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connectDb(replSet.getUri(), { retries: 1 });
  await prepareCollections();
  return {
    uri: replSet.getUri(),
    async stop() {
      await disconnectDb();
      await replSet.stop();
    },
  };
}
