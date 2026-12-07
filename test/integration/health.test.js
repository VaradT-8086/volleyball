import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../server/index.js';
import { connectDb, disconnectDb } from '../../server/core/db.js';

// Always an in-memory MongoDB, never the Atlas URI from .env.
describe('GET /health and app basics', { timeout: 180_000 }, () => {
  let mongod;
  const app = createApp({ jwtSecret: 'test-secret' });

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDb(mongod.getUri(), { retries: 1 });
  });

  after(async () => {
    await disconnectDb();
    await mongod?.stop();
  });

  test('returns 200 { ok: true, db: "up" } when connected', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, db: 'up' });
  });

  test('sets security headers and hides x-powered-by', async () => {
    const res = await request(app).get('/health');
    assert.ok(res.headers['content-security-policy']);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  });

  test('serves the static public/ folder', async () => {
    const res = await request(app).get('/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
  });

  test('unknown route returns 404 { error: "not_found" } only', async () => {
    const res = await request(app).get('/nope');
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { error: 'not_found' });
  });

  test('JSON bodies over 10 KB are rejected', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(11 * 1024) }));
    assert.equal(res.status, 413);
    assert.deepEqual(res.body, { error: 'payload_too_large' });
  });

  test('malformed JSON returns 400 { error: "invalid_json" }', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'invalid_json' });
  });

  test('returns 503 { ok: false, db: "down" } after disconnect', async () => {
    await disconnectDb();
    const res = await request(app).get('/health');
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { ok: false, db: 'down' });
  });
});
