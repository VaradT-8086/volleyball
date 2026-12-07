// M9: fetch wrappers for the REST API. The login cookie is httpOnly, so this
// code never sees it; the browser sends it on same-origin requests.

async function call(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') {
    // Auth POSTs must be JSON (the server answers 415 otherwise).
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  try {
    const res = await fetch(path, init);
    let data = null;
    if (res.status !== 204) {
      try {
        data = await res.json();
      } catch {
        data = null;
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'network' } };
  }
}

export const api = {
  register: (username, password) => call('POST', '/api/auth/register', { username, password }),
  login: (username, password) => call('POST', '/api/auth/login', { username, password }),
  logout: () => call('POST', '/api/auth/logout'),
  me: () => call('GET', '/api/auth/me'),
};

const ERROR_TEXT = {
  invalid_credentials: 'Invalid username or password.',
  username_taken: 'That username is taken.',
  invalid_input: 'Check the username and password rules.',
  rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
  unauthorized: 'Please log in again.',
  network: 'Cannot reach the server. Check your connection.',
};

export function errorText(result) {
  return ERROR_TEXT[result?.data?.error] ?? 'Something went wrong. Please try again.';
}
