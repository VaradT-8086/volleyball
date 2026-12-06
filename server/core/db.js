// M1: MongoDB connection through Mongoose. Retries on startup, closes cleanly
// on shutdown. The connection string is never logged.
import mongoose from 'mongoose';
import { logger } from './logger.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Removes credentials from anything that looks like a MongoDB URI.
export function redact(text) {
  return String(text).replace(/(mongodb(?:\+srv)?:\/\/)[^@/\s]*@/gi, '$1***@');
}

export async function connectDb(uri, { retries = 5, delayMs = 2000, serverSelectionTimeoutMS = 5000 } = {}) {
  if (!uri) throw new Error('connectDb: no MongoDB URI given');

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS });
      logger.info('MongoDB connected');
      return mongoose.connection;
    } catch (err) {
      logger.warn(`MongoDB connection attempt ${attempt}/${retries} failed: ${redact(err.message)}`);
      if (attempt === retries) {
        throw new Error(`Could not connect to MongoDB after ${retries} attempts`, { cause: err });
      }
      await sleep(delayMs * attempt);
    }
  }
  return mongoose.connection;
}

export async function disconnectDb() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected');
  }
}

export function isDbUp() {
  return mongoose.connection.readyState === 1;
}
