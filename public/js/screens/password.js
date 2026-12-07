// M9: change password (workflow.md 3.2). Two modes:
// - voluntary, from your own profile: current + new password, Back;
// - forced, after an admin reset: "Choose a new password" with the temporary
//   password, and only Log out besides the form (the server allows nothing else).
// Our own socket is closed first: the server closes every socket of the user,
// and the menu opens a new one with the fresh cookie.
import { api, errorText } from '../api.js';
import { closeSocket } from '../net/socket.js';
import { getMe, setMe } from '../session.js';
import { passwordChangeProblem } from '../shared/authRules.js';

const FORM_ERRORS = {
  invalid_credentials: 'The current password is wrong.',
  password_unchanged: 'Choose a password different from the current one.',
  invalid_input: 'The new password does not follow the rules.',
};

export function createPasswordScreen({ go }) {
  const el = document.getElementById('screen-password');
  const title = document.getElementById('password-title');
  const intro = document.getElementById('password-intro');
  const currentLabel = document.getElementById('password-current-label');
  const form = document.getElementById('password-form');
  const error = form.querySelector('.error');
  const submit = form.querySelector('button[type="submit"]');
  const back = document.getElementById('password-back');
  const logout = document.getElementById('password-logout');
  let forced = false;

  back.addEventListener('click', () => go('profile', { username: getMe()?.username }));

  logout.addEventListener('click', async () => {
    logout.disabled = true;
    closeSocket();
    await api.logout();
    logout.disabled = false;
    setMe(null);
    go('login');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = { current: form.current.value, next: form.next.value, confirm: form.confirm.value };
    const problem = passwordChangeProblem(values);
    if (problem) {
      error.textContent = problem;
      return;
    }
    submit.disabled = true;
    error.textContent = '';
    closeSocket();
    const res = await api.changePassword(values.current, values.next);
    submit.disabled = false;
    if (res.ok) {
      setMe(res.data);
      if (forced) go('menu', { user: res.data });
      else go('profile', { username: res.data.username, notice: 'Password changed. Your other devices were logged out.' });
      return;
    }
    if (res.status === 401 && res.data?.error !== 'invalid_credentials') {
      go('login', { message: 'Please log in again.' });
      return;
    }
    error.textContent = FORM_ERRORS[res.data?.error] ?? errorText(res);
  });

  return {
    el,
    show({ forced: f = false } = {}) {
      forced = f;
      form.reset();
      error.textContent = '';
      submit.disabled = false;
      title.textContent = forced ? 'Choose a new password' : 'Change password';
      intro.textContent = forced
        ? 'Your password was reset. Enter the temporary password you were given and choose a new one.'
        : 'Your other devices will be logged out.';
      currentLabel.textContent = forced ? 'Temporary password' : 'Current password';
      back.hidden = forced;
      logout.hidden = !forced;
      form.current.focus();
    },
    hide() {},
  };
}
