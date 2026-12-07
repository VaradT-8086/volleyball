// M1: configuration. Loads .env (if present) into process.env, validates the
// required keys and holds the game constants (workflow.md section 3.14).
import 'dotenv/config';

const REQUIRED_KEYS = ['MONGODB_URI', 'JWT_SECRET'];
const NODE_ENVS = ['development', 'production', 'test'];

// Tunable game constants. Starting values, tuned during P1 playtesting.
export const GAME = Object.freeze({
  TICK_RATE: 30,
  FIELD_W: 800,
  FIELD_H: 450,
  GROUND_Y: 400,
  NET_HEIGHT: 120,
  NET_WIDTH: 8,
  GRAVITY: 0.6,
  PLAYER_SPEED: 7.7,
  JUMP_VELOCITY: -13.65,
  PLAYER_RADIUS: 40,
  BALL_RADIUS: 17,
  BALL_MAX_SPEED: 14.5,
  BALL_BOUNCE: 0.9, // restitution off walls, ceiling and net
  HIT_BOOST: 0.45, // share of player velocity added to the ball on contact
  MAX_TOUCHES: 6, // per side before the ball crosses the net; the 7th is a fault
  TOUCH_COOLDOWN_TICKS: 5, // ticks without contact before contact again is a new touch
  MAX_SIDE_TIME_MS: 12000, // ball on one side longer than this without crossing: a fault
  POINTS_TO_WIN: 11,
  WIN_BY: 2,
  POINT_CAP: 15,
  POINT_PAUSE_MS: 1500,
  COUNTDOWN_MS: 3000,
  INPUT_HEARTBEAT_MS: 100, // client resends its key state this often
  REJOIN_WINDOW_MS: 30000,
  PAUSE_LIMIT: 3, // pauses per player per match (workflow.md 3.10)
  PAUSE_BUDGET_MS: 60000, // total pause time per player per match
  INTERP_DELAY_MS: 100, // client: render this far behind the newest state
  STALE_MS: 250, // client: no new state for this long shows "Reconnecting..."
  PING_INTERVAL_MS: 2000, // client: ping_check every 2 s
  INPUT_RATE_LIMIT: 60, // input messages per second per socket
  EVENT_RATE_LIMIT: 10, // every other client event (unknown ones too) per second per socket
  RATE_LIMIT_KICK_SECONDS: 3, // drops worth this many seconds of the limit, within as many seconds, remove the socket
  MAX_STRIKES: 10, // invalid messages before the socket is removed
  JOIN_RATE_LIMIT: 5, // per minute per user
  JWT_TTL: '24h',
});

// Stats and leaderboard constants (workflow.md 3.11, 3.14, M8).
export const STATS = Object.freeze({
  MAX_COUNTED_PER_PAIR_PER_DAY: 5, // anti-farming, per UTC day (3.8)
  LEADERBOARD_CACHE_MS: 10000, // top list cache
  LEADERBOARD_MAX_LIMIT: 50,
  RECORD_TIMEOUT_MS: 2000, // match:end waits at most this long for the save
});

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ALLOWED_ORIGINS (workflow.md 3.8, 5.1): extra origins, besides the server's
// own host, whose pages may open a socket (LAN testing). Comma-separated
// http(s) origins with no path, e.g. `http://192.168.1.20:3000`.
function parseAllowedOrigins(raw) {
  const entries = String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return Object.freeze(
    entries.map((entry) => {
      let url;
      try {
        url = new URL(entry);
      } catch {
        url = null;
      }
      const isOrigin =
        url !== null && ['http:', 'https:'].includes(url.protocol) && url.origin === entry.replace(/\/$/, '').toLowerCase();
      if (!isOrigin) throw new ConfigError('Invalid ALLOWED_ORIGINS: use comma-separated origins like http://host:3000');
      return url.origin;
    }),
  );
}

// Builds the validated config from an env object. Throws ConfigError naming the
// problem key; never includes a secret value in the message.
export function loadConfig(env = process.env) {
  const missing = REQUIRED_KEYS.filter((key) => !env[key] || !String(env[key]).trim());
  if (missing.length > 0) {
    throw new ConfigError(`Missing required config: ${missing.join(', ')} (see .env.example)`);
  }

  const nodeEnv = env.NODE_ENV || 'development';
  if (!NODE_ENVS.includes(nodeEnv)) {
    throw new ConfigError(`Invalid NODE_ENV: must be one of ${NODE_ENVS.join(', ')}`);
  }

  const port = env.PORT === undefined || env.PORT === '' ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError('Invalid PORT: must be an integer from 0 to 65535');
  }

  // Lag testing (workflow.md P4): extra delay on every socket message, half
  // each way. Never applied in production.
  const lagRaw = env.SIM_LAG_MS === undefined || env.SIM_LAG_MS === '' ? 0 : Number(env.SIM_LAG_MS);
  if (!Number.isInteger(lagRaw) || lagRaw < 0 || lagRaw > 1000) {
    throw new ConfigError('Invalid SIM_LAG_MS: must be an integer from 0 to 1000');
  }
  const isProduction = nodeEnv === 'production';
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);

  return Object.freeze({
    port,
    nodeEnv,
    isProduction,
    mongodbUri: env.MONGODB_URI,
    jwtSecret: env.JWT_SECRET,
    simLagMs: isProduction ? 0 : lagRaw,
    simLagIgnored: isProduction && lagRaw > 0,
    allowedOrigins,
    game: GAME,
  });
}
