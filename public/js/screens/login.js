// M9: login screen.
import { api, errorText } from '../api.js';
import { setMe } from '../session.js';

export function createLoginScreen({ go }) {
  const el = document.getElementById('screen-login');
  const form = document.getElementById('login-form');
  const error = form.querySelector('.error');
  const submit = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.username.value.trim();
    const password = form.password.value;
    if (!username || !password) {
      error.textContent = 'Enter your username and password.';
      return;
    }
    submit.disabled = true;
    error.textContent = '';
    const res = await api.login(username, password);
    submit.disabled = false;
    if (!res.ok) {
      error.textContent = errorText(res);
      return;
    }
    setMe(res.data);
    // After an admin reset the only thing to do is choose a new password.
    if (res.data.mustChangePassword) go('password', { forced: true });
    else go('menu', { user: res.data });
  });

  return {
    el,
    show({ message } = {}) {
      form.password.value = '';
      error.textContent = message ?? '';
      submit.disabled = false;
      form.username.focus();
    },
    hide() {},
  };
}
