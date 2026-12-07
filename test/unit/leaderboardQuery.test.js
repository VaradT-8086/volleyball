import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLimit, parsePage } from '../../server/leaderboard/leaderboard.routes.js';
import { toPublicMatch } from '../../server/leaderboard/leaderboard.service.js';

const badInput = (fn) => assert.throws(fn, (err) => err.code === 'invalid_input' && err.status === 400);

describe('leaderboard query parameters (workflow.md 4.3)', () => {
  test('defaults when absent', () => {
    assert.equal(parsePage({}), 1);
    assert.equal(parseLimit({}, 20), 20);
    assert.equal(parseLimit(undefined, 10), 10);
  });

  test('accepts integers in range', () => {
    assert.equal(parsePage({ page: '3' }), 3);
    assert.equal(parsePage({ page: '10000' }), 10000);
    assert.equal(parseLimit({ limit: '1' }, 20), 1);
    assert.equal(parseLimit({ limit: '50' }, 20), 50);
  });

  test('rejects out of range values', () => {
    badInput(() => parseLimit({ limit: '51' }, 20));
    badInput(() => parseLimit({ limit: '0' }, 20));
    badInput(() => parsePage({ page: '0' }));
    badInput(() => parsePage({ page: '10001' }));
  });

  test('rejects anything that is not a plain integer', () => {
    for (const value of ['abc', '1.5', '-1', '+2', ' 2', '', '1e2', '0x10', ['1', '2'], { a: 1 }]) {
      badInput(() => parsePage({ page: value }));
      badInput(() => parseLimit({ limit: value }, 20));
    }
  });
});

describe('toPublicMatch', () => {
  const match = {
    _id: 'x',
    matchId: 'm1',
    roomCode: 'ABCDEF',
    pairKey: 'a:b',
    type: 'queue',
    endedAt: new Date(0),
    durationMs: 5,
    forfeit: true,
    reason: 'left',
    counted: true,
    winnerId: 'b',
    players: [
      { userId: 'a', username: 'Alice', side: 'left', score: 3 },
      { userId: 'b', username: 'Bob', side: 'right', score: 1 },
    ],
  };

  test('gives usernames, never user ids', () => {
    const pub = toPublicMatch(match);
    assert.equal(pub.winner, 'Bob');
    assert.deepEqual(pub.players, [
      { username: 'Alice', side: 'left', score: 3 },
      { username: 'Bob', side: 'right', score: 1 },
    ]);
    assert.equal(JSON.stringify(pub).includes('userId'), false);
    assert.equal('pairKey' in pub || 'roomCode' in pub || '_id' in pub, false);
    assert.equal(pub.reason, 'left');
  });

  test('a normal end has no reason', () => {
    assert.equal('reason' in toPublicMatch({ ...match, forfeit: false }), false);
  });
});
