import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { matchLine, rankText, resultStatsText, statsLine, winRatePct } from '../../public/js/shared/format.js';

const yourStats = { wins: 4, losses: 2, matchesPlayed: 6, pointsFor: 50, pointsAgainst: 40, rank: 3 };

describe('client text for stats and matches', () => {
  test('win rate as a whole percentage', () => {
    assert.equal(winRatePct(0.833), '83%');
    assert.equal(winRatePct(1), '100%');
    assert.equal(winRatePct(0), '0%');
    assert.equal(winRatePct(undefined), '0%');
  });

  test('rank text for the menu', () => {
    assert.equal(rankText(1), 'You are #1');
    assert.match(rankText(null), /Not ranked yet/);
  });

  test('stats line', () => {
    assert.equal(statsLine(yourStats), 'Wins 4 · Losses 2 · Matches 6');
    assert.equal(statsLine(undefined), 'Wins 0 · Losses 0 · Matches 0');
  });

  test('result screen: counted, not counted, not saved', () => {
    const score = { left: 11, right: 7 };
    assert.equal(resultStatsText({ score, counted: true, yourStats }), 'Wins 4 · Losses 2 · #3');
    assert.equal(
      resultStatsText({ score, counted: false, yourStats }),
      'Daily limit with this opponent reached: not counted. Wins 4 · Losses 2 · #3',
    );
    assert.match(resultStatsText({ score: { left: 0, right: 0 }, counted: false, yourStats }), /^No points played/);
    assert.equal(resultStatsText({ score, counted: false, yourStats: null }), "Stats aren't available right now.");
    assert.equal(
      resultStatsText({ score, counted: true, yourStats: { ...yourStats, rank: null } }),
      'Wins 4 · Losses 2',
    );
  });

  test('a match line from either player', () => {
    const match = {
      endedAt: '2026-12-07T10:00:00.000Z',
      forfeit: true,
      reason: 'timeout',
      counted: false,
      winner: 'Bob',
      players: [
        { username: 'Alice', side: 'left', score: 6 },
        { username: 'Bob', side: 'right', score: 4 },
      ],
    };
    assert.deepEqual(matchLine(match, 'alice'), {
      won: false,
      text: 'Lost 6 : 4 vs Bob',
      notes: ['forfeit: did not come back', 'not counted'],
      date: '2026-12-07',
    });
    const bob = matchLine({ ...match, forfeit: false, counted: true }, 'Bob');
    assert.equal(bob.won, true);
    assert.equal(bob.text, 'Won 4 : 6 vs Alice');
    assert.deepEqual(bob.notes, []);
    assert.deepEqual(matchLine({ ...match, reason: 'kicked', counted: true }, 'alice').notes, [
      'forfeit: removed for breaking the rules',
    ]);
  });
});
