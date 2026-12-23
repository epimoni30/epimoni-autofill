// The wait before the next free analysis, as every surface words it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { waitLabel } from '../src/shared/wait.js';

test('hours lead once there is one, and it never reads as zero', () => {
  assert.equal(waitLabel(82800 + 300), '23 h 05');
  assert.equal(waitLabel(3600), '1 h 00');
  assert.equal(waitLabel(3599), '1 h 00'); // rounded up, never "0 h 60" or "60 min"
  assert.equal(waitLabel(1842), '31 min');
  for (const v of [0, -5, null, undefined, 'x']) assert.equal(waitLabel(v), '1 min');
});
