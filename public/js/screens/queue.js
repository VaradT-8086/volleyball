// M9: searching screen (workflow.md 3.4). The menu has already sent
// queue:join; Cancel sends queue:leave.
import { emit, listen } from '../net/socket.js';

export function createQueueScreen({ go }) {
  const el = document.getElementById('screen-queue');
  let off = null;

  document.getElementById('queue-cancel').addEventListener('click', () => {
    emit('queue:leave');
    go('menu');
  });

  return {
    el,
    show() {
      off = listen({
        'match:found': (match) => go('game', { match }),
        error: ({ code } = {}) => {
          if (code === 'logged_in_elsewhere' || code === 'unauthorized') return; // main.js
          go('menu', { notice: code });
        },
      });
    },
    hide() {
      off?.();
      off = null;
    },
  };
}
