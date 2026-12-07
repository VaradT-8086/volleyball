// M9: who is logged in, as the server last told us (login, /me, a password
// change). Screens use it to tell your own profile from others.
let me = null;

export function setMe(user) {
  me = user ? { username: user.username, mustChangePassword: Boolean(user.mustChangePassword) } : null;
}

export const getMe = () => me;

export const isMe = (username) => me !== null && me.username.toLowerCase() === String(username).toLowerCase();
