// M9: game screen. Shown after match:found (or a rematch countdown) with the
// player's side and opponent. Renders the server's states 100 ms behind,
// blended for smooth movement (net/interpolation.js), and sends key states;
// Enter sends `ready`, Esc or Back to menu sends `leave` (a forfeit during a
// match). Survives a dropped connection: Socket.IO reconnects and the server
// sends match:found again (workflow.md 3.10).
import { FIELD_H, FIELD_W } from '../shared/constants.js';
import { render } from '../game/render.js';
import { createInput } from '../game/input.js';
import { emit, listen } from '../net/socket.js';
import { createInterpolator } from '../net/interpolation.js';
import { createPing } from '../net/ping.js';

// After reconnecting, how long to wait for the server to put us back.
const REJOIN_WAIT_MS = 3000;

export function createGameScreen({ go }) {
  const el = document.getElementById('screen-game');
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  const buffer = createInterpolator();
  const ping = createPing({ emit: (msg) => emit('ping_check', msg) });
  let input = null;
  let off = null;
  let frameId = 0;
  let view = null;
  let match = null;
  let rejoinTimer = 0;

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
    const { state, stale } = buffer.sample(now);
    view.now = now;
    view.stale = stale;
    view.ping = ping.rtt;
    render(ctx, state, view);
    frameId = requestAnimationFrame(frame);
  }

  function startCountdown(seconds) {
    view.countdownEndsAt = performance.now() + seconds * 1000;
  }

  // A fresh key-state sender; its `seq` starts at 0 (the server resets its
  // count for this player on rejoin).
  function newInput() {
    input?.disable();
    input = createInput({
      target: window,
      send: (keys) => emit('input', keys),
      // Ready only once seated and only in waiting_ready (never lost early).
      onReady: () => {
        if (!view.side || view.readySent || buffer.latest?.phase !== 'waiting_ready') return;
        emit('ready');
        view.readySent = true;
      },
      confirmLeave: () => window.confirm('Leave match?'),
      onLeave: leave,
    });
    input.enable(); // keys only work while on the game screen
  }

  function setMatch(m) {
    match = m;
    view.side = m.side;
    view.opponent = m.opponent.username;
  }

  function show({ match: m, countdown }) {
    buffer.clear();
    view = {
      side: null,
      opponent: null,
      readySent: false,
      countdownEndsAt: 0,
      pausedUntil: 0,
      opponentAway: false, // dropped with no pauses left; the match plays on
      reconnecting: false,
      stale: false,
      ping: null,
      now: 0,
      matchEnd: null,
      message: null,
      subMessage: null,
    };
    setMatch(m);
    if (countdown) startCountdown(countdown);
    newInput();

    off = listen({
      state: (state) => buffer.push(state, performance.now()),
      countdown: ({ seconds }) => startCountdown(seconds),
      // Back in the match after a reconnect.
      'match:found': (found) => {
        clearTimeout(rejoinTimer);
        buffer.clear();
        setMatch(found);
        view.reconnecting = false;
        view.opponentAway = false;
        newInput();
      },
      'match:paused': ({ secondsLeft }) => {
        view.pausedUntil = performance.now() + secondsLeft * 1000;
      },
      'match:resumed': () => {
        view.pausedUntil = 0;
      },
      // The opponent dropped with no pause budget left (workflow.md 3.10).
      'match:away': ({ who } = {}) => {
        if (who && who !== view.side) view.opponentAway = true;
      },
      'match:back': ({ who } = {}) => {
        if (who !== view.side) view.opponentAway = false;
      },
      'match:end': (result) => go('result', { match, result }),
      'room:closed': ({ reason } = {}) => go('menu', { notice: reason }),
      pong_check: (msg) => ping.onPong(msg),
      disconnect: () => {
        view.reconnecting = true;
        input?.disable();
      },
      connect: () => {
        // Reconnected: the server sends match:found if the seat is still ours.
        clearTimeout(rejoinTimer);
        rejoinTimer = setTimeout(() => go('menu', { notice: 'room_gone' }), REJOIN_WAIT_MS);
      },
      error: ({ code } = {}) => {
        if (code !== 'logged_in_elsewhere' && code !== 'unauthorized') console.warn('server error:', code);
      },
    });

    ping.start();
    window.addEventListener('resize', fitCanvas);
    fitCanvas();
    frameId = requestAnimationFrame(frame);
  }

  function hide() {
    clearTimeout(rejoinTimer);
    ping.stop();
    input?.disable();
    input = null;
    off?.();
    off = null;
    cancelAnimationFrame(frameId);
    window.removeEventListener('resize', fitCanvas);
  }

  return { el, show, hide };
}
