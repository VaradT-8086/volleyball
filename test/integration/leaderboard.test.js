import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { startReplSet } from '../helpers/replSet.js';
import { createApp, createSaveResult } from '../../server/index.js';
import { User } from '../../server/auth/user.model.js';
import { Match } from '../../server/stats/match.model.js';
import { createLeaderboard } from '../../server/leaderboard/leaderboard.service.js';
import { signToken } from '../../server/auth/token.js';

// Leaderboard, profile and match history endpoints (workflow.md M8, 4.3) on
// an in-memory replica set. Never the Atlas URI from .env.
const SECRET = 'test-secret-'.padEnd(64, 'x');
const FAKE_HASH = `$2b$12$${'h'.repeat(53)}`;
const seen = []; // every response body, checked for hashes at the end

function track(res) {
  seen.push(res.text ?? '');
  return res;
}

const stats = (wins, matchesPlayed) => ({
  wins,
  losses: matchesPlayed - wins,
  matchesPlayed,
  pointsFor: 0,
  pointsAgainst: 0,
});

async function addUser(username, s = stats(0, 0)) {
  const user = await User.create({ username, passwordHash: FAKE_HASH, stats: s });
  return { id: String(user._id), username };
}

// The ranking case: wins, then win rate, then fewer matches; ties share a rank.
const RANKING = [
  ['Alpha', 5, 6], // 5 wins, 83 %
  ['Bravo', 5, 5], // 5 wins, 100 %: ahead of Alpha
  ['Charlie', 3, 3],
  ['Delta', 3, 3], // same as Charlie: same rank
  ['Echo', 3, 4],
  ['Foxtrot', 0, 2], // 0 % with fewer matches...
  ['Golf', 0, 5], // ...is ahead of 0 % with more
  ['Hotel', 0, 0], // no counted match: not listed
];
const EXPECTED = [
  [1, 'Bravo'],
  [2, 'Alpha'],
  [3, 'Charlie'],
  [3, 'Delta'],
  [5, 'Echo'],
  [6, 'Foxtrot'],
  [7, 'Golf'],
];

