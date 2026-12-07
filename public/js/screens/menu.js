// M9: menu. Shows who is logged in, Find match, Create private room, Join
// with code and Log out, plus a one-line notice (e.g. "Your opponent left").
// Also shows the player's rank, with links to the leaderboard and profile.
// Opens the shared socket when shown (workflow.md 3.3), unless the last
// socket was closed because the user logged in elsewhere.
import { api, errorText } from '../api.js';
import { setMe } from '../session.js';
import { closeSocket, emit, getSocket, listen, noticeText } from '../net/socket.js';
import { rankText, statsLine } from '../shared/format.js';

export function createMenuScreen({ go }) {
  const el = document.getElementById('screen-menu');
  const name = document.getElementById('menu-username');
  const stats = document.getElementById('menu-stats');
  const rank = document.getElementById('menu-rank');
  const notice = el.querySelector('.notice');
  const error = el.querySelector('.error');
  const find = document.getElementById('menu-find');
  const create = document.getElementById('menu-create');
  const joinForm = document.getElementById('join-form');
  const logout = document.getElementById('menu-logout');
  let off = null;
  let me = null; // the logged-in username

  function clearMessages() {
    notice.textContent = '';
    error.textContent = '';
  }

  find.addEventListener('click', () => {
    emit('queue:join');
    go('queue');
  });

  create.addEventListener('click', () => go('room'));
  document.getElementById('menu-leaderboard').addEventListener('click', () => go('leaderboard'));
  document.getElementById('menu-profile').addEventListener('click', () => {
    if (me) go('profile', { username: me });
  });

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearMessages();
    const roomCode = joinForm.code.value.trim().toUpperCase();
    if (!roomCode) {
      error.textContent = 'Enter the room code.';
      return;
    }
    subscribe(); // the socket may have been reopened
    emit('room:join', { roomCode });
  });

  logout.addEventListener('click', async () => {
    logout.disabled = true;
    closeSocket();
    const res = await api.logout();
    logout.disabled = false;
    // 401 means the session had already ended: the result is the same.
    if (res.ok || res.status === 401) {
      setMe(null);
      go('login');
    }
    else error.textContent = errorText(res);
  });

  function fill(user) {
    me = user.username;
    name.textContent = user.username; // textContent: never parsed as HTML
    stats.textContent = statsLine(user.stats);
    rank.textContent = 'rank' in user ? rankText(user.rank) : ''; // login has no rank; /me does
  }

  // match:found after a successful room:join; errors from room:join.
  function subscribe() {
    off?.();
    off = listen({
      'match:found': (match) => go('game', { match }),
      // Our private room from another tab or device (replaced socket).
      'room:created': ({ roomCode }) => go('room', { roomCode }),
      error: ({ code } = {}) => {
        if (code === 'logged_in_elsewhere' || code === 'unauthorized') return; // main.js
        error.textContent = noticeText(code);
      },
    });
  }

  return {
    el,
    async show({ user, notice: code, connect = true } = {}) {
      clearMessages();
      if (code) notice.textContent = noticeText(code);
      joinForm.code.value = '';
      if (connect) {
        getSocket();
        subscribe();
      }
      // Login gives no rank: always ask /me, which has the latest stats.
      if (user) fill(user);
      const res = await api.me();
      if (res.ok && res.data.mustChangePassword) {
        setMe(res.data);
        go('password', { forced: true });
      } else if (res.ok) {
        setMe(res.data);
        fill(res.data);
      } else if (res.status === 401) go('login');
      else error.textContent = errorText(res);
    },
    hide() {
      off?.();
      off = null;
    },
  };
}
