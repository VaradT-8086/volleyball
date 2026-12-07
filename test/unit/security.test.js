import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { applySecurity } from '../../server/core/security.js';

async function csp(options) {
  const app = applySecurity(express(), options);
  app.get('/', (_req, res) => res.send('ok'));
  const res = await request(app).get('/');
  const header = res.headers['content-security-policy'];
  assert.ok(header, 'CSP header is set');
  return header;
}

test('development: CSP has no upgrade-insecure-requests (plain HTTP on a LAN works)', async () => {
  const header = await csp({ isProduction: false });
  assert.doesNotMatch(header, /upgrade-insecure-requests/);
  assert.match(header, /default-src 'self'/, 'the rest of the policy stays');
  assert.doesNotMatch(await csp(), /upgrade-insecure-requests/, 'default is development');
});

test('production: CSP keeps upgrade-insecure-requests', async () => {
  assert.match(await csp({ isProduction: true }), /upgrade-insecure-requests/);
});
