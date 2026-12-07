// M6 (P3 part): one Socket.IO connection shared by every screen. The browser
// sends the login cookie with the handshake. P3 does not reconnect on its
// own (P4 adds reconnect and rejoin): a closed socket is reopened by the next
// call to getSocket(), which the menu and its buttons make.
import { io } from '/socket.io/socket.io.esm.min.js';

let socket = null;
let globalHandlers = {};

const NOTICES = {
  opponent_left: 'Your opponent left the match.',
  idle: 'The room was closed because nothing happened for a while.',
  logged_in_elsewhere: 'You logged in somewhere else, so this window was disconnected.',
  disconnected: 'Lost the connection to the server.',
  already_busy: 'You are already searching or in a room.',
  bad_code: 'That code did not work. Check it and try again.',
  room_full: 'That room is already full.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
};

// Text for a room:closed reason or an error code.
export function noticeText(code) {
  return NOTICES[code] ?? 'Something went wrong. Please try again.';
}

// Handlers that live on every socket, whatever screen is showing (main.js).
export function setGlobalHandlers(handlers) {
  globalHandlers = handlers;
}

export function getSocket() {
  if (socket && socket.active) return socket;
  socket?.removeAllListeners();
  socket = io({ reconnection: false });
  for (const [event, fn] of Object.entries(globalHandlers)) socket.on(event, fn);
  return socket;
}

export function closeSocket() {
  if (!socket) return;
  socket.removeAllListeners();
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
