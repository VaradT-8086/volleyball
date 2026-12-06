import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectDb, isDbUp, redact } from '../../server/core/db.js';

test('redact hides credentials in MongoDB URIs', () => {
  const msg = 'failed to reach mongodb+srv://alice:hunter2@cluster0.example.net/db';
  const out = redact(msg);
  assert.ok(!out.includes('alice'));
  assert.ok(!out.includes('hunter2'));
  assert.match(out, /mongodb\+srv:\/\/\*\*\*@cluster0/);
  assert.equal(redact('mongodb://localhost:27017'), 'mongodb://localhost:27017');
});

test('connectDb rejects with no URI', async () => {
  await assert.rejects(() => connectDb(''), /no MongoDB URI/);
});

test('connectDb gives up after the given retries', async () => {
  await assert.rejects(
    () => connectDb('mongodb://127.0.0.1:1/never', { retries: 2, delayMs: 1, serverSelectionTimeoutMS: 100 }),
    /after 2 attempts/,
  );
  assert.equal(isDbUp(), false);
});
