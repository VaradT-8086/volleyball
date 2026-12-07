import { test } from 'node:test';
import assert from 'node:assert/strict';
import { User, toPublic } from '../../server/auth/user.model.js';

test('passwordHash is not selected by default', () => {
  assert.equal(User.schema.path('passwordHash').options.select, false);
});

test('indexes: unique usernameLower and the leaderboard index', () => {
  const indexes = User.schema.indexes();
  assert.ok(indexes.some(([f, o]) => f.usernameLower === 1 && o.unique === true));
  assert.ok(indexes.some(([f]) => f['stats.wins'] === -1 && f['stats.matchesPlayed'] === 1));
});

test('usernameLower is set from username and stats default to zero', async () => {
  const user = new User({ username: 'BoB_1', passwordHash: 'x' });
  await user.validate();
  assert.equal(user.usernameLower, 'bob_1');
  assert.deepEqual(toPublic(user).stats, { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 });
});

test('tokenVersion defaults to 0 and mustChangePassword to false', async () => {
  const user = new User({ username: 'Bob', passwordHash: 'x' });
  await user.validate();
  assert.equal(user.tokenVersion, 0);
  assert.equal(user.mustChangePassword, false);
});

test('toPublic returns only username and stats', () => {
  const out = toPublic({
    username: 'Bob',
    passwordHash: '$2b$12$secret',
    _id: 'x',
    tokenVersion: 4,
    mustChangePassword: true,
    stats: { wins: 2, extra: 1 },
  });
  assert.deepEqual(out, {
    username: 'Bob',
    stats: { wins: 2, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 },
  });
});
