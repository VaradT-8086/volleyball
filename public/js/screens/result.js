// M9: result screen (workflow.md 3.11). Play again sends `rematch`; when
// both players have asked, the server starts the countdown and we go back to
// the game. Back to menu sends `leave`. After a forfeit there is no rematch.
// A dropped connection reconnects; the server sends match:found and
// match:end again if the room is still there.
import { emit, listen, noticeText } from '../net/socket.js';
import { resultStatsText } from '../shared/format.js';

// Why a forfeit happened, from the winner's or the loser's side.
const FORFEIT_TEXT = {
  won: {
    left: 'Your opponent left the match.',
    timeout: "Your opponent didn't come back in time.",
    kicked: 'Your opponent was removed for breaking the rules.',
  },
  lost: {
    left: 'You left the match.',
    timeout: 'You were disconnected for too long.',
    kicked: 'You were removed for breaking the rules.',
  },
};

export function createResultScreen({ go }) {
  const el = document.getElementById('screen-result');
  const title = document.getElementById('result-title');
  const score = document.getElementById('result-score');
  const status = document.getElementById('result-status');
  const stats = document.getElementById('result-stats');
  const again = document.getElementById('result-again');
  let off = null;
  let match = null;
  let rejoinTimer = 0;
  let resultText = '';

  const REJOIN_WAIT_MS = 3000;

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
      const won = result.winner === m.side;
      title.textContent = won ? 'You win!' : 'You lose';
      score.textContent = `${mine} : ${theirs}`; // your score first
      resultText = result.forfeit ? FORFEIT_TEXT[won ? 'won' : 'lost'][result.reason] : null;
      resultText ??= `against ${m.opponent.username}`;
      status.textContent = resultText;
      stats.textContent = resultStatsText(result); // new wins, losses and rank
      again.disabled = false;
      again.hidden = Boolean(result.forfeit);
      off = listen({
        countdown: ({ seconds }) => go('game', { match, countdown: seconds }),
        // Reconnected and back in the room: the result still stands.
        'match:found': () => {
          clearTimeout(rejoinTimer);
          status.textContent = resultText;
          again.disabled = false;
        },
        disconnect: () => {
          status.textContent = 'Reconnecting...';
          again.disabled = true;
        },
        connect: () => {
          clearTimeout(rejoinTimer);
          rejoinTimer = setTimeout(() => go('menu', { notice: 'room_gone' }), REJOIN_WAIT_MS);
        },
        'room:closed': ({ reason } = {}) => go('menu', { notice: reason }),
        error: ({ code } = {}) => {
          if (code !== 'logged_in_elsewhere' && code !== 'unauthorized') status.textContent = noticeText(code);
        },
      });
    },
    hide() {
      clearTimeout(rejoinTimer);
      off?.();
      off = null;
    },
  };
}
