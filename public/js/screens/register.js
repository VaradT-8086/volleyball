// M9: register screen. Checks the rules here for instant feedback; the server
// checks them again.
import { api, errorText } from '../api.js';
import { passwordProblem, usernameProblem } from '../shared/authRules.js';

export function createRegisterScreen({ go }) {
  const el = document.getElementById('screen-register');
  const form = document.getElementById('register-form');
  const error = form.querySelector('.error');
  const submit = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.username.value.trim();
    const password = form.password.value;
    const problem =
      usernameProblem(username) ??
      passwordProblem(password) ??
      (password !== form.confirm.value ? 'The passwords do not match.' : null);
    if (problem) {
      error.textContent = problem;
      return;
    }
    submit.disabled = true;
    error.textContent = '';
    const res = await api.register(username, password);
    submit.disabled = false;
    if (res.ok) go('menu');
    else error.textContent = errorText(res);
  });

  return {
    el,
    show() {
      form.password.value = '';
      form.confirm.value = '';
      error.textContent = '';
      submit.disabled = false;
      form.username.focus();
    },
    hide() {},
  };
}
