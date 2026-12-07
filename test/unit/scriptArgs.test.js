import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageError, parseCleanupArgs } from '../../scripts/cleanupAccounts.js';

test('cleanup-accounts: dry run for 90 days by default', () => {
  assert.deepEqual(parseCleanupArgs([]), { apply: false, days: 90 });
});

test('cleanup-accounts: --apply and --days N', () => {
  assert.deepEqual(parseCleanupArgs(['--apply']), { apply: true, days: 90 });
  assert.deepEqual(parseCleanupArgs(['--days', '30']), { apply: false, days: 30 });
  assert.deepEqual(parseCleanupArgs(['--days=1', '--apply']), { apply: true, days: 1 });
  assert.deepEqual(parseCleanupArgs(['--days', '3650']), { apply: false, days: 3650 });
});

test('cleanup-accounts: anything else is a usage error', () => {
  const bad = [
    ['--days', '0'],
    ['--days', 'abc'],
    ['--days', '5000'],
    ['--days', '-5'],
    ['--days', '1.5'],
    ['--days'],
    ['--force'],
    ['--apply=yes'],
    ['extra'],
  ];
  for (const args of bad) assert.throws(() => parseCleanupArgs(args), UsageError, args.join(' '));
});
