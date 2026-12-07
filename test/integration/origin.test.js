import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../../server/index.js';
import { GAME } from '../../server/core/config.js';
import { signToken } from '../../server/auth/token.js';

// The Origin check on the Socket.IO handshake (workflow.md 3.8). Users are
// stubbed, so no MongoDB is needed.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const LAN_ORIGIN = 'http://lan-test.local:3000';
const noSave = async () => null;
const idOf = (n) => String(n).padStart(24, '0');
const loadUser = async (id) => {
  const n = Number.parseInt(id, 10);
  return /^\d{24}$/.test(id) && n > 0 ? { _id: id, username: `Origin${n}`, stats: { wins: 0, losses: 0 } } : null;
};
const cookieFor = (n) => `token=${signToken({ id: idOf(n), username: `Origin${n}` }, SECRET)}`;

describe('Origin check on the socket handshake (gateway/origin.js)', { timeout: 60_000 }, () => {
  let io;
  let gateway;
  let url;
  let clients = [];
  let nextUser = 0;

  before(async () => {
    let server;
    ({ server, io, gateway } = createServer(
      { jwtSecret: SECRET, isProduction: false, game: GAME, allowedOrigins: [LAN_ORIGIN] },
      { loadUser, recordResult: noSave },
    ));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  afterEach(() => {
    for (const c of clients) c.disconnect();
    clients = [];
  });

  after(async () => {
    gateway.dispose();
    await io.close();
  });

  function once(socket, event, ms = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  // Default transports, like a browser: long-polling first, then the upgrade.
  function browserLike(headers = {}, n = (nextUser += 1)) {
    const socket = connect(url, {
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: cookieFor(n), ...headers },
    });
    clients.push(socket);
    return socket;
  }

  async function assertPair(headers) {
    const a = browserLike(headers);
    const b = browserLike(headers);
    await Promise.all([once(a, 'connect'), once(b, 'connect')]);
    const found = [once(a, 'match:found'), once(b, 'match:found')];
    a.emit('queue:join');
    b.emit('queue:join');
    const [fa, fb] = await Promise.all(found);
    assert.deepEqual([fa.side, fb.side].sort(), ['left', 'right']);
    assert.equal(fa.roomCode, fb.roomCode);
  }

  async function assertRefused(origin) {
    const n = (nextUser += 1);
    const err = await once(browserLike({ origin }, n), 'connect_error');
    assert.ok(err instanceof Error);
    assert.equal(gateway.presence.get(idOf(n)), null);
  }

  test('a browser-like client (polling first, no Origin) connects and pairs through queue:join', async () => {
    await assertPair({});
  });

  test('an Origin matching the Host (what a browser sends on the WebSocket upgrade) is accepted', async () => {
    await assertPair({ origin: url });
  });

  test('an Origin listed in ALLOWED_ORIGINS is accepted', async () => {
    const socket = browserLike({ origin: LAN_ORIGIN });
    await once(socket, 'connect');
  });

  test('a foreign Origin is refused', async () => {
    await assertRefused('http://evil.example');
  });

  test('the literal "null" Origin is refused', async () => {
    await assertRefused('null');
  });

  test('a foreign Origin is refused on a direct WebSocket too', async () => {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: { cookie: cookieFor((nextUser += 1)), origin: 'http://evil.example' },
    });
    clients.push(socket);
    await once(socket, 'connect_error');
  });
});
