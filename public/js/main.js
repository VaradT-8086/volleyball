// M9: screen router (P2: login, register, menu, game). On every page load it
// asks the server who is logged in: 200 opens the menu, 401 the login screen.
import { api } from './api.js';
import { createLoginScreen } from './screens/login.js';
import { createRegisterScreen } from './screens/register.js';
import { createMenuScreen } from './screens/menu.js';
import { createGameScreen } from './screens/game.js';

const loading = document.getElementById('screen-loading');
let current = null;

function go(name, params = {}) {
  if (current) {
    current.hide();
    current.el.hidden = true;
  }
  loading.hidden = true;
  current = screens[name];
  current.el.hidden = false;
  current.show(params);
}

const screens = {
  login: createLoginScreen({ go }),
  register: createRegisterScreen({ go }),
  menu: createMenuScreen({ go }),
  game: createGameScreen({ go }),
};

for (const link of document.querySelectorAll('[data-go]')) {
  link.addEventListener('click', () => go(link.dataset.go));
}

const me = await api.me();
if (me.ok) go('menu', { user: me.data });
else go('login');
