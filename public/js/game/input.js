// M9: keyboard -> `input { seq, left, right, jump }` key-state messages
// (workflow.md M9 "Controls"). Sends on every key change plus a heartbeat.
// No DOM access at module load, so tests can import it in Node.
import { INPUT_HEARTBEAT_MS } from '../shared/constants.js';

export const KEY_MAP = Object.freeze({
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyW: 'jump',
  ArrowUp: 'jump',
  Space: 'jump',
  // KeyS: unused for now
});

// Keys whose browser default (scrolling) must not happen on the game screen.
const PREVENT_DEFAULT = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']);

const RELEASED = Object.freeze({ left: false, right: false, jump: false });

export function keysToInput(pressed) {
  const out = { left: false, right: false, jump: false };
  for (const code of pressed) {
    const action = KEY_MAP[code];
    if (action) out[action] = true;
  }
  return out;
}

const sameKeys = (a, b) => a.left === b.left && a.right === b.right && a.jump === b.jump;

export function createInput({
  target,
  send,
  onReady = () => {},
  onLeave = () => {},
  confirmLeave = () => true,
  heartbeatMs = INPUT_HEARTBEAT_MS,
  setInterval: startTimer = globalThis.setInterval,
  clearInterval: stopTimer = globalThis.clearInterval,
}) {
  const pressed = new Set();
  let current = RELEASED;
  let seq = 0;
  let enabled = false;
  let heartbeat = null;

  function emit() {
    seq += 1;
    send({ seq, left: current.left, right: current.right, jump: current.jump });
  }

  function update() {
    const next = keysToInput(pressed);
    if (sameKeys(next, current)) return;
    current = next;
    emit();
  }

  function releaseAll() {
    pressed.clear();
    update();
  }

  function onKeyDown(e) {
    if (PREVENT_DEFAULT.has(e.code)) e.preventDefault();
    if (e.code === 'Enter') {
      if (!e.repeat) onReady();
      return;
    }
    if (e.code === 'Escape') {
      if (e.repeat) return;
      releaseAll(); // the confirm dialog swallows keyup events
      if (confirmLeave()) onLeave();
      return;
    }
    if (!KEY_MAP[e.code]) return;
    pressed.add(e.code);
    update();
  }

  function onKeyUp(e) {
    if (PREVENT_DEFAULT.has(e.code)) e.preventDefault();
    pressed.delete(e.code);
    update();
  }

  return {
    enable() {
      if (enabled) return;
      enabled = true;
      target.addEventListener('keydown', onKeyDown);
      target.addEventListener('keyup', onKeyUp);
      target.addEventListener('blur', releaseAll);
      heartbeat = startTimer(emit, heartbeatMs);
    },
    disable() {
      if (!enabled) return;
      releaseAll();
      enabled = false;
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', releaseAll);
      stopTimer(heartbeat);
      heartbeat = null;
    },
    get keys() {
      return { ...current };
    },
  };
}
