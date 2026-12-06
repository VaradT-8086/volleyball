import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../../server/core/config.js';
import * as client from '../../public/js/shared/constants.js';

test('client constants match the server GAME constants', () => {
  for (const [name, value] of Object.entries(client)) {
    assert.ok(name in GAME, `${name} is not a server constant`);
    assert.equal(value, GAME[name], name);
  }
});
