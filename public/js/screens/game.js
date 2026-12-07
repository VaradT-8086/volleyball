// M9: game screen. Opens the socket when shown (the browser sends the login
// cookie with the handshake) and closes it when hidden. Draws the latest
// `state` from the server.
import { io } from '/socket.io/socket.io.esm.min.js';
import { FIELD_H, FIELD_W } from '../shared/constants.js';
import { render } from '../game/render.js';
import { createInput } from '../game/input.js';

const ERROR_TEXT = {
  room_full: ['Room is full', 'Two players are already in. Try again later.'],
};

export function createGameScreen({ go }) {
  const el = document.getElementById('screen-game');
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  document.getElementById('game-menu').addEventListener('click', () => go('menu'));

  let socket = null;
  let input = null;
  let frameId = 0;
  let latest = null;
  let view = null;

  function newView() {
    return { side: null, readySent: false, countdownEndsAt: 0, now: 0, matchEnd: null, message: null, subMessage: null };
  }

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

  function frame(now) {
    view.now = now;
    render(ctx, latest, view);
    frameId = requestAnimationFrame(frame);
  }

  function show() {
    latest = null;
    view = newView();
    socket = io({ reconnection: false });

    input = createInput({
      target: window,
      send: (keys) => socket.emit('input', keys),
      onReady: () => {
        if (!view.side || view.readySent || latest?.phase !== 'waiting_ready') return;
        socket.emit('ready');
        view.readySent = true;
      },
      confirmLeave: () => window.confirm('Leave match?'),
      onLeave: () => go('menu'),
    });

    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') go('login', { message: 'Please log in again.' });
      else setMessage('Cannot connect', 'Check your connection, then go back to the menu.');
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
      if (code === 'unauthorized') {
        go('login', { message: 'You were logged out.' });
        return;
      }
      if (ERROR_TEXT[code]) {
        input.disable();
        setMessage(...ERROR_TEXT[code]);
      } else console.warn('server error:', code);
    });

    socket.on('disconnect', () => {
      input.disable();
      view.side = null;
      view.readySent = false;
      if (!view.message) setMessage('Disconnected', 'Go back to the menu to play again.');
    });

    window.addEventListener('resize', fitCanvas);
    fitCanvas();
    frameId = requestAnimationFrame(frame);
  }

  function hide() {
    input?.disable();
    input = null;
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
      socket = null;
    }
    cancelAnimationFrame(frameId);
    window.removeEventListener('resize', fitCanvas);
  }

  return { el, show, hide };
}
