import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { buildMatchDoc, pairKeyOf, pointsPlayed, utcDayStart } from '../../server/stats/stats.service.js';
import { Match } from '../../server/stats/match.model.js';

const A = '0000000000000000000000a1';
const B = '0000000000000000000000b2';
const summary = (over = {}) => ({
  matchId: 'm-1',
  roomCode: 'ABCDEF',
  type: 'queue',
  players: [
    { userId: A, username: 'Alice', side: 'left', score: 11 },
    { userId: B, username: 'Bob', side: 'right', score: 9 },
  ],
  winner: 'left',
  forfeit: false,
  startedAt: 1_000,
  endedAt: 61_000,
  ...over,
});

describe('stats helpers (workflow.md 3.11)', () => {
  test('pairKeyOf does not depend on the order of the players', () => {
    assert.equal(pairKeyOf(A, B), pairKeyOf(B, A));
    assert.equal(pairKeyOf(A, B), `${A}:${B}`);
  });

  test('utcDayStart is midnight UTC of the same day', () => {
    assert.equal(utcDayStart('2026-12-07T23:59:59.999Z').toISOString(), '2026-12-07T00:00:00.000Z');
    assert.equal(utcDayStart('2026-12-08T00:00:00.000Z').toISOString(), '2026-12-08T00:00:00.000Z');
    assert.equal(utcDayStart(Date.parse('2026-12-07T12:00:00Z')).toISOString(), '2026-12-07T00:00:00.000Z');
  });

  test('pointsPlayed adds both scores', () => {
    assert.equal(pointsPlayed({ left: 0, right: 0 }), 0);
    assert.equal(pointsPlayed({ left: 3, right: 1 }), 4);
  });

  test('buildMatchDoc picks the winner id, duration and pair key', () => {
    const doc = buildMatchDoc(summary());
    assert.equal(doc.winnerId, A);
    assert.equal(doc.durationMs, 60_000);
    assert.equal(doc.pairKey, pairKeyOf(A, B));
    assert.equal(doc.forfeit, false);
    assert.equal('reason' in doc, false, 'no reason without a forfeit');
    assert.equal(doc.endedAt.toISOString(), new Date(61_000).toISOString());
  });

  test('buildMatchDoc keeps the reason of a forfeit', () => {
    const doc = buildMatchDoc(summary({ winner: 'right', forfeit: true, reason: 'timeout' }));
    assert.equal(doc.winnerId, B);
    assert.equal(doc.reason, 'timeout');
  });

  test('buildMatchDoc rejects a summary without one player per side', () => {
    const bad = summary();
    bad.players[1].side = 'left';
    assert.throws(() => buildMatchDoc(bad));
  });
});

describe('Match model (workflow.md 4.2)', () => {
  test('a valid document passes validation', async () => {
    await new Match({ ...buildMatchDoc(summary()), counted: true }).validate();
  });

  test('needs exactly two players and a known reason', async () => {
    const one = { ...buildMatchDoc(summary()), counted: true };
    one.players = one.players.slice(0, 1);
    await assert.rejects(new Match(one).validate());
    const badReason = { ...buildMatchDoc(summary({ forfeit: true, reason: 'cheated' })), counted: true };
    await assert.rejects(new Match(badReason).validate());
  });

  test('every forfeit reason is accepted: left, timeout and kicked', async () => {
    for (const reason of ['left', 'timeout', 'kicked']) {
      await new Match({ ...buildMatchDoc(summary({ forfeit: true, reason })), counted: true }).validate();
    }
  });

  test('has the indexes from section 4.2', () => {
    const keys = Match.schema.indexes().map(([fields, opts]) => [JSON.stringify(fields), Boolean(opts?.unique)]);
    assert.deepEqual(keys, [
      ['{"matchId":1}', true],
      ['{"players.userId":1,"endedAt":-1}', false],
      ['{"endedAt":-1}', false],
      ['{"pairKey":1,"endedAt":-1}', false],
    ]);
    assert.ok(mongoose.isValidObjectId(A));
  });
});
