import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanChange} from '../api/data.js';

const event = {id: '11111111-1111-4111-8111-111111111111', mode: 'major', correct: 4, total: 5, level: 1, seconds: 30, at: Date.now()};

test('server accepts bounded event batches for backup restore', () => {
  assert.deepEqual(cleanChange({events: [event]}).events, [event]);
  assert.equal(cleanChange({events: Array.from({length: 251}, () => event)}), null);
  assert.equal(cleanChange({events: [{...event, correct: 99}]}), null);
});

test('server sanitizes legacy metrics from backup restore', () => {
  assert.deepEqual(
    cleanChange({legacy: {totalSessions: 4, bestSequenceLength: 9, ignored: 'x'}}).legacy,
    {totalSessions: 4, bestSequenceLength: 9}
  );
});
