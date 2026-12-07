// M9: private room (workflow.md 3.5). Creates the room when shown, shows the
// code with a Copy button and waits for the opponent. There is no key
// handler here, so Enter does nothing until the match is found.
import { emit, listen } from '../net/socket.js';

export function createRoomScreen({ go }) {
  const el = document.getElementById('screen-room');
  const code = document.getElementById('room-code');
  const copy = document.getElementById('room-copy');
  const status = document.getElementById('room-status');
  let off = null;

  copy.addEventListener('click', async () => {
    if (!code.value) return;
    // The Clipboard API needs a secure context (HTTPS or localhost). On plain
    // HTTP over a LAN, select the code so the player can copy it by hand.
    try {
      await navigator.clipboard.writeText(code.value);
      copy.textContent = 'Copied';
    } catch {
      code.focus();
      code.select();
      copy.textContent = 'Press Ctrl+C';
    }
  });

  document.getElementById('room-cancel').addEventListener('click', () => {
    emit('leave');
    go('menu');
  });

  return {
    el,
    // `roomCode` is given when we are back in a room we already have.
    show({ roomCode: existing } = {}) {
      code.value = '';
      copy.textContent = 'Copy';
      copy.disabled = true;
      status.textContent = 'Creating room...';
      const created = (roomCode) => {
        code.value = roomCode;
        copy.disabled = false;
        status.textContent = 'Waiting for opponent…';
      };
      off = listen({
        'room:created': ({ roomCode }) => created(roomCode),
        'match:found': (match) => go('game', { match }),
        'room:closed': ({ reason } = {}) => go('menu', { notice: reason }),
        error: ({ code: errorCode } = {}) => {
          if (errorCode === 'logged_in_elsewhere' || errorCode === 'unauthorized') return; // main.js
          go('menu', { notice: errorCode });
        },
      });
      if (existing) created(existing);
      else emit('room:create');
    },
    hide() {
      off?.();
      off = null;
    },
  };
}
