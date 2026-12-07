// M3: counts a socket's invalid messages (workflow.md 3.8). Every message
// that fails its schema (unknown event, extra or missing field, wrong type,
// extra argument or ack callback) is one strike; at `max` the socket is removed.
import { GAME } from '../core/config.js';

export function createStrikes({ max = GAME.MAX_STRIKES } = {}) {
  let count = 0;
  return {
    // Adds a strike; true once the socket has `max` of them.
    add() {
      count += 1;
      return count >= max;
    },
    get count() {
      return count;
    },
  };
}