describe('leaderboard API (workflow.md 4.3)', { timeout: 180_000 }, () => {
  let rs;
  let t;
  let leaderboard;
  let app;
  const get = (path) => request(app).get(path).then(track);

  before(async () => {
    rs = await startReplSet(); // also builds the User and Match indexes
  });

  after(async () => {
    await rs?.stop();
  });

  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), Match.deleteMany({})]);
    t = 1_000_000;
    leaderboard = createLeaderboard({ now: () => t });
    app = createApp({ jwtSecret: SECRET, leaderboard });
  });

  const seedRanking = () => Promise.all(RANKING.map(([name, w, m]) => addUser(name, stats(w, m))));

  test('orders by wins, then win rate, then fewer matches; ties share a rank', async () => {
    await seedRanking();
    const res = await get('/api/leaderboard');
    assert.equal(res.status, 200);
    assert.equal(res.body.page, 1);
    assert.equal(res.body.total, 7, 'players with no counted match are not listed');
    assert.deepEqual(
      res.body.players.map((p) => [p.rank, p.username]),
      EXPECTED,
    );
    assert.deepEqual(res.body.players[1], {
      rank: 2,
      username: 'Alpha',
      wins: 5,
      losses: 1,
      matchesPlayed: 6,
      winRate: 0.833,
    });
  });

  test('pagination: page and limit, total stays the same', async () => {
    await seedRanking();
    const p1 = await get('/api/leaderboard?page=1&limit=3');
    assert.deepEqual(p1.body.players.map((p) => p.username), ['Bravo', 'Alpha', 'Charlie']);
    const p2 = await get('/api/leaderboard?page=2&limit=3');
    assert.deepEqual(p2.body.players.map((p) => [p.rank, p.username]), [
      [3, 'Delta'],
      [5, 'Echo'],
      [6, 'Foxtrot'],
    ]);
    const p3 = await get('/api/leaderboard?page=3&limit=3');
    assert.deepEqual(p3.body.players.map((p) => p.username), ['Golf']);
    const p4 = await get('/api/leaderboard?page=4&limit=3');
    assert.deepEqual(p4.body, { page: 4, total: 7, players: [] });
  });

  test('bad page or limit is 400 invalid_input', async () => {
    for (const q of ['limit=51', 'limit=0', 'page=0', 'page=abc', 'page=1.5', 'page=1&page=2', 'limit=-3']) {
      const res = await get(`/api/leaderboard?${q}`);
      assert.equal(res.status, 400, q);
      assert.deepEqual(res.body, { error: 'invalid_input' });
    }
    assert.equal((await get('/api/matches/recent?limit=99')).status, 400);
    assert.equal((await get('/api/users/Alpha/matches?limit=x')).status, 400);
  });

  test('the top list is cached for 10 s and cleared after a counted match', async () => {
    const [alpha, bravo] = await Promise.all([addUser('Alpha', stats(2, 2)), addUser('Bravo', stats(1, 1))]);
    const first = await get('/api/leaderboard');
    assert.deepEqual(first.body.players.map((p) => p.username), ['Alpha', 'Bravo']);

    await User.updateOne({ _id: bravo.id }, { $set: { stats: stats(9, 9) } });
    t += 9_999;
    assert.deepEqual((await get('/api/leaderboard')).body, first.body, 'still cached');
    t += 1;
    const fresh = await get('/api/leaderboard');
    assert.deepEqual(fresh.body.players.map((p) => p.username), ['Bravo', 'Alpha'], 'fresh after 10 s');

    // A counted match clears the cache at once (createSaveResult).
    const save = createSaveResult(leaderboard);
    for (let i = 0; i < 8; i += 1) {
      const result = await save({
        matchId: randomUUID(),
        roomCode: 'ABCDEF',
        type: 'queue',
        players: [
          { userId: alpha.id, username: 'Alpha', side: 'left', score: 11 },
          { userId: bravo.id, username: 'Bravo', side: 'right', score: 0 },
        ],
        winner: 'left',
        forfeit: false,
        startedAt: new Date(Date.UTC(2026, 11, i + 1, 10)),
        endedAt: new Date(Date.UTC(2026, 11, i + 1, 11)), // one per day: all counted
      });
      assert.equal(result.counted, true);
      assert.equal(result.stats[alpha.id].wins, 3 + i);
      assert.equal(typeof result.stats[alpha.id].rank, 'number', 'yourStats has a rank');
    }
    const after8 = await get('/api/leaderboard');
    assert.deepEqual(after8.body.players.map((p) => [p.rank, p.username, p.wins]), [
      [1, 'Alpha', 10],
      [2, 'Bravo', 9],
    ]);
  });

  test('profile: stats, rank and joined date; unknown or invalid names are 404', async () => {
    await seedRanking();
    const res = await get('/api/users/delta'); // any case
    assert.equal(res.status, 200);
    assert.equal(res.body.username, 'Delta');
    assert.equal(res.body.rank, 3);
    assert.deepEqual(res.body.stats, stats(3, 3));
    assert.ok(!Number.isNaN(Date.parse(res.body.joinedAt)));
    assert.deepEqual(Object.keys(res.body).sort(), ['joinedAt', 'rank', 'stats', 'username']);

    assert.equal((await get('/api/users/Hotel')).body.rank, null, 'no counted match: no rank');
    for (const name of ['Nobody', 'a', 'bad%21name', 'x'.repeat(17)]) {
      const r = await get(`/api/users/${name}`);
      assert.equal(r.status, 404, name);
      assert.deepEqual(r.body, { error: 'not_found' });
    }
    assert.equal((await get('/api/users/Nobody/matches')).status, 404);
  });

  test('match history: newest first, limit, usernames only', async () => {
    const [alpha, bravo, carol] = await Promise.all([addUser('Alpha'), addUser('Bravo'), addUser('Carol')]);
    const save = createSaveResult(leaderboard);
    const play = (a, b, hour, extra = {}) =>
      save({
        matchId: randomUUID(),
        roomCode: 'ABCDEF',
        type: 'private',
        players: [
          { userId: a.id, username: a.username, side: 'left', score: 11 },
          { userId: b.id, username: b.username, side: 'right', score: 5 },
        ],
        winner: 'left',
        forfeit: false,
        startedAt: new Date(Date.UTC(2026, 11, 7, hour)),
        endedAt: new Date(Date.UTC(2026, 11, 7, hour, 30)),
        ...extra,
      });
    await play(alpha, bravo, 1);
    await play(bravo, carol, 2);
    await play(carol, alpha, 3, { winner: 'right', forfeit: true, reason: 'timeout' });

    const mine = await get('/api/users/Alpha/matches');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.matches.length, 2);
    const [latest, older] = mine.body.matches;
    assert.ok(Date.parse(latest.endedAt) > Date.parse(older.endedAt), 'newest first');
    assert.equal(latest.winner, 'Alpha');
    assert.equal(latest.forfeit, true);
    assert.equal(latest.reason, 'timeout');
    assert.equal(latest.counted, true);
    assert.equal(latest.durationMs, 30 * 60 * 1000);
    assert.deepEqual(latest.players, [
      { username: 'Carol', side: 'left', score: 11 },
      { username: 'Alpha', side: 'right', score: 5 },
    ]);
    assert.equal('reason' in older, false);

    const one = await get('/api/users/alpha/matches?limit=1');
    assert.equal(one.body.matches.length, 1);
    assert.equal(one.body.matches[0].matchId, latest.matchId);

    const recent = await get('/api/matches/recent?limit=2');
    assert.equal(recent.status, 200);
    assert.equal(recent.body.matches.length, 2);
    assert.equal(recent.body.matches[0].matchId, latest.matchId);
    assert.equal((await get('/api/matches/recent')).body.matches.length, 3);
    assert.doesNotMatch(mine.text + recent.text, /userId|pairKey|"_id"/);
  });

  test('/api/auth/me has the real rank, or null with no counted match', async () => {
    await seedRanking();
    const me = async (username) => {
      const user = await User.findOne({ username });
      const cookie = `token=${signToken({ id: user._id, username }, SECRET)}`;
      return request(app).get('/api/auth/me').set('Cookie', cookie).then(track);
    };
    const delta = await me('Delta');
    assert.equal(delta.status, 200);
    assert.deepEqual(delta.body, { username: 'Delta', stats: stats(3, 3), mustChangePassword: false, rank: 3 });
    assert.equal((await me('Golf')).body.rank, 7);
    assert.equal((await me('Hotel')).body.rank, null);
  });

  test('no REST endpoint can change stats', async () => {
    const [alpha] = await seedRanking();
    const before = await User.findById(alpha.id).lean();
    const attempts = [
      ['post', '/api/leaderboard'],
      ['put', '/api/users/Alpha'],
      ['patch', '/api/users/Alpha'],
      ['delete', '/api/users/Alpha'],
      ['post', '/api/users/Alpha/matches'],
      ['post', '/api/matches/recent'],
      ['post', '/api/matches'],
      ['post', '/api/stats'],
    ];
    for (const [method, path] of attempts) {
      const res = await request(app)[method](path)
        .set('Content-Type', 'application/json')
        .send({ stats: { wins: 999 }, winner: 'Alpha' })
        .then(track);
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.deepEqual((await User.findById(alpha.id).lean()).stats, before.stats);
    assert.equal(await Match.countDocuments(), 0);
  });

  test('no response contains a password hash', () => {
    assert.ok(seen.length > 20);
    for (const body of seen) {
      assert.doesNotMatch(body, /passwordHash|\$2[aby]\$/);
    }
  });
});
