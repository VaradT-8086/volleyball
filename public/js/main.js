// M9: P1 boot. One game screen that joins the hard-coded room (the screen
// router arrives with P2/P3). Draws the latest `state` from the server.
import { io } from '/socket.io/socket.io.esm.min.js';
import { FIELD_H, FIELD_W } from './shared/constants.js';
import { render } from './game/render.js';
import { createInput } from './game/input.js';

const ERROR_TEXT = {
  room_full: ['Room is full', 'Two players are already in. Close a tab and reload.'],
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const socket = io();

const view = {
  side: null,
  readySent: false,
  countdownEndsAt: 0,
  now: 0,
  matchEnd: null,
  message: null,
  subMessage: null,
};
let latest = null;

function setMessage(message, subMessage = null) {
  view.message = message;
  view.subMessage = subMessage;
}

// Sharp drawing on high-DPI screens; the game uses 800x450 logical units.
function fitCanvas() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(FIELD_W * dpr);
  canvas.height = Math.round(FIELD_H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

const input = createInput({
  target: window,
  send: (keys) => socket.emit('input', keys),
  onReady: () => {
    if (!view.side || view.readySent || latest?.phase !== 'waiting_ready') return;
    socket.emit('ready');
    view.readySent = true;
  },
  confirmLeave: () => window.confirm('Leave match?'),
  onLeave: () => {
    input.disable();
    socket.disconnect();
    setMessage('You left', 'Reload the page to play again.');
  },
});

socket.on('hello', ({ side }) => {
  view.side = side;
  setMessage(null);
  input.enable(); // keys only work while on the game screen
});

socket.on('state', (state) => {
  // Back to waiting after a match or a reset: the player must ready again.
  if (state.phase === 'waiting_ready' && latest && latest.phase !== 'waiting_ready') {
    view.readySent = false;
    view.matchEnd = null;
  }
  latest = state;
});

socket.on('countdown', ({ seconds }) => {
  view.countdownEndsAt = performance.now() + seconds * 1000;
});

socket.on('match:end', (payload) => {
  view.matchEnd = payload;
});

socket.on('error', ({ code } = {}) => {
  if (ERROR_TEXT[code]) {
    input.disable();
    setMessage(...ERROR_TEXT[code]);
  }
  else console.warn('server error:', code);
});

socket.on('disconnect', () => {
  input.disable();
  view.side = null;
  view.readySent = false;
  if (!view.message) setMessage('Disconnected', 'Reload the page to play.');
});

socket.on('connect', () => {
  if (view.message === 'Disconnected') setMessage(null);
});

function frame(now) {
  view.now = now;
  render(ctx, latest, view);
  requestAnimationFrame(frame);
}

window.addEventListener('resize', fitCanvas);
fitCanvas();
requestAnimationFrame(frame);
