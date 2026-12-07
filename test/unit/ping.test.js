import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPing } from '../../public/js/net/ping.js';

function setup() {
  let t = 0;
  const sent = [];
  let tick = null;
  const ping = createPing({
    emit: (msg) => sent.push(msg),
    now: () => t,
    setInterval: (fn, ms) => {
      tick = { fn, ms };
      return 42;
    },
    clearInterval: (h) => {
      if (h === 42) tick = null;
    },
  });
  return { ping, sent, advance: (ms) => (t += ms), tick: () => tick };
}

test('sends ping_check at once and every 2 s; rtt from the matching pong', () => {
  const c = setup();
  c.ping.start();
  assert.deepEqual(c.sent, [{ id: 1 }]);
  assert.equal(c.tick().ms, 2000);
  assert.equal(c.ping.rtt, null);
  c.advance(48);
  c.ping.onPong({ id: 1 });
  assert.equal(c.ping.rtt, 48);
  c.tick().fn();
  assert.deepEqual(c.sent.at(-1), { id: 2 });
});

test('unknown, repeated or old ids are ignored', () => {
  const c = setup();
  c.ping.start();
  c.advance(30);
  c.ping.onPong({ id: 1 });
  c.advance(500);
  c.ping.onPong({ id: 1 });
  c.ping.onPong({ id: 99 });
  c.ping.onPong(null);
  assert.equal(c.ping.rtt, 30);
  for (let i = 0; i < 6; i += 1) c.tick().fn();
  c.ping.onPong({ id: 2 });
  assert.equal(c.ping.rtt, 30, 'too old');
});

test('stop clears the timer; start twice does not double the timer', () => {
  const c = setup();
  c.ping.start();
  c.ping.start();
  assert.equal(c.sent.length, 1);
  c.ping.stop();
  assert.equal(c.tick(), null);
});
