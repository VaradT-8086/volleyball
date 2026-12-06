// M1: small leveled logger. `debug` is off in production; everything is silent
// under `node --test` unless LOG_LEVEL is set. Never pass secrets to it.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function defaultLevel(env = process.env) {
  if (env.LOG_LEVEL && env.LOG_LEVEL in LEVELS) return env.LOG_LEVEL;
  if (env.NODE_TEST_CONTEXT || env.NODE_ENV === 'test') return 'silent';
  return env.NODE_ENV === 'production' ? 'info' : 'debug';
}

let threshold = LEVELS[defaultLevel()];

function write(level, args) {
  if (LEVELS[level] < threshold) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)}`;
  const out = level === 'error' || level === 'warn' ? console.error : console.log;
  out(line, ...args);
}

export const logger = {
  debug: (...args) => write('debug', args),
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
  setLevel(level) {
    if (!(level in LEVELS)) throw new Error(`Unknown log level: ${level}`);
    threshold = LEVELS[level];
  },
};
