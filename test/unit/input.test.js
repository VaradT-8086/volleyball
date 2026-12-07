import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createInput, keysToInput } from '../../public/js/game/input.js';

class KeyEvent extends Event {
  constructor(type, code, repeat = false) {
    super(type, { cancelable: true });
    this.code = code;
    this.repeat = repeat;
  }
}

function setup(opts = {}) {
  const target = new EventTarget();
  const sent = [];
  const calls = { ready: 0, leave: 0 };
  let tick = null;
  const input = createInput({
    target,
    send: (msg) => sent.push(msg),
    onReady: () => calls.ready++,
    onLeave: () => calls.leave++,
    setInterval: (fn) => {
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
    ...opts,
  });
  const press = (code, repeat) => {
    const e = new KeyEvent('keydown', code, repeat);
    target.dispatchEvent(e);
    return e;
  };
  const release = (code) => {
    const e = new KeyEvent('keyup', code);
    target.dispatchEvent(e);
    return e;
  };
  return { input, target, sent, calls, press, release, heartbeat: () => tick?.() };
}

describe('keysToInput', () => {
  test('maps both key sets; S is unused', () => {
    assert.deepEqual(keysToInput(new Set(['KeyA'])), { left: true, right: false, jump: false });
    assert.deepEqual(keysToInput(new Set(['ArrowLeft'])), { left: true, right: false, jump: false });
    assert.deepEqual(keysToInput(new Set(['KeyD'])), { left: false, right: true, jump: false });
    assert.deepEqual(keysToInput(new Set(['ArrowRight'])), { left: false, right: true, jump: false });
    for (const code of ['KeyW', 'ArrowUp', 'Space']) {
      assert.deepEqual(keysToInput(new Set([code])), { left: false, right: false, jump: true });
    }
    assert.deepEqual(keysToInput(new Set(['KeyS', 'KeyQ'])), { left: false, right: false, jump: false });
  });
});

describe('createInput', () => {
  let ctx;
  beforeEach(() => {
    ctx = setup();
    ctx.input.enable();
  });

  test('sends only on change, with an increasing seq', () => {
    ctx.press('KeyD');
    ctx.press('KeyD', true); // auto-repeat: no change
    ctx.press('ArrowRight'); // still "right": no change
    ctx.release('KeyD'); // ArrowRight still held: no change
    ctx.release('ArrowRight');
    ctx.press('KeyS'); // unused
    assert.deepEqual(ctx.sent, [
      { seq: 1, left: false, right: true, jump: false },
      { seq: 2, left: false, right: false, jump: false },
    ]);
  });

  test('heartbeat resends the current key state', () => {
    ctx.press('Space');
    ctx.heartbeat();
    ctx.heartbeat();
    assert.equal(ctx.sent.length, 3);
    assert.deepEqual(ctx.sent[2], { seq: 3, left: false, right: false, jump: true });
  });

  test('window blur releases every key and sends it', () => {
    ctx.press('KeyA');
    ctx.press('KeyW');
    ctx.target.dispatchEvent(new Event('blur'));
    assert.deepEqual(ctx.sent.at(-1), { seq: 3, left: false, right: false, jump: false });
  });

  test('preventDefault for arrows and Space only', () => {
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']) {
      assert.equal(ctx.press(code).defaultPrevented, true, code);
      assert.equal(ctx.release(code).defaultPrevented, true, code);
    }
    assert.equal(ctx.press('KeyA').defaultPrevented, false);
    assert.equal(ctx.press('Tab').defaultPrevented, false);
  });

  test('Enter means ready, ignoring auto-repeat', () => {
    ctx.press('Enter');
    ctx.press('Enter', true);
    assert.equal(ctx.calls.ready, 1);
    assert.equal(ctx.sent.length, 0);
  });

  test('Esc asks to confirm before leaving', () => {
    let answer = false;
    const c = setup({ confirmLeave: () => answer });
    c.input.enable();
    c.press('KeyA');
    c.press('Escape');
    assert.equal(c.calls.leave, 0);
    assert.deepEqual(c.sent.at(-1), { seq: 2, left: false, right: false, jump: false }, 'keys released first');
    answer = true;
    c.press('Escape');
    assert.equal(c.calls.leave, 1);
  });

  test('keys do nothing when disabled; disabling releases keys and stops the heartbeat', () => {
    ctx.press('KeyD');
    ctx.input.disable();
    assert.deepEqual(ctx.sent.at(-1), { seq: 2, left: false, right: false, jump: false });
    ctx.press('KeyA');
    ctx.press('Enter');
    ctx.heartbeat();
    assert.equal(ctx.sent.length, 2);
    assert.equal(ctx.calls.ready, 0);
  });
});
