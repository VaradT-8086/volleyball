// M6: one Socket.IO connection shared by every screen. The browser sends the
// login cookie with each handshake. After a dropped connection Socket.IO
// reconnects on its own for about 30 s (the server's rejoin window), and the
// server puts the player back in their match. A socket closed on purpose
// (logged in elsewhere, logged out) is not reopened until the next
// getSocket(), which the menu and its buttons call.
import { io } from '/socket.io/socket.io.esm.min.js';

// About 30 s of retries: 15 attempts, 1 to 2 s apart.
const RECONNECT = {
  reconnection: true,
  reconnectionAttempts: 15,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 2000,
  randomizationFactor: 0.2,
};

let socket = null;
let globalHandlers = {};
let onReconnectFailed = () => {};

const NOTICES = {
  opponent_left: 'Your opponent left the match.',
  room_gone: 'The match is over: you were away too long.',
  idle: 'The room was closed because nothing happened for a while.',
  logged_in_elsewhere: 'You logged in somewhere else, so this window was disconnected.',
  disconnected: 'Lost the connection to the server.',
  already_busy: 'You are already searching or in a room.',
  bad_code: 'That code did not work. Check it and try again.',
  room_full: 'That room is already full.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
  removed: 'You were removed for breaking the rules.',
};

// Text for a room:closed reason or an error code.
export function noticeText(code) {
  return NOTICES[code] ?? 'Something went wrong. Please try again.';
}

// Handlers that live on every socket, whatever screen is showing (main.js),
// and what to do when reconnecting gives up.
export function setGlobalHandlers(handlers, { reconnectFailed = () => {} } = {}) {
  globalHandlers = handlers;
  onReconnectFailed = reconnectFailed;
}

// The live socket, or a new one. `active` stays true while reconnecting.
export function getSocket() {
  if (socket && socket.active) return socket;
  closeSocket();
  socket = io(RECONNECT);
  for (const [event, fn] of Object.entries(globalHandlers)) socket.on(event, fn);
  socket.io.on('reconnect_failed', () => onReconnectFailed());
  return socket;
}

export function closeSocket() {
  if (!socket) return;
  socket.removeAllListeners();
  socket.io.removeAllListeners('reconnect_failed');
  socket.disconnect();
  socket = null;
}

// Adds a screen's listeners to the current socket; returns a function that
// removes exactly those listeners (the global ones stay).
export function listen(handlers) {
  const s = getSocket();
  for (const [event, fn] of Object.entries(handlers)) s.on(event, fn);
  return () => {
    for (const [event, fn] of Object.entries(handlers)) s.off(event, fn);
  };
}

export function emit(event, payload) {
  const s = getSocket();
  if (payload === undefined) s.emit(event);
  else s.emit(event, payload);
}
