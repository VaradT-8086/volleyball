import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError, GAME } from '../../server/core/config.js';

const validEnv = {
  MONGODB_URI: 'mongodb://example.invalid/test',
  JWT_SECRET: 'a'.repeat(64),
};

test('missing MONGODB_URI throws and names the key', () => {
  assert.throws(
    () => loadConfig({ JWT_SECRET: validEnv.JWT_SECRET }),
    (err) => err instanceof ConfigError && /MONGODB_URI/.test(err.message),
  );
});

test('missing JWT_SECRET throws and names the key', () => {
  assert.throws(
    () => loadConfig({ MONGODB_URI: validEnv.MONGODB_URI }),
    (err) => err instanceof ConfigError && /JWT_SECRET/.test(err.message),
  );
});

test('blank values count as missing', () => {
  assert.throws(() => loadConfig({ ...validEnv, JWT_SECRET: '   ' }), /JWT_SECRET/);
});

test('error message never contains a secret value', () => {
  const secret = 'super-secret-uri-value';
  try {
    loadConfig({ MONGODB_URI: secret });
    assert.fail('expected a ConfigError');
  } catch (err) {
    assert.ok(!err.message.includes(secret));
  }
});

test('valid env returns frozen config with defaults', () => {
  const config = loadConfig(validEnv);
  assert.equal(config.port, 3000);
  assert.equal(config.nodeEnv, 'development');
  assert.equal(config.isProduction, false);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.game));
  assert.equal(config.game, GAME);
});

test('PORT and NODE_ENV are parsed', () => {
  const config = loadConfig({ ...validEnv, PORT: '4000', NODE_ENV: 'production' });
  assert.equal(config.port, 4000);
  assert.equal(config.isProduction, true);
});

test('invalid PORT or NODE_ENV throws', () => {
  assert.throws(() => loadConfig({ ...validEnv, PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ ...validEnv, PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ ...validEnv, NODE_ENV: 'staging' }), /NODE_ENV/);
});

test('game constants match workflow.md section 3.14', () => {
  assert.equal(GAME.TICK_RATE, 30);
  assert.equal(GAME.POINTS_TO_WIN, 11);
  assert.equal(GAME.WIN_BY, 2);
  assert.equal(GAME.POINT_CAP, 15);
  assert.equal(GAME.REJOIN_WINDOW_MS, 30000);
});

test('SIM_LAG_MS: off by default, parsed in development, forced off in production', () => {
  assert.equal(loadConfig(validEnv).simLagMs, 0);
  assert.equal(loadConfig({ ...validEnv, SIM_LAG_MS: '' }).simLagMs, 0);
  assert.equal(loadConfig({ ...validEnv, SIM_LAG_MS: '150' }).simLagMs, 150);
  const prod = loadConfig({ ...validEnv, NODE_ENV: 'production', SIM_LAG_MS: '250' });
  assert.equal(prod.simLagMs, 0);
  assert.equal(prod.simLagIgnored, true);
  assert.equal(loadConfig({ ...validEnv, NODE_ENV: 'production' }).simLagIgnored, false);
});

test('SIM_LAG_MS must be an integer from 0 to 1000', () => {
  for (const bad of ['-1', '1001', '1.5', 'abc']) {
    assert.throws(() => loadConfig({ ...validEnv, SIM_LAG_MS: bad }), /SIM_LAG_MS/, bad);
  }
});

test('ALLOWED_ORIGINS: empty by default, parsed and normalised', () => {
  assert.deepEqual(loadConfig(validEnv).allowedOrigins, []);
  assert.deepEqual(loadConfig({ ...validEnv, ALLOWED_ORIGINS: ' ' }).allowedOrigins, []);
  const config = loadConfig({ ...validEnv, ALLOWED_ORIGINS: 'http://192.168.1.20:3000, https://Example.com/ ,' });
  assert.deepEqual(config.allowedOrigins, ['http://192.168.1.20:3000', 'https://example.com']);
  assert.ok(Object.isFrozen(config.allowedOrigins));
});

test('ALLOWED_ORIGINS rejects anything that is not an http(s) origin', () => {
  for (const bad of ['null', '*', 'example.com', 'ftp://example.com', 'http://example.com/path', 'http://a.com?x=1', 'http://user@a.com']) {
    assert.throws(() => loadConfig({ ...validEnv, ALLOWED_ORIGINS: bad }), /ALLOWED_ORIGINS/, bad);
  }
});

test('gateway limits match workflow.md section 3.14', () => {
  assert.equal(GAME.INPUT_RATE_LIMIT, 60);
  assert.equal(GAME.EVENT_RATE_LIMIT, 10);
  assert.equal(GAME.RATE_LIMIT_KICK_SECONDS, 3);
  assert.equal(GAME.MAX_STRIKES, 10);
  assert.equal(GAME.JOIN_RATE_LIMIT, 5);
});

test('pause budget matches workflow.md section 3.14', () => {
  assert.equal(GAME.PAUSE_LIMIT, 3);
  assert.equal(GAME.PAUSE_BUDGET_MS, 60000);
});

test('rally limits match workflow.md section 3.14', () => {
  assert.equal(GAME.MAX_TOUCHES, 6);
  assert.equal(GAME.TOUCH_COOLDOWN_TICKS, 5);
  assert.equal(GAME.MAX_SIDE_TIME_MS, 12000);
});
