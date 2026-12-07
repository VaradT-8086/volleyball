// M9: a player's public profile (workflow.md 4.3): stats, rank, joined date
// and their 10 most recent matches.
import { api, errorText } from '../api.js';
import { matchLine, statsLine, winRatePct } from '../shared/format.js';

export function createProfileScreen({ go }) {
  const el = document.getElementById('screen-profile');
  const name = document.getElementById('profile-username');
  const rank = document.getElementById('profile-rank');
  const stats = document.getElementById('profile-stats');
  const joined = document.getElementById('profile-joined');
  const list = document.getElementById('profile-matches');
  const empty = document.getElementById('profile-empty');
  const error = el.querySelector('.error');
  let back = { screen: 'menu', params: {} };
  let loading = 0;

  document.getElementById('profile-back').addEventListener('click', () => go(back.screen, back.params));

  function renderProfile(p) {
    name.textContent = p.username;
    rank.textContent = p.rank ? `Rank #${p.rank}` : 'Not ranked yet';
    const s = p.stats;
    const rate = s.matchesPlayed ? ` · Win rate ${winRatePct(s.wins / s.matchesPlayed)}` : '';
    stats.textContent = `${statsLine(s)}${rate}`;
    joined.textContent = p.joinedAt ? `Joined ${String(p.joinedAt).slice(0, 10)}` : '';
  }

  function renderMatches(matches, username) {
    list.replaceChildren();
    for (const m of matches) {
      const line = matchLine(m, username);
      const item = document.createElement('li');
      item.className = line.won ? 'won' : 'lost';
      item.textContent = line.text;
      const extra = [line.date, ...line.notes].filter(Boolean).join(' · ');
      if (extra) {
        const small = document.createElement('small');
        small.textContent = ` (${extra})`;
        item.append(small);
      }
      list.append(item);
    }
    empty.hidden = matches.length > 0;
  }

  return {
    el,
    async show({ username, back: b } = {}) {
      back = b ?? { screen: 'menu', params: {} };
      error.textContent = '';
      name.textContent = username ?? '';
      for (const node of [rank, stats, joined]) node.textContent = '';
      list.replaceChildren();
      empty.hidden = true;
      const ticket = (loading += 1);
      const [profile, matches] = await Promise.all([api.profile(username), api.userMatches(username)]);
      if (ticket !== loading) return;
      if (!profile.ok) {
        error.textContent = errorText(profile);
        return;
      }
      renderProfile(profile.data);
      if (matches.ok) renderMatches(matches.data.matches, profile.data.username);
      else error.textContent = errorText(matches);
    },
    hide() {
      loading += 1;
    },
  };
}
