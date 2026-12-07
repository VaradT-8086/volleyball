// M9: leaderboard (workflow.md 4.3): rank, username, wins, losses, win rate
// and matches, 20 per page. A username opens that player's profile.
import { api, errorText } from '../api.js';
import { winRatePct } from '../shared/format.js';

const PER_PAGE = 20;

export function createLeaderboardScreen({ go }) {
  const el = document.getElementById('screen-leaderboard');
  const body = document.getElementById('leaderboard-rows');
  const empty = document.getElementById('leaderboard-empty');
  const pageText = document.getElementById('leaderboard-page');
  const prev = document.getElementById('leaderboard-prev');
  const next = document.getElementById('leaderboard-next');
  const error = el.querySelector('.error');
  let page = 1;
  let loading = 0; // ignores answers to an older request

  function cell(row, text) {
    const td = document.createElement('td');
    td.textContent = String(text);
    row.append(td);
    return td;
  }

  function render({ total, players }) {
    body.replaceChildren();
    for (const p of players) {
      const row = document.createElement('tr');
      cell(row, p.rank);
      const name = cell(row, '');
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'link';
      link.textContent = p.username; // textContent: never parsed as HTML
      link.addEventListener('click', () =>
        go('profile', { username: p.username, back: { screen: 'leaderboard', params: { page } } }),
      );
      name.append(link);
      cell(row, p.wins);
      cell(row, p.losses);
      cell(row, winRatePct(p.winRate));
      cell(row, p.matchesPlayed);
      body.append(row);
    }
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    empty.hidden = total > 0;
    pageText.textContent = `Page ${page} of ${pages}`;
    prev.disabled = page <= 1;
    next.disabled = page >= pages;
  }

  async function load(p) {
    page = p;
    error.textContent = '';
    prev.disabled = true;
    next.disabled = true;
    const ticket = (loading += 1);
    const res = await api.leaderboard(page, PER_PAGE);
    if (ticket !== loading) return;
    if (res.ok) render(res.data);
    else error.textContent = errorText(res);
  }

  prev.addEventListener('click', () => load(page - 1));
  next.addEventListener('click', () => load(page + 1));
  document.getElementById('leaderboard-back').addEventListener('click', () => go('menu'));

  return {
    el,
    show({ page: p = 1 } = {}) {
      load(p);
    },
    hide() {
      loading += 1;
    },
  };
}
