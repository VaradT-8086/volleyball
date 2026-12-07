import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { attachOfflineRoom } from '../../server/game/offlineRoom.js';

// No MongoDB needed: P1's room never touches the database.
describe('hard-coded offline room over Socket.IO', { timeout: 30_000 }, () => {
  let server;
  let io;
  let room;
  let url;
  const clients = [];

  before(async () => {
    server = http.createServer();
    io = new Server(server, { maxHttpBufferSize: 1024 });
    room = attachOfflineRoom(io);
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  after(async () => {
    for (const c of clients) c.disconnect();
    room.dispose();
    await io.close();
  });

  function client() {
    const c = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    clients.push(c);
    return c;
  }

  function next(socket, event, predicate = () => true, ms = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, handler);
        reject(new Error(`timed out waiting for ${event}`));
      }, ms);
      function handler(payload) {
        if (!predicate(payload)) return;
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(payload);
      }
      socket.on(event, handler);
    });
  }

  let a;
  let b;

  test('first two sockets get left and right', async () => {
    a = client();
    const helloA = await next(a, 'hello');
    b = client();
    const helloB = await next(b, 'hello');
    assert.deepEqual(helloA, { side: 'left' });
    assert.deepEqual(helloB, { side: 'right' });
  });

  test('a third socket is refused with room_full', async () => {
    const c = client();
    const [err] = await Promise.all([next(c, 'error'), next(c, 'disconnect')]);
    assert.deepEqual(err, { code: 'room_full' });
  });

  test('a badly shaped input gets invalid_message and changes nothing', async () => {
    const err = next(a, 'error');
    a.emit('input', { seq: 1, left: true, right: false, jump: false, x: 999 });
    assert.deepEqual(await err, { code: 'invalid_message' });
    assert.equal(room.ack.left, 0);
  });

  test('both ready: countdown, then state broadcasts in the 3.7 shape', async () => {
    const countdown = next(b, 'countdown');
    a.emit('ready');
    b.emit('ready');
    assert.deepEqual(await countdown, { seconds: 3 });

    a.emit('input', { seq: 4, left: false, right: true, jump: false });
    const s = await next(b, 'state', (st) => st.ack.left === 4);
    assert.deepEqual(Object.keys(s).sort(), ['ack', 'ball', 'left', 'phase', 'right', 'score', 't']);
    assert.equal(s.phase, 'countdown');
    assert.deepEqual(s.score, { left: 0, right: 0 });
  });

  test('a disconnect resets the room for the remaining player', async () => {
    const reset = next(b, 'state', (st) => st.phase === 'waiting_ready');
    a.disconnect();
    const s = await reset;
    assert.deepEqual(s.score, { left: 0, right: 0 });
    assert.equal(room.playerCount, 1);
  });
});
