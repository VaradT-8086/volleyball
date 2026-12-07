// M9: game screen. Shown after match:found (or a rematch countdown) with the
// player's side and opponent. Draws the latest `state` from the server and
// sends key states; Enter sends `ready`, Esc or Back to menu sends `leave`.
import { FIELD_H, FIELD_W } from '../shared/constants.js';
import { render } from '../game/render.js';
import { createInput } from '../game/input.js';
import { emit, listen } from '../net/socket.js';

export function createGameScreen({ go }) {
  const el = document.getElementById('screen-game');
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  let input = null;
  let off = null;
  let frameId = 0;
  let latest = null;
  let view = null;
  let match = null;

  function leave() {
    emit('leave');
    go('menu');
  }

  document.getElementById('game-menu').addEventListener('click', leave);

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

  function startCountdown(seconds) {
    view.countdownEndsAt = performance.now() + seconds * 1000;
  }

  function show({ match: m, countdown }) {
    match = m;
    latest = null;
    view = {
      side: m.side,
      opponent: m.opponent.username,
      readySent: false,
      countdownEndsAt: 0,
      now: 0,
      matchEnd: null,
      message: null,
      subMessage: null,
    };
    if (countdown) startCountdown(countdown);

    input = createInput({
      target: window,
      send: (keys) => emit('input', keys),
      // Ready only once seated and only in waiting_ready (never lost early).
      onReady: () => {
        if (!view.side || view.readySent || latest?.phase !== 'waiting_ready') return;
        emit('ready');
        view.readySent = true;
      },
      confirmLeave: () => window.confirm('Leave match?'),
      onLeave: leave,
    });

    off = listen({
      state: (state) => {
        latest = state;
      },
      countdown: ({ seconds }) => startCountdown(seconds),
      'match:end': (result) => go('result', { match, result }),
      'room:closed': ({ reason } = {}) => go('menu', { notice: reason }),
      error: ({ code } = {}) => {
        if (code !== 'logged_in_elsewhere' && code !== 'unauthorized') console.warn('server error:', code);
      },
    });

    input.enable(); // keys only work while on the game screen
    window.addEventListener('resize', fitCanvas);
    fitCanvas();
    frameId = requestAnimationFrame(frame);
  }

  function hide() {
    input?.disable();
    input = null;
    off?.();
    off = null;
    cancelAnimationFrame(frameId);
    window.removeEventListener('resize', fitCanvas);
  }

  return { el, show, hide };
}
