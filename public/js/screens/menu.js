// M9: menu. Shows who is logged in, Play (the shared room until P3) and Log out.
import { api, errorText } from '../api.js';

export function createMenuScreen({ go }) {
  const el = document.getElementById('screen-menu');
  const name = document.getElementById('menu-username');
  const stats = document.getElementById('menu-stats');
  const error = el.querySelector('.error');
  const play = document.getElementById('menu-play');
  const logout = document.getElementById('menu-logout');

  play.addEventListener('click', () => go('game'));
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    const res = await api.logout();
    logout.disabled = false;
    // 401 means the session had already ended: the result is the same.
    if (res.ok || res.status === 401) go('login');
    else error.textContent = errorText(res);
  });

  function fill(user) {
    name.textContent = user.username; // textContent: never parsed as HTML
    const s = user.stats ?? {};
    stats.textContent = `Wins ${s.wins ?? 0} · Losses ${s.losses ?? 0} · Matches ${s.matchesPlayed ?? 0}`;
  }

  return {
    el,
    async show({ user } = {}) {
      error.textContent = '';
      if (user) {
        fill(user);
        return;
      }
      const res = await api.me();
      if (res.ok) fill(res.data);
      else if (res.status === 401) go('login');
      else error.textContent = errorText(res);
    },
    hide() {},
  };
}
