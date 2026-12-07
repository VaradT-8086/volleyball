// M9: result screen (workflow.md 3.11). Play again sends `rematch`; when
// both players have asked, the server starts the countdown and we go back to
// the game. Back to menu sends `leave`.
import { emit, listen, noticeText } from '../net/socket.js';

export function createResultScreen({ go }) {
  const el = document.getElementById('screen-result');
  const title = document.getElementById('result-title');
  const score = document.getElementById('result-score');
  const status = document.getElementById('result-status');
  const again = document.getElementById('result-again');
  let off = null;
  let match = null;

  again.addEventListener('click', () => {
    emit('rematch');
    again.disabled = true;
    status.textContent = 'Waiting for opponent…';
  });

  document.getElementById('result-menu').addEventListener('click', () => {
    emit('leave');
    go('menu');
  });

  return {
    el,
    show({ match: m, result }) {
      match = m;
      const mine = result.score[m.side];
      const theirs = result.score[m.side === 'left' ? 'right' : 'left'];
      title.textContent = result.winner === m.side ? 'You win!' : 'You lose';
      score.textContent = `${mine} : ${theirs}`; // your score first
      status.textContent = `against ${m.opponent.username}`;
      again.disabled = false;
      off = listen({
        countdown: ({ seconds }) => go('game', { match, countdown: seconds }),
        'room:closed': ({ reason } = {}) => go('menu', { notice: reason }),
        error: ({ code } = {}) => {
          if (code !== 'logged_in_elsewhere' && code !== 'unauthorized') status.textContent = noticeText(code);
        },
      });
    },
    hide() {
      off?.();
      off = null;
    },
  };
}
