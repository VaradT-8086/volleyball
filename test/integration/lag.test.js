import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';

// SIM_LAG_MS (lag testing): every message is delayed by half of it each way,
// so a ping round trip takes about SIM_LAG_MS longer.
const SECRET = 'test-secret-'.padEnd(64, 'x');
// No database here: results are not saved, so match:end has no stats.
const noSave = async () => null;
const ID = '000000000000000000000777';
const loadUser = async (id) => (id === ID ? { _id: ID, username: 'Laggy' } : null);

async function roundTrip(simLagMs) {
  const { server, io, gateway } = createServer(
    { jwtSecret: SECRET, isProduction: false, game: GAME, simLagMs },
    { loadUser, recordResult: noSave },
  );
  await new Promise((resolve) => server.listen(0, resolve));
  const socket = connect(`http://localhost:${server.address().port}`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    extraHeaders: { cookie: `token=${signToken({ id: ID, username: 'Laggy' }, SECRET)}` },
  });
  try {
    await new Promise((resolve) => socket.once('connect', resolve));
    const t0 = performance.now();
    const pong = await new Promise((resolve) => {
      socket.once('pong_check', resolve);
      socket.emit('ping_check', { id: 1 });
    });
    assert.deepEqual(pong, { id: 1 });
    return performance.now() - t0;
  } finally {
    socket.disconnect();
    gateway.dispose();
    await io.close();
  }
}

describe('SIM_LAG_MS delay wrapper', { timeout: 20_000 }, () => {
  let fast;
  before(async () => {
    fast = await roundTrip(0);
  });

  test('without lag a round trip is quick', () => {
    assert.ok(fast < 100, `${fast} ms`);
  });

  test('with SIM_LAG_MS=200 a round trip takes about 200 ms more', async () => {
    const slow = await roundTrip(200);
    assert.ok(slow >= 195, `${slow} ms`);
    assert.ok(slow < 600, `${slow} ms`);
  });
});
