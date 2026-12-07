// M6: round-trip time (workflow.md 3.9). Sends `ping_check { id }` every
// PING_INTERVAL_MS; the server echoes `pong_check { id }`. No DOM access.
import { PING_INTERVAL_MS } from '../shared/constants.js';

const KEEP = 5; // pings in flight we still accept a pong for

export function createPing({
  emit,
  intervalMs = PING_INTERVAL_MS,
  now = () => performance.now(),
  setInterval: startTimer = globalThis.setInterval,
  clearInterval: stopTimer = globalThis.clearInterval,
}) {
  const sent = new Map(); // id -> send time
  let id = 0;
  let timer = null;
  let rtt = null;

  function send() {
    id += 1;
    sent.set(id, now());
    for (const old of sent.keys()) if (old <= id - KEEP) sent.delete(old);
    emit({ id });
  }

  return {
    start() {
      if (timer !== null) return;
      send();
      timer = startTimer(send, intervalMs);
    },
    stop() {
      if (timer !== null) stopTimer(timer);
      timer = null;
      sent.clear();
    },
    onPong(msg) {
      const at = sent.get(msg?.id);
      if (at === undefined) return;
      sent.delete(msg.id);
      rtt = Math.round(now() - at);
    },
    // Last measured round trip in ms, or null before the first pong.
    get rtt() {
      return rtt;
    },
  };
}
