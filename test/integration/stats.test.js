import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startReplSet } from '../helpers/replSet.js';
import { User } from '../../server/auth/user.model.js';
import { Match } from '../../server/stats/match.model.js';
import { recordMatch } from '../../server/stats/stats.service.js';

// recordMatch on a real (in-memory) replica set, so the transaction runs.
// Never the Atlas URI from .env.

const DAY = '2026-12-07';
const at = (time, day = DAY) => new Date(`${day}T${time}Z`);

async function makeUser(username) {
  const user = await User.create({ username, passwordHash: 'x'.repeat(60) });
  return { id: String(user._id), username };
}

// A summary as the gateway builds it. `a` plays left, `b` right.
function summary(a, b, { left = 11, right = 9, winner, forfeit = false, reason, endedAt = at('12:00:00') } = {}) {
  return {
    matchId: randomUUID(),
    roomCode: 'ABCDEF',
    type: 'queue',
    players: [
      { userId: a.id, username: a.username, side: 'left', score: left },
      { userId: b.id, username: b.username, side: 'right', score: right },
    ],
    winner: winner ?? (left > right ? 'left' : 'right'),
    forfeit,
    ...(forfeit && { reason }),
    startedAt: new Date(endedAt.getTime() - 60_000),
    endedAt,
  };
}

const statsOf = async (u) => (await User.findById(u.id).lean()).stats;
const ZERO = { wins: 0, losses: 0, matchesPlayed: 0, pointsFor: 0, pointsAgainst: 0 };

describe('stats.service.recordMatch (workflow.md 3.11)', { timeout: 180_000 }, () => {
  let rs;
  let alice;
  let bob;
  let n = 0;

  before(async () => {
    rs = await startReplSet();
    await Promise.all([User.init(), Match.init()]);
  });

  after(async () => {
    await rs?.stop();
  });

  beforeEach(async () => {
    n += 1;
    alice = await makeUser(`Alice${n}`);
    bob = await makeUser(`Bob${n}`);
  });

  test('a finished match writes one match and updates both users once', async () => {
    const s = summary(alice, bob, { left: 11, right: 9 });
    const res = await recordMatch(s);
    assert.equal(res.saved, true);
    assert.equal(res.counted, true);
    assert.equal(await Match.countDocuments({ matchId: s.matchId }), 1);
    const want = {
      [alice.id]: { wins: 1, losses: 0, matchesPlayed: 1, pointsFor: 11, pointsAgainst: 9 },
      [bob.id]: { wins: 0, losses: 1, matchesPlayed: 1, pointsFor: 9, pointsAgainst: 11 },
    };
    assert.deepEqual(res.stats, want);
    assert.deepEqual(await statsOf(alice), want[alice.id]);
    assert.deepEqual(await statsOf(bob), want[bob.id]);

    const match = await Match.findOne({ matchId: s.matchId }).lean();
    assert.equal(String(match.winnerId), alice.id);
    assert.equal(match.forfeit, false);
    assert.equal(match.reason, undefined);
    assert.equal(match.durationMs, 60_000);
    assert.deepEqual(
      match.players.map((p) => [String(p.userId), p.username, p.side, p.score]),
      [
        [alice.id, alice.username, 'left', 11],
        [bob.id, bob.username, 'right', 9],
      ],
    );
  });

  test('a duplicate call changes nothing', async () => {
    const s = summary(alice, bob, { left: 4, right: 11 });
    await recordMatch(s);
    const res = await recordMatch(s);
    assert.equal(res.saved, false);
    assert.equal(res.duplicate, true);
    assert.equal(await Match.countDocuments({ matchId: s.matchId }), 1);
    assert.equal((await statsOf(bob)).wins, 1);
    assert.equal((await statsOf(alice)).losses, 1);
    assert.equal((await statsOf(alice)).matchesPlayed, 1);
    assert.deepEqual(res.stats[bob.id], await statsOf(bob));
  });

  for (const reason of ['left', 'timeout']) {
    test(`a forfeit (${reason}) is a loss for the leaver and stores the reason`, async () => {
      // Alice (left) is ahead 5-2 but leaves: Bob wins.
      const s = summary(alice, bob, { left: 5, right: 2, winner: 'right', forfeit: true, reason });
      const res = await recordMatch(s);
      assert.equal(res.counted, true);
      const match = await Match.findOne({ matchId: s.matchId }).lean();
      assert.equal(match.forfeit, true);
      assert.equal(match.reason, reason);
      assert.equal(String(match.winnerId), bob.id);
      assert.deepEqual(await statsOf(alice), { wins: 0, losses: 1, matchesPlayed: 1, pointsFor: 5, pointsAgainst: 2 });
      assert.deepEqual(await statsOf(bob), { wins: 1, losses: 0, matchesPlayed: 1, pointsFor: 2, pointsAgainst: 5 });
    });
  }

  test('no points played: nothing is saved, forfeits included', async () => {
    const normal = summary(alice, bob, { left: 0, right: 0, winner: 'left' });
    const forfeit = summary(alice, bob, { left: 0, right: 0, winner: 'right', forfeit: true, reason: 'left' });
    for (const s of [normal, forfeit]) {
      const res = await recordMatch(s);
      assert.equal(res.saved, false);
      assert.equal(res.counted, false);
      assert.deepEqual(res.stats, { [alice.id]: ZERO, [bob.id]: ZERO });
    }
    assert.equal(await Match.countDocuments({ matchId: { $in: [normal.matchId, forfeit.matchId] } }), 0);
    assert.deepEqual(await statsOf(alice), ZERO);
  });

  test('anti-farming: the 6th match of the pair on one UTC day is saved but not counted', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await recordMatch(summary(alice, bob, { endedAt: at(`0${i}:00:00`) }));
      assert.equal(res.counted, true, `match ${i + 1} counts`);
    }
    // Sides swapped: still the same pair.
    const sixth = summary(bob, alice, { left: 11, right: 3, endedAt: at('23:59:59') });
    const res = await recordMatch(sixth);
    assert.equal(res.saved, true);
    assert.equal(res.counted, false);
    const match = await Match.findOne({ matchId: sixth.matchId }).lean();
    assert.equal(match.counted, false);
    const want = { wins: 5, losses: 0, matchesPlayed: 5, pointsFor: 55, pointsAgainst: 45 };
    assert.deepEqual(await statsOf(alice), want);
    assert.deepEqual(res.stats[alice.id], want, 'yourStats are the unchanged stats');

    // The next UTC day counts again.
    const nextDay = await recordMatch(summary(alice, bob, { endedAt: at('00:00:00', '2026-12-08') }));
    assert.equal(nextDay.counted, true);
    assert.equal((await statsOf(alice)).wins, 6);

    // Another pair is not affected.
    const carol = await makeUser(`Carol${n}`);
    const other = await recordMatch(summary(alice, carol, { endedAt: at('23:00:00') }));
    assert.equal(other.counted, true);
  });

  test('a failed update rolls the whole transaction back', async () => {
    const ghost = { id: '0000000000000000000000ff', username: 'Ghost' };
    const s = summary(alice, ghost, { left: 11, right: 2 });
    await assert.rejects(recordMatch(s), /not found/);
    assert.equal(await Match.countDocuments({ matchId: s.matchId }), 0);
    assert.deepEqual(await statsOf(alice), ZERO);
  });
});
