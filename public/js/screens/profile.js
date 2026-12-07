// M9: a player's public profile (workflow.md 4.3): stats, rank, joined date
// and their 10 most recent matches. On your own profile: Change password and
// Delete account (with a confirm dialog that asks for the password).
import { api, errorText } from '../api.js';
import { closeSocket } from '../net/socket.js';
import { isMe, setMe } from '../session.js';
import { matchLine, statsLine, winRatePct } from '../shared/format.js';

const DELETE_ERRORS = { invalid_credentials: 'Wrong password.' };

export function createProfileScreen({ go }) {
  const el = document.getElementById('screen-profile');
  const name = document.getElementById('profile-username');
  const rank = document.getElementById('profile-rank');
  const stats = document.getElementById('profile-stats');
  const joined = document.getElementById('profile-joined');
  const list = document.getElementById('profile-matches');
  const empty = document.getElementById('profile-empty');
  const error = el.querySelector('.error');
  const notice = document.getElementById('profile-notice');
  const own = document.getElementById('profile-own');
  const dialog = document.getElementById('delete-dialog');
  const deleteForm = document.getElementById('delete-form');
  const deleteError = deleteForm.querySelector('.error');
  const deleteSubmit = document.getElementById('delete-confirm');
  let back = { screen: 'menu', params: {} };
  let loading = 0;

  document.getElementById('profile-back').addEventListener('click', () => go(back.screen, back.params));
  document.getElementById('profile-change-password').addEventListener('click', () => go('password'));
  document.getElementById('profile-delete').addEventListener('click', () => {
    deleteForm.reset();
    deleteError.textContent = '';
    deleteSubmit.disabled = false;
    dialog.showModal();
    deleteForm.password.focus();
  });
  document.getElementById('delete-cancel').addEventListener('click', () => dialog.close());

  deleteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = deleteForm.password.value;
    if (!password) {
      deleteError.textContent = 'Enter your password.';
      return;
    }
    deleteSubmit.disabled = true;
    deleteError.textContent = '';
    closeSocket(); // the server closes it anyway; this avoids a "logged out" race
    const res = await api.deleteAccount(password);
    deleteSubmit.disabled = false;
    if (res.ok) {
      dialog.close();
      setMe(null);
      go('login', { message: 'Your account was deleted.' });
    } else if (res.status === 403) {
      dialog.close();
      go('password', { forced: true });
    } else if (res.status === 401 && res.data?.error !== 'invalid_credentials') {
      dialog.close();
      go('login', { message: 'Please log in again.' });
    } else {
      deleteError.textContent = DELETE_ERRORS[res.data?.error] ?? errorText(res);
    }
  });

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
    async show({ username, back: b, notice: message } = {}) {
      back = b ?? { screen: 'menu', params: {} };
      error.textContent = '';
      notice.textContent = message ?? '';
      own.hidden = true;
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
      own.hidden = !isMe(profile.data.username);
      if (matches.ok) renderMatches(matches.data.matches, profile.data.username);
      else error.textContent = errorText(matches);
    },
    hide() {
      loading += 1;
      if (dialog.open) dialog.close();
    },
  };
}
