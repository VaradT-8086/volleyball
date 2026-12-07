// M8: read-only REST endpoints (workflow.md 4.3). Only GET routes exist here;
// nothing in this module can change stats.
import express from 'express';
import { STATS } from '../core/config.js';
import { AppError } from '../core/errors.js';
import { validateUsername } from '../auth/validators.js';

const MAX_PAGE = 10000;
const DIGITS = /^\d{1,5}$/;

const invalidInput = () => new AppError('invalid_input', 400);
const notFound = () => new AppError('not_found', 404);

// A query value must be a plain integer string from min to max; absent means
// `fallback`. Anything else (arrays, signs, decimals) is 400 invalid_input.
function intParam(value, { min, max, fallback }) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !DIGITS.test(value)) throw invalidInput();
  const n = Number(value);
  if (n < min || n > max) throw invalidInput();
  return n;
}

export const parsePage = (query) => intParam(query?.page, { min: 1, max: MAX_PAGE, fallback: 1 });
export const parseLimit = (query, fallback) =>
  intParam(query?.limit, { min: 1, max: STATS.LEADERBOARD_MAX_LIMIT, fallback });

function usernameParam(req) {
  const { username } = req.params;
  if (!validateUsername(username)) throw notFound();
  return username;
}

export function createLeaderboardRouter({ leaderboard }) {
  const router = express.Router();

  router.get('/leaderboard', async (req, res) => {
    const page = parsePage(req.query);
    const limit = parseLimit(req.query, 20);
    res.json(await leaderboard.getLeaderboard({ page, limit }));
  });

  router.get('/users/:username', async (req, res) => {
    const profile = await leaderboard.getProfile(usernameParam(req));
    if (!profile) throw notFound();
    res.json(profile);
  });

  router.get('/users/:username/matches', async (req, res) => {
    const username = usernameParam(req);
    const limit = parseLimit(req.query, 10);
    const matches = await leaderboard.userMatches(username, limit);
    if (!matches) throw notFound();
    res.json({ matches });
  });

  router.get('/matches/recent', async (req, res) => {
    res.json({ matches: await leaderboard.recentMatches(parseLimit(req.query, 10)) });
  });

  return router;
}
