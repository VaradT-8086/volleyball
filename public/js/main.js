// M9: screen router (login, register, menu, queue, room, game, result,
// leaderboard, profile, password). On
// every page load it asks the server who is logged in: 200 opens the menu,
// 401 the login screen. Socket events that matter on every screen (logged
// out, logged in elsewhere, connection lost) are handled here.
import { api } from './api.js';
import { setMe } from './session.js';
import { closeSocket, setGlobalHandlers } from './net/socket.js';
import { createLoginScreen } from './screens/login.js';
import { createRegisterScreen } from './screens/register.js';
import { createMenuScreen } from './screens/menu.js';
import { createQueueScreen } from './screens/queue.js';
import { createRoomScreen } from './screens/room.js';
import { createGameScreen } from './screens/game.js';
import { createResultScreen } from './screens/result.js';
import { createLeaderboardScreen } from './screens/leaderboard.js';
import { createProfileScreen } from './screens/profile.js';
import { createPasswordScreen } from './screens/password.js';

const loading = document.getElementById('screen-loading');
let current = null;
let currentName = null;

function go(name, params = {}) {
  if (current) {
    current.hide();
    current.el.hidden = true;
  }
  loading.hidden = true;
  current = screens[name];
  currentName = name;
  current.el.hidden = false;
  current.show(params);
}

const screens = {
  login: createLoginScreen({ go }),
  register: createRegisterScreen({ go }),
  menu: createMenuScreen({ go }),
  queue: createQueueScreen({ go }),
  room: createRoomScreen({ go }),
  game: createGameScreen({ go }),
  result: createResultScreen({ go }),
  leaderboard: createLeaderboardScreen({ go }),
  profile: createProfileScreen({ go }),
  password: createPasswordScreen({ go }),
};

// Screens that need the socket. After a dropped connection the game and
// result screens wait for Socket.IO to reconnect (the server keeps the seat);
// the queue and room screens go back to the menu (the server has already
// taken the player out of the queue or deleted the waiting room).
const WAITS_FOR_RECONNECT = new Set(['game', 'result']);
const ONLINE_SCREENS = new Set(['queue', 'room', ...WAITS_FOR_RECONNECT]);

// The server removes a socket that breaks the rules (workflow.md 3.8): it
// sends `rate_limited` or `invalid_message`, then closes the socket at once.
const REMOVAL_CODES = new Set(['rate_limited', 'invalid_message']);
const REMOVAL_WINDOW_MS = 1000;
let lastError = { code: null, at: 0 };
const wasRemoved = () => REMOVAL_CODES.has(lastError.code) && performance.now() - lastError.at < REMOVAL_WINDOW_MS;

setGlobalHandlers(
  {
    connect_error: (err) => {
      // After an admin reset the session may only choose a new password.
      if (err.message === 'password_change_required') {
        closeSocket();
        go('password', { forced: true });
        return;
      }
      // Anything else is retried by Socket.IO; giving up is reconnect_failed.
      if (err.message !== 'unauthorized') return;
      closeSocket();
      go('login', { message: 'Please log in again.' });
    },
    error: ({ code } = {}) => {
      lastError = { code, at: performance.now() };
      if (code === 'unauthorized') {
        closeSocket();
        go('login', { message: 'You were logged out.' });
      } else if (code === 'logged_in_elsewhere') {
        // Do not reconnect on our own, or two tabs would keep closing each other.
        closeSocket();
        go('menu', { notice: code, connect: false });
      }
    },
    disconnect: (reason) => {
      if (reason === 'io server disconnect' && wasRemoved()) {
        closeSocket();
        go('menu', { notice: 'removed', connect: false });
      } else if (reason === 'io server disconnect') {
        // The server closed us and Socket.IO will not retry.
        closeSocket();
        if (ONLINE_SCREENS.has(currentName)) go('menu', { notice: 'disconnected', connect: false });
      } else if (ONLINE_SCREENS.has(currentName) && !WAITS_FOR_RECONNECT.has(currentName)) {
        go('menu', { notice: 'disconnected' });
      }
    },
  },
  {
    reconnectFailed: () => {
      closeSocket();
      if (ONLINE_SCREENS.has(currentName)) go('menu', { notice: 'disconnected', connect: false });
    },
  },
);

for (const link of document.querySelectorAll('[data-go]')) {
  link.addEventListener('click', () => go(link.dataset.go));
}

const me = await api.me();
if (me.ok) setMe(me.data);
if (me.ok && me.data.mustChangePassword) go('password', { forced: true });
else if (me.ok) go('menu', { user: me.data });
else go('login');
