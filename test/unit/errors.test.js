import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, errorHandler, notFound, toClientError } from '../../server/core/errors.js';

function fakeRes() {
  return {
    headersSent: false,
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

const req = { method: 'GET', path: '/x' };

test('AppError keeps its code and status', () => {
  const err = new AppError('room_full', 409);
  assert.equal(err.code, 'room_full');
  assert.equal(err.status, 409);
  assert.ok(err instanceof Error);
});

test('AppError defaults to status 400', () => {
  assert.equal(new AppError('bad_code').status, 400);
});

test('errorHandler sends AppError as { error: code }', () => {
  const res = fakeRes();
  errorHandler(new AppError('invalid_credentials', 401), req, res, () => {});
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: 'invalid_credentials' });
});

test('a plain Error becomes a generic 500 with no message or stack', () => {
  const res = fakeRes();
  const err = new Error('secret detail: mongodb+srv://user:pass@host');
  errorHandler(err, req, res, () => {});
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: 'internal' });
  const sent = JSON.stringify(res.body);
  assert.ok(!sent.includes('secret'));
  assert.ok(!sent.includes('at '));
});

test('body-parser errors map to safe client codes', () => {
  assert.deepEqual(toClientError({ type: 'entity.too.large' }), { status: 413, code: 'payload_too_large' });
  assert.deepEqual(toClientError({ type: 'entity.parse.failed' }), { status: 400, code: 'invalid_json' });
});

test('errorHandler defers to next() when headers were already sent', () => {
  const res = fakeRes();
  res.headersSent = true;
  const err = new Error('late');
  let forwarded;
  errorHandler(err, req, res, (e) => {
    forwarded = e;
  });
  assert.equal(forwarded, err);
  assert.equal(res.body, undefined);
});

test('notFound sends 404 { error: "not_found" }', () => {
  const res = fakeRes();
  notFound(req, res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: 'not_found' });
});
