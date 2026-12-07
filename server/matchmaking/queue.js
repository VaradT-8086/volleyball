// M4: FIFO matchmaking queue (workflow.md 3.4). Holds userIds only; the
// gateway decides who is busy and creates the room for each pair.

export function createQueue({ isAlive = () => true } = {}) {
  const entries = []; // userIds, oldest first

  return {
    // False if the user is already queued.
    join(userId) {
      if (entries.includes(userId)) return false;
      entries.push(userId);
      return true;
    },
    leave(userId) {
      const i = entries.indexOf(userId);
      if (i === -1) return false;
      entries.splice(i, 1);
      return true;
    },
    has(userId) {
      return entries.includes(userId);
    },
    get size() {
      return entries.length;
    },
    // The two oldest live users, removed from the queue, or null. Entries
    // with no live socket are dropped; a user is never paired with themselves.
    tryPair() {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (!isAlive(entries[i])) entries.splice(i, 1);
      }
      if (entries.length < 2) return null;
      const first = entries[0];
      const j = entries.findIndex((id) => id !== first);
      if (j === -1) return null;
      const second = entries[j];
      entries.splice(j, 1);
      entries.shift();
      return [first, second];
    },
  };
}
