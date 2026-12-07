// M3: exact shape of every client event (workflow.md 3.8, 3.13). A message
// that fails its check (unknown event, extra or missing field, wrong type,
// extra argument or ack callback) is dropped, answered with
// `invalid_message` and counts as a strike (gateway/socket.js).

const INPUT_KEYS = ['jump', 'left', 'right', 'seq'];
const MAX_ROOM_CODE_INPUT = 16;

function isPlainObject(msg) {
  return (
    msg !== null &&
    typeof msg === 'object' &&
    !Array.isArray(msg) &&
    Object.getPrototypeOf(msg) === Object.prototype
  );
}

function hasExactKeys(msg, sortedKeys) {
  const keys = Object.keys(msg).sort();
  return keys.length === sortedKeys.length && keys.every((k, i) => k === sortedKeys[i]);
}

// Events with no payload: queue:join, queue:leave, room:create, ready, rematch, leave.
export function isEmptyPayload(msg) {
  return msg === undefined;
}

// `input { seq, left, right, jump }`: no more, no fewer fields.
export function isValidInput(msg) {
  if (!isPlainObject(msg) || !hasExactKeys(msg, INPUT_KEYS)) return false;
  return (
    Number.isSafeInteger(msg.seq) &&
    msg.seq >= 0 &&
    typeof msg.left === 'boolean' &&
    typeof msg.right === 'boolean' &&
    typeof msg.jump === 'boolean'
  );
}

// `room:join { roomCode }`. Only the shape is checked here; the code's format
// is checked by the registry, which answers `bad_code` (workflow.md 3.5).
export function isValidRoomJoin(msg) {
  return (
    isPlainObject(msg) &&
    hasExactKeys(msg, ['roomCode']) &&
    typeof msg.roomCode === 'string' &&
    msg.roomCode.length <= MAX_ROOM_CODE_INPUT
  );
}

// `ping_check { id }`: the server echoes the id in `pong_check` (3.9).
export function isValidPing(msg) {
  return isPlainObject(msg) && hasExactKeys(msg, ['id']) && Number.isSafeInteger(msg.id) && msg.id >= 0;
}

// Every event a client may send, and the check for its payload. Events with
// no payload take no argument at all; the others take exactly one.
export const EVENT_SCHEMAS = Object.freeze({
  'queue:join': isEmptyPayload,
  'queue:leave': isEmptyPayload,
  'room:create': isEmptyPayload,
  'room:join': isValidRoomJoin,
  ready: isEmptyPayload,
  input: isValidInput,
  rematch: isEmptyPayload,
  leave: isEmptyPayload,
  ping_check: isValidPing,
});

// One incoming packet: the event name and its arguments as Socket.IO hands
// them over (an ack callback, if the client asked for one, is the last
// argument, so it makes the packet invalid).
export function isValidPacket(event, args) {
  if (typeof event !== 'string' || !Object.hasOwn(EVENT_SCHEMAS, event) || !Array.isArray(args)) return false;
  const check = EVENT_SCHEMAS[event];
  if (check === isEmptyPayload) return args.length === 0;
  return args.length === 1 && check(args[0]);
}
